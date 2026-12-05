export type EffectiveCostOrderInput = {
    is_deleted?: boolean | null;
    isDeleted?: boolean | null;
    issue_state?: string | null;
    issueState?: string | null;
    production_status?: string | null;
    productionStatus?: string | null;
    status?: string | null;
    lab_cost?: number | null;
    labCost?: number | null;
    rejected_lab_cost?: number | null;
    rejectedLabCost?: number | null;
};

/**
 * Computes the unified effective lab cost for an order (after rejection and adjustments),
 * never falling back to the original list price on cancelled/rejected orders.
 * Requires `adjustmentTotal` (sum of active external-lab payable `adjustment_amount`)
 * so no caller can accidentally omit obligation adjustments.
 */
export function effectiveOrderLabCost(
    order: EffectiveCostOrderInput | null | undefined,
    adjustmentTotal: number | undefined,
): number | null | undefined {
    if (!order || adjustmentTotal === undefined || !Number.isFinite(adjustmentTotal)) return undefined;
    if (order.is_deleted || order.isDeleted) return null;

    const status = (order.status ?? '').toLowerCase();
    const prodStatus = (order.production_status ?? order.productionStatus ?? '').toLowerCase();
    const issueState = order.issue_state ?? order.issueState ?? null;
    const issueLower = (issueState ?? '').toLowerCase();

    if (
        status === 'cancelled' ||
        status === 'canceled' ||
        prodStatus === 'cancelled' ||
        prodStatus === 'canceled' ||
        issueLower === 'cancelled' ||
        issueLower === 'canceled' ||
        issueState === 'lab_rejected'
    ) {
        return 0;
    }

    const base =
        issueState === 'redo' || issueState === 'doctor_rejected'
            ? (order.rejected_lab_cost ?? order.rejectedLabCost ?? null)
            : (order.lab_cost ?? order.labCost ?? null);

    if (base === null || base === undefined) return null;

    return Math.max(0, Math.round((base + adjustmentTotal) * 100) / 100);
}

export function claimOrderCostDifference(
    orderCost: number | null | undefined,
    claimedAmount: number | null,
): number | null {
    if (orderCost == null || claimedAmount == null) return null;
    if (!Number.isFinite(orderCost) || !Number.isFinite(claimedAmount)) return null;
    return (Math.round(orderCost * 100) - Math.round(claimedAmount * 100)) / 100;
}

export type MultiLineOrderDecisionInput = {
    lineId: string;
    lineNo: number;
    orderId: string | null;
    caseId?: string | null;
    patient?: string | null;
    decision: 'accept' | 'adjust' | 'reject' | 'query';
    claimedAmount: number | null;
    decidedAmount: number | null;
    effectiveOrderCost: number | null | undefined;
};

export type MultiLineOrderMismatch = {
    lineId: string;
    lineNo: number;
    lineCount: number;
    orderId: string | null;
    caseId: string | null;
    patient: string | null;
    decided: number;
    system: number | null;
    reason: 'unlinked' | 'cost_differs';
};

/**
 * Evaluates per-order decided sums against each order's effective lab cost.
 * Multiple lines linked to the same order (e.g., 9,600 + 4,320 = 13,920) are summed
 * before comparing, with accept = claimed/decided, adjust = adjusted, reject = 0.
 */
export function evaluateOrderCostMismatches(lines: MultiLineOrderDecisionInput[]): MultiLineOrderMismatch[] {
    const mismatches: MultiLineOrderMismatch[] = [];
    const byOrder = new Map<string, MultiLineOrderDecisionInput[]>();

    for (const line of lines) {
        if (line.decision === 'query') continue;
        const lineDecided =
            line.decision === 'reject'
                ? 0
                : line.decision === 'accept'
                  ? (line.decidedAmount ?? line.claimedAmount)
                  : line.decidedAmount;

        if (!line.orderId) {
            if ((line.decision === 'accept' || line.decision === 'adjust') && lineDecided !== null) {
                mismatches.push({
                    lineId: line.lineId,
                    lineNo: line.lineNo,
                    lineCount: 1,
                    orderId: null,
                    caseId: null,
                    patient: line.patient ?? null,
                    decided: lineDecided,
                    system: null,
                    reason: 'unlinked',
                });
            }
            continue;
        }

        const list = byOrder.get(line.orderId) ?? [];
        list.push(line);
        byOrder.set(line.orderId, list);
    }

    for (const [orderId, group] of byOrder.entries()) {
        const hasPositiveDecision = group.some(
            (item) => (item.decision === 'accept' || item.decision === 'adjust') && (item.decidedAmount ?? item.claimedAmount) !== null,
        );
        if (!hasPositiveDecision) continue;

        const decidedSum = group.reduce((sum, item) => {
            if (item.decision === 'reject') return sum;
            const amt = item.decision === 'accept' ? (item.decidedAmount ?? item.claimedAmount ?? 0) : (item.decidedAmount ?? 0);
            return sum + amt;
        }, 0);

        const sorted = [...group].sort((a, b) => a.lineNo - b.lineNo);
        const first = sorted[0];
        const systemCost = first.effectiveOrderCost ?? null;
        const decidedPiasters = Math.round(decidedSum * 100);
        const systemPiasters = systemCost === null ? null : Math.round(systemCost * 100);

        if (systemPiasters === null || systemPiasters !== decidedPiasters) {
            mismatches.push({
                lineId: first.lineId,
                lineNo: first.lineNo,
                lineCount: group.length,
                orderId,
                caseId: first.caseId ?? null,
                patient: first.patient ?? null,
                decided: Math.round(decidedSum * 100) / 100,
                system: systemCost,
                reason: 'cost_differs',
            });
        }
    }

    return mismatches.sort((a, b) => a.lineNo - b.lineNo);
}

export function filterActiveUnclaimedOrders<T extends { orderId: string; cost: number | null | undefined }>(
    orders: T[],
    linkedSameMonthOrderIds: Set<string>,
    decidedOrderIds: Set<string>,
): T[] {
    return orders.filter(
        (order) =>
            (order.cost ?? 0) > 0 &&
            !linkedSameMonthOrderIds.has(order.orderId) &&
            !decidedOrderIds.has(order.orderId),
    );
}
