import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import {
    AlertTriangle,
    ArrowRight,
    CheckCircle2,
    Clock,
    Download,
    Eye,
    FileSpreadsheet,
    FolderPlus,
    Layers,
    Link2,
    Lock,
    Receipt,
    Search,
    Sparkles,
    Upload,
} from 'lucide-react';
import { db, type Order, type Supplier } from '../services/db';
import {
    acceptHighConfidenceMatches,
    addClaimLine,
    createClaim,
    groupClaimLines,
    importClaimLines,
    listClaims,
    linkClaimOrder,
    loadClaim,
    refreshClaimMatches,
    saveClaimDecision,
    updateClaimStatus,
    uploadClaimFile,
    type Claim,
    type ClaimDecision,
    type ClaimFile,
    type ClaimLine,
    type ClaimLinkException,
    type ClaimSuggestionSnapshot,
    type ClaimLineText,
    type DecisionDetails,
    type DecisionType,
} from '../services/supabase/labClaims';
import { claimLabPolicy, piasters, type ImportLine } from '../lib/claimImport/model';
import { renderInvoiceCloseoutReport } from '../lib/invoiceCloseoutReport';
import { groupCompetingInvoiceLines } from '../lib/invoiceRepeatReview';
import { createTryInDraft } from '../lib/invoiceTryInDraft';
import ClaimCostApplyPreview from '../components/finance/ClaimCostApplyPreview';
import LabClaimAccounting from '../components/finance/LabClaimAccounting';
import { ClaimRepeatList } from '../components/finance/ClaimRepeatList';
import ClaimIntelligence from '../components/finance/ClaimIntelligence';
import { ClaimAttachments, SourceDocument } from '../components/finance/ClaimAttachments';
import ClaimMonthOverview from '../components/finance/ClaimMonthOverview';
import { previousClaimMonth } from '../lib/claimMonthOverview';
import { ClaimReviewTabs, type ClaimReviewTab } from '../components/finance/ClaimReviewTabs';
import ClaimStatementImport from '../components/finance/ClaimStatementImport';
import ClaimFinancialApply from '../components/finance/ClaimFinancialApply';
import {
    ClaimsAlertBanner,
    ClaimsBadge,
    ClaimsEmptyState,
    ClaimsLoadingState,
    ClaimsMetricTile,
} from '../components/finance/claimsUi';
import {
    claimsButtonPrimary,
    claimsButtonSecondary,
    claimsCardClass,
    claimsFieldClass,
    claimsSubCardClass,
    type ClaimsTone,
    formatEgp,
    formatMonthAr,
} from '../components/finance/claimsUiTokens';

const statusMeta: Record<Claim['status'], { label: string; tone: ClaimsTone }> = {
    draft: { label: 'مسودة', tone: 'slate' },
    in_review: { label: 'قيد المراجعة', tone: 'amber' },
    reviewed: { label: 'تمت المراجعة', tone: 'emerald' },
};

const decisionsAr: Record<DecisionType, string> = {
    accept: 'قبول مبلغ البند',
    adjust: 'تعديل المبلغ المقبول',
    reject: 'استبعاد البند',
    query: 'يحتاج استيضاح',
};

const issueLabels: Record<string, string> = {
    doctor_rejected: 'مرتجع طبيب',
    lab_rejected: 'رفض معمل',
    rejected: 'مرفوض',
    returned: 'راجع للتعديل',
    redo: 'إعادة شغل',
    cancelled: 'ملغي',
};

const reasonLabels: Record<string, string> = {
    name_similarity: 'تشابه الاسم',
    exact_name: 'الاسم مطابق',
    exact_full_name: 'الاسم الكامل مطابق',
    near_date: 'تاريخ قريب',
    same_date: 'نفس التاريخ',
    same_units: 'نفس العدد',
    same_amount: 'نفس المبلغ',
    same_service_label: 'نفس الخدمة',
    verified_external_reference: 'مرجع الشيت مطابق',
    source_fields_uncertain: 'قراءة المصدر تحتاج تأكيد',
    missing_case_details: 'تفاصيل الخدمة ناقصة',
    previously_billed: 'سبق تسجيله',
    identity_not_verified: 'الهوية تحتاج تأكيد',
    order_issue_requires_financial_review: 'حالة الأوردر تؤثر على الاستحقاق',
    amount_or_component_differs: 'فرق مبلغ أو مرحلة',
    different_units_or_stage: 'فرق عدد أو مرحلة',
    date_far_apart: 'فرق كبير في التاريخ',
    manual_transliteration_hint: 'الاسم منقول صوتيًا',
    included_stage_not_whole_case_cost: 'مرحلة مشمولة',
};

const linkExceptionLabels: Record<ClaimLinkException['reason'], string> = {
    duplicate_serial: 'رقم الشيت مكرر داخل المطالبة.',
    identity_conflict: 'بيانات الحالة لا تطابق الأوردر المسجل بهذا الرقم.',
    equal_amount_without_verified_identity: 'المبلغ مكرر وهوية الحالة تحتاج تأكيد.',
};

const label = (value: string) => reasonLabels[value] ?? value;
const moneyInput = (value: FormDataEntryValue | null) => (value === null || value === '' ? null : Number(value));

