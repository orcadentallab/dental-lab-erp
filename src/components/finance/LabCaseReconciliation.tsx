import { useEffect, useState, type FormEvent } from 'react';
import { piasters } from '../../lib/claimImport/model';
import {
    applyCaseAction, applyLabPaymentReconciliation, loadCaseReconciliation, previewCaseAction, previewLabPaymentReconciliation,
    type LabPaymentReconciliationItem,
    type CaseAction, type CaseActionPreview, type CaseOrder, type CaseReconciliation, type CaseRequest, type CaseScope,
} from '../../services/supabase/labCaseReconciliation';
import { ClaimsAlertBanner, ClaimsBadge, ClaimsLoadingState, ClaimsMetricTile } from './claimsUi';
import { claimsButtonPrimary, claimsButtonSecondary, claimsCardClass, claimsFieldClass, claimsSubCardClass, formatEgp } from './claimsUiTokens';

const actionLabels: Record<CaseAction,string> = {
    allocate: 'ربط دفعة بالأوردر',
    cost: 'تصحيح تكلفة المعمل',
    flag_unpaid: 'تعليم الأوردر كغير مدفوع',
};

function errorMessage(error: unknown) {
    return error && typeof error === 'object' && 'message' in error ? String(error.message) : 'تعذر تنفيذ الإجراء.';
}

