import { useLabSupplierPaymentOptions } from '../../hooks/useLabSupplierPaymentOptions';
import {
    supplierPaymentSourceKey, type SupplierPaymentOptions,
    type SupplierPaymentPreview, type SupplierPaymentTarget as PaymentTarget,
} from '../../services/supabase/labSupplierPayments';
import { formatEgp, formatMonthAr, claimsFieldClass } from './claimsUiTokens';

export function SupplierPaymentCreditNotice({labId,claimId}:{labId?:string;claimId?:string}) {
    const {status}=useLabSupplierPaymentOptions(labId,true);
    const available=status?.data?.sources.reduce((sum,source)=>sum+source.available,0) ?? 0;
    if (!labId || available<=0) return null;
    const params=new URLSearchParams({supplier:labId});
    if (claimId) params.set('claim',claimId);
    return (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-950">
            <span>فيه دفعات مسجلة غير مخصصة لهذا المعمل بقيمة <bdi className="font-bold">{formatEgp(available)}</bdi>.</span>
            <a className="font-bold underline" href={`/finance/ledgers?${params}`}>راجع الرصيد في شاشة السداد</a>
        </div>
    );
}

export function SupplierPaymentTarget({target,options,disabled,onChange}:{
    target:PaymentTarget;
    options:SupplierPaymentOptions;
    disabled:boolean;
    onChange:(target:PaymentTarget)=>void;
}) {
    const source=options.sources.find(item=>supplierPaymentSourceKey(item)===target.sourceKey);
    const available=options.sources.reduce((sum,item)=>sum+item.available,0);
    const changeMode=(mode:PaymentTarget['mode'])=>onChange({...target,mode,claimId:'',orderIds:[]});
    return (
        <fieldset disabled={disabled} className="space-y-3 rounded-xl border border-surface-200 p-3">
            <legend className="px-1 text-sm font-bold">تخصيص السداد</legend>
            <label className="block text-sm">
                طريقة السداد
                <select aria-label="طريقة السداد" className={claimsFieldClass} value={target.mode}
                    onChange={event=>{
                        const mode=event.target.value;
                        if (mode==='claim'||mode==='orders'||mode==='general') changeMode(mode);
                    }}>
                    <option value="general">دفعة عامة · الأقدم أولًا</option>
                    <option value="claim">سداد مطالبة</option>
                    <option value="orders">سداد أوردرات محددة</option>
                </select>
            </label>
            {target.mode==='claim' && (
                <label className="block text-sm">
                    المطالبة
                    <select aria-label="المطالبة" className={claimsFieldClass} required value={target.claimId}
                        onChange={event=>onChange({...target,claimId:event.target.value})}>
                        <option value="">اختر مطالبة تمت مراجعتها</option>
                        {options.claims.map(claim=><option key={claim.id} value={claim.id}>
                            {formatMonthAr(claim.period)} · المتبقي {formatEgp(claim.remaining)}{claim.locked?' · مقفولة':''}
                        </option>)}
                    </select>
                </label>
            )}
            {target.mode==='orders' && (
                <div className="max-h-56 overflow-y-auto rounded-lg border border-surface-200">
                    {options.orders.length===0 && <p className="p-2 text-sm text-surface-600">مفيش أوردرات مستحقة بتاريخ تسليم مسجل.</p>}
                    {options.orders.map(order=>(
                        <label key={order.id} className="flex items-start gap-2 border-b border-surface-100 p-2 text-sm">
                            <input type="checkbox" className="mt-1" checked={target.orderIds.includes(order.id)}
                                onChange={event=>onChange({...target,orderIds:event.target.checked
                                    ? [...target.orderIds,order.id] : target.orderIds.filter(id=>id!==order.id)})} />
                            <span>{order.patient_name} <bdi>{order.case_id}</bdi><br />
                                <bdi>{order.work_date}</bdi> · {formatEgp(order.remaining)}
                            </span>
                        </label>
                    ))}
                </div>
            )}
            {available>0 && (
                <div className="space-y-2 rounded-lg bg-amber-50 p-2 text-sm text-amber-950">
                    <p>دفعات مسجلة غير مخصصة <bdi className="font-bold">{formatEgp(available)}</bdi></p>
                    <label className="block">
                        استخدام رصيد سابق
                        <select className={claimsFieldClass} value={target.sourceKey}
                            onChange={event=>{
                                const key=event.target.value;
                                onChange({...target,sourceKey:key,reuse:options.sources.find(item=>supplierPaymentSourceKey(item)===key)?.available??0});
                            }}>
                            <option value="">سيب الرصيد للاستخدام لاحقًا</option>
                            {options.sources.map(item=><option key={supplierPaymentSourceKey(item)} value={supplierPaymentSourceKey(item)}>
                                {item.paid_on} · {formatEgp(item.available)}
                            </option>)}
                        </select>
                    </label>
                    {source && <label className="block">
                        المبلغ المستخدم من الرصيد
                        <input className={claimsFieldClass} required type="number" min="0.01" max={source.available} step="0.01"
                            value={target.reuse||''} onChange={event=>onChange({...target,reuse:Number(event.target.value)})} />
                    </label>}
                </div>
            )}
        </fieldset>
    );
}

export function SupplierPaymentConfirmation({preview,disabled,onConfirm}:{
    preview:SupplierPaymentPreview;
    disabled:boolean;
    onConfirm:()=>void;
}) {
    return (
        <div className="space-y-2 rounded-xl border border-teal-200 bg-teal-50 p-3 text-sm" aria-label="معاينة السداد">
            <ul className="space-y-1">
                {preview.allocations.map(item=><li key={item.id}>
                    <bdi>{item.label}</bdi> · {formatEgp(item.amount)} · المتبقي {formatEgp(item.remaining)}
                </li>)}
            </ul>
            {preview.blocked && <p className="font-semibold text-amber-900">
                التخصيص متوقف عند <bdi>{preview.blocked.label}</bdi> بسبب {preview.blocked.reason==='locked'
                    ? <>إقفال الفترة المحاسبية{preview.blocked.date ? <> (<bdi>{formatMonthAr(preview.blocked.date)}</bdi>)</> : null}</>
                    : 'عدم تسجيل تاريخ التسليم'}.
            </p>}
            {preview.reused>0 && <p>من الرصيد السابق {formatEgp(preview.reused)}</p>}
            {preview.unallocated>0 && <p>هيفضل غير مخصص {formatEgp(preview.unallocated)}</p>}
            <button type="button" disabled={disabled} onClick={onConfirm}
                className="w-full rounded-xl bg-teal-700 px-4 py-2 font-bold text-white disabled:opacity-50">تأكيد السداد</button>
        </div>
    );
}
