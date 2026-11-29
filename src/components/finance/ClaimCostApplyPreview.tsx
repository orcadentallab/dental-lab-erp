import { useEffect, useState } from 'react';
import { loadCostPreviewOrders, loadCostPreviewPayables, type Claim, type ClaimDecision, type ClaimLine } from '../../services/supabase/labClaims';
import { octoberOwnerCostPlan, type OctoberCostRow } from '../../lib/octoberOwnerCostPlan';

const money = (amount: number | null | undefined) => amount == null ? '—' : amount.toLocaleString('ar-EG');
function targetAmount(line: ClaimLine, decision: ClaimDecision | undefined) {
    if (line.raw_text.voidAtSource || decision?.decision === 'reject' || decision?.decision === 'query') return null;
    const details = decision?.details;
    if (details?.tryInAmount != null) return details.tryInAmount;
    if (details?.costDecision === 'correct_order' || details?.costDecision === 'agreed_amount'
        || details?.separateWork || line.raw_text.sourceCorrection) return decision?.decided_amount ?? null;
    if (line.raw_text.sourceLineNo != null) return decision?.decided_amount ?? null;
    return null;
}

export default function ClaimCostApplyPreview({claim, lab, lines, decisions}: {
    claim: Claim; lab: string; lines: ClaimLine[]; decisions: ClaimDecision[];
}) {
    const finalOctober = claim.period === '2026-10-01' ? octoberOwnerCostPlan[lab.trim().toLowerCase()] : undefined;
    if (finalOctober) return <OctoberPreview rows={finalOctober} lines={lines}/>;
    return <LiveCostPreview claim={claim} lines={lines} decisions={decisions}/>;
}

function OctoberPreview({rows,lines}: {rows:readonly OctoberCostRow[]; lines: ClaimLine[]}) {
    const labDelta = rows.reduce((sum,row) => sum + (row.newLab ?? row.oldLab) - row.oldLab,0);
    const orderDelta = rows.reduce((sum,row) => sum + (row.newOrder ?? row.oldOrder) - row.oldOrder,0);
    const payableDelta = rows.reduce((sum,row) => sum + row.payableDelta,0);
    return <div className="mt-3 space-y-3">
        <p>قرارات المالك النهائية لأكتوبر · القيم السابقة من النسخة المعزولة</p>
        {rows.length ? <>
            <p>{new Set(rows.map(row => row.caseId)).size} أوردر · فرق تكلفة المعمل {money(labDelta)} · فرق تكلفة الأوردر {money(orderDelta)} · فرق المستحق {money(payableDelta)} ج.م</p>
            <div className="overflow-x-auto"><table className="w-full text-sm">
                <thead><tr>{['المريض','الأوردر','القديم معمل / أوردر','الجديد معمل / أوردر','المستحق','الحالة'].map(label => <th key={label} className="p-2 text-start">{label}</th>)}</tr></thead>
                <tbody>{rows.map(row => <tr key={row.lineNo} className="border-t align-top">
                    <td className="p-2">{lines.find(line => line.line_no === row.lineNo)?.raw_text.patientName || '—'}</td>
                    <td className="p-2"><bdi>{row.caseId}</bdi></td>
                    <td className="p-2">{money(row.oldLab)} / {money(row.oldOrder)}</td>
                    <td className="p-2">{money(row.newLab ?? row.oldLab)} / {money(row.newOrder ?? row.oldOrder)}
                        {row.component != null && <span className="block">مكوّن مستقل {money(row.component)}</span>}</td>
                    <td className="p-2">{row.effect}</td>
                    <td className="p-2">{row.status === 'ready' ? 'READY · جاهز' : 'NEEDS DECISION · يحتاج قرار'}</td>
                </tr>)}</tbody>
            </table></div>
        </> : <p>المراجعة مكتملة بدون تغييرات مالية أو تعديلات على الأوردرات.</p>}
        <p className="text-sm text-slate-600">جاهز يعني أن قرار المالك محدد. المعاينة فقط حتى اعتماد مسار الترحيل بدون تخصيص تلقائي.</p>
    </div>;
}

