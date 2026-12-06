import { useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2 } from 'lucide-react';
import { effectiveOrderLabCost } from '../../lib/claimCostMatching';
import {
    loadCostPreviewOrders,
    loadCostPreviewPayables,
    type Claim,
    type ClaimDecision,
    type ClaimLine,
} from '../../services/supabase/labClaims';
import { ResponsiveTable } from '../ui/ResponsiveTable';
import {
    ClaimsAlertBanner,
    ClaimsBadge,
    ClaimsEmptyState,
    ClaimsLoadingState,
    ClaimsMetricTile,
} from './claimsUi';
import { claimsFieldClass, claimsSubCardClass, formatEgp } from './claimsUiTokens';

function targetAmount(line: ClaimLine, decision: ClaimDecision | undefined) {
    if (line.raw_text.voidAtSource || !decision || decision.decision === 'reject' || decision.decision === 'query') return null;
    const details = decision.details;
    if (details?.tryInAmount != null) return details.tryInAmount;
    if (decision.decision === 'accept') return decision.decided_amount ?? line.claimed_amount;
    if (decision.decision === 'adjust') return decision.decided_amount;
    return null;
}


export default function ClaimCostApplyPreview({
    claim,
    lines,
    decisions,
}: {
    claim: Claim;
    lab: string;
    lines: ClaimLine[];
    decisions: ClaimDecision[];
}) {
    return <LiveCostPreview claim={claim} lines={lines} decisions={decisions} />;
}

