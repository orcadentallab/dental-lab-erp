import { useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, FileCheck2 } from 'lucide-react';
import {
    loadCostPreviewOrders,
    loadCostPreviewPayables,
    type Claim,
    type ClaimDecision,
    type ClaimLine,
} from '../../services/supabase/labClaims';
import { octoberOwnerCostPlan, type OctoberCostRow } from '../../lib/octoberOwnerCostPlan';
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
    if (line.raw_text.voidAtSource || decision?.decision === 'reject' || decision?.decision === 'query') return null;
    const details = decision?.details;
    if (details?.tryInAmount != null) return details.tryInAmount;
    if (
        details?.costDecision === 'correct_order' ||
        details?.costDecision === 'agreed_amount' ||
        details?.separateWork ||
        line.raw_text.sourceCorrection
    )
        return decision?.decided_amount ?? null;
    if (line.raw_text.sourceLineNo != null) return decision?.decided_amount ?? null;
    return null;
}

export default function ClaimCostApplyPreview({
    claim,
    lab,
    lines,
    decisions,
}: {
    claim: Claim;
    lab: string;
    lines: ClaimLine[];
    decisions: ClaimDecision[];
}) {
    const finalOctober = claim.period === '2026-10-01' ? octoberOwnerCostPlan[lab.trim().toLowerCase()] : undefined;
    if (finalOctober) return <OctoberPreview rows={finalOctober} lines={lines} />;
    return <LiveCostPreview claim={claim} lines={lines} decisions={decisions} />;
}