function LiveCostPreview({claim,lines,decisions}: {claim: Claim; lines: ClaimLine[]; decisions: ClaimDecision[]}) {
    const [data,setData] = useState<{ key: string; orders: Awaited<ReturnType<typeof loadCostPreviewOrders>>; payables: Awaited<ReturnType<typeof loadCostPreviewPayables>> }>();
    const [failedKey,setFailedKey] = useState<string>();
    const [treatments,setTreatments] = useState<Record<string,string>>({});
    const orderKeys = [...new Set(lines.flatMap(line => {
        const saved = decisions.find(row => row.line_id === line.id);
        const key = line.matched_order_id ?? saved?.details.legacyOrderId ?? line.suggested_order_id;
        return key && /^[0-9a-f-]{36}$/i.test(key) ? [key] : [];
    }))].sort().join(',');
    useEffect(() => {
        let active = true;
        const keys = orderKeys ? orderKeys.split(',') : [];
        void Promise.all([loadCostPreviewOrders(keys),loadCostPreviewPayables(keys)])
            .then(([orders,payables]) => {if (active) setData({key:orderKeys,orders,payables});})
            .catch(() => {if (active) setFailedKey(orderKeys);});
        return () => {active = false;};
    },[orderKeys]);

    if (data?.key !== orderKeys) return <p role={failedKey === orderKeys ? 'alert' : 'status'}>{failedKey === orderKeys ? 'تعذر التحقق من التكلفة والمستحقات.' : 'جارٍ التحقق من التكلفة والمستحقات…'}</p>;
    const savedByLine = new Map(decisions.map(row => [row.line_id,row]));
    const rows = lines.filter(line => savedByLine.has(line.id) || line.match_status === 'zero_charge').map(line => {
        const saved = savedByLine.get(line.id);
        const orderId = line.matched_order_id ?? saved?.details.legacyOrderId ?? line.suggested_order_id;
        const order = orderId ? data.orders.get(orderId) : undefined;
        const payables = data.payables.filter(item => item.order_id === orderId);
        const target = targetAmount(line,saved);
        let reason = '';
        if (!reason && target == null) {
            reason = line.raw_text.voidAtSource ? 'ملغي في أصل المطالبة.'
                : saved?.decision === 'reject' ? 'استبعاد من المطالبة. راجع البند المقبول قبل أي تعديل للأوردر.'
                    : saved?.decision === 'query' ? 'قرار المبلغ غير محسوم أو يحتاج مراجعة مصدر الربط.'
                        : 'لا يوجد تعديل تكلفة محفوظ لهذا البند.';
        }
        if (!reason && (!order || order.is_deleted || !orderId)) reason = 'الأوردر المرتبط غير متاح في قاعدة البيانات الحالية.';
        if (!reason && !line.matched_order_id && !saved?.details.legacyOrderId) reason = 'أكّد ربط الأوردر قبل التنفيذ.';
        if (!reason && order?.supplier_id !== claim.lab_id) reason = 'معمل الأوردر مختلف. اعتمد طريقة فصل التراي إن عن الفاينال.';
        if (!reason && (order?.issue_state && order.issue_state !== 'none' || saved?.details.separateWork || saved?.details.tryInAmount)) {
            reason = 'حالة خاصة أو شغل مستقل. حدّد مكوّن التكلفة والمستحق أولًا.';
        }
        if (!reason && order?.lab_cost === target && order.cost === target) reason = 'التكلفة الحالية مطابقة.';
        if (!reason && payables.some(item => item.allocated_amount > 0)) reason = 'يوجد تخصيص سداد. اعتمد تعديلًا مرتبطًا بالمستحق يحفظ السداد ويمنع التوزيع التلقائي للفرق.';
        if (!reason && (payables.length !== 1 || payables[0].entity_id !== claim.lab_id)) reason = 'المستحق المقابل غير مؤكد.';
        const comparable = payables.length === 1 && payables[0].entity_id === claim.lab_id
            && !saved?.details.tryInAmount && !saved?.details.separateWork && (!order?.issue_state || order.issue_state === 'none');
        const payableDelta = comparable && target != null ? target - payables[0].net_amount : null;
        return {line,saved,order,orderId,payables,target,payableDelta,reason};
    });
    const ready = rows.filter(row => !row.reason && !rows.some(other => other !== row && other.orderId === row.orderId && other.target != null));
    const readyIds = new Set(ready.map(row => row.line.id));
    return <div className="mt-3 space-y-3">
        <p>جاهز للمعاينة {ready.length} · تغيير تكلفة الأوردرات {money(ready.reduce((sum,row) => sum + (row.target ?? 0) - (row.order?.cost ?? 0),0))} ج.م · تغيير المستحقات {money(ready.reduce((sum,row) => sum + (row.payableDelta ?? 0),0))} ج.م</p>
        <div className="overflow-x-auto"><table className="w-full text-start text-sm">
            <thead><tr>{['المريض','الأوردر','المطالبة / المقبول','تكلفة المعمل / الأوردر','التكلفة المقترحة','المستحق / المخصص / المتبقي','تغيير المستحق','الحالة'].map(label => <th key={label} className="p-2 text-start">{label}</th>)}</tr></thead>
            <tbody>{rows.map(row => <tr key={row.line.id} className="border-t align-top">
                <td className="p-2">{row.line.raw_text.patientName || '—'}</td>
                <td className="p-2"><bdi>{row.order?.case_id ?? row.saved?.details.linkedCaseId ?? row.line.raw_text.candidates?.find(candidate => candidate.orderId === row.orderId)?.caseId ?? '—'}</bdi></td>
                <td className="p-2">{money(row.line.claimed_amount)} / {money(row.saved?.decided_amount)}</td>
                <td className="p-2">{money(row.order?.lab_cost)} / {money(row.order?.cost)}</td>
                <td className="p-2">{money(row.target)}</td>
                <td className="p-2">{row.payables.length ? row.payables.map((item,index) => <span key={index} className="block">{money(item.net_amount)} / {money(item.allocated_amount)} / {money(item.remaining_amount)}</span>) : '—'}</td>
                <td className="p-2">{money(row.payableDelta)}</td>
                <td className="p-2">{readyIds.has(row.line.id) ? 'جاهز' : <>{row.target != null ? 'يحتاج قرار · ' : ''}{row.reason || 'أكثر من قرار تكلفة لنفس الأوردر.'}
                    {row.order && row.target != null && (row.order.lab_cost !== row.target || row.order.cost !== row.target) && <label className="mt-2 block">
                        المعالجة المقترحة
                        <select className="block w-full rounded border p-1" value={treatments[row.line.id] ?? ''}
                            onChange={event => setTreatments(previous => ({...previous,[row.line.id]:event.target.value}))}>
                            <option value="">اختر للمعاينة</option>
                            <option value="defer">تأجيل البند</option>
                            {row.payables.some(item => item.allocated_amount > 0) && <option value="adjust">تعديل مرتبط بالمستحق مع حفظ السداد</option>}
                            {(row.order.supplier_id !== claim.lab_id || row.order.issue_state && row.order.issue_state !== 'none') && <option value="component">تحديد مكوّن تكلفة مستقل</option>}
                        </select>
                    </label>}
                </>}</td>
            </tr>)}</tbody>
        </table></div>
        <p className="text-sm text-slate-600">الاختيارات مؤقتة للمعاينة. تنفيذ التكاليف والتعديلات المرتبطة بالسداد يحتاج مسار اعتماد مالي.</p>
    </div>;
}
