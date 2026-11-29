import { useEffect, useState, type FormEvent } from 'react';
import { supabase } from '../../lib/supabase';
import { renderInvoiceCloseoutReport } from '../../lib/invoiceCloseoutReport';
import type { Claim, ClaimLine } from '../../services/supabase/labClaims';

type Payment = {id:string; date:string; amount:number; description?:string; allocated?:number};
type CarryItem = {obligation_id:string; case_id:string; patient_name:string; accounting_date:string; remaining:number; candidateLine?:number};
type MoneyEvent = {id:string;kind:string;reason:string;occurred_at:string;reversed:boolean;transfer?:{amount:number;from_obligation:string;to_obligation:string}};
type Statement = {
    opening:number; claimed:number|null; accepted:number; paid:number; closing:number; remainder:number; allocated:number;
    locked:boolean; closeId:string|null; cutoffDays:number; pending:CarryItem[]; settlementCandidates:CarryItem[];
    decisions:{line:number;patient:string;decision:string;amount:number|null;reason:string}[];
    settlementEntries:{id:string;eventId:string;amount:number;reason:string;reversed:boolean}[]; payments:Payment[];
};
type MoneyView = {
    available:Payment[]; linked:Payment[]; events:MoneyEvent[];
    allocations:{payment_id:string;line_id:string;amount:number}[];
};
type MoneyRequest = {p_action:string;p_payment:string|null;p_line:string|null;p_from:string|null;p_amount:number|null;p_reverse:string|null;p_reason:string};
const field = 'block w-full rounded-lg border border-slate-300 p-2';
const button = 'rounded-lg border border-slate-300 px-3 py-2 text-sm font-semibold disabled:opacity-50';
const money = (value:number|null|undefined) => value == null ? '—' : value.toLocaleString('ar-EG')+' ج.م';
const decisions:Record<string,string> = {accept:'قبول',adjust:'تعديل',reject:'استبعاد',query:'استيضاح'};
const eventLabels:Record<string,string> = {link:'ربط دفعة',unlink:'فك الربط',allocate:'تخصيص',transfer:'نقل تخصيص',reverse:'عكس التخصيص'};

