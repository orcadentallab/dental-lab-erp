import { useEffect, useState } from 'react';
import { readClaimSuggestions, writeClaimSuggestion, type Claim, type ClaimSuggestionSnapshot } from '../../services/supabase/labClaims';

const confidence = {high:'ثقة عالية',medium:'ثقة متوسطة',low:'ثقة منخفضة',none:'دون مطابقة'};
const reasons:Record<string,string> = {code:'كود الأوردر',sheet_reference:'رقم شيت موثّق',patient:'اسم المريض',
    partial_patient:'اسم قريب',doctor:'الطبيب',date:'تاريخ قريب',amount:'نفس المبلغ',service:'نفس الخدمة'};
const warnings:Record<string,string> = {
    missing_order:'بند بدون أوردر مرشح',different_lab:'الأوردر عند معمل آخر',different_doctor:'الطبيب مختلف',different_patient:'اسم المريض مختلف',
    amount_difference:'فرق عن تكلفة الأوردر',ambiguous:'أكثر من مرشح قريب',order_issue:'الأوردر عليه مرتجع أو مشكلة',
    missing_original:'إعادة أو تراي إن بدون أوردر أصلي مؤكد',previously_billed:'شغل مشابه اتحسب لنفس الأوردر في شهر سابق',
    possible_duplicate:'تكرار محتمل أو مرحلتان لنفس الحالة',unusual_price:'السعر بعيد عن المعتاد لنفس الخدمة والعدد',
};
const money = (value:number) => value.toLocaleString('ar-EG')+' ج.م';
const button = 'rounded-lg border border-slate-300 px-3 py-2 text-sm font-semibold disabled:opacity-50';
type Request = {key:string; action:'generate'|'dismiss'|'restore'; line:string|null; generation:number|null; reverse:number|null; reason:string};

