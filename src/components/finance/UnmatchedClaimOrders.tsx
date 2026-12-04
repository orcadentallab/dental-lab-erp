import { useEffect, useState, type FormEvent } from 'react';
import { piasters } from '../../lib/claimImport/model';
import { listClaimOrderDispositions, planClaimOrder, type ClaimOrderAction, type ClaimOrderDisposition,
    type ClaimSuggestionSnapshot } from '../../services/supabase/labClaims';
import { ClaimsAlertBanner, ClaimsBadge } from './claimsUi';
import { claimsButtonSecondary, claimsFieldClass, formatDateTimeAr, formatEgp } from './claimsUiTokens';

const actions:ClaimOrderAction[]=['next_claim','add_line','zero_preview'];
const titles:Record<ClaimOrderAction,string>={
    next_claim:'اترك للمطالبة التالية',
    add_line:'أضف بندًا يدويًا',
    zero_preview:'معاينة تصفير التكلفة',
};

export function UnmatchedClaimOrders({claimId,orders,locked,onChanged}:{
    claimId:string; orders:ClaimSuggestionSnapshot['unclaimed']; locked:boolean;
    onChanged:(lineId:string|null)=>Promise<void>;
}) {
    const [records,setRecords]=useState<ClaimOrderDisposition[]>([]);
    const [request,setRequest]=useState<{orderId:string;action:ClaimOrderAction}>();
    const [error,setError]=useState('');
    const [busy,setBusy]=useState(false);
    useEffect(()=>{
        let live=true;
        void listClaimOrderDispositions(claimId).then(data=>{if(live)setRecords(data);})
            .catch(()=>{if(live)setError('تعذر تحميل قرارات الأوردرات غير المرتبطة.');});
        return ()=>{live=false;};
    },[claimId]);

    async function submit(event:FormEvent<HTMLFormElement>) {
        event.preventDefault();
        if (!request || busy || locked) return;
        const form=new FormData(event.currentTarget);
        const reason=String(form.get('reason')??'').trim();
        const text=String(form.get('amount')??'').trim();
        const amount=text?piasters(text):null;
        if (!reason || (text && amount===null)) {
            setError('أدخل سببًا ومبلغًا صحيحًا إذا كان موجودًا.');
            return;
        }
        setBusy(true);
        setError('');
        try {
            const line=await planClaimOrder(claimId,request.orderId,request.action,reason,amount);
            setRecords(await listClaimOrderDispositions(claimId));
            setRequest(undefined);
            await onChanged(line);
        } catch(error) {
            setError(typeof error==='object'&&error&&'message' in error?String(error.message):'تعذر حفظ قرار المراجعة.');
        } finally {
            setBusy(false);
        }
    }
    return <details className="rounded-xl border border-surface-200 p-3">
        <summary className="cursor-pointer font-bold">أوردرات الشهر غير المرتبطة <ClaimsBadge tone="amber">{orders.length}</ClaimsBadge></summary>
        {error&&<ClaimsAlertBanner tone="warning" message={error}/>}
        {!orders.length&&!records.length&&<p className="mt-2 text-sm">لا توجد أوردرات غير مرتبطة في هذا العرض.</p>}
        <ul className="divide-y divide-surface-100">
            {orders.map(row=><li key={row.orderId} className="space-y-2 py-3">
                <div className="flex flex-wrap items-center gap-2 text-sm">
                    <bdi className="font-mono text-xs text-surface-600">{row.caseId}</bdi>
                    {row.patientName && <span className="font-semibold text-surface-900">{row.patientName}</span>}
                    <bdi>{row.date}</bdi><span>{formatEgp(row.cost)}</span>
                    {row.carriedForward&&<ClaimsBadge tone="blue">مرحّل من المطالبة السابقة</ClaimsBadge>}
                    {row.hasCandidate&&<ClaimsBadge tone="amber">له مرشح لم يُربط</ClaimsBadge>}
                </div>
                {!locked&&<div className="flex flex-wrap gap-2">
                    {actions.map(action=><button key={action} type="button"
                        className={claimsButtonSecondary} disabled={busy||records.some(item=>item.order_id===row.orderId&&item.action===action)}
                        onClick={()=>{setError('');setRequest({orderId:row.orderId,action});}}>{titles[action]}</button>)}
                </div>}
                {request?.orderId===row.orderId&&<form onSubmit={event=>void submit(event)} className="flex flex-wrap items-end gap-2">
                    <label>{titles[request.action]}<input className={claimsFieldClass} name="reason" required placeholder="سبب القرار"/></label>
                    {request.action==='add_line'&&<label>مبلغ المعمل إن كان معروفًا<input className={claimsFieldClass} name="amount" inputMode="decimal"/></label>}
                    <button type="submit" disabled={busy} className={claimsButtonSecondary}>حفظ مسودة</button>
                    <button type="button" disabled={busy} className={claimsButtonSecondary} onClick={()=>setRequest(undefined)}>إلغاء</button>
                </form>}
            </li>)}
        </ul>
        {records.length>0&&<ul className="space-y-2 pt-3 text-sm" aria-label="سجل قرارات الأوردرات">
            {records.map(row=><li key={row.order_id+row.action}>
                <strong>{titles[row.action]}</strong> · {row.reason} · <bdi>{formatDateTimeAr(row.recorded_at)}</bdi>
                <details><summary className="cursor-pointer">المرجع والمنفذ</summary><bdi>{row.order_id} / {row.actor}</bdi></details>
                {row.line_id&&<button type="button" className={claimsButtonSecondary} onClick={()=>void onChanged(row.line_id)}>فتح المسودة</button>}
            </li>)}
        </ul>}
    </details>;
}