export default function LabClaimAccounting({claim,lab,lines,revision,onLock,onBalance}:{
    claim:Claim;lab:string;lines:ClaimLine[];revision:object;onLock:(locked:boolean)=>void;
    onBalance:(balance:{paid:number;remainder:number})=>void;
}) {
    const [statement,setStatement] = useState<Statement>();
    const [moneyView,setMoneyView] = useState<MoneyView>();
    const [error,setError] = useState('');
    const [busy,setBusy] = useState(false);
    const [refresh,setRefresh] = useState(0);
    const [action,setAction] = useState('link');
    const [payment,setPayment] = useState('');
    const [source,setSource] = useState('');
    const [moneyRequest,setMoneyRequest] = useState<{key:string;request:MoneyRequest}>();
    const [monthRequest,setMonthRequest] = useState<{key:string;action:string;reason:string;data:Record<string,unknown>}>();
    const {id,lab_id,period} = claim;
    useEffect(() => {
        let active = true;
        void Promise.all([
            supabase.rpc('lab_month_statement',{p_lab:lab_id,p_period:period}),
            supabase.rpc('lab_claim_money_view',{p_claim:id}),
        ]).then(([month,finance]) => {
            if (!active) return;
            if (month.error || finance.error) {
                setError('تعذر تحميل الحسابات الشهرية.');
                return;
            }
            setStatement(month.data);
            setMoneyView(finance.data);
            onLock(Boolean(month.data.locked));
            onBalance({paid:month.data.paid,remainder:month.data.remainder});
        });
        return () => {active=false;};
    },[id,lab_id,period,onLock,onBalance,refresh,revision]);

    async function confirm(actionType:'money'|'month') {
        setBusy(true);
        setError('');
        try {
            const result = actionType==='money' && moneyRequest
                ? await supabase.rpc('lab_claim_money',{p_claim:id,p_key:moneyRequest.key,...moneyRequest.request})
                : monthRequest && await supabase.rpc('lab_month_action',{
                    p_lab:lab_id,p_period:period,p_key:monthRequest.key,
                    p_action:monthRequest.action,p_reason:monthRequest.reason,p_data:monthRequest.data,
                });
            if (result && result.error) throw new Error(result.error.message);
            setMoneyRequest(undefined);
            setMonthRequest(undefined);
            setRefresh(version=>version+1);
        } catch (failure) {
            setError(failure instanceof Error ? failure.message : 'تعذر تنفيذ الإجراء.');
        } finally {setBusy(false);}
    }

    function prepareMoney(event:FormEvent<HTMLFormElement>) {
        event.preventDefault();
        const values = new FormData(event.currentTarget);
        const value = (name:string) => String(values.get(name) ?? '') || null;
        setMoneyRequest({key:crypto.randomUUID(),request:{
            p_action:action,p_payment:payment || null,p_line:value('line'),p_from:source || null,
            p_amount:value('amount') == null ? null : Number(value('amount')),p_reverse:null,p_reason:value('reason') ?? '',
        }});
    }
    function prepareMonth(event:FormEvent<HTMLFormElement>,kind:string,data:Record<string,unknown>) {
        event.preventDefault();
        const values = new FormData(event.currentTarget);
        setMonthRequest({key:crypto.randomUUID(),action:kind,reason:String(values.get('reason') ?? ''),data});
    }
    function printStatement() {
        if (!statement) return;
        const totals:[string,number|null][] = [
            ['رصيد افتتاحي',statement.opening],['المطالبة',statement.claimed],['المقبول',statement.accepted],
            ['المدفوع',statement.paid],['رصيد الإقفال',statement.closing],
        ];
        const rows = [
            ...statement.decisions.map(item=>['قرار',item.line,item.patient || '—',money(item.amount),decisions[item.decision] ?? item.decision,item.reason]),
            ...statement.payments.map(item=>['دفعة',item.date,item.id,money(item.amount),'','']),
            ...statement.settlementEntries.map(item=>['تسوية','',item.id,money(item.amount),'',item.reason]),
            ...statement.pending.map(item=>['بانتظار المطالبة',item.accounting_date,item.case_id,money(item.remaining),'',item.patient_name]),
        ];
        const content = renderInvoiceCloseoutReport(`كشف ${lab} · ${period.slice(0,7)}`,totals.map(([label,value])=>`${label} ${money(value)}`),
            ['الحركة','التاريخ أو البند','المرجع','المبلغ','القرار','السبب'],rows);
        const href = URL.createObjectURL(new Blob([content],{type:'text/html;charset=utf-8'}));
        const link = document.createElement('a');
        link.href=href;
        link.download=`lab-statement-${period.slice(0,7)}.html`;
        link.click();
        setTimeout(()=>URL.revokeObjectURL(href),1000);
    }

    if (!statement || !moneyView) return <p role={error?'alert':'status'}>{error || 'جارٍ تحميل حساب المعمل…'}</p>;
    const sourceChoices = moneyView.allocations.filter(item=>item.payment_id===payment);
    return <section className="space-y-4 rounded-xl border border-slate-200 bg-white p-4" aria-label="حساب المعمل الشهري">
        <header className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-lg font-bold">كشف {lab} <bdi>{period.slice(0,7)}</bdi></h2>
            <span className={`rounded-full px-3 py-1 text-sm ${statement.locked?'bg-amber-100 text-amber-900':'bg-emerald-100 text-emerald-900'}`}>
                {statement.locked?'الشهر مقفول':'الشهر مفتوح'}
            </span>
        </header>
        <dl className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            {([['الرصيد الافتتاحي',statement.opening],['المطالبة',statement.claimed],['المقبول',statement.accepted],
                ['المدفوع',statement.paid],['المخصص',statement.allocated],['رصيد الإقفال',statement.closing]] satisfies [string,number|null][])
                .map(([label,amount])=><div className="rounded-lg bg-slate-50 p-2" key={label}><dt className="text-sm">{label}</dt><dd className="font-bold">{money(amount)}</dd></div>)}
        </dl>
        {statement.remainder!==0 && <p>{statement.remainder>0?'المتبقي على المطالبة':'الرصيد غير المستهلك من المدفوع'} {money(Math.abs(statement.remainder))}</p>}
        <button type="button" className={button} onClick={printStatement}>تنزيل الكشف المستقل</button>
        <details open className="space-y-3 rounded-lg border border-slate-200 p-3">
            <summary className="cursor-pointer font-semibold">الدفعات والتخصيص</summary>
            {moneyView.linked.length===0 ? <p className="text-sm">لا توجد دفعات مرتبطة.</p> :
                <ul className="space-y-2">{moneyView.linked.map(item=><li key={item.id} className="rounded bg-slate-50 p-2">
                    <bdi>{item.date}</bdi> · {money(item.amount)} · مخصص {money(item.allocated)} · غير مخصص {money(item.amount-(item.allocated??0))}
                </li>)}</ul>}
            {!statement.locked && <form className="space-y-2" onSubmit={prepareMoney}>
                <a className="text-sm text-teal-700 underline" href="/finance/transactions">تسجيل دفعة في الحركات المالية</a>
                <label>الإجراء<select className={field} value={action} onChange={event=>{setAction(event.target.value);setPayment('');setSource('');}}>
                    <option value="link">ربط دفعة موجودة</option><option value="allocate">تخصيص دفعة لبند</option>
                    <option value="transfer">نقل تخصيص بين أوردرين</option><option value="unlink">فك ربط دفعة</option>
                </select></label>
                <label>الدفعة<select required className={field} value={payment} onChange={event=>{setPayment(event.target.value);setSource('');}}>
                    <option value="">اختر دفعة</option>{(action==='link'?moneyView.available:moneyView.linked).map(item=>
                        <option key={item.id} value={item.id}>{item.date} · {money(item.amount)} {item.description}</option>)}
                </select></label>
                {action==='transfer' && <label>من بند<select required className={field} value={source} onChange={event=>setSource(event.target.value)}>
                    <option value="">اختر بندًا مخصصًا</option>{sourceChoices.map(item=><option key={item.line_id} value={item.line_id}>
                        {lines.find(line=>line.id===item.line_id)?.raw_text.patientName} · {money(item.amount)}
                    </option>)}
                </select></label>}
                {(action==='allocate'||action==='transfer') && <>
                    <label>إلى بند<select required className={field} name="line"><option value="">اختر بندًا</option>{lines.filter(line=>line.id!==source).map(line=>
                        <option key={line.id} value={line.id}>{line.line_no} · {line.raw_text.patientName || 'بدون اسم'} · {money(line.claimed_amount)}</option>)}</select></label>
                    <label>المبلغ<input required name="amount" type="number" min="0.01" step="0.01" className={field}/></label>
                </>}
                <label>السبب<input required name="reason" className={field}/></label>
                <button className={button}>مراجعة الإجراء</button>
            </form>}
            {moneyView.events.length>0 && <ul className="space-y-2 text-sm">{moneyView.events.map(entry=><li key={entry.id} className="border-t py-2">
                {eventLabels[entry.kind]} · {entry.reason}{entry.transfer && <> · {money(entry.transfer.amount)} بين مستحقين لنفس المعمل</>}
                {!statement.locked && !entry.reversed && ['allocate','transfer'].includes(entry.kind) &&
                    <form className="mt-2 flex gap-2" onSubmit={event=>{event.preventDefault();const form=new FormData(event.currentTarget);
                        setMoneyRequest({key:crypto.randomUUID(),request:{p_action:'reverse',p_payment:null,p_line:null,p_from:null,p_amount:null,p_reverse:entry.id,p_reason:String(form.get('reason')??'')}});
                    }}><input required aria-label="سبب العكس" name="reason" className={field}/><button className={button}>عكس</button></form>}
            </li>)}</ul>}
        </details>
        <details className="space-y-2 rounded-lg border border-slate-200 p-3">
            <summary className="cursor-pointer font-semibold">بانتظار المطالبة · {statement.pending.length}</summary>
            <p className="text-sm">آخر {statement.cutoffDays} أيام حسب التاريخ المحاسبي.</p>
            <ul className="space-y-1 text-sm">{statement.pending.map(item=><li key={item.obligation_id}>
                <bdi>{item.case_id}</bdi> · {item.patient_name} · {money(item.remaining)}{item.candidateLine!=null && <> · مرشح للبند {item.candidateLine}</>}
            </li>)}</ul>
            {!statement.locked && <form className="space-y-2" onSubmit={event=>{
                const form=new FormData(event.currentTarget);prepareMonth(event,'cutoff',{days:Number(form.get('days'))});
            }}><label>عدد أيام القطع<input required name="days" type="number" min="0" max="31" defaultValue={statement.cutoffDays} className={field}/></label>
                <label>سبب تغيير القطع<input required name="reason" className={field}/></label><button className={button}>مراجعة الإعداد</button></form>}
        </details>
        <details className="space-y-2 rounded-lg border border-slate-200 p-3">
            <summary className="cursor-pointer font-semibold">تسوية الأرصدة الأقدم · {statement.settlementCandidates.length}</summary>
            <ul className="space-y-1 text-sm">{statement.settlementCandidates.map(item=><li key={item.obligation_id}>
                <bdi>{item.case_id}</bdi> · {item.accounting_date} · {money(item.remaining)}
            </li>)}</ul>
            {statement.settlementEntries.map((item,index)=><p key={index} className="text-sm">{money(item.amount)} · {item.reason}</p>)}
            {!statement.locked && [...new Map(statement.settlementEntries.filter(item=>item.amount>0&&!item.reversed)
                .map(item=>[item.eventId,item])).values()].map(item=><form key={item.eventId} className="space-y-2"
                onSubmit={event=>prepareMonth(event,'reverse_settlement',{settlementId:item.eventId})}>
                <label>سبب عكس التسوية<input required name="reason" className={field}/></label>
                <button className={button}>مراجعة عكس التسوية</button>
            </form>)}
            {!statement.locked && statement.settlementCandidates.length>0 && <form className="space-y-2" onSubmit={event=>prepareMonth(event,'settle',{
                items:statement.settlementCandidates.map(item=>({id:item.obligation_id,v:item.remaining})),
            })}><label>سبب التسوية<input required name="reason" className={field}/></label><button className={button}>مراجعة تسوية القائمة</button></form>}
        </details>
        {(!statement.locked || statement.closeId) && <form className="space-y-2" onSubmit={event=>prepareMonth(event,statement.locked?'reopen':'close',statement.closeId?{closeId:statement.closeId}:{})}>
            <label>{statement.locked?'سبب عكس الإقفال':'سبب إقفال الشهر'}<input required name="reason" className={field}/></label>
            <button className={button}>{statement.locked?'مراجعة إعادة الفتح':'مراجعة إقفال الشهر'}</button>
        </form>}
        {(moneyRequest || monthRequest) && <div role="alertdialog" aria-label="تأكيد الإجراء المالي" className="space-y-2 rounded-lg border border-amber-300 bg-amber-50 p-3">
            <p className="font-bold">تأكيد {moneyRequest ? eventLabels[moneyRequest.request.p_action] : ({close:'إقفال الشهر',reopen:'عكس الإقفال',cutoff:'تغيير القطع',settle:'تسوية القائمة',reverse_settlement:'عكس التسوية'}[monthRequest?.action??''])}</p>
            <p>{moneyRequest?.request.p_reason ?? monthRequest?.reason} {moneyRequest?.request.p_amount != null && <>· {money(moneyRequest.request.p_amount)}</>}</p>
            <div className="flex gap-2"><button className={button} disabled={busy} onClick={()=>void confirm(moneyRequest?'money':'month')}>تأكيد</button>
                <button className={button} disabled={busy} onClick={()=>{setMoneyRequest(undefined);setMonthRequest(undefined);}}>إلغاء</button></div>
        </div>}
        {error && <p role="alert" className="text-sm text-red-800">{error}</p>}
    </section>;
}