export default function LabCaseReconciliation({ scope, lab, onChanged }: {
    scope: CaseScope;
    lab: string;
    onChanged: () => void;
}) {
    const [data,setData] = useState<CaseReconciliation>();
    const [error,setError] = useState('');
    const [feedback,setFeedback] = useState('');
    const [change,setChange] = useState<{ order: CaseOrder; kind: CaseAction }>();
    const [confirmation,setConfirmation] = useState<{
        request: CaseRequest; preview: CaseActionPreview; key: string; reason: string;
    }>();
    const [busy,setBusy] = useState(false);
    const [paymentPlan,setPaymentPlan] = useState<LabPaymentReconciliationItem[]>();

    const {labId,month,history}=scope;
    useEffect(() => {
        let active=true;
        void loadCaseReconciliation({labId,month,history}).then(result => {
            if (active) setData(result);
        }).catch(error => { if (active) setError(errorMessage(error)); });
        return () => { active=false; };
    },[labId,month,history]);

    async function preview(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        if (!change || busy) return;
        setError('');
        setFeedback('');
        const values=new FormData(event.currentTarget);
        const raw=String(values.get('amount') ?? '');
        const amount=change.kind==='flag_unpaid' ? null : piasters(raw);
        if (change.kind!=='flag_unpaid' && amount===null) {
            setError('أدخل مبلغًا صالحًا.');
            return;
        }
        const reason=String(values.get('reason') ?? '').trim();
        if (!reason) { setError('اكتب سبب الإجراء.'); return; }
        const request={
            order: change.order.id, kind: change.kind,
            payment: String(values.get('payment') ?? '') || null, amount: amount===null ? null : amount/100,
        };
        setBusy(true);
        try {
            const result=await previewCaseAction(scope,request);
            setConfirmation({request,preview:result,key:crypto.randomUUID(),reason});
        } catch (error) {
            setError(errorMessage(error));
        } finally {
            setBusy(false);
        }
    }

    async function confirm() {
        if (!confirmation || busy) return;
        setBusy(true);
        setError('');
        try {
            await applyCaseAction(scope,confirmation.request,confirmation.preview,confirmation.key,confirmation.reason);
            setConfirmation(undefined);
            setChange(undefined);
            setFeedback('تم حفظ الإجراء في سجل المراجعة.');
            onChanged();
            setData(await loadCaseReconciliation(scope));
        } catch (error) {
            setError(errorMessage(error));
        } finally {
            setBusy(false);
        }
    }

    async function reconcilePayments(plan?: LabPaymentReconciliationItem[]) {
        if (busy) return;
        setBusy(true);
        setError('');
        setFeedback('');
        try {
            if (plan) {
                await applyLabPaymentReconciliation(labId, plan);
                setPaymentPlan(undefined);
                setFeedback('تم تخصيص الدفعات وتسجيلها في سجل المراجعة.');
                onChanged();
                setData(await loadCaseReconciliation(scope));
            } else {
                setChange(undefined);
                setConfirmation(undefined);
                setPaymentPlan(await previewLabPaymentReconciliation(labId));
            }
        } catch (error) {
            setPaymentPlan(undefined);
            setError(errorMessage(error));
        } finally {
            setBusy(false);
        }
    }

    if (!data) return error ? <ClaimsAlertBanner tone="error" message={error} /> : <ClaimsLoadingState message="جارٍ تحميل الحالات والدفعات…" />;
    if (data.useClaim) return <ClaimsAlertBanner tone="warning" message="تم رفع مطالبة لهذا الشهر. افتح المطالبة لمتابعة المراجعة." />;
    const payments = new Map(data.payments.map(payment => [payment.id,payment]));
    const available = data.payments.filter(payment => payment.available > 0);

    return <section className={claimsCardClass+' space-y-4'} aria-label={scope.history?'الحسابات قبل أكتوبر ٢٠٢٦':'مطابقة حالات المعمل'}>
        <div>
            <h3 className="text-base font-bold">{scope.history?'تسوية ما قبل أكتوبر ٢٠٢٦':'مطابقة حالات المعمل'} · {lab}</h3>
            {scope.history&&<p className="mt-1 text-sm text-surface-600">كل الحالات القديمة المفتوحة ودفعاتها في عرض واحد. تظهر الشهور المقفولة للرجوع إليها.</p>}
        </div>
        <dl className="grid grid-cols-2 gap-2 md:grid-cols-4">
            <ClaimsMetricTile label="إجمالي تكلفة الحالات" value={formatEgp(data.orderTotal)} tone="primary" />
            <ClaimsMetricTile label="الدفعات بتاريخ الفترة" value={formatEgp(data.paymentTotal)} tone="emerald" />
            <ClaimsMetricTile label="المخصص للحالات المعروضة" value={formatEgp(data.allocatedTotal)} tone="emerald" />
            <ClaimsMetricTile label="المتبقي على الحالات" value={formatEgp(data.remainingTotal)} tone="amber" />
        </dl>
        <button type="button" className={claimsButtonSecondary} disabled={busy}
            onClick={() => void reconcilePayments()}>معاينة تخصيص الدفعات المتاحة للمعمل</button>
        {paymentPlan && <section className={claimsSubCardClass + ' space-y-2'} aria-label="معاينة تخصيص الدفعات">
            {paymentPlan.length > 0 ? <>
                <p className="text-sm font-semibold">
                    {paymentPlan.length} تخصيص · {formatEgp(paymentPlan.reduce((total, item) => total + item.amount, 0))}
                </p>
                <ul className="max-h-60 space-y-1 overflow-y-auto text-sm">
                    {paymentPlan.map(item => (
                        <li key={`${item.paymentId}:${item.obligationId}:${item.creditId}`}>
                            دفعة <bdi>{item.paymentDate}</bdi> · حالة <bdi>{item.caseId}</bdi> · {formatEgp(item.amount)}
                        </li>
                    ))}
                </ul>
                <button type="button" className={claimsButtonPrimary} disabled={busy}
                    onClick={() => void reconcilePayments(paymentPlan)}>تأكيد التخصيص</button>
            </> : <p className="text-sm">لا توجد دفعات متاحة للتخصيص التلقائي على مستحق مفتوح.</p>}
            <button type="button" className={claimsButtonSecondary} disabled={busy}
                onClick={() => setPaymentPlan(undefined)}>إغلاق المعاينة</button>
        </section>}
        {error&&<ClaimsAlertBanner tone="error" message={error}/>}
        {feedback&&<ClaimsAlertBanner tone="success" message={feedback}/>}
        <div className="grid items-start gap-4 xl:grid-cols-[2fr_1fr]">
            <section aria-label="حالات المعمل" className="space-y-2">
                <h4 className="text-sm font-bold">الحالات ({data.orders.length})</h4>
                {!data.orders.length && <p className="text-sm text-surface-500">لا توجد حالات في هذا العرض.</p>}
                {data.orders.map(order => {
                    const open=order.chargeable && order.remaining>0;
                    const active=change?.order.id===order.id;
                    function select(kind: CaseAction) {
                        setPaymentPlan(undefined);
                        setChange({order,kind});
                        setConfirmation(undefined);
                        setError('');
                        setFeedback('');
                    }
                    return <article className={claimsSubCardClass+' space-y-2'} key={order.id}>
                        <div className="flex flex-wrap items-start justify-between gap-2">
                            <div>
                                <strong>{order.patient_name}</strong> · <bdi className="font-mono">{order.case_id}</bdi>
                                <p className="text-xs text-surface-600"><bdi>{order.work_date}</bdi></p>
                            </div>
                            <div className="flex flex-wrap gap-1">
                                <ClaimsBadge tone={open?'amber':'emerald'}>{
                                    order.flagged?'معلّم كغير مدفوع':!order.chargeable?'لا يوجد مستحق':open?(order.paid>0?'مدفوع جزئيًا':'غير مربوط بدفعة'):'مطابق للسداد'
                                }</ClaimsBadge>
                                {order.locked&&<ClaimsBadge tone="slate">شهر مقفول</ClaimsBadge>}
                            </div>
                        </div>
                        <p className="text-sm">التكلفة {formatEgp(order.lab_cost)} · المدفوع {formatEgp(order.paid)} · المتبقي {formatEgp(order.chargeable?order.remaining:0)}</p>
                        {!!order.payment_allocations?.length&&<ul className="text-xs text-surface-600">
                            {order.payment_allocations.map(item => <li key={item.payment_id}>
                                مخصص من دفعة <bdi>{payments.get(item.payment_id)?.date ?? item.payment_id}</bdi> · {formatEgp(item.amount)}
                            </li>)}
                        </ul>}
                        {order.flagged && order.note && <p className="text-sm text-surface-600">{order.note}</p>}
                        {!order.locked&&<div className="flex flex-wrap gap-2">
                            {open&&<>
                                <button type="button" className={claimsButtonSecondary} disabled={busy || !order.payable_id || !available.length}
                                    onClick={()=>select('allocate')}>{actionLabels.allocate}</button>
                                <button type="button" className={claimsButtonSecondary} disabled={busy} onClick={()=>select('flag_unpaid')}>{actionLabels.flag_unpaid}</button>
                            </>}
                            <button type="button" className={claimsButtonSecondary} disabled={busy} onClick={()=>select('cost')}>{actionLabels.cost}</button>
                        </div>}
                        {active&&!confirmation&&<form className="space-y-2 border-t border-surface-200 pt-3"
                            key={change.kind} onSubmit={event=>void preview(event)}>
                            {change.kind==='allocate'&&<label className="block text-sm">
                                الدفعة المتاحة
                                <select name="payment" className={claimsFieldClass} required defaultValue="">
                                    <option value="">اختر الدفعة</option>
                                    {available.map(payment=><option key={payment.id} value={payment.id}>{payment.date} · متاح {formatEgp(payment.available)}{payment.description?' · '+payment.description:''}</option>)}
                                </select>
                            </label>}
                            {change.kind!=='flag_unpaid'&&<label className="block text-sm">
                                {change.kind==='cost'?'تكلفة المعمل الجديدة (ج.م)':'المبلغ المراد ربطه (ج.م)'}
                                <input type="text" inputMode="decimal" name="amount" className={claimsFieldClass} required
                                    defaultValue={change.kind==='cost' ? order.lab_cost ?? '' : order.payable_remaining}/>
                            </label>}
                            <label className="block text-sm">سبب الإجراء
                                <input name="reason" className={claimsFieldClass} required />
                            </label>
                            <div className="flex gap-2">
                                <button type="submit" className={claimsButtonPrimary} disabled={busy}>معاينة {actionLabels[change.kind]}</button>
                                <button type="button" className={claimsButtonSecondary} disabled={busy} onClick={()=>setChange(undefined)}>إلغاء</button>
                            </div>
                        </form>}
                        {active&&confirmation&&<section className="space-y-2 rounded-xl border border-amber-200 bg-amber-50 p-3" aria-label="تأكيد الإجراء">
                            <h5 className="font-bold">{actionLabels[confirmation.request.kind]} · <bdi>{confirmation.preview.caseId}</bdi></h5>
                            {confirmation.request.kind==='cost'&&<>
                                <p>تكلفة المعمل {formatEgp(confirmation.preview.oldLab)} ← {formatEgp(confirmation.preview.newLab)}</p>
                                <p>إجمالي تكلفة الأوردر {formatEgp(confirmation.preview.oldCost)} ← {formatEgp(confirmation.preview.newCost)}</p>
                                <p>مستحق المعمل {formatEgp(confirmation.preview.oldDue)} ← {formatEgp(confirmation.preview.newDue)}</p>
                            </>}
                            {confirmation.preview.paymentDate&&<p>دفعة <bdi>{confirmation.preview.paymentDate}</bdi> · تخصيص {formatEgp(confirmation.request.amount)}</p>}
                            <p>المدفوع على الحالة {formatEgp(confirmation.preview.paid)} ← {formatEgp(confirmation.preview.newPaid)}</p>
                            <p className="text-sm">{confirmation.reason}</p>
                            <div className="flex gap-2">
                                <button type="button" className={claimsButtonPrimary} disabled={busy} onClick={()=>void confirm()}>تأكيد {actionLabels[confirmation.request.kind]}</button>
                                <button type="button" className={claimsButtonSecondary} disabled={busy} onClick={()=>setConfirmation(undefined)}>رجوع</button>
                            </div>
                        </section>}
                    </article>;
                })}
            </section>
            <section aria-label="دفعات المعمل" className="space-y-2">
                <h4 className="text-sm font-bold">الدفعات المسجّلة ({data.payments.length})</h4>
                {!data.payments.length&&<p className="text-sm text-surface-500">لا توجد دفعات مسجّلة في هذا العرض.</p>}
                {data.payments.map(payment=><article className={claimsSubCardClass+' text-sm'} key={payment.id}>
                    <strong><bdi>{payment.date}</bdi> · {formatEgp(payment.amount)}</strong>
                    {!payment.in_period&&<p className="text-xs text-surface-600">تاريخ الدفعة خارج الفترة</p>}
                    {payment.description&&<p>{payment.description}</p>}
                    <p className="text-xs text-surface-600">المتاح للربط {formatEgp(payment.available)}</p>
                </article>)}
            </section>
        </div>
    </section>;
}