export default function ClaimIntelligence({claim,activeId,matched,differences,pending,balance,locked,onUse,onShow}:{
    claim:Claim;activeId:string;matched:number;differences:number;pending:number;balance?:{paid:number;remainder:number};locked:boolean;
    onUse:(lineId:string,orderId:string)=>void;onShow:(lineId:string)=>void;
}) {
    const [snapshot,setSnapshot]=useState<ClaimSuggestionSnapshot|null>(null);
    const [error,setError]=useState('');
    const [busy,setBusy]=useState(false);
    const [request,setRequest]=useState<Request>();
    const [reason,setReason]=useState('');
    const {id}=claim;
    useEffect(()=>{
        let active=true;
        void readClaimSuggestions(id).then(result=>{if(active)setSnapshot(result);})
            .catch(()=>{if(active)setError('تعذر تحميل اقتراحات المطابقة.');});
        return ()=>{active=false;};
    },[id]);
    const active = snapshot?.lines.find(line=>line.lineId===activeId);
    const dismissal = active && snapshot?.dismissed[active.lineId];

    async function run(next:Request) {
        setBusy(true);
        setError('');
        setRequest(next);
        try {
            setSnapshot(await writeClaimSuggestion(id,next.key,next.action,next.line,next.generation,next.reverse,next.reason));
            setRequest(undefined);
            setReason('');
        } catch {
            setError('تعذر تحديث الاقتراحات. تقدر تعيد نفس الطلب.');
        } finally {setBusy(false);}
    }
    function refresh() {
        void run({key:crypto.randomUUID(),action:'generate',line:null,generation:null,reverse:null,reason:'تحديث ترشيحات المطالبة'});
    }
    function disposition() {
        if(!active||!snapshot||!reason.trim())return;
        void run({key:crypto.randomUUID(),action:dismissal?'restore':'dismiss',line:active.lineId,
            generation:snapshot.generation,reverse:dismissal||null,reason:reason.trim()});
    }

    return <section aria-label="ملخص المطابقة الذكية" className="space-y-3 rounded-xl border border-slate-200 bg-white p-4">
        <div className="flex flex-wrap items-center justify-between gap-2"><h2 className="text-lg font-bold">ملخص الشهر والمطابقة</h2>
            <button className={button} disabled={busy} onClick={refresh}>تحديث الترشيحات</button></div>
        <dl className="grid grid-cols-2 gap-2 sm:grid-cols-5">
            {([['مطابق',matched],['بها فروق',differences],['بانتظار القرار',pending],['المدفوع',balance ? money(balance.paid):'—'],
                [balance && balance.remainder<0?'رصيد غير مستهلك':'المتبقي',balance ? money(Math.abs(balance.remainder)):'—']]).map(([label,value])=>
                <div className="rounded-lg bg-slate-50 p-2" key={label}><dt className="text-sm">{label}</dt><dd className="font-bold">{value}</dd></div>)}
        </dl>
        {snapshot && <p className="text-xs text-slate-600">آخر تحليل <bdi>{new Date(snapshot.generatedAt).toLocaleString('ar-EG')}</bdi> · اقتراحات للمراجعة</p>}
        {active && <div className="space-y-2 rounded-lg border border-slate-200 p-3">
            <h3 className="font-semibold">البند {active.lineNo} · {confidence[active.confidence]}</h3>
            {dismissal ? <p>الاقتراح مخفي لهذا البند.</p> : <>
                {active.warnings.length>0 && <ul className="flex flex-wrap gap-1">{active.warnings.map(key=><li key={key} className="rounded bg-amber-50 px-2 py-1 text-xs text-amber-950">{warnings[key]??key}</li>)}</ul>}
                {active.candidates.map(candidate=><div key={candidate.orderId} className="flex flex-wrap items-center justify-between gap-2 rounded border p-2">
                    <div><bdi className="font-semibold">{candidate.caseId}</bdi> · {candidate.score}/100
                        <p className="text-sm text-slate-700">{candidate.reasons.map(key=>reasons[key]??key).join(' · ') || 'مرشح يحتاج مقارنة'}</p>
                        {candidate.amountDifference!==null && candidate.amountDifference!==0 && <p className="text-sm">فرق المبلغ {money(candidate.amountDifference)}</p>}
                    </div>
                    {candidate.sameLab && !locked && <button className={button} onClick={()=>onUse(active.lineId,candidate.orderId)}>اختيار للمراجعة</button>}
                </div>)}
                {active.history && <p className="rounded bg-slate-50 p-2 text-sm">من آخر {active.history.months} شهر
                    {active.history.usual!==null && <> · المعتاد {money(active.history.usual)} من {active.history.sampleCount} بنود مماثلة</>}
                    {active.history.rejected>0 && <> · {active.history.rejected} بنود مرفوضة</>}
                </p>}
            </>}
            <form className="flex flex-wrap items-end gap-2" onSubmit={event=>{event.preventDefault();disposition();}}>
                <label className="min-w-36 flex-1 text-sm">سبب {dismissal?'الاستعادة':'الإخفاء'}<input required value={reason} onChange={event=>setReason(event.target.value)}
                    className="block w-full rounded border border-slate-300 p-2"/></label>
                <button className={button} disabled={busy}>{dismissal?'استعادة الاقتراح':'إخفاء الاقتراح'}</button>
            </form>
        </div>}
        {snapshot && <details className="rounded-lg border border-slate-200 p-2"><summary className="cursor-pointer font-medium">تنبيهات البنود · {snapshot.lines.filter(line=>line.warnings.length&&!snapshot.dismissed[line.lineId]).length}</summary>
            <ul className="mt-2 space-y-2">{snapshot.lines.filter(line=>line.warnings.length&&!snapshot.dismissed[line.lineId]).map(line=><li key={line.lineId}>
                <button className="text-start text-sm text-teal-800 underline" onClick={()=>{setReason('');onShow(line.lineId);}}>بند {line.lineNo} · {line.warnings.map(key=>warnings[key]??key).join('، ')}</button>
            </li>)}</ul>
        </details>}
        {snapshot && <details className="rounded-lg border border-slate-200 p-2"><summary className="cursor-pointer font-medium">أوردرات مسلّمة بدون بند مرشح · {snapshot.unclaimed.length}</summary>
            <ul className="mt-2 space-y-1 text-sm">{snapshot.unclaimed.map(order=><li key={order.orderId}><bdi>{order.caseId}</bdi> · {order.date} · {order.cost===null?'—':money(order.cost)}</li>)}</ul>
        </details>}
        {error && <div className="flex items-center gap-2 text-red-800" role="alert"><p>{error}</p>
            {request && <button className={button} disabled={busy} onClick={()=>void run(request)}>إعادة المحاولة</button>}</div>}
    </section>;
}
