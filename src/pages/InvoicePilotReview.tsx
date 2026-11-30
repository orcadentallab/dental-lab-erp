import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { db, type Order, type Supplier } from '../services/db';
import {
    addClaimLine, createClaim, groupClaimLines, listClaims, loadClaim, saveClaimDecision, signedClaimFile,
    updateClaimStatus, uploadClaimFile, type Claim, type ClaimFile, type ClaimLine, type ClaimLineText,
    type ClaimDecision, type DecisionDetails, type DecisionType,
} from '../services/supabase/labClaims';
import { renderInvoiceCloseoutReport } from '../lib/invoiceCloseoutReport';
import { groupCompetingInvoiceLines } from '../lib/invoiceRepeatReview';
import { createTryInDraft } from '../lib/invoiceTryInDraft';
import ClaimCostApplyPreview from '../components/finance/ClaimCostApplyPreview';
import LabClaimAccounting from '../components/finance/LabClaimAccounting';
import ClaimIntelligence from '../components/finance/ClaimIntelligence';
import ClaimFinancialApply from '../components/finance/ClaimFinancialApply';

const card = 'rounded-xl border border-slate-200 bg-white p-4 shadow-sm';
const field = 'block w-full rounded-md border border-slate-300 bg-white px-2 py-2';
const button = 'rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-semibold disabled:opacity-50';
const primary = 'rounded-lg bg-teal-800 px-3 py-2 text-sm font-semibold text-white disabled:opacity-50';
const money = (amount: number | null | undefined) => amount == null ? '—' : amount.toLocaleString('ar-EG') + ' ج.م';
const statusLabels = {draft:'مسودة',in_review:'قيد المراجعة',reviewed:'تمت المراجعة'};
const decisionsAr = {accept:'قبول مبلغ البند',adjust:'تعديل المبلغ المقبول',reject:'استبعاد البند',query:'يحتاج استيضاح'};
const issueLabels: Record<string, string> = {doctor_rejected:'مرتجع طبيب',lab_rejected:'رفض معمل',rejected:'مرفوض',returned:'راجع للتعديل',redo:'إعادة شغل',cancelled:'ملغي'};
const reasonLabels: Record<string,string> = {
    name_similarity:'تشابه الاسم',exact_name:'الاسم مطابق',exact_full_name:'الاسم الكامل مطابق',
    near_date:'تاريخ قريب',same_date:'نفس التاريخ',same_units:'نفس العدد',same_amount:'نفس المبلغ',
    same_service_label:'نفس الخدمة',verified_external_reference:'مرجع الشيت مطابق',
    source_fields_uncertain:'قراءة المصدر تحتاج تأكيد',missing_case_details:'تفاصيل الخدمة ناقصة',
    previously_billed:'سبق تسجيله',identity_not_verified:'الهوية تحتاج تأكيد',
    order_issue_requires_financial_review:'حالة الأوردر تؤثر على الاستحقاق',
    amount_or_component_differs:'فرق مبلغ أو مرحلة',different_units_or_stage:'فرق عدد أو مرحلة',
    date_far_apart:'فرق كبير في التاريخ',manual_transliteration_hint:'الاسم منقول صوتيًا',
    included_stage_not_whole_case_cost:'مرحلة مشمولة',
};
const label = (value: string) => reasonLabels[value] ?? value;
const moneyInput = (value: FormDataEntryValue | null) => value === null || value === '' ? null : Number(value);