export default function InvoicePilotReview() {
    const [claims, setClaims] = useState<Claim[]>([]);
    const [suppliers, setSuppliers] = useState<Supplier[]>([]);
    const [selected, setSelected] = useState('');
    const [month,setMonth] = useState(previousClaimMonth);
    const [newLab, setNewLab] = useState('');
    const [newMonth, setNewMonth] = useState('');
    const [newTotal, setNewTotal] = useState('');
    const [loading, setLoading] = useState(true);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');

    useEffect(() => {
        let live = true;
        void Promise.all([listClaims(), db.getSuppliers()])
            .then(([next, labs]) => {
                if (!live) return;
                setClaims(next);
                setSuppliers(labs);
            })
            .catch(() => {
                if (live) setError('تعذر تحميل المطالبات. تحقق من صلاحيتك ثم أعد المحاولة.');
            })
            .finally(() => {
                if (live) setLoading(false);
            });
        return () => {
            live = false;
        };
    }, []);

    const claim = claims.find((item) => item.id === selected);
    const labName = (id: string) => suppliers.find((item) => item.id === id)?.name ?? 'معمل خارجي';

    async function onCreate(file: File, total: number, rows: ImportLine[], serial: boolean, sheetTotals?: Record<string,number|null>) {
        const claimTotal = piasters(newTotal);
        if (!newLab || !/^\d{4}-\d{2}$/.test(newMonth) || claimTotal === null) {
            throw new Error('اختر المعمل والشهر وأدخل إجمالي المطالبة.');
        }
        setBusy(true);
        setError('');
        try {
            let next = claims.find(item=>item.lab_id===newLab && item.period===newMonth+'-01');
            if (!next) {
                const created = await createClaim(newLab,newMonth,claimTotal/100);
                setClaims(previous=>[created,...previous]);
                next = created;
            }
            await importClaimLines(next,file,total,rows,serial,sheetTotals);
            await refreshClaimMatches(next.id).catch(()=>setError('تم حفظ البنود. أعد تشغيل اقتراحات المطابقة من صفحة المراجعة.'));
            setMonth(newMonth);
            setNewLab('');
            setNewTotal('');
            setSelected(next.id);
        } finally {
            setBusy(false);
        }
    }

    return (
        <div dir="rtl" className="space-y-6 text-surface-900">
            <header className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-surface-200/80 bg-white p-4 shadow-sm sm:p-5">
                <div className="flex items-center gap-3">
                    <span className="grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-primary-50 text-primary-600">
                        <Receipt className="h-6 w-6" />
                    </span>
                    <div>
                        <p className="text-xs font-semibold text-surface-500">الحسابات والمالية</p>
                        <h1 className="text-xl font-bold text-surface-900 sm:text-2xl">مطالبات المعامل</h1>
                    </div>
                </div>
                {claim && (
                    <button type="button" className={claimsButtonSecondary} onClick={() => setSelected('')}>
                        <ArrowRight className="h-4 w-4" />
                        <span>مطالبات الشهر</span>
                    </button>
                )}
            </header>

            {error && <ClaimsAlertBanner tone="error" message={error} />}
            {loading && <ClaimsLoadingState message="جارٍ تحميل المطالبات…" />}

            {claim ? (
                <ClaimReview
                    key={claim.id}
                    claim={claim}
                    lab={labName(claim.lab_id)}
                    labName={labName}
                    onStatus={(status) =>
                        setClaims((previous) =>
                            previous.map((item) => (item.id === claim.id ? { ...item, status } : item)),
                        )
                    }
                />
            ) : (
                !loading && (
                    <div className="space-y-5">
                        <ClaimMonthOverview month={month} onMonth={value=>{setMonth(value);setNewLab('');}}
                            onOpen={id=>setSelected(id)} onCreate={id=>{setNewLab(id);setNewMonth(month);setNewTotal('');}} />
                        {newLab && <section className={claimsCardClass+' space-y-3'} aria-label="إنشاء مطالبة">
                            <div className="flex items-center justify-between">
                                <h2 className="text-base font-bold">رفع مطالبة</h2>
                                <button type="button" className={claimsButtonSecondary} onClick={()=>setNewLab('')}>إلغاء</button>
                            </div>
                            <div className="mt-4 grid items-end gap-3 sm:grid-cols-3">
                                <label className="text-xs font-semibold text-surface-700">
                                    المعمل
                                    <select className={claimsFieldClass + ' mt-1'} value={newLab} onChange={event=>setNewLab(event.target.value)}>
                                        <option value="">اختر المعمل</option>
                                        {suppliers
                                            .filter(
                                                (item) =>
                                                    item.isActive !== false &&
                                                    (item.supplierType ?? 'external_lab') === 'external_lab',
                                            )
                                            .map((item) => (
                                                <option key={item.id} value={item.id}>
                                                    {item.name}
                                                </option>
                                            ))}
                                    </select>
                                </label>
                                <label className="text-xs font-semibold text-surface-700">
                                    شهر الشغل
                                    <input className={claimsFieldClass + ' mt-1'} type="month" value={newMonth} onChange={event=>setNewMonth(event.target.value)} />
                                </label>
                                <label className="text-xs font-semibold text-surface-700">
                                    إجمالي المستند (ج.م)
                                    <input
                                        className={claimsFieldClass + ' mt-1'}
                                        type="number"
                                        min="0"
                                        step="0.01"
                                        value={newTotal} onChange={event=>setNewTotal(event.target.value)}
                                    />
                                </label>
                            </div>
                            {newLab && newMonth && piasters(newTotal) !== null && (
                                <ClaimStatementImport key={newLab+'-'+newMonth} lab={labName(newLab)} period={newMonth} busy={busy}
                                    typedTotal={claimLabPolicy(labName(newLab)).kind==='harmony-photo' ? undefined : (piasters(newTotal) ?? undefined)}
                                    onSave={onCreate} />
                            )}
                        </section>}
                    </div>
                )
            )}
        </div>
    );
}