function LiveCostPreview({
    claim,
    lines,
    decisions,
}: {
    claim: Claim;
    lines: ClaimLine[];
    decisions: ClaimDecision[];
}) {
    const [data, setData] = useState<{
        key: string;
        orders: Awaited<ReturnType<typeof loadCostPreviewOrders>>;
        payables: Awaited<ReturnType<typeof loadCostPreviewPayables>>;
    }>();
    const [failedKey, setFailedKey] = useState<string>();
    const [treatments, setTreatments] = useState<Record<string, string>>({});

    const orderKeys = [
        ...new Set(
            lines.flatMap((line) => {
                const saved = decisions.find((row) => row.line_id === line.id);
                const key = line.matched_order_id ?? saved?.details.legacyOrderId ?? line.suggested_order_id;
                return key && /^[0-9a-f-]{36}$/i.test(key) ? [key] : [];
            }),
        ),
    ]
        .sort()
        .join(',');

    useEffect(() => {
        let active = true;
        const keys = orderKeys ? orderKeys.split(',') : [];
        void Promise.all([loadCostPreviewOrders(keys), loadCostPreviewPayables(keys)])
            .then(([orders, payables]) => {
                if (active) setData({ key: orderKeys, orders, payables });
            })
            .catch(() => {
                if (active) setFailedKey(orderKeys);
            });
        return () => {
            active = false;
        };
    }, [orderKeys]);

    if (data?.key !== orderKeys) {
        if (failedKey === orderKeys) {
            return <ClaimsAlertBanner tone="error" message="تعذر التحقق من التكلفة والمستحقات." />;
        }
        return <ClaimsLoadingState message="جارٍ التحقق من التكلفة والمستحقات…" />;
    }

    const savedByLine = new Map(decisions.map((row) => [row.line_id, row]));
    const orderDecisions = new Map<string, { count: number; sumPiasters: number }>();
    for (const line of lines) {
        const saved = savedByLine.get(line.id);
        const orderId = line.matched_order_id;
        const amount = targetAmount(line, saved);
        if (!orderId || amount == null || saved?.details.tryInAmount != null ||
            saved?.details.costDecision === 'try_in' || saved?.details.noCharge) continue;
        const group = orderDecisions.get(orderId) ?? { count: 0, sumPiasters: 0 };
        orderDecisions.set(orderId, { count: group.count + 1, sumPiasters: group.sumPiasters + Math.round(amount * 100) });
    }
    const rows = lines
        .filter((line) => savedByLine.has(line.id) || line.match_status === 'zero_charge')
        .map((line) => {
            const saved = savedByLine.get(line.id);
            const orderId = line.matched_order_id ?? saved?.details.legacyOrderId ?? line.suggested_order_id;
            const order = orderId ? data.orders.get(orderId) : undefined;
            const payables = data.payables.filter((item) => item.order_id === orderId);
            const target = targetAmount(line, saved);
            const orderAdjustment = payables
                .filter((item) => item.entity_id === order?.supplier_id)
                .reduce((sum, item) => sum + (item.adjustment_amount ?? 0), 0);
            const effectiveLab = effectiveOrderLabCost(order, orderAdjustment);
            const group = line.matched_order_id ? orderDecisions.get(line.matched_order_id) : undefined;
            const grouped = (group?.count ?? 0) > 1 && saved?.details.tryInAmount == null &&
                saved?.details.costDecision !== 'try_in' && !saved?.details.noCharge && target != null;
            const comparedAmount = grouped && group ? group.sumPiasters / 100 : target;
            const matched =
                effectiveLab != null &&
                comparedAmount != null &&
                Math.round((effectiveLab - comparedAmount) * 100) === 0 &&
                saved?.details.tryInAmount == null &&
                (grouped || !saved?.details.separateWork) &&
                order?.supplier_id === claim.lab_id;
            let reason = '';
            if (!reason && target == null) {
                reason = line.raw_text.voidAtSource
                    ? 'ملغي في أصل المطالبة.'
                    : saved?.decision === 'reject'
                      ? 'مستبعد من المطالبة، المقبول صفر.'
                      : saved?.decision === 'query'
                        ? 'قرار المبلغ غير محسوم أو يحتاج مراجعة مصدر الربط.'
                        : 'لا يوجد تعديل تكلفة محفوظ لهذا البند.';
            }
            if (!reason && (!order || order.is_deleted || !orderId))
                reason = 'الأوردر المرتبط غير متاح في قاعدة البيانات الحالية.';
            if (!reason && !line.matched_order_id && !saved?.details.legacyOrderId)
                reason = 'أكّد ربط الأوردر قبل التنفيذ.';
            if (!reason && order?.supplier_id !== claim.lab_id)
                reason = 'معمل الأوردر مختلف. اعتمد طريقة فصل التراي إن عن الفاينال.';
            if (!reason && grouped) {
                const acceptedTotal = formatEgp(comparedAmount);
                const orderCost = formatEgp(effectiveLab);
                reason = matched
                    ? `إجمالي البنود المقبولة ${acceptedTotal} مطابق لتكلفة الأوردر.`
                    : `إجمالي البنود المقبولة ${acceptedTotal} مقابل تكلفة الأوردر ${orderCost}. راجع مبالغ البنود أو تكلفة الأوردر.`;
            }
            if (!reason && matched) reason = 'التكلفة الحالية مطابقة.';
            if (
                !reason &&
                ((order?.issue_state && order.issue_state !== 'none') ||
                    saved?.details.separateWork ||
                    saved?.details.tryInAmount)
            ) {
                reason = 'حالة خاصة أو شغل مستقل. حدّد مكوّن التكلفة والمستحق أولًا.';
            }
            if (!reason && payables.some((item) => item.allocated_amount > 0))
                reason = 'يوجد تخصيص سداد. اعتمد تعديلًا مرتبطًا بالمستحق يحفظ السداد ويمنع التوزيع التلقائي للفرق.';
            if (!reason && (payables.length !== 1 || payables[0].entity_id !== claim.lab_id))
                reason = 'المستحق المقابل غير مؤكد.';
            const comparable =
                payables.length === 1 &&
                payables[0].entity_id === claim.lab_id &&
                !saved?.details.tryInAmount &&
                !saved?.details.separateWork &&
                (!order?.issue_state || order.issue_state === 'none');
            const payableDelta = !grouped && comparable && target != null ? target - payables[0].net_amount : null;
            return { line, saved, order, orderId, payables, target, effectiveLab, matched, grouped, payableDelta, reason };
        })
        .sort((a, b) => {
            const rank = (row: { target: number | null; matched: boolean }) =>
                row.target != null && !row.matched ? 0 : row.target == null ? 1 : 2;
            return rank(a) - rank(b) || a.line.line_no - b.line.line_no;
        });

    const ready = rows.filter(
        (row) => !row.reason && !rows.some((other) => other !== row && other.orderId === row.orderId && other.target != null),
    );
    const readyIds = new Set(ready.map((row) => row.line.id));
    const orderCostDelta = ready.reduce((sum, row) => sum + (row.target ?? 0) - (row.effectiveLab ?? 0), 0);
    const totalPayableDelta = ready.reduce((sum, row) => sum + (row.payableDelta ?? 0), 0);

    return (
        <div className="mt-4 space-y-4 border-t border-surface-200/80 pt-4">
            <dl className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                <ClaimsMetricTile
                    label="جاهز للمعاينة"
                    value={ready.length}
                    tone="emerald"
                    icon={<CheckCircle2 className="h-4 w-4" />}
                />
                <ClaimsMetricTile
                    label="تغيير تكلفة الأوردرات"
                    value={formatEgp(orderCostDelta)}
                    tone={orderCostDelta === 0 ? 'slate' : 'amber'}
                />
                <ClaimsMetricTile
                    label="تغيير المستحقات"
                    value={formatEgp(totalPayableDelta)}
                    tone={totalPayableDelta === 0 ? 'slate' : 'primary'}
                />
            </dl>

            {!rows.length ? (
                <ClaimsEmptyState
                    title="لا توجد بنود جاهزة للمعاينة بعد"
                    description="احفظ قرارات البنود أولًا لعرض أثر التكلفة والمستحقات."
                />
            ) : (
                <>
                    <div className="space-y-2.5 md:hidden">
                        {rows.map((row) => {
                            const isReady = readyIds.has(row.line.id);
                            const caseRef =
                                row.order?.case_id ??
                                row.saved?.details.linkedCaseId ??
                                row.line.raw_text.candidates?.find((c) => c.orderId === row.orderId)?.caseId ??
                                '—';
                            return (
                                <div key={row.line.id} className={claimsSubCardClass + ' space-y-2'}>
                                    <div className="flex items-start justify-between gap-2">
                                        <div>
                                            <p className="text-sm font-bold text-surface-900">
                                                {row.line.raw_text.patientName || 'اسم غير مقروء'}
                                            </p>
                                            <bdi className="font-mono text-xs text-surface-500">{caseRef}</bdi>
                                        </div>
                                        <ClaimsBadge
                                            tone={isReady || row.matched ? 'emerald' : row.target != null ? 'amber' : 'slate'}
                                            icon={
                                                isReady || row.matched ? (
                                                    <CheckCircle2 className="h-3 w-3" />
                                                ) : (
                                                    <AlertTriangle className="h-3 w-3" />
                                                )
                                            }
                                        >
                                            {isReady ? 'جاهز' : row.matched ? 'مطابق' : row.target != null ? 'يحتاج قرار' : 'مراجعة'}
                                        </ClaimsBadge>
                                    </div>
                                    <div className="grid grid-cols-2 gap-2 text-xs">
                                        <div>
                                            <span className="text-surface-500">المطالبة / المقبول: </span>
                                            <strong className="tabular-nums">
                                                {formatEgp(row.line.claimed_amount, false)} /{' '}
                                                {formatEgp(row.saved?.decided_amount, false)}
                                            </strong>
                                        </div>
                                        <div>
                                            <span className="text-surface-500">المقترح: </span>
                                            <strong className="tabular-nums text-primary-700">{formatEgp(row.target)}</strong>
                                        </div>
                                        <div>
                                            <span className="text-surface-500">تكلفة المعمل / الأوردر: </span>
                                            <strong className="tabular-nums">
                                                {formatEgp(row.effectiveLab, false)} /{' '}
                                                {formatEgp(row.order?.cost, false)}
                                            </strong>
                                        </div>
                                        <div>
                                            <span className="text-surface-500">تغيير المستحق: </span>
                                            <strong className="tabular-nums">{formatEgp(row.payableDelta)}</strong>
                                        </div>
                                    </div>
                                    {!isReady && (
                                        <p className="text-xs text-amber-900">
                                            {row.reason || 'أكثر من قرار تكلفة لنفس الأوردر.'}
                                        </p>
                                    )}
                                    {!isReady &&
                                        !row.grouped &&
                                        !row.matched &&
                                        row.order &&
                                        row.target != null &&
                                        row.effectiveLab !== row.target && (
                                            <label className="block text-xs font-semibold text-surface-700">
                                                المعالجة المقترحة
                                                <select
                                                    className={claimsFieldClass + ' mt-1'}
                                                    value={treatments[row.line.id] ?? ''}
                                                    onChange={(event) =>
                                                        setTreatments((previous) => ({
                                                            ...previous,
                                                            [row.line.id]: event.target.value,
                                                        }))
                                                    }
                                                >
                                                    <option value="">اختر للمعاينة</option>
                                                    <option value="defer">تأجيل البند</option>
                                                    {row.payables.some((item) => item.allocated_amount > 0) && (
                                                        <option value="adjust">تعديل مرتبط بالمستحق مع حفظ السداد</option>
                                                    )}
                                                    {(row.order.supplier_id !== claim.lab_id ||
                                                        (row.order.issue_state && row.order.issue_state !== 'none')) && (
                                                        <option value="component">تحديد مكوّن تكلفة مستقل</option>
                                                    )}
                                                </select>
                                            </label>
                                        )}
                                </div>
                            );
                        })}
                    </div>

                    <div className="hidden overflow-hidden rounded-xl border border-surface-200 md:block">
                        <ResponsiveTable label="معاينة تنفيذ التكلفة والمستحقات">
                            <table className="w-full text-start text-sm">
                                <thead className="bg-surface-50 text-xs font-bold text-surface-600">
                                    <tr>
                                        {[
                                            'المريض',
                                            'الأوردر',
                                            'المطالبة / المقبول',
                                            'تكلفة المعمل / الأوردر',
                                            'التكلفة المقترحة',
                                            'المستحق / المخصص / المتبقي',
                                            'تغيير المستحق',
                                            'الحالة',
                                        ].map((label) => (
                                            <th key={label} className="p-3 text-start">
                                                {label}
                                            </th>
                                        ))}
                                    </tr>
                                </thead>
                                <tbody className="divide-y divide-surface-100">
                                    {rows.map((row) => {
                                        const isReady = readyIds.has(row.line.id);
                                        return (
                                            <tr key={row.line.id} className="align-top transition-colors hover:bg-surface-50/70">
                                                <td className="p-3 font-semibold text-surface-900">
                                                    {row.line.raw_text.patientName || '—'}
                                                </td>
                                                <td className="p-3 font-mono text-xs text-surface-600">
                                                    <bdi>
                                                        {row.order?.case_id ??
                                                            row.saved?.details.linkedCaseId ??
                                                            row.line.raw_text.candidates?.find(
                                                                (candidate) => candidate.orderId === row.orderId,
                                                            )?.caseId ??
                                                            '—'}
                                                    </bdi>
                                                </td>
                                                <td className="p-3 tabular-nums">
                                                    {formatEgp(row.line.claimed_amount, false)} /{' '}
                                                    {formatEgp(row.saved?.decided_amount, false)}
                                                </td>
                                                <td className="p-3 tabular-nums">
                                                    {formatEgp(row.effectiveLab, false)} /{' '}
                                                    {formatEgp(row.order?.cost, false)}
                                                </td>
                                                <td className="p-3 font-bold tabular-nums text-primary-700">
                                                    {formatEgp(row.target)}
                                                </td>
                                                <td className="p-3 tabular-nums text-xs">
                                                    {row.payables.length
                                                        ? row.payables.map((item, index) => (
                                                              <span key={index} className="block">
                                                                  {formatEgp(item.net_amount, false)} /{' '}
                                                                  {formatEgp(item.allocated_amount, false)} /{' '}
                                                                  {formatEgp(item.remaining_amount, false)}
                                                              </span>
                                                          ))
                                                        : '—'}
                                                </td>
                                                <td className="p-3 font-semibold tabular-nums">{formatEgp(row.payableDelta)}</td>
                                                <td className="p-3 text-xs">
                                                    {isReady ? (
                                                        <ClaimsBadge tone="emerald">جاهز</ClaimsBadge>
                                                    ) : (
                                                        <div className="space-y-1.5">
                                                            <ClaimsBadge tone={row.matched ? 'emerald' : row.target != null ? 'amber' : 'slate'}>
                                                                {row.matched ? 'مطابق' : row.target != null ? 'يحتاج قرار' : 'مراجعة'}
                                                            </ClaimsBadge>
                                                            <p className="text-surface-700">
                                                                {row.reason || 'أكثر من قرار تكلفة لنفس الأوردر.'}
                                                            </p>
                                                            {!row.grouped &&
                                                                !row.matched &&
                                                                row.order &&
                                                                row.target != null &&
                                                                row.effectiveLab !== row.target && (
                                                                    <label className="block font-semibold">
                                                                        المعالجة المقترحة
                                                                        <select
                                                                            className={claimsFieldClass + ' mt-1 min-h-9 py-1 text-xs'}
                                                                            value={treatments[row.line.id] ?? ''}
                                                                            onChange={(event) =>
                                                                                setTreatments((previous) => ({
                                                                                    ...previous,
                                                                                    [row.line.id]: event.target.value,
                                                                                }))
                                                                            }
                                                                        >
                                                                            <option value="">اختر للمعاينة</option>
                                                                            <option value="defer">تأجيل البند</option>
                                                                            {row.payables.some((item) => item.allocated_amount > 0) && (
                                                                                <option value="adjust">
                                                                                    تعديل مرتبط بالمستحق مع حفظ السداد
                                                                                </option>
                                                                            )}
                                                                            {(row.order.supplier_id !== claim.lab_id ||
                                                                                (row.order.issue_state &&
                                                                                    row.order.issue_state !== 'none')) && (
                                                                                <option value="component">
                                                                                    تحديد مكوّن تكلفة مستقل
                                                                                </option>
                                                                            )}
                                                                        </select>
                                                                    </label>
                                                                )}
                                                        </div>
                                                    )}
                                                </td>
                                            </tr>
                                        );
                                    })}
                                </tbody>
                            </table>
                        </ResponsiveTable>
                    </div>
                </>
            )}

            <p className="text-xs text-surface-500">
                الاختيارات مؤقتة للمعاينة. تنفيذ التكاليف والتعديلات المرتبطة بالسداد يحتاج مسار اعتماد مالي.
            </p>
        </div>
    );
}