export default function InvoicePilotReview() {
    const [claims, setClaims] = useState<Claim[]>([]);
    const [suppliers, setSuppliers] = useState<Supplier[]>([]);
    const [selected, setSelected] = useState('');
    const [loading, setLoading] = useState(true);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    useEffect(() => {
        let live = true;
        void Promise.all([listClaims(), db.getSuppliers()]).then(([next, labs]) => {
            if (!live) return;
            setClaims(next);
            setSuppliers(labs);
        }).catch(() => {if (live) setError('تعذر تحميل المطالبات. تحقق من صلاحيتك ثم أعد المحاولة.');})
            .finally(() => {if (live) setLoading(false);});
        return () => {live = false;};
    }, []);
    const claim = claims.find(item => item.id === selected);
    const labName = (id: string) => suppliers.find(item => item.id === id)?.name ?? 'معمل خارجي';
    async function onCreate(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        const fields = new FormData(event.currentTarget);
        setBusy(true);
        setError('');
        try {
            const next = await createClaim(String(fields.get('lab') ?? ''), String(fields.get('month') ?? ''), moneyInput(fields.get('total')));
            setClaims(previous => [next, ...previous]);
            setSelected(next.id);
        } catch {setError('تعذر إنشاء المطالبة. تأكد من بياناتها ومن عدم وجود مطالبة لنفس المعمل والشهر.');}
        finally {setBusy(false);}
    }
    return <main dir="rtl" className="mx-auto max-w-screen-2xl space-y-4 p-4 text-slate-900 md:p-6">
        <header className="flex flex-wrap items-center justify-between gap-3"><div><p className="text-sm text-slate-600">الحسابات</p><h1 className="text-2xl font-bold">مطالبات المعامل</h1></div>
            {claim && <button className={button} onClick={() => setSelected('')}>كل المطالبات</button>}
        </header>
        {error && <p role="alert" className="rounded-lg bg-red-50 p-3 text-red-900">{error}</p>}
        {loading && <p role="status">جارٍ تحميل المطالبات…</p>}
        {claim ? <ClaimReview key={claim.id} claim={claim} lab={labName(claim.lab_id)} labName={labName}
            onStatus={status => setClaims(previous => previous.map(item => item.id === claim.id ? {...item,status} : item))}/>
            : !loading && <>
                <details className={card}><summary className="cursor-pointer font-bold">إنشاء مطالبة</summary>
                    <form className="mt-3 grid items-end gap-3 md:grid-cols-4" onSubmit={onCreate}>
                        <label>المعمل<select className={field} name="lab" required defaultValue=""><option value="">اختر المعمل</option>{suppliers.filter(item => item.isActive !== false && (item.supplierType ?? 'external_lab') === 'external_lab').map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
                        <label>شهر الشغل<input className={field} type="month" name="month" required/></label>
                        <label>إجمالي المستند<input className={field} type="number" min="0" step="0.01" name="total"/></label>
                        <button className={primary} disabled={busy}>إنشاء مطالبة</button>
                    </form>
                </details>
                <section className={card} aria-label="قائمة المطالبات">
                    {!claims.length && <p className="text-slate-600">لا توجد مطالبات محفوظة.</p>}
                    <ul className="divide-y">{claims.map(item => <li key={item.id}><button className="flex w-full flex-wrap items-center justify-between gap-3 px-2 py-4 text-start hover:bg-teal-50" onClick={() => setSelected(item.id)}>
                        <span><strong>{labName(item.lab_id)}</strong><bdi className="mr-3 text-sm text-slate-600">{item.period.slice(0,7)}</bdi></span><span>{money(item.claimed_total)}</span><span className="rounded-full bg-slate-100 px-3 py-1 text-sm">{statusLabels[item.status]}</span>
                    </button></li>)}</ul>
                </section>
            </>}
    </main>;
}

function ClaimReview({claim, lab, labName, onStatus}: {
    claim: Claim; lab: string; labName: (id: string) => string; onStatus: (status: Claim['status']) => void;
}) {
    const [data, setData] = useState<Awaited<ReturnType<typeof loadClaim>>>();
    const [activeId, setActiveId] = useState('');
    const [search, setSearch] = useState('');
    const [filter, setFilter] = useState('all');
    const [error, setError] = useState('');
    const [feedback, setFeedback] = useState('');
    const [busy, setBusy] = useState(false);
    const [groupMode, setGroupMode] = useState(false);
    const [showCostPreview, setShowCostPreview] = useState(false);
    const [monthLocked,setMonthLocked] = useState(false);
    const [claimBalance,setClaimBalance] = useState<{paid:number;remainder:number}>();
    const [suggestedChoice,setSuggestedChoice] = useState<{lineId:string;orderId:string}>();
    const reviewArea = useRef<HTMLDivElement>(null);
    const [checked, setChecked] = useState<string[]>([]);
    const [activeGroup, setActiveGroup] = useState<string[]>([]);
    useEffect(() => {
        let live = true;
        void loadClaim(claim).then(value => {if (live) setData(value);})
            .catch(() => {if (live) setError('تعذر تحميل بنود المطالبة.');});
        return () => {live = false;};
    }, [claim]);

    async function run(action: () => Promise<void>, success: string) {
        setBusy(true);
        setError('');
        setFeedback('');
        try {
            await action();
            setData(await loadClaim(claim));
            setFeedback(success);
        } catch {
            setError('تعذر تنفيذ الإجراء. أعد فتح المطالبة للتحقق من آخر حالة قبل المحاولة.');
        } finally {setBusy(false);}
    }
    if (!data) return <p role={error ? 'alert' : 'status'}>{error || 'جارٍ تحميل المطالبة…'}</p>;
    const saved = new Map(data.decisions.map(row => [row.line_id,row]));
    const isIncluded = (line: ClaimLine) => Boolean(line.raw_text.includedTryIn && (line.claimed_amount === null || line.claimed_amount === 0) && !saved.has(line.id));
    const lines = data.lines.filter(line => !isIncluded(line));
    const groups = groupCompetingInvoiceLines(lines.map(line => ({
        id:line.id,supplierId:claim.lab_id,orderId:line.matched_order_id ?? line.suggested_order_id ?? saved.get(line.id)?.details.legacyOrderId,
        amount:line.claimed_amount,acceptedAmount:saved.get(line.id)?.decided_amount ?? undefined,
        separateWork:Boolean(saved.get(line.id)?.details.separateWork || saved.get(line.id)?.details.tryInAmount),
    })));
    const conflicts = new Set(groups.flatMap(group => group.map(row => row.id)));
    const manualGroups = new Map<string,string[]>();
    for (const line of lines) {
        const id = line.review_group_id ?? saved.get(line.id)?.details.reviewGroupId;
        if (id) manualGroups.set(id,[...(manualGroups.get(id) ?? []),line.id]);
    }
    const accepted = (line: ClaimLine): number | null => {
        const decision = saved.get(line.id);
        if (decision?.decided_amount === 0) return 0;
        if (conflicts.has(line.id)) return null;
        if (decision) return decision.decided_amount;
        if (line.match_status === 'zero_charge') return 0;
        if (line.match_status === 'matched' && line.suggested_order_id) return line.claimed_amount;
        return null;
    };
    const differences = lines.filter(line => accepted(line) !== null && line.claimed_amount !== null && line.claimed_amount !== accepted(line));
    const pending = lines.filter(line => accepted(line) === null);
    const acceptedTotal = lines.reduce((total,line) => total + (accepted(line) ?? 0),0);
    const netDifference = differences.reduce((total,line) => total + (line.claimed_amount ?? 0) - (accepted(line) ?? 0),0);
    const visible = lines.filter(line => (!activeGroup.length || activeGroup.includes(line.id))
        && (!search || [line.raw_text.patientName,line.raw_text.externalReference,line.raw_text.service].some(value => value?.includes(search.trim())))
        && (filter === 'all' || (filter === 'pending' && accepted(line) === null) || (filter === 'differences' && differences.includes(line))
            || (filter === 'reviewed' && accepted(line) !== null)));
    const active = visible.find(line => line.id === activeId) ?? visible[0];
    const original = active ? data.files.find(file => file.id === active.source_file_id) : undefined;
    const draftAction = (decision?: ClaimDecision) => decision?.details.tryInAmount ? 'تراي إن' : decision?.details.separateWork ? 'شغل مستقل' : decision?.details.costDecision === 'correct_order' ? 'تصحيح تكلفة' : '—';
    function exportReport(vendor: boolean) {
        const reportLines = vendor ? differences.filter(line => (line.claimed_amount ?? 0) > (accepted(line) ?? 0)) : lines;
        const columns = ['رقم البند','المريض','الخدمة','المطالبة','المقبول','الفرق'];
        const rows = reportLines.map(line => {
            const value = accepted(line);
            const values = [line.line_no,line.raw_text.patientName ?? '—',line.raw_text.service ?? '—',money(line.claimed_amount),money(value),money(value === null || line.claimed_amount === null ? null : line.claimed_amount - value)];
            return vendor ? values : [...values,draftAction(saved.get(line.id)),saved.get(line.id)?.reason ?? ''];
        });
        const summary = vendor ? ['يرجى مراجعة البنود التالية.'] : [`إجمالي المستند ${money(claim.claimed_total)}`,`المقبول ${money(acceptedTotal)}`,`الفرق ${money(netDifference)}`,`${pending.length} بند يحتاج مراجعة.`];
        const report = renderInvoiceCloseoutReport(`${vendor ? 'كشف فروق المطالبة' : 'ملخص مراجعة المطالبة'} · ${lab} · ${claim.period.slice(0,7)}`, summary, vendor ? columns : [...columns,'قرار داخلي','ملاحظة'],rows);
        const url = URL.createObjectURL(new Blob([report],{type:'text/html;charset=utf-8'}));
        const anchor = document.createElement('a');
        anchor.href=url;
        anchor.download=`lab-claim-${claim.period.slice(0,7)}-${vendor ? 'differences' : 'summary'}.html`;
        anchor.click();
        setTimeout(() => URL.revokeObjectURL(url),1000);
    }
    function openGroup(ids: string[]) {
        setActiveGroup(ids); setSearch(''); setFilter('all'); setActiveId(ids[0] ?? '');
    }
    return <div className="space-y-4">
        <section className={card} aria-label="ملخص المطالبة">
            <div className="flex flex-wrap justify-between gap-2"><h2 className="text-xl font-bold">{lab} · <bdi>{claim.period.slice(0,7)}</bdi></h2>
                <label className="text-sm">حالة المراجعة <select aria-label="حالة المراجعة" className="rounded border p-1.5" disabled={busy || monthLocked} value={claim.status} onChange={event => {
                    const value = event.currentTarget.value;
                    if (value !== 'draft' && value !== 'in_review' && value !== 'reviewed') return;
                    void run(async () => {await updateClaimStatus(claim.id,value);onStatus(value);},'تم حفظ حالة المراجعة');
                }}>{Object.entries(statusLabels).map(([value,title]) => <option key={value} value={value}>{title}</option>)}</select></label></div>
            <div className="mt-4 grid grid-cols-2 gap-3 md:grid-cols-4">{[['إجمالي المستند',money(claim.claimed_total)],['المقبول',money(acceptedTotal)],['صافي الفروق',money(netDifference)],['بانتظار مراجعة',pending.length]].map(([title,value]) => <div key={title} className="rounded-lg bg-slate-50 p-3"><p className="text-sm text-slate-700">{title}</p><strong className="text-lg">{value}</strong></div>)}</div>
            <div className="mt-3 flex flex-wrap gap-2"><button className={primary} aria-expanded={showCostPreview} onClick={() => setShowCostPreview(!showCostPreview)}>معاينة تنفيذ القرارات</button><button className={button} onClick={() => exportReport(false)}>تنزيل ملخص المعمل</button><button className={button} disabled={!differences.some(line => (line.claimed_amount ?? 0) > (accepted(line) ?? 0))} onClick={() => exportReport(true)}>تنزيل كشف الفروق للمعمل</button></div>
            {showCostPreview && <ClaimCostApplyPreview claim={claim} lab={lab} lines={data.lines} decisions={data.decisions}/>}
        </section>
        <ClaimIntelligence claim={claim} activeId={active?.id ?? ''} matched={lines.filter(line=>accepted(line)!==null && accepted(line)===line.claimed_amount).length}
            differences={differences.length} pending={pending.length} balance={claimBalance} locked={monthLocked}
            onShow={lineId=>openGroup([lineId])} onUse={(lineId,orderId)=>{
                setSuggestedChoice({lineId,orderId});openGroup([lineId]);
                requestAnimationFrame(()=>reviewArea.current?.scrollIntoView({block:'start'}));
            }}/>
        <LabClaimAccounting claim={claim} lab={lab} lines={data.lines} revision={data} onLock={setMonthLocked} onBalance={setClaimBalance}/>
        {data.datedOrders.length > 0 && <section className={card} aria-label="حالات بتاريخ محاسبي يدوي">
            <h3 className="font-bold">حالات بتاريخ محاسبي يدوي</h3>
            <ul className="mt-2 divide-y">
                {data.datedOrders.map(order => <li key={order.id} className="flex flex-wrap justify-between gap-2 py-2">
                    <span>{order.patient_name} · <bdi>{order.case_id}</bdi></span>
                    <span><bdi>{order.accounting_delivery_date}</bdi> · {money(order.lab_cost)}</span>
                </li>)}
            </ul>
        </section>}
        {!monthLocked && <details className={card}><summary className="cursor-pointer font-bold">المرفقات وإضافة بند</summary>
            <div className="mt-3 space-y-3">
                <form className="flex flex-wrap items-end gap-2" onSubmit={event => {
                    event.preventDefault();
                    const form = event.currentTarget;
                    const file = new FormData(form).get('file');
                    if (file instanceof File) void run(async () => {await uploadClaimFile(claim.id,file);form.reset();},'تم حفظ المرفق');
                }}><label>المستند<input type="file" name="file" className={field} accept="application/pdf,image/jpeg,image/png" required/></label><button className={button} disabled={busy}>رفع مرفق</button></form>
                <ClaimLineForm files={data.files} busy={busy} onSave={(raw,amount,fileId) => run(() => addClaimLine(claim, Math.max(0,...data.lines.map(item => item.line_no)) + 1,raw,amount,fileId),'تم حفظ البند')}/>
            </div>
        </details>}
        {feedback && <p role="status" className="rounded-lg bg-emerald-50 p-3 text-emerald-950">{feedback}</p>}
        {error && <p role="alert" className="rounded-lg bg-red-50 p-3 text-red-900">{error}</p>}
        <div className="flex flex-wrap gap-2">
            <input className="min-w-36 flex-1 rounded-lg border p-2" value={search} onChange={event => setSearch(event.target.value)} placeholder="بحث بالاسم أو الخدمة أو مرجع الشيت" aria-label="بحث البنود"/>
            <select className="rounded-lg border bg-white p-2" value={filter} onChange={event => setFilter(event.target.value)} aria-label="تصفية البنود"><option value="all">كل البنود</option><option value="pending">تحتاج مراجعة</option><option value="reviewed">تم حسمها</option><option value="differences">فروق مسجلة</option></select>
            <button className={button} disabled={monthLocked} onClick={() => {setGroupMode(!groupMode);setChecked([]);}}>{groupMode ? 'إلغاء التحديد' : 'تجميع بنود يدويًا'}</button>
            {activeGroup.length > 0 && <button className={button} onClick={() => setActiveGroup([])}>كل بنود المطالبة</button>}
            {groupMode && <button className={primary} disabled={busy || monthLocked || checked.length < 2} onClick={() => {
                void run(async () => {
                    await groupClaimLines(claim.id,checked);
                    openGroup(checked);setGroupMode(false);setChecked([]);
                },'تم حفظ المجموعة');
            }}>حفظ المجموعة ({checked.length})</button>}
        </div>
        {(groups.length > 0 || manualGroups.size > 0) && <details className={card}><summary className="cursor-pointer font-bold">مجموعات البنود · {groups.length + manualGroups.size}</summary>
            <ul className="mt-2 divide-y">{[...groups.map(group => group.map(row => row.id)),...manualGroups.values()].map((ids, index) => <li key={index} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <span>{lines.find(line => line.id === ids[0])?.raw_text.patientName || 'بنود مرتبطة'} · {ids.length} بنود</span><button className={button} onClick={() => openGroup(ids)}>مراجعة المجموعة</button></li>)}</ul>
        </details>}
        <div ref={reviewArea} className="grid scroll-mt-24 items-start gap-4 lg:grid-cols-[270px_minmax(0,1fr)]">
            <nav className={card + ' max-h-[680px] overflow-auto'} aria-label="بنود المطالبة">{visible.map(line => <div key={line.id} className="flex items-center gap-2 border-b last:border-0">
                {groupMode && <input type="checkbox" aria-label={`تحديد البند ${line.line_no}`} checked={checked.includes(line.id)} onChange={event => setChecked(event.target.checked ? [...checked,line.id] : checked.filter(id => id !== line.id))}/>}
                <button className={`w-full rounded-md p-2 text-start ${line.id === active?.id ? 'bg-teal-50' : ''}`} aria-pressed={line.id === active?.id} onClick={() => setActiveId(line.id)}>
                    <strong>{line.raw_text.patientName || 'اسم غير مقروء'}</strong><span className="block text-xs text-slate-700">{line.raw_text.service || '—'} · {money(line.claimed_amount)}</span>
                    <span className={`mt-1 inline-block rounded px-2 py-0.5 text-xs ${accepted(line) === null ? 'bg-amber-100 text-amber-950' : 'bg-emerald-100 text-emerald-950'}`}>
                        {accepted(line) === null ? conflicts.has(line.id) ? 'راجع التكرار' : 'يحتاج مراجعة' : differences.includes(line) ? 'فرق مسجل' : 'تمت المراجعة'}</span>
                </button>
            </div>)}{!visible.length && <p>لا توجد بنود في هذا العرض.</p>}</nav>
            {active && <LineReview key={active.id} line={active} claim={claim} preferredOrder={suggestedChoice?.lineId===active.id?suggestedChoice.orderId:undefined} file={original} latest={saved.get(active.id)} busy={busy || monthLocked} conflict={conflicts.has(active.id)} labName={labName}
                onFinancialChanged={async()=>setData(await loadClaim(claim))}
                onSave={(id,type,amount,reason,details) => run(() => saveClaimDecision(active,id,type,amount,reason,details,saved.get(active.id)?.id ?? null),'تم حفظ قرار البند')}/>}
        </div>
    </div>;
}

function ClaimLineForm({files,busy,onSave}: {
    files: ClaimFile[]; busy: boolean; onSave: (text: ClaimLineText,amount: number | null,file: string | null) => Promise<void>;
}) {
    return <form className="grid gap-2 md:grid-cols-3" onSubmit={event => {
        event.preventDefault();
        const form = event.currentTarget;
        const fields = new FormData(form);
        const text = (name: string) => String(fields.get(name) ?? '').trim() || undefined;
        void onSave({patientName:text('patient'),doctorName:text('doctor'),orderCode:text('orderCode'),service:text('service'),externalReference:text('reference'),
            units:moneyInput(fields.get('units')) ?? undefined,date:text('date')},moneyInput(fields.get('amount')),text('source') ?? null);
    }}>
        <label>المريض<input className={field} name="patient" required/></label>
        <label>الطبيب<input className={field} name="doctor"/></label>
        <label>كود الأوردر عندنا<input className={field} name="orderCode"/></label>
        <label>الخدمة<input className={field} name="service"/></label>
        <label>عدد الوحدات<input className={field} name="units" type="number" min="1"/></label>
        <label>المبلغ<input className={field} name="amount" type="number" min="0" step=".01"/></label>
        <label>تاريخ البند<input className={field} name="date" type="date"/></label>
        <label>مرجع الشيت<input className={field} name="reference"/></label>
        <label>المصدر<select className={field} name="source"><option value="">—</option>{files.map(file => <option key={file.id} value={file.id}>{file.original_name}</option>)}</select></label>
        <button className={primary + ' self-end'} disabled={busy}>حفظ البند وترشيح الحالة</button>
    </form>;
}

function SourceDocument({file}: {file: ClaimFile}) {
    const [url, setUrl] = useState('');
    const [failed, setFailed] = useState(false);
    const [zoom, setZoom] = useState(100);
    const [contrast, setContrast] = useState(false);
    async function open() {
        setFailed(false);
        try {setUrl(await signedClaimFile(file));} catch {setFailed(true);}
    }
    return <details className={card} onToggle={event => {if (event.currentTarget.open) void open();}}>
        <summary className="cursor-pointer font-bold">المستند الأصلي</summary>
        {failed && <p role="alert">تعذر تحميل المستند. أغلق القسم وافتحه للمحاولة مرة أخرى.</p>}
        {url && <div className="mt-3 space-y-2">
            <a className="text-sm text-teal-800 underline" href={url} target="_blank" rel="noreferrer">فتح في تبويب منفصل</a>
            {file.mime === 'application/pdf' ? <iframe title="مستند المطالبة" src={url} className="h-[500px] w-full rounded border"/>
                : <><div className="flex flex-wrap gap-3 text-sm"><label>التكبير <select className="rounded border p-1" value={zoom} onChange={event => setZoom(Number(event.target.value))}>{[100,150,200,300].map(value => <option key={value}>{value}</option>)}</select></label>
                    <label><input type="checkbox" checked={contrast} onChange={event => setContrast(event.target.checked)}/> وضوح أعلى للحبر</label></div>
                    <div className="max-h-[600px] overflow-auto rounded border"><img className="max-w-none" loading="lazy" alt="صورة المطالبة الأصلية" src={url} style={{width:zoom+'%', filter: contrast ? 'grayscale(1) contrast(1.6)' : undefined}}/></div></>}
        </div>}
    </details>;
}

function LineReview({line,claim,preferredOrder,file,latest,busy,conflict,labName,onSave,onFinancialChanged}: {
    line: ClaimLine;claim: Claim;preferredOrder?:string;file?: ClaimFile;latest?: ClaimDecision;busy: boolean;conflict: boolean;labName: (id: string) => string;
    onSave:(id:string|null,type:DecisionType,amount:number|null,reason:string,details:DecisionDetails)=>Promise<void>;
    onFinancialChanged:()=>Promise<void>;
}) {
    const candidates = line.raw_text.candidates ?? [];
    const [chosenOrder, setOrderId] = useState<{forSuggestion:string|undefined;id:string}>();
    const orderId = (chosenOrder?.forSuggestion===preferredOrder && chosenOrder?.id) || preferredOrder || line.matched_order_id || line.suggested_order_id || '';
    const [resultOrders, setResultOrders] = useState<Order[]>([]);
    const [search, setSearch] = useState('');
    const [message, setMessage] = useState('');
    const [type, setType] = useState<DecisionType>(latest?.decision ?? 'query');
    const [amount, setAmount] = useState(latest?.decided_amount?.toString() ?? line.claimed_amount?.toString() ?? '');
    const [reason, setReason] = useState(latest?.reason ?? '');
    const [action, setAction] = useState(latest?.details.tryInAmount ? 'try_in'
        : latest?.details.separateWork ? 'separate_work' : ['correct_order','agreed_amount','try_in','rejection'].find(value => value === latest?.details.costDecision) ?? '');
    const [description, setDescription] = useState(latest?.details.separateWork?.description ?? '');
    const [orders, setOrders] = useState<Order[]>([]);
    const candidateKeys = [...new Set([preferredOrder,line.matched_order_id,line.suggested_order_id,...candidates.map(item => item.orderId)].filter(Boolean))].join(',');
    useEffect(() => {
        if (!candidateKeys) return;
        let live = true;
        void Promise.all(candidateKeys.split(',').map(id => db.getOrder(id).catch(() => null))).then(rows => {
            if (live) setOrders(rows.filter(order => order !== null));
        });
        return () => {live = false;};
    }, [candidateKeys]);
    const selected = [...orders,...resultOrders].find(item => item.id === orderId);
    const problem = selected?.issueState && selected.issueState !== 'none' ? issueLabels[selected.issueState] ?? 'تحتاج مراجعة مالية' : '';
    const isOtherLab = selected && selected.supplierId !== claim.lab_id;
    async function findCases(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        if (search.trim().length < 2) return;
        setMessage('');
        try {setResultOrders((await db.getOrders(1, 30, {search:search.trim(),includeArchived:true})).data);}
        catch {setMessage('تعذر البحث عن الحالات.');}
    }
    function submit(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        setMessage('');
        const value = type === 'query' ? null : type === 'reject' ? 0 : type === 'accept' ? line.claimed_amount : Number(amount);
        if ((type === 'accept' || type === 'adjust') && (!orderId || value === null || !Number.isFinite(value) || value < 0 || (type === 'adjust' && !amount.trim()))) {
            setMessage('اختر الحالة وأدخل مبلغًا صالحًا.');
            return;
        }
        if (action === 'separate_work' && (value === null || value <= 0 || !description.trim())) {
            setMessage('سجل قيمة موجبة ووصف الشغل المستقل.');
            return;
        }
        let tryInAmount: number | undefined;
        if (action === 'try_in') {
            try {tryInAmount = createTryInDraft(orderId,claim.lab_id,value ?? 0).amount;}
            catch (error) {setMessage(error instanceof Error ? error.message : 'تعذر تسجيل التراي إن.');return;}
        }
        void onSave(orderId || null,type,value,reason,{
            linkedCaseId:selected?.caseId ?? latest?.details.linkedCaseId,reviewGroupId:latest?.details.reviewGroupId,
            costDecision:action || undefined,tryInAmount,
            separateWork:action === 'separate_work' ? {description:description.trim()} : undefined,
        });
    }
    function selectOrder(order: Order, more?: ReactNode) {
        return <button key={order.id} type="button" aria-pressed={orderId === order.id} className={`block w-full rounded-lg border p-3 text-start ${orderId === order.id ? 'border-teal-700 bg-teal-50' : ''}`} onClick={() => setOrderId({forSuggestion:preferredOrder,id:order.id})}>
            <strong>{order.patientName}</strong> · <bdi>{order.caseId}</bdi> · {money(order.labCost)}
            <span className="mt-1 block text-xs">التسليم <bdi>{order.accountingDeliveryDate || order.actualDeliveryDate || 'غير مسجل'}</bdi> · {order.items.map(item => item.serviceType + ' (' + item.teethNumbers.join('، ') + ')').join(' · ') || 'تفاصيل الخدمة غير متاحة'}</span>
            {order.supplierId !== claim.lab_id && <span className="block text-sm text-red-800">معمل مختلف · {order.supplierId ? labName(order.supplierId) : 'داخلي'}</span>}
            {order.issueState && order.issueState !== 'none' && <span className="block text-sm text-red-800">{issueLabels[order.issueState] ?? 'تحتاج مراجعة مالية'}</span>}
            {more}
        </button>;
    }
    return <div className="min-w-0 space-y-3">
        <section className={card}>
            <h2 className="text-lg font-bold">{line.raw_text.patientName || 'اسم غير مقروء'}</h2>
            <p className="mt-1 text-sm">بند {line.line_no} · {line.raw_text.service || '—'} · {line.raw_text.units ?? '—'} وحدة · {money(line.claimed_amount)}</p>
            <p className="mt-1 text-sm text-slate-600">{line.raw_text.date || line.raw_text.source || '—'} {line.raw_text.externalReference && <>· مرجع {line.raw_text.externalReference}</>}</p>
            {line.raw_text.sourceWarning && <p className="mt-2 bg-amber-50 p-2 text-sm text-amber-950">{line.raw_text.sourceWarning}</p>}
            {conflict && <p className="mt-2 bg-amber-50 p-2 text-sm text-amber-950">الأوردر مرشح لأكثر من بند مدفوع. راجع المجموعة قبل احتساب المقبول.</p>}
            {problem && <p className="mt-2 bg-red-50 p-2 text-sm text-red-950">{problem} · راجع استحقاق المعمل قبل القرار.</p>}
            {isOtherLab && <p className="mt-2 bg-red-50 p-2 text-sm text-red-950">معمل الأوردر مختلف عن المطالبة. راجع مرحلة الشغل.</p>}
        </section>
        {file && <SourceDocument key={file.id} file={file}/>}
        <section className={card}><h3 className="mb-2 font-bold">ربط الأوردر</h3>
            {preferredOrder && orderId === preferredOrder && selected && <p className="mb-2 rounded bg-teal-50 p-2 text-sm">مختار للمراجعة <bdi>{selected.caseId}</bdi> · {selected.patientName}</p>}
            {latest?.details.linkedCaseId && !orderId && <p className="mb-2 text-sm">مرجع الربط المستورد <bdi>{latest.details.linkedCaseId}</bdi> · الحالة غير موجودة في قاعدة البيانات الحالية.</p>}
            <div className="space-y-2">{candidates.map(candidate => {
                const order = orders.find(item => item.id === candidate.orderId);
                const reasons = <span className="block text-xs text-slate-600">{candidate.reasons.map(label).join(' · ')}{candidate.warnings.length > 0 && <> · {candidate.warnings.map(label).join(' · ')}</>}</span>;
                return order ? selectOrder(order,reasons) : <p className="rounded border p-2 text-sm" key={candidate.caseId}><bdi>{candidate.caseId}</bdi> · مرشح من المراجعة المستوردة{reasons}</p>;
            })}</div>
            <form onSubmit={findCases} className="mt-3 flex gap-2"><input className={field} placeholder="كود الحالة أو اسم المريض" aria-label="ابحث عن حالة" value={search} onChange={event => setSearch(event.target.value)}/><button className={button}>بحث</button></form>
            <div className="mt-2 space-y-2">{resultOrders.map(order => selectOrder(order))}</div>
        </section>
        <form className={card + ' space-y-3'} onSubmit={submit}><h3 className="font-bold">قرار المراجعة</h3>
            <div className="grid gap-3 sm:grid-cols-2">
                <label>القرار<select className={field} value={type} onChange={event => {
                    const value = event.target.value;
                    if (value === 'accept' || value === 'adjust' || value === 'reject' || value === 'query') {
                        setType(value);
                        if (value === 'reject' || value === 'query') setAction('');
                    }
                }}>{Object.entries(decisionsAr).map(([value,title]) => <option key={value} value={value}>{title}</option>)}</select></label>
                {type === 'adjust' && <label>المبلغ المقبول<input className={field} type="number" min="0" step=".01" value={amount} onChange={event => setAmount(event.target.value)} required/></label>}
                {(type === 'accept' || type === 'adjust') && <label>نوع المراجعة<select className={field} value={action} onChange={event => setAction(event.target.value)}><option value="">تكلفة المطالبة</option><option value="agreed_amount">مبلغ متفق عليه لتعديل التكلفة</option><option value="correct_order">تصحيح تكلفة</option><option value="rejection">تكلفة الرفض أو الإعادة</option><option value="try_in">تراي إن مستقل</option><option value="separate_work">شغل مستقل لنفس الأوردر</option></select></label>}
                {action === 'separate_work' && <label>وصف الشغل<input required className={field} value={description} onChange={event => setDescription(event.target.value)}/></label>}
            </div>
            <label className="block">السبب أو الملاحظة<textarea className={field} value={reason} onChange={event => setReason(event.target.value)}/></label>
            {message && <p role="alert" className="text-red-800">{message}</p>}
            <button className={button} disabled={busy||Boolean(latest?.details.applyId)}>حفظ للمراجعة</button>
        </form>
        <ClaimFinancialApply claimId={claim.id} lineId={line.id} orderId={orderId} reason={reason} disabled={busy} conflict={conflict}
            kind={type==='query'||action==='separate_work'?null:type==='reject'?'zero':action==='rejection'?'rejection':action==='try_in'?'try_in':'cost'}
            amount={type==='reject'?0:type==='accept'?line.claimed_amount:type==='adjust'&&amount.trim()?Number(amount):null}
            onChanged={onFinancialChanged}/>
    </div>;
}