function ClaimReview({
    claim,
    lab,
    labName,
    onStatus,
}: {
    claim: Claim;
    lab: string;
    labName: (id: string) => string;
    onStatus: (status: Claim['status']) => void;
}) {
    const [data, setData] = useState<Awaited<ReturnType<typeof loadClaim>>>();
    const [activeId, setActiveId] = useState('');
    const [search, setSearch] = useState('');
    const [filter, setFilter] = useState('all');
    const [suggestions,setSuggestions]=useState<ClaimSuggestionSnapshot|null>(null);
    const [error, setError] = useState('');
    const [feedback, setFeedback] = useState('');
    const [busy, setBusy] = useState(false);
    const [groupMode, setGroupMode] = useState(false);
    const [showCostPreview, setShowCostPreview] = useState(false);
    const [monthLocked, setMonthLocked] = useState(false);
    const [tab,setTab] = useState<ClaimReviewTab>('lines');
    const [claimBalance, setClaimBalance] = useState<{ paid: number; remainder: number; allocated?: number }>();
    const [suggestedChoice, setSuggestedChoice] = useState<{ lineId: string; orderId: string }>();
    const [showStickySummary, setShowStickySummary] = useState(false);
    const summaryCardRef = useRef<HTMLElement>(null);
    const reviewArea = useRef<HTMLDivElement>(null);
    const lineDetailRef = useRef<HTMLDivElement>(null);
    const [checked, setChecked] = useState<string[]>([]);
    const [activeGroup, setActiveGroup] = useState<string[]>([]);

    useEffect(() => {
        let live = true;
        void loadClaim(claim)
            .then((value) => {
                if (live) setData(value);
            })
            .catch(() => {
                if (live) setError('تعذر تحميل بنود المطالبة.');
            });
        return () => {
            live = false;
        };
    }, [claim]);

    useEffect(() => {
        const target = summaryCardRef.current;
        if (!target || typeof IntersectionObserver === 'undefined') return;
        const root = document.getElementById('dashboard-main');
        const observer = new IntersectionObserver(
            ([entry]) => {
                setShowStickySummary(!entry.isIntersecting && entry.boundingClientRect.top < 140);
            },
            { root: root ?? null, threshold: 0 },
        );
        observer.observe(target);
        return () => observer.disconnect();
    }, [data]);

    async function run(action: () => Promise<void | string>, success: string) {
        setBusy(true);
        setError('');
        setFeedback('');
        try {
            const message=await action();
            setData(await loadClaim(claim));
            setFeedback(message ?? success);
        } catch {
            setError('تعذر تنفيذ الإجراء. أعد فتح المطالبة للتحقق من آخر حالة قبل المحاولة.');
        } finally {
            setBusy(false);
        }
    }

    if (!data) {
        if (error) return <ClaimsAlertBanner tone="error" message={error} />;
        return <ClaimsLoadingState message="جارٍ تحميل بنود المطالبة…" />;
    }

    const saved = new Map(data.decisions.map((row) => [row.line_id, row]));
    const linkExceptions = new Map<string, ClaimLinkException['reason'][]>();
    for (const {line_id,reason} of data.linkExceptions) {
        linkExceptions.set(line_id, [...(linkExceptions.get(line_id) ?? []), reason]);
    }
    const isIncluded = (line: ClaimLine) =>
        Boolean(line.raw_text.includedTryIn && (line.claimed_amount === null || line.claimed_amount === 0) && !saved.has(line.id) && !linkExceptions.has(line.id));
    const lines = data.lines.filter((line) => !isIncluded(line));
    const groups = groupCompetingInvoiceLines(
        lines.map((line) => ({
            id: line.id,
            supplierId: claim.lab_id,
            orderId: line.matched_order_id ?? line.suggested_order_id ?? saved.get(line.id)?.details.legacyOrderId,
            amount: line.claimed_amount,
            acceptedAmount: saved.get(line.id)?.decided_amount ?? undefined,
            separateWork: Boolean(saved.get(line.id)?.details.separateWork || saved.get(line.id)?.details.tryInAmount),
        })),
    );
    const conflicts = new Set(groups.flatMap((group) => group.map((row) => row.id)));
    const manualGroups = new Map<string, string[]>();
    for (const line of lines) {
        const id = line.review_group_id ?? saved.get(line.id)?.details.reviewGroupId;
        if (id) manualGroups.set(id, [...(manualGroups.get(id) ?? []), line.id]);
    }

    const accepted = (line: ClaimLine): number | null => {
        if (line.raw_text.voidAtSource) return null;
        const decision = saved.get(line.id);
        if (decision?.decided_amount === 0) return 0;
        if (conflicts.has(line.id)) return null;
        if (decision) return decision.decided_amount;
        if (linkExceptions.has(line.id)) return null;
        if (line.match_status === 'zero_charge') return 0;
        if (line.match_status === 'matched' && line.suggested_order_id) return line.claimed_amount;
        return null;
    };

    const differences = lines.filter(
        (line) => accepted(line) !== null && line.claimed_amount !== null && line.claimed_amount !== accepted(line),
    );
    const pending = lines.filter((line) => !line.raw_text.voidAtSource && accepted(line) === null);
    const extractedTotal = lines.reduce((total,line)=>total+Math.round((line.claimed_amount??0)*100),0)/100;
    const acceptedTotal = lines.reduce((total,line)=>total+Math.round((accepted(line)??0)*100),0)/100;
    const netDifference = differences.reduce((total,line)=>total+Math.round((line.claimed_amount??0)*100)-Math.round((accepted(line)??0)*100),0)/100;
    const visible = lines.filter(
        (line) =>
            (!activeGroup.length || activeGroup.includes(line.id)) &&
            (!search ||
                [line.raw_text.patientName, line.raw_text.externalReference, line.raw_text.service].some((value) =>
                    value?.includes(search.trim()),
                )) &&
            (filter === 'all' ||
                (filter === 'pending' && !line.raw_text.voidAtSource && accepted(line) === null) ||
                (filter === 'differences' && differences.includes(line)) ||
                (filter === 'reviewed' && accepted(line) !== null)),
    );
    const active = visible.find((line) => line.id === activeId) ?? visible[0];
    const original = active ? data.files.find((file) => file.id === active.source_file_id) : undefined;
    const draftAction = (decision?: ClaimDecision) =>
        decision?.details.tryInAmount
            ? 'تراي إن'
            : decision?.details.separateWork
              ? 'شغل مستقل'
              : decision?.details.costDecision === 'correct_order'
                ? 'تصحيح تكلفة'
                : '—';

    function exportReport(vendor: boolean) {
        const reportLines = vendor ? differences.filter((line) => (line.claimed_amount ?? 0) > (accepted(line) ?? 0)) : lines;
        const columns = ['رقم البند', 'مرجع المصدر', 'المريض', 'الخدمة', 'المطالبة', 'المقبول', 'الفرق', 'السبب'];
        const rows = reportLines.map((line) => {
            const value = accepted(line);
            const values = [
                line.line_no,
                [line.raw_text.sourceSheet, line.raw_text.sourceLineNo ?? line.line_no].filter(Boolean).join(' / '),
                line.raw_text.patientName ?? '—',
                line.raw_text.service ?? '—',
                formatEgp(line.claimed_amount),
                formatEgp(value),
                formatEgp(value === null || line.claimed_amount === null ? null : line.claimed_amount - value),
                saved.get(line.id)?.reason || line.raw_text.sourceWarning || '',
            ];
            return vendor ? values : [...values, draftAction(saved.get(line.id))];
        });
        const summary = vendor
            ? ['يرجى مراجعة البنود التالية.']
            : [
                  `إجمالي المستند ${formatEgp(claim.claimed_total)}`,
                  `مجموع البنود ${formatEgp(extractedTotal)}`,
                  `تم الربط: ${lines.filter(line=>line.matched_order_id).length}`,
                  `المدفوع ${formatEgp(claimBalance?.paid)} · المخصص ${formatEgp(claimBalance?.allocated)} · المتبقي ${formatEgp(claimBalance?.remainder)}`,
                  `المقبول ${formatEgp(acceptedTotal)}`,
                  `الفرق ${formatEgp(netDifference)}`,
                  `${pending.length} بند يحتاج مراجعة.`,
              ];
        const report = renderInvoiceCloseoutReport(
            `${vendor ? 'كشف فروق المطالبة' : 'ملخص مراجعة المطالبة'} · ${lab} · ${claim.period.slice(0, 7)}`,
            summary,
            vendor ? columns : [...columns, 'قرار داخلي'],
            rows,
        );
        const url = URL.createObjectURL(new Blob([report], { type: 'text/html;charset=utf-8' }));
        const anchor = document.createElement('a');
        anchor.href = url;
        anchor.download = `lab-claim-${claim.period.slice(0, 7)}-${vendor ? 'differences' : 'summary'}.html`;
        anchor.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
    }

    function openGroup(ids: string[]) {
        setActiveGroup(ids);
        setSearch('');
        setFilter('all');
        setActiveId(ids[0] ?? '');
    }

    const claimStatus = statusMeta[claim.status];
    const imported = data.lines.some(line=>line.raw_text.importAmounts);
    const completeImport = !imported || (claim.claimed_total !== null &&
        Math.round(claim.claimed_total*100) === data.lines.reduce((sum,line)=>sum+Math.round((line.claimed_amount??0)*100),0));

    return (
        <div className="space-y-5">
            <ClaimReviewTabs current={tab} onChange={setTab} />
            <div hidden={tab!=='lines'} id="claim-panel-lines" role="tabpanel" aria-labelledby="claim-tab-lines" className="space-y-5">
            {/* Compact Sticky Month Summary — appears ONLY after the main summary card scrolls out of view */}
            {showStickySummary && (
                <div
                    aria-label="شريط ملخص الشهر الثابت"
                    className="sticky top-0 z-20 rounded-xl border border-surface-200 bg-white/95 px-3 py-2 shadow-md backdrop-blur-md"
                >
                    <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-xs">
                        <div className="flex items-center gap-1.5">
                            <strong className="font-bold text-surface-900">{lab}</strong>
                            <span className="hidden text-surface-500 sm:inline">· {formatMonthAr(claim.period)}</span>
                            <ClaimsBadge tone={claimStatus.tone} className="px-2 py-0.5 text-[11px]">
                                {claimStatus.label}
                            </ClaimsBadge>
                            {monthLocked && (
                                <ClaimsBadge tone="red" icon={<Lock className="h-3 w-3" />} className="px-2 py-0.5 text-[11px]">
                                    مقفول
                                </ClaimsBadge>
                            )}
                        </div>
                        <div className="flex items-center gap-2.5 tabular-nums">
                            <span className="text-surface-600">
                                مقبول: <strong className="text-emerald-700">{formatEgp(acceptedTotal)}</strong>
                            </span>
                            <span className="text-surface-600">
                                بانتظار: <strong className={pending.length > 0 ? 'text-amber-700' : 'text-emerald-700'}>{pending.length}</strong>
                            </span>
                            {claimBalance && (
                                <span className="hidden text-surface-600 sm:inline">
                                    {claimBalance.remainder < 0 ? 'رصيد:' : 'متبقي:'}{' '}
                                    <strong className={claimBalance.remainder > 0 ? 'text-red-700' : 'text-emerald-700'}>
                                        {formatEgp(Math.abs(claimBalance.remainder))}
                                    </strong>
                                </span>
                            )}
                        </div>
                    </div>
                </div>
            )}

            {/* Main Claim Header & Summary Card */}
            <section ref={summaryCardRef} className={claimsCardClass + ' space-y-4'} aria-label="ملخص المطالبة">
                <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                            <h2 className="text-lg font-bold text-surface-900 sm:text-xl">{lab}</h2>
                            <ClaimsBadge tone={claimStatus.tone}>{claimStatus.label}</ClaimsBadge>
                            {monthLocked && (
                                <ClaimsBadge tone="red" icon={<Lock className="h-3 w-3" />}>
                                    الشهر مقفول
                                </ClaimsBadge>
                            )}
                        </div>
                        <p className="text-xs font-medium text-surface-500">
                            مطالبة شهر {formatMonthAr(claim.period)} · {lines.length} بند للمراجعة
                        </p>
                    </div>
                    <label className="flex items-center gap-2 text-xs font-semibold text-surface-700">
                        <span>حالة المراجعة</span>
                        <select
                            aria-label="حالة المراجعة"
                            className={claimsFieldClass + ' min-h-10 w-auto py-1.5'}
                            disabled={busy || monthLocked}
                            value={claim.status}
                            onChange={(event) => {
                                const value = event.currentTarget.value;
                                if (value !== 'draft' && value !== 'in_review' && value !== 'reviewed') return;
                                void run(async () => {
                                    await updateClaimStatus(claim.id, value);
                                    onStatus(value);
                                }, 'تم حفظ حالة المراجعة');
                            }}
                        >
                            {Object.entries(statusMeta).map(([value, meta]) => (
                                <option key={value} value={value} disabled={value==='reviewed' && !completeImport}>
                                    {meta.label}
                                </option>
                            ))}
                        </select>
                    </label>
                </div>

                {!completeImport && <ClaimsAlertBanner tone="warning" message="مجموع البنود المستوردة يحتاج أن يساوي إجمالي المطالبة قبل إنهاء المراجعة." />}
                <dl className="grid grid-cols-2 gap-2.5 md:grid-cols-4">
                    <ClaimsMetricTile
                        label="إجمالي المستند"
                        value={formatEgp(claim.claimed_total)}
                        tone="primary"
                        icon={<Receipt className="h-4 w-4" />}
                    />
                    <ClaimsMetricTile
                        label="المقبول"
                        value={formatEgp(acceptedTotal)}
                        tone="emerald"
                        icon={<CheckCircle2 className="h-4 w-4" />}
                    />
                    <ClaimsMetricTile
                        label="صافي الفروق"
                        value={formatEgp(netDifference)}
                        tone={netDifference === 0 ? 'slate' : 'amber'}
                        icon={<AlertTriangle className="h-4 w-4" />}
                    />
                    <ClaimsMetricTile
                        label="بانتظار مراجعة"
                        value={pending.length}
                        tone={pending.length > 0 ? 'red' : 'emerald'}
                        icon={<Clock className="h-4 w-4" />}
                    />
                </dl>

                <p className="text-sm">
                    مجموع البنود {formatEgp(extractedTotal)} · مربوط {lines.filter(line=>line.matched_order_id).length}
                    {claimBalance&&<> · مدفوع {formatEgp(claimBalance.paid)} · مخصص {formatEgp(claimBalance.allocated)}
                        {' · '}متبقي {formatEgp(claimBalance.remainder)}</>}
                </p>
                <div className="flex flex-wrap gap-2 pt-1">
                    <button
                        type="button"
                        className={claimsButtonPrimary + ' w-full sm:w-auto'}
                        aria-expanded={showCostPreview}
                        onClick={() => setShowCostPreview(!showCostPreview)}
                    >
                        <Eye className="h-4 w-4" />
                        <span>{showCostPreview ? 'إخفاء معاينة القرارات' : 'معاينة تنفيذ القرارات'}</span>
                    </button>
                    <button type="button" className={claimsButtonSecondary} onClick={() => exportReport(false)}>
                        <FileSpreadsheet className="h-4 w-4" />
                        <span>تنزيل ملخص المعمل</span>
                    </button>
                    <button
                        type="button"
                        className={claimsButtonSecondary}
                        disabled={!differences.some((line) => (line.claimed_amount ?? 0) > (accepted(line) ?? 0))}
                        onClick={() => exportReport(true)}
                    >
                        <Download className="h-4 w-4" />
                        <span>تنزيل كشف الفروق للمعمل</span>
                    </button>
                </div>

                {showCostPreview && (
                    <ClaimCostApplyPreview claim={claim} lab={lab} lines={data.lines} decisions={data.decisions} />
                )}
            </section>

            <ClaimRepeatList lines={data.lines} decisions={data.decisions} snapshot={suggestions}
                locked={busy||monthLocked} onShow={openGroup}
                onGroup={ids=>void run(()=>groupClaimLines(claim.id,ids),'تم حفظ مجموعة المراجعة')} />
            {!monthLocked && claim.status!=='reviewed' && lines.some(line=>!line.matched_order_id) && (
                <button type="button" className={claimsButtonSecondary} disabled={busy} onClick={()=>{
                    if (!window.confirm('تأكيد روابط البنود عالية الثقة. سيظل قرار المبلغ مستقلًا.')) return;
                    void run(async ()=>{
                        const count=await acceptHighConfidenceMatches(claim.id);
                        return count ? `تم ربط ${count} بند.` : 'لا توجد روابط عالية الثقة جاهزة.';
                    },'');
                }}>قبول كل المطابقات عالية الثقة</button>
            )}
            <ClaimIntelligence
                key={data.lines.length}
                onSnapshot={setSuggestions}
                onDraft={async lineId=>{
                    setData(await loadClaim(claim));
                    if (lineId) openGroup([lineId]);
                }}
                claim={claim}
                activeId={active?.id ?? ''}
                matched={lines.filter((line) => accepted(line) !== null && accepted(line) === line.claimed_amount).length}
                differences={differences.length}
                pending={pending.length}
                balance={claimBalance}
                locked={monthLocked}
                onShow={(lineId) => openGroup([lineId])}
                onUse={(lineId, orderId) => {
                    setSuggestedChoice({ lineId, orderId });
                    openGroup([lineId]);
                    requestAnimationFrame(() => reviewArea.current?.scrollIntoView({ block: 'start', behavior: 'smooth' }));
                }}
            />

            {data.datedOrders.length > 0 && (
                <section className={claimsCardClass + ' space-y-3'} aria-label="حالات بتاريخ محاسبي يدوي">
                    <div className="flex items-center justify-between gap-2">
                        <h3 className="text-sm font-bold text-surface-900">حالات بتاريخ محاسبي يدوي</h3>
                        <ClaimsBadge tone="blue">{data.datedOrders.length}</ClaimsBadge>
                    </div>
                    <ul className="divide-y divide-surface-100">
                        {data.datedOrders.map((order) => (
                            <li key={order.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5 text-sm">
                                <div>
                                    <span className="font-semibold text-surface-900">{order.patient_name}</span>
                                    <bdi className="mr-2 font-mono text-xs text-surface-500">{order.case_id}</bdi>
                                </div>
                                <div className="flex items-center gap-3 text-xs tabular-nums">
                                    <bdi className="text-surface-500">{order.accounting_delivery_date}</bdi>
                                    <strong className="text-sm font-bold text-surface-900">{formatEgp(order.lab_cost)}</strong>
                                </div>
                            </li>
                        ))}
                    </ul>
                </section>
            )}

            {!monthLocked && claim.status !== 'reviewed' && (
                <ClaimStatementImport lab={lab} period={claim.period} busy={busy}
                    knownHashes={data.files.filter(file=>data.lines.some(line=>line.source_file_id===file.id)).flatMap(file=>file.sha256?[file.sha256]:[])}
                    onSave={async (file,total,rows,serial,sheetTotals)=>{
                        await importClaimLines(claim,file,total,rows,serial,sheetTotals);
                        try {
                            await refreshClaimMatches(claim.id);
                            setFeedback('تم حفظ البنود وتحديث اقتراحات المطابقة.');
                        } catch {
                            setFeedback('تم حفظ البنود. أعد تشغيل اقتراحات المطابقة.');
                        }
                        setData(await loadClaim(claim));
                    }} />
            )}
            <ClaimAttachments files={data.files} />

            {!monthLocked && (
                <details className={claimsCardClass}>
                    <summary className="flex cursor-pointer items-center justify-between text-sm font-bold text-surface-900">
                        <span className="flex items-center gap-2">
                            <Upload className="h-4 w-4 text-primary-600" />
                            المرفقات وإضافة بند يدويًا
                        </span>
                        <ClaimsBadge tone="slate">{data.files.length} مرفق</ClaimsBadge>
                    </summary>
                    <div className="mt-4 space-y-4">
                        <form
                            className={claimsSubCardClass + ' flex flex-col gap-3 sm:flex-row sm:items-end'}
                            onSubmit={(event) => {
                                event.preventDefault();
                                const form = event.currentTarget;
                                const file = new FormData(form).get('file');
                                if (file instanceof File)
                                    void run(async () => {
                                        await uploadClaimFile(claim.id, file);
                                        form.reset();
                                    }, 'تم حفظ المرفق');
                            }}
                        >
                            <label className="flex-1 text-xs font-semibold text-surface-700">
                                رفع مستند المطالبة (PDF أو صورة)
                                <input
                                    type="file"
                                    name="file"
                                    className={claimsFieldClass + ' mt-1'}
                                    accept="application/pdf,image/jpeg,image/png"
                                    required
                                />
                            </label>
                            <button type="submit" className={claimsButtonSecondary + ' w-full sm:w-auto'} disabled={busy}>
                                <Upload className="h-4 w-4" />
                                <span>رفع مرفق</span>
                            </button>
                        </form>
                        <ClaimLineForm
                            files={data.files}
                            busy={busy}
                            onSave={(raw, amount, fileId) =>
                                run(
                                    () =>
                                        addClaimLine(
                                            claim,
                                            Math.max(0, ...data.lines.map((item) => item.line_no)) + 1,
                                            raw,
                                            amount,
                                            fileId,
                                        ),
                                    'تم حفظ البند',
                                )
                            }
                        />
                    </div>
                </details>
            )}

            {feedback && <ClaimsAlertBanner tone="success" message={feedback} />}
            {error && <ClaimsAlertBanner tone="error" message={error} />}

            {/* Filter & Grouping Toolbar */}
            <div className={claimsCardClass + ' flex flex-wrap items-center gap-2.5 p-3 sm:p-4'}>
                <div className="relative min-w-44 flex-1">
                    <Search className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-surface-400" />
                    <input
                        className={claimsFieldClass + ' pr-9'}
                        value={search}
                        onChange={(event) => setSearch(event.target.value)}
                        placeholder="بحث باسم المريض أو الخدمة أو مرجع الشيت..."
                        aria-label="بحث البنود"
                    />
                </div>
                <select
                    className={claimsFieldClass + ' w-full sm:w-44'}
                    value={filter}
                    onChange={(event) => setFilter(event.target.value)}
                    aria-label="تصفية البنود"
                >
                    <option value="all">كل البنود ({lines.length})</option>
                    <option value="pending">تحتاج مراجعة ({pending.length})</option>
                    <option value="reviewed">تم حسمها ({lines.length - pending.length})</option>
                    <option value="differences">فروق مسجلة ({differences.length})</option>
                </select>
                <button
                    type="button"
                    className={claimsButtonSecondary}
                    disabled={monthLocked}
                    onClick={() => {
                        setGroupMode(!groupMode);
                        setChecked([]);
                    }}
                >
                    <Layers className="h-4 w-4" />
                    <span>{groupMode ? 'إلغاء التحديد' : 'تجميع بنود يدويًا'}</span>
                </button>
                {activeGroup.length > 0 && (
                    <button type="button" className={claimsButtonSecondary} onClick={() => setActiveGroup([])}>
                        كل بنود المطالبة
                    </button>
                )}
                {groupMode && (
                    <button
                        type="button"
                        className={claimsButtonPrimary}
                        disabled={busy || monthLocked || checked.length < 2}
                        onClick={() => {
                            void run(async () => {
                                await groupClaimLines(claim.id, checked);
                                openGroup(checked);
                                setGroupMode(false);
                                setChecked([]);
                            }, 'تم حفظ المجموعة');
                        }}
                    >
                        <FolderPlus className="h-4 w-4" />
                        <span>حفظ المجموعة ({checked.length})</span>
                    </button>
                )}
            </div>

            {(groups.length > 0 || manualGroups.size > 0) && (
                <details className={claimsCardClass}>
                    <summary className="flex cursor-pointer items-center justify-between text-sm font-bold text-surface-900">
                        <span className="flex items-center gap-2">
                            <Layers className="h-4 w-4 text-amber-600" />
                            مجموعات البنود المتنافسة واليدوية
                        </span>
                        <ClaimsBadge tone="amber">{groups.length + manualGroups.size}</ClaimsBadge>
                    </summary>
                    <ul className="mt-3 divide-y divide-surface-100">
                        {[...groups.map((group) => group.map((row) => row.id)), ...manualGroups.values()].map(
                            (ids, index) => (
                                <li key={index} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
                                    <span className="text-sm font-semibold text-surface-800">
                                        {lines.find((line) => line.id === ids[0])?.raw_text.patientName || 'بنود مرتبطة'} ·{' '}
                                        <span className="text-xs text-surface-500">{ids.length} بنود</span>
                                    </span>
                                    <button
                                        type="button"
                                        className={claimsButtonSecondary}
                                        onClick={() => openGroup(ids)}
                                    >
                                        مراجعة المجموعة
                                    </button>
                                </li>
                            ),
                        )}
                    </ul>
                </details>
            )}

            {/* Main Split Review Area */}
            <div ref={reviewArea} className="grid scroll-mt-24 items-start gap-5 lg:grid-cols-[310px_minmax(0,1fr)]">
                <nav
                    className={claimsCardClass + ' max-h-[520px] space-y-2 overflow-auto p-3 lg:max-h-[760px]'}
                    aria-label="بنود المطالبة"
                >
                    {!visible.length ? (
                        <ClaimsEmptyState title="لا توجد بنود في هذا العرض" description="جرّب تغيير البحث أو التصفية." />
                    ) : (
                        visible.map((line) => {
                            const lineAccepted = accepted(line);
                            const isSelected = line.id === active?.id;
                            const isConflict = conflicts.has(line.id);
                            const isDiff = differences.includes(line);
                            const decision = saved.get(line.id);
                            const tone: ClaimsTone =
                                lineAccepted === null ? (isConflict ? 'red' : 'amber') : isDiff ? 'amber' : 'emerald';
                            const statusText = line.raw_text.voidAtSource ? 'مشطوب · خارج الإجمالي' :
                                lineAccepted === null
                                    ? isConflict
                                        ? 'راجع التكرار'
                                        : linkExceptions.has(line.id) ? 'مراجعة يدوية' : 'يحتاج مراجعة'
                                    : isDiff
                                      ? 'فرق مسجل'
                                      : 'تمت المراجعة';

                            return (
                                <div
                                    key={line.id}
                                    className={`flex items-start gap-2 rounded-xl border p-2.5 transition-all ${
                                        isSelected
                                            ? 'border-primary-500 bg-primary-50/70 ring-1 ring-primary-500/30'
                                            : 'border-surface-200/80 bg-white hover:border-surface-300 hover:bg-surface-50'
                                    }`}
                                >
                                    {groupMode && (
                                        <input
                                            type="checkbox"
                                            className="mt-1.5 h-4 w-4 rounded border-surface-300 text-primary-600 focus:ring-primary-500"
                                            aria-label={`تحديد البند ${line.line_no}`}
                                            checked={checked.includes(line.id)}
                                            onChange={(event) =>
                                                setChecked(
                                                    event.target.checked
                                                        ? [...checked, line.id]
                                                        : checked.filter((id) => id !== line.id),
                                                )
                                            }
                                        />
                                    )}
                                    <button
                                        type="button"
                                        className="min-h-11 w-full text-start"
                                        aria-pressed={isSelected}
                                        onClick={() => {
                                            setActiveId(line.id);
                                            if (window.innerWidth < 1024) {
                                                requestAnimationFrame(() =>
                                                    lineDetailRef.current?.scrollIntoView({
                                                        block: 'start',
                                                        behavior: 'smooth',
                                                    }),
                                                );
                                            }
                                        }}
                                    >
                                        <div className="flex items-start justify-between gap-2">
                                            <strong className="text-sm font-bold text-surface-900">
                                                {line.raw_text.patientName || 'اسم غير مقروء'}
                                            </strong>
                                            <span className="shrink-0 text-xs font-extrabold tabular-nums text-surface-900">
                                                {formatEgp(line.claimed_amount)}
                                            </span>
                                        </div>
                                        <p className="mt-1 text-xs text-surface-500">
                                            بند {line.line_no} · {line.raw_text.service || '—'}
                                        </p>
                                        <div className="mt-2 flex flex-wrap items-center justify-between gap-1.5">
                                            <ClaimsBadge tone={tone}>{statusText}</ClaimsBadge>
                                            {decision && (
                                                <span className="text-[11px] font-semibold text-surface-600">
                                                    {decisionsAr[decision.decision]}
                                                    {decision.details.applyId ? ' · منفّذ' : ''}
                                                </span>
                                            )}
                                        </div>
                                    </button>
                                </div>
                            );
                        })
                    )}
                </nav>

                <div ref={lineDetailRef} className="min-w-0 scroll-mt-16">
                    {active && !saved.has(active.id) && linkExceptions.get(active.id)?.map(reason=>(
                        <ClaimsAlertBanner key={reason} tone="warning" message={linkExceptionLabels[reason]} />
                    ))}
                    {active?.raw_text.voidAtSource && <>
                        <ClaimsAlertBanner tone="warning" message={`مشطوب في المستند · المبلغ المكتوب ${formatEgp(active.raw_text.sourceAmountPiasters==null?null:active.raw_text.sourceAmountPiasters/100)}`} />
                        {original&&<SourceDocument key={original.id} file={original}/>}
                    </>}
                    {active && !active.raw_text.voidAtSource && (
                        <LineReview
                            key={active.id}
                            line={active}
                            claim={claim}
                            preferredOrder={suggestedChoice?.lineId === active.id ? suggestedChoice.orderId : undefined}
                            file={original}
                            latest={saved.get(active.id)}
                            busy={busy || monthLocked}
                            conflict={conflicts.has(active.id)}
                            labName={labName}
                            onFinancialChanged={async () => setData(await loadClaim(claim))}
                            onLink={id=>run(()=>linkClaimOrder(active,id),'تم حفظ ربط الحالة')}
                            onSave={(id, type, amount, reason, details) =>
                                run(
                                    () =>
                                        saveClaimDecision(
                                            active,
                                            id,
                                            type,
                                            amount,
                                            reason,
                                            details,
                                            saved.get(active.id)?.id ?? null,
                                        ),
                                    'تم حفظ قرار البند',
                                )
                            }
                        />
                    )}
                </div>
            </div>
            </div>
            <div hidden={tab==='lines'} id={'claim-panel-'+(tab==='month'?'month':'accounts')} role="tabpanel" aria-labelledby={'claim-tab-'+(tab==='month'?'month':'accounts')}>
            <LabClaimAccounting
                claim={claim}
                lab={lab}
                lines={data.lines}
                revision={data}
                view={tab==='month'?'month':'accounts'}
                onLock={setMonthLocked}
                onBalance={setClaimBalance}
            />

            </div>
        </div>
    );
}

function ClaimLineForm({
    files,
    busy,
    onSave,
}: {
    files: ClaimFile[];
    busy: boolean;
    onSave: (text: ClaimLineText, amount: number | null, file: string | null) => Promise<void>;
}) {
    return (
        <form
            className="grid gap-3 border-t border-surface-200/80 pt-4 md:grid-cols-3"
            onSubmit={(event) => {
                event.preventDefault();
                const form = event.currentTarget;
                const fields = new FormData(form);
                const text = (name: string) => String(fields.get(name) ?? '').trim() || undefined;
                void onSave(
                    {
                        patientName: text('patient'),
                        doctorName: text('doctor'),
                        orderCode: text('orderCode'),
                        service: text('service'),
                        externalReference: text('reference'),
                        units: moneyInput(fields.get('units')) ?? undefined,
                        date: text('date'),
                    },
                    moneyInput(fields.get('amount')),
                    text('source') ?? null,
                );
            }}
        >
            <label className="text-xs font-semibold text-surface-700">
                المريض <input className={claimsFieldClass + ' mt-1'} name="patient" required />
            </label>
            <label className="text-xs font-semibold text-surface-700">
                الطبيب <input className={claimsFieldClass + ' mt-1'} name="doctor" />
            </label>
            <label className="text-xs font-semibold text-surface-700">
                كود الأوردر عندنا <input className={claimsFieldClass + ' mt-1'} name="orderCode" />
            </label>
            <label className="text-xs font-semibold text-surface-700">
                الخدمة <input className={claimsFieldClass + ' mt-1'} name="service" />
            </label>
            <label className="text-xs font-semibold text-surface-700">
                عدد الوحدات <input className={claimsFieldClass + ' mt-1'} name="units" type="number" min="1" />
            </label>
            <label className="text-xs font-semibold text-surface-700">
                المبلغ (ج.م) <input className={claimsFieldClass + ' mt-1'} name="amount" type="number" min="0" step=".01" />
            </label>
            <label className="text-xs font-semibold text-surface-700">
                تاريخ البند <input className={claimsFieldClass + ' mt-1'} name="date" type="date" />
            </label>
            <label className="text-xs font-semibold text-surface-700">
                مرجع الشيت <input className={claimsFieldClass + ' mt-1'} name="reference" />
            </label>
            <label className="text-xs font-semibold text-surface-700">
                المصدر
                <select className={claimsFieldClass + ' mt-1'} name="source">
                    <option value="">—</option>
                    {files.map((file) => (
                        <option key={file.id} value={file.id}>
                            {file.original_name}
                        </option>
                    ))}
                </select>
            </label>
            <div className="md:col-span-3">
                <button type="submit" className={claimsButtonPrimary + ' w-full sm:w-auto'} disabled={busy}>
                    <Sparkles className="h-4 w-4" />
                    <span>حفظ البند وترشيح الحالة</span>
                </button>
            </div>
        </form>
    );
}

function LineReview({
    line,
    claim,
    preferredOrder,
    file,
    latest,
    busy,
    conflict,
    labName,
    onSave,
    onLink,
    onFinancialChanged,
}: {
    line: ClaimLine;
    claim: Claim;
    preferredOrder?: string;
    file?: ClaimFile;
    latest?: ClaimDecision;
    busy: boolean;
    conflict: boolean;
    labName: (id: string) => string;
    onSave: (id: string | null, type: DecisionType, amount: number | null, reason: string, details: DecisionDetails) => Promise<void>;
    onLink: (orderId:string)=>Promise<void>;
    onFinancialChanged: () => Promise<void>;
}) {
    const candidates = line.raw_text.candidates ?? [];
    const [chosenOrder, setOrderId] = useState<{ forSuggestion: string | undefined; id: string }>();
    const orderId =
        (chosenOrder?.forSuggestion === preferredOrder && chosenOrder?.id) ||
        preferredOrder ||
        line.matched_order_id ||
        line.suggested_order_id ||
        '';
    const [resultOrders, setResultOrders] = useState<Order[]>([]);
    const [search, setSearch] = useState('');
    const [message, setMessage] = useState('');
    const zeroDraft=line.raw_text.unmatchedDraftAction==='zero_preview';
    const [type, setType] = useState<DecisionType>(latest?.decision ?? (zeroDraft?'adjust':'query'));
    const [amount, setAmount] = useState(latest?.decided_amount?.toString() ?? line.claimed_amount?.toString() ?? (zeroDraft?'0':''));
    const [reason, setReason] = useState(latest?.reason ?? (line.raw_text.unmatchedDraftAction?line.raw_text.sourceWarning??'':''));
    const [action, setAction] = useState(
        latest?.details.tryInAmount
            ? 'try_in'
            : latest?.details.separateWork
              ? 'separate_work'
              : ['correct_order', 'agreed_amount', 'try_in', 'rejection'].find(
                    (value) => value === latest?.details.costDecision,
                ) ?? (zeroDraft?'correct_order':''),
    );
    const [description, setDescription] = useState(latest?.details.separateWork?.description ?? '');
    const [orders, setOrders] = useState<Order[]>([]);
    const candidateKeys = [
        ...new Set([preferredOrder, line.matched_order_id, line.suggested_order_id, ...candidates.map((item) => item.orderId)].filter(Boolean)),
    ].join(',');

    useEffect(() => {
        if (!candidateKeys) return;
        let live = true;
        void Promise.all(candidateKeys.split(',').map((id) => db.getOrder(id).catch(() => null))).then((rows) => {
            if (live) setOrders(rows.filter((order) => order !== null));
        });
        return () => {
            live = false;
        };
    }, [candidateKeys]);

    const selected = [...orders, ...resultOrders].find((item) => item.id === orderId);
    const problem =
        selected?.issueState && selected.issueState !== 'none'
            ? issueLabels[selected.issueState] ?? 'تحتاج مراجعة مالية'
            : '';
    const isOtherLab = selected && selected.supplierId !== claim.lab_id;
    const systemCost=selected?.labCost;
    const comparable=systemCost!=null && line.claimed_amount!=null;
    const hasDifference=comparable && Math.round(((systemCost??0)-(line.claimed_amount??0))*100)!==0;
    const reviewCost=hasDifference || Boolean(problem || isOtherLab || conflict || zeroDraft || line.raw_text.writtenPriceDifference ||
        selected?.isRedo || (line.raw_text.service && /try\s*in|تراي|بروفة/i.test(line.raw_text.service)));
    const [related,setRelated]=useState<{forId:string;original?:Order;replacements:Order[]}>();
    const selectedId=selected?.id;
    const originalId=selected?.originalOrderId;
    useEffect(()=>{
        if (!selectedId) return;
        let live=true;
        void Promise.all([
            originalId?db.getOrder(originalId):Promise.resolve(null),
            db.getRedoOrdersByOriginalIds([originalId??selectedId]),
        ]).then(([original,replacements])=>{if(live)setRelated({forId:selectedId,original:original??undefined,replacements});})
          .catch(()=>{if(live)setRelated(undefined);});
        return ()=>{live=false;};
    },[selectedId,originalId]);

    async function findCases(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        if (search.trim().length < 2) return;
        setMessage('');
        try {
            setResultOrders((await db.getOrders(1, 30, { search: search.trim(), includeArchived: true })).data);
        } catch {
            setMessage('تعذر البحث عن الحالات.');
        }
    }

    function submit(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        setMessage('');
        const value =
            type === 'query' ? null : type === 'reject' ? 0 : type === 'accept' ? line.claimed_amount : Number(amount);
        if (
            (type === 'accept' || type === 'adjust') &&
            (!orderId || value === null || !Number.isFinite(value) || value < 0 || (type === 'adjust' && !amount.trim()))
        ) {
            setMessage('اختر الحالة وأدخل مبلغًا صالحًا.');
            return;
        }
        if (orderId && orderId!==line.matched_order_id) {
            setMessage('ثبّت ربط الحالة قبل حفظ قرار المبلغ.');
            return;
        }
        if (!reason.trim()) {
            setMessage('اكتب سبب القرار.');
            return;
        }
        if (action === 'separate_work' && (value === null || value <= 0 || !description.trim())) {
            setMessage('سجل قيمة موجبة ووصف الشغل المستقل.');
            return;
        }
        let tryInAmount: number | undefined;
        if (action === 'try_in') {
            try {
                tryInAmount = createTryInDraft(orderId, claim.lab_id, value ?? 0).amount;
            } catch (error) {
                setMessage(error instanceof Error ? error.message : 'تعذر تسجيل التراي إن.');
                return;
            }
        }
        void onSave(line.matched_order_id, type, value, reason.trim(), {
            linkedCaseId: selected?.caseId ?? latest?.details.linkedCaseId,
            reviewGroupId: latest?.details.reviewGroupId,
            costDecision: action || undefined,
            tryInAmount,
            separateWork: action === 'separate_work' ? { description: description.trim() } : undefined,
        });
    }

    function selectOrder(order: Order, more?: ReactNode) {
        const activeOrder = orderId === order.id;
        return (
            <button
                key={order.id}
                type="button"
                aria-pressed={activeOrder}
                className={`block min-h-11 w-full rounded-xl border p-3.5 text-start transition-all ${
                    activeOrder
                        ? 'border-primary-500 bg-primary-50/70 ring-1 ring-primary-500/30'
                        : 'border-surface-200 bg-white hover:border-surface-300 hover:bg-surface-50'
                }`}
                onClick={() => setOrderId({ forSuggestion: preferredOrder, id: order.id })}
            >
                <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                        <strong className="text-sm font-bold text-surface-900">{order.patientName}</strong>
                        <bdi className="rounded-md bg-surface-100 px-1.5 py-0.5 font-mono text-[11px] font-semibold text-surface-600">
                            {order.caseId}
                        </bdi>
                    </div>
                    <span className="text-sm font-extrabold tabular-nums text-primary-700">
                        {formatEgp(order.labCost)}
                    </span>
                </div>
                <span className="mt-1.5 block text-xs text-surface-600">
                    التسليم <bdi>{order.accountingDeliveryDate || order.actualDeliveryDate || 'غير مسجل'}</bdi> ·{' '}
                    {order.items.map((item) => item.serviceType + ' (' + item.teethNumbers.join('، ') + ')').join(' · ') ||
                        'تفاصيل الخدمة غير متاحة'}
                </span>
                <div className="mt-2 flex flex-wrap gap-1.5">
                    {order.supplierId !== claim.lab_id && (
                        <ClaimsBadge tone="red">معمل مختلف · {order.supplierId ? labName(order.supplierId) : 'داخلي'}</ClaimsBadge>
                    )}
                    {order.issueState && order.issueState !== 'none' && (
                        <ClaimsBadge tone="red">{issueLabels[order.issueState] ?? 'تحتاج مراجعة مالية'}</ClaimsBadge>
                    )}
                </div>
                {more}
            </button>
        );
    }

    return (
        <div className="min-w-0 space-y-4">
            {/* Active Line Info Card */}
            <section className={claimsCardClass + ' space-y-3'}>
                <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                        <div className="flex flex-wrap items-center gap-2">
                            <h2 className="text-lg font-bold text-surface-900">
                                {line.raw_text.patientName || 'اسم غير مقروء'}
                            </h2>
                            <ClaimsBadge tone="primary">بند {line.line_no}</ClaimsBadge>
                        </div>
                        <p className="mt-1 text-sm font-medium text-surface-700">
                            {line.raw_text.service || '—'} · {line.raw_text.units ?? '—'} وحدة
                        </p>
                        <p className="mt-1 text-xs text-surface-500">
                            {line.raw_text.date || line.raw_text.source || '—'}{' '}
                            {line.raw_text.externalReference && <>· مرجع {line.raw_text.externalReference}</>}
                        </p>
                    </div>
                    <div className="rounded-xl border border-primary-200/80 bg-primary-50/70 px-3.5 py-2 text-end">
                        <span className="block text-[11px] font-semibold text-surface-600">قيمة البند بالمطالبة</span>
                        <strong className="text-base font-extrabold tabular-nums text-primary-800">
                            {formatEgp(line.claimed_amount)}
                        </strong>
                    </div>
                </div>

                {line.raw_text.writtenPriceDifference && <ClaimsAlertBanner tone="warning" message="فرق السعر في المصدر. المبلغ الظاهر هو المبلغ المكتوب في المطالبة." />}
                {line.raw_text.originalTranscription && <details className="text-xs">
                    <summary className="cursor-pointer font-semibold">القيم الأصلية من المصدر</summary>
                    <dl className="grid grid-cols-2 gap-1 sm:grid-cols-3">
                        {Object.entries(line.raw_text.originalTranscription).map(([key,value])=><div key={key}>
                            <dt>{key}</dt><dd>{value==null||value===''?'—':String(value)}</dd>
                        </div>)}
                    </dl>
                </details>}
                {line.raw_text.documentDate&&<p className="text-xs">تاريخ المستند <bdi>{line.raw_text.documentDate}</bdi></p>}
                {line.raw_text.sourceOrderReference&&<p className="text-xs">مرجع المعمل <bdi>{line.raw_text.sourceOrderReference}</bdi></p>}
                {line.raw_text.sourceFlag && <ClaimsAlertBanner tone="warning" message={line.raw_text.sourceFlag} />}
                {line.raw_text.sourceWarning && <ClaimsAlertBanner tone="warning" message={line.raw_text.sourceWarning} />}
                {conflict && (
                    <ClaimsAlertBanner
                        tone="warning"
                        message="الأوردر مرشح لأكثر من بند مدفوع. راجع المجموعة قبل احتساب المقبول."
                    />
                )}
                {problem && (
                    <ClaimsAlertBanner tone="error" message={`${problem} · راجع استحقاق المعمل قبل القرار.`} />
                )}
                {isOtherLab && (
                    <ClaimsAlertBanner tone="error" message="معمل الأوردر مختلف عن المطالبة. راجع مرحلة الشغل." />
                )}
            </section>

            {file && <SourceDocument key={file.id} file={file} />}

            {/* Order Linking */}
            <section className={claimsCardClass + ' space-y-3'}>
                <div className="flex items-center gap-2">
                    <Link2 className="h-4 w-4 text-primary-600" />
                    <h3 className="text-sm font-bold text-surface-900">ربط الأوردر</h3>
                </div>
                {preferredOrder && orderId === preferredOrder && selected && (
                    <ClaimsAlertBanner
                        tone="success"
                        message={`مختار للمراجعة: ${selected.patientName} (${selected.caseId})`}
                    />
                )}
                {latest?.details.linkedCaseId && !orderId && (
                    <p className="rounded-xl bg-surface-50 px-3 py-2 text-xs text-surface-700">
                        مرجع الربط المستورد <bdi className="font-mono font-semibold">{latest.details.linkedCaseId}</bdi> ·
                        الحالة غير موجودة في قاعدة البيانات الحالية.
                    </p>
                )}
                <div className="space-y-2">
                    {candidates.map((candidate) => {
                        const order = orders.find((item) => item.id === candidate.orderId);
                        const reasonsNode = (
                            <span className="mt-1.5 block text-xs text-surface-500">
                                {candidate.reasons.map(label).join(' · ')}
                                {candidate.warnings.length > 0 && <> · {candidate.warnings.map(label).join(' · ')}</>}
                            </span>
                        );
                        return order ? (
                            selectOrder(order, reasonsNode)
                        ) : (
                            <p className="rounded-xl border border-surface-200 p-3 text-xs" key={candidate.caseId}>
                                <bdi className="font-mono font-semibold">{candidate.caseId}</bdi> · مرشح من المراجعة المستوردة
                                {reasonsNode}
                            </p>
                        );
                    })}
                </div>
                <form onSubmit={findCases} className="flex flex-col gap-2 sm:flex-row">
                    <input
                        className={claimsFieldClass + ' flex-1'}
                        placeholder="ابحث بكود الحالة أو اسم المريض..."
                        aria-label="ابحث عن حالة"
                        value={search}
                        onChange={(event) => setSearch(event.target.value)}
                    />
                    <button type="submit" className={claimsButtonSecondary + ' w-full sm:w-auto'}>
                        <Search className="h-4 w-4" />
                        <span>بحث</span>
                    </button>
                </form>
                {resultOrders.length > 0 && <div className="space-y-2">{resultOrders.map((order) => selectOrder(order))}</div>}
                {selected && orderId!==line.matched_order_id && <button type="button" className={claimsButtonSecondary}
                    disabled={busy||Boolean(latest?.details.applyId)} onClick={()=>void onLink(orderId)}>تأكيد ربط الحالة للمراجعة</button>}
            </section>

            {/* Decision Form */}
            <form className={claimsCardClass + ' space-y-4'} onSubmit={submit}>
                <h3 className="text-sm font-bold text-surface-900">قرار المراجعة</h3>
                <dl className="grid grid-cols-2 gap-2 text-sm sm:grid-cols-4">
                    <div><dt>المطالبة</dt><dd>{formatEgp(line.claimed_amount)}</dd></div>
                    <div><dt>تكلفة أوركا</dt><dd>{formatEgp(systemCost)}</dd></div>
                    <div><dt>المقبول المحفوظ</dt><dd>{formatEgp(latest?.decided_amount)}</dd></div>
                    <div><dt>الفرق المحفوظ</dt><dd>{line.claimed_amount!=null&&latest?.decided_amount!=null?formatEgp(line.claimed_amount-latest.decided_amount):'—'}</dd></div>
                </dl>
                {comparable&&!hasDifference&&<ClaimsBadge tone="emerald">المبلغ مطابق</ClaimsBadge>}
                {reviewCost&&systemCost!=null&&<button type="button" disabled={busy} className={claimsButtonSecondary}
                    onClick={()=>{setType('adjust');setAction('');setAmount(String(systemCost));setReason('اعتماد تكلفة أوركا المسجلة');}}>
                    اعتماد تكلفة أوركا للمراجعة
                </button>}
                {related&&related.forId===selectedId&&(related.original||related.replacements.length>0)&&
                    <p className="text-sm">الأصلي <bdi>{related.original?.caseId??selected?.caseId}</bdi> · البديل <bdi>{related.replacements.map(order=>order.caseId).join('، ')||'—'}</bdi></p>}

                <div className="grid gap-3 sm:grid-cols-2">
                    <label className="text-xs font-semibold text-surface-700">
                        القرار
                        <select
                            className={claimsFieldClass + ' mt-1'}
                            value={type}
                            onChange={(event) => {
                                const value = event.target.value;
                                if (value === 'accept' || value === 'adjust' || value === 'reject' || value === 'query') {
                                    setType(value);
                                    if (value === 'reject' || value === 'query') setAction('');
                                }
                            }}
                        >
                            {Object.entries(decisionsAr).map(([value, title]) => (
                                <option key={value} value={value}>
                                    {title}
                                </option>
                            ))}
                        </select>
                    </label>
                    {type === 'adjust' && (
                        <label className="text-xs font-semibold text-surface-700">
                            المبلغ المقبول (ج.م)
                            <input
                                className={claimsFieldClass + ' mt-1'}
                                type="number"
                                min="0"
                                step=".01"
                                value={amount}
                                onChange={(event) => setAmount(event.target.value)}
                                required
                            />
                        </label>
                    )}
                    {(type === 'accept' || type === 'adjust') && (reviewCost || Boolean(action) || !comparable) && (
                        <label className="text-xs font-semibold text-surface-700">
                            نوع المراجعة
                            <select
                                className={claimsFieldClass + ' mt-1'}
                                value={action}
                                onChange={(event) => setAction(event.target.value)}
                            >
                                <option value="">تكلفة المطالبة</option>
                                <option value="agreed_amount">مبلغ متفق عليه لتعديل التكلفة</option>
                                <option value="correct_order">تصحيح تكلفة</option>
                                <option value="rejection">تكلفة الرفض أو الإعادة</option>
                                <option value="try_in">تراي إن مستقل</option>
                                <option value="separate_work">شغل مستقل لنفس الأوردر</option>
                            </select>
                        </label>
                    )}
                    {action === 'separate_work' && (
                        <label className="text-xs font-semibold text-surface-700">
                            وصف الشغل
                            <input
                                required
                                className={claimsFieldClass + ' mt-1'}
                                value={description}
                                onChange={(event) => setDescription(event.target.value)}
                            />
                        </label>
                    )}
                </div>
                <label className="block text-xs font-semibold text-surface-700">
                    السبب أو الملاحظة
                    <textarea
                        rows={2}
                        className={claimsFieldClass + ' mt-1 min-h-20'}
                        value={reason}
                        placeholder="اكتب سبب القرار أو التعديل المالي..."
                        onChange={(event) => setReason(event.target.value)}
                    />
                </label>
                {message && <ClaimsAlertBanner tone="error" message={message} />}
                <button
                    type="submit"
                    className={claimsButtonSecondary + ' w-full sm:w-auto'}
                    disabled={busy || Boolean(latest?.details.applyId)}
                >
                    <CheckCircle2 className="h-4 w-4" />
                    <span>حفظ للمراجعة</span>
                </button>
            </form>

            {/* Financial Apply / Preview / Confirmation / Result / Reverse */}
            <ClaimFinancialApply
                claimId={claim.id}
                lineId={line.id}
                orderId={orderId}
                reason={reason}
                disabled={busy || !orderId || orderId!==line.matched_order_id}
                conflict={conflict}
                kind={
                    type === 'query' || action === 'separate_work' || (!action && type !== 'reject')
                        ? null
                        : type === 'reject'
                          ? 'zero'
                          : action === 'rejection'
                            ? 'rejection'
                            : action === 'try_in'
                              ? 'try_in'
                              : 'cost'
                }
                amount={
                    type === 'reject'
                        ? 0
                        : type === 'accept'
                          ? line.claimed_amount
                          : type === 'adjust' && amount.trim()
                            ? Number(amount)
                            : null
                }
                onChanged={onFinancialChanged}
            />
        </div>
    );
}