function OctoberPreview({ rows, lines }: { rows: readonly OctoberCostRow[]; lines: ClaimLine[] }) {
    const labDelta = rows.reduce((sum, row) => sum + (row.newLab ?? row.oldLab) - row.oldLab, 0);
    const orderDelta = rows.reduce((sum, row) => sum + (row.newOrder ?? row.oldOrder) - row.oldOrder, 0);
    const payableDelta = rows.reduce((sum, row) => sum + row.payableDelta, 0);

    return (
        <div className="mt-4 space-y-4 border-t border-surface-200/80 pt-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-sm font-bold text-surface-800">
                    قرارات المالك النهائية لأكتوبر · القيم السابقة من النسخة المعزولة
                </p>
                <ClaimsBadge tone="primary">{new Set(rows.map((row) => row.caseId)).size} أوردر</ClaimsBadge>
            </div>

            {rows.length ? (
                <>
                    <dl className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                        <ClaimsMetricTile
                            label="فرق تكلفة المعمل"
                            value={formatEgp(labDelta)}
                            tone={labDelta === 0 ? 'slate' : 'amber'}
                        />
                        <ClaimsMetricTile
                            label="فرق تكلفة الأوردر"
                            value={formatEgp(orderDelta)}
                            tone={orderDelta === 0 ? 'slate' : 'amber'}
                        />
                        <ClaimsMetricTile
                            label="فرق المستحق"
                            value={formatEgp(payableDelta)}
                            tone={payableDelta === 0 ? 'emerald' : 'primary'}
                        />
                    </dl>

                    <div className="space-y-2 md:hidden">
                        {rows.map((row) => {
                            const patient = lines.find((line) => line.line_no === row.lineNo)?.raw_text.patientName || '—';
                            return (
                                <div key={row.lineNo} className={claimsSubCardClass + ' space-y-2'}>
                                    <div className="flex items-start justify-between gap-2">
                                        <div>
                                            <p className="text-sm font-bold text-surface-900">{patient}</p>
                                            <bdi className="font-mono text-xs text-surface-500">{row.caseId}</bdi>
                                        </div>
                                        <ClaimsBadge tone={row.status === 'ready' ? 'emerald' : 'amber'}>
                                            {row.status === 'ready' ? 'جاهز' : 'يحتاج قرار'}
                                        </ClaimsBadge>
                                    </div>
                                    <div className="grid grid-cols-2 gap-2 text-xs">
                                        <div>
                                            <span className="text-surface-500">القديم (معمل/أوردر): </span>
                                            <strong className="tabular-nums">
                                                {formatEgp(row.oldLab, false)} / {formatEgp(row.oldOrder, false)}
                                            </strong>
                                        </div>
                                        <div>
                                            <span className="text-surface-500">الجديد (معمل/أوردر): </span>
                                            <strong className="tabular-nums">
                                                {formatEgp(row.newLab ?? row.oldLab, false)} /{' '}
                                                {formatEgp(row.newOrder ?? row.oldOrder, false)}
                                            </strong>
                                        </div>
                                    </div>
                                    {row.component != null && (
                                        <p className="text-xs font-semibold text-primary-700">
                                            مكوّن مستقل: {formatEgp(row.component)}
                                        </p>
                                    )}
                                    <p className="text-xs text-surface-600">المستحق: {row.effect}</p>
                                </div>
                            );
                        })}
                    </div>

                    <div className="hidden overflow-hidden rounded-xl border border-surface-200 md:block">
                        <ResponsiveTable label="معاينة قرارات أكتوبر">
                            <table className="w-full text-start text-sm">
                                <thead className="bg-surface-50 text-xs font-bold text-surface-600">
                                    <tr>
                                        {['المريض', 'الأوردر', 'القديم معمل / أوردر', 'الجديد معمل / أوردر', 'المستحق', 'الحالة'].map(
                                            (label) => (
                                                <th key={label} className="p-3 text-start">
                                                    {label}
                                                </th>
                                            ),
                                        )}
                                    </tr>
                                </thead>
                                <tbody className="divide-y divide-surface-100">
                                    {rows.map((row) => (
                                        <tr key={row.lineNo} className="align-top transition-colors hover:bg-surface-50/70">
                                            <td className="p-3 font-semibold text-surface-900">
                                                {lines.find((line) => line.line_no === row.lineNo)?.raw_text.patientName || '—'}
                                            </td>
                                            <td className="p-3 font-mono text-xs text-surface-600">
                                                <bdi>{row.caseId}</bdi>
                                            </td>
                                            <td className="p-3 tabular-nums">
                                                {formatEgp(row.oldLab, false)} / {formatEgp(row.oldOrder, false)}
                                            </td>
                                            <td className="p-3 tabular-nums">
                                                {formatEgp(row.newLab ?? row.oldLab, false)} /{' '}
                                                {formatEgp(row.newOrder ?? row.oldOrder, false)}
                                                {row.component != null && (
                                                    <span className="mt-0.5 block text-xs text-primary-700">
                                                        مكوّن مستقل {formatEgp(row.component)}
                                                    </span>
                                                )}
                                            </td>
                                            <td className="p-3 text-surface-700">{row.effect}</td>
                                            <td className="p-3">
                                                <ClaimsBadge tone={row.status === 'ready' ? 'emerald' : 'amber'}>
                                                    {row.status === 'ready' ? 'جاهز' : 'يحتاج قرار'}
                                                </ClaimsBadge>
                                            </td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </ResponsiveTable>
                    </div>
                </>
            ) : (
                <ClaimsEmptyState
                    title="المراجعة مكتملة بدون تغييرات مالية"
                    description="لا توجد تعديلات على الأوردرات أو المستحقات في هذه المطالبة."
                    icon={<FileCheck2 className="h-6 w-6" />}
                />
            )}

            <p className="text-xs text-surface-500">
                جاهز يعني أن قرار المالك محدد. المعاينة فقط حتى اعتماد مسار الترحيل بدون تخصيص تلقائي.
            </p>
        </div>
    );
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
    const rows = lines
        .filter((line) => savedByLine.has(line.id) || line.match_status === 'zero_charge')
        .map((line) => {
            const saved = savedByLine.get(line.id);
            const orderId = line.matched_order_id ?? saved?.details.legacyOrderId ?? line.suggested_order_id;
            const order = orderId ? data.orders.get(orderId) : undefined;
            const payables = data.payables.filter((item) => item.order_id === orderId);
            const target = targetAmount(line, saved);
            let reason = '';
            if (!reason && target == null) {
                reason = line.raw_text.voidAtSource
                    ? 'ملغي في أصل المطالبة.'
                    : saved?.decision === 'reject'
                      ? 'استبعاد من المطالبة. راجع البند المقبول قبل أي تعديل للأوردر.'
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
            if (
                !reason &&
                ((order?.issue_state && order.issue_state !== 'none') ||
                    saved?.details.separateWork ||
                    saved?.details.tryInAmount)
            ) {
                reason = 'حالة خاصة أو شغل مستقل. حدّد مكوّن التكلفة والمستحق أولًا.';
            }
            if (!reason && order?.lab_cost === target && order.cost === target) reason = 'التكلفة الحالية مطابقة.';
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
            const payableDelta = comparable && target != null ? target - payables[0].net_amount : null;
            return { line, saved, order, orderId, payables, target, payableDelta, reason };
        });

    const ready = rows.filter(
        (row) => !row.reason && !rows.some((other) => other !== row && other.orderId === row.orderId && other.target != null),
    );
    const readyIds = new Set(ready.map((row) => row.line.id));
    const orderCostDelta = ready.reduce((sum, row) => sum + (row.target ?? 0) - (row.order?.cost ?? 0), 0);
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
                                            tone={isReady ? 'emerald' : 'amber'}
                                            icon={
                                                isReady ? (
                                                    <CheckCircle2 className="h-3 w-3" />
                                                ) : (
                                                    <AlertTriangle className="h-3 w-3" />
                                                )
                                            }
                                        >
                                            {isReady ? 'جاهز' : 'يحتاج قرار'}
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
                                                {formatEgp(row.order?.lab_cost, false)} /{' '}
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
                                        row.order &&
                                        row.target != null &&
                                        (row.order.lab_cost !== row.target || row.order.cost !== row.target) && (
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
                                                    {formatEgp(row.order?.lab_cost, false)} /{' '}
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
                                                            <ClaimsBadge tone="amber">
                                                                {row.target != null ? 'يحتاج قرار' : 'مراجعة'}
                                                            </ClaimsBadge>
                                                            <p className="text-surface-700">
                                                                {row.reason || 'أكثر من قرار تكلفة لنفس الأوردر.'}
                                                            </p>
                                                            {row.order &&
                                                                row.target != null &&
                                                                (row.order.lab_cost !== row.target ||
                                                                    row.order.cost !== row.target) && (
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
