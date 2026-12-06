export interface ReconciliationStatementOrder {
    id: string;
    caseId?: string;
    patientName?: string;
    date: string;
    amount: number;
    status?: string;
}

export interface ReconciliationStatementTransaction {
    id: string;
    date: string;
    amount: number;
    description?: string;
    category?: string;
    status?: string;
}

export interface ReconciliationStatementAdjustment {
    id: string;
    date: string;
    amount: number;
    type: 'charge' | 'credit';
    reason?: string;
}

export interface ReconciliationObligation {
    id: string;
    orderId: string | null;
    adjustmentId: string | null;
    triggerType: string;
    triggerDate: string;
    grossAmount: number;
    adjustmentAmount: number;
    netAmount: number;
    allocatedAmount: number;
    remainingAmount: number;
    status: string;
    source: string;
    notes: string | null;
}

export interface ReconciliationAllocation {
    id: string;
    paymentTransactionId: string;
    obligationId: string;
    allocatedAmount: number;
    allocationMethod: string;
    status: string;
    allocatedAt: string;
    directed?: boolean;
}

export interface ReconciliationCredit {
    id: string;
    amount: number;
    remainingAmount: number;
    source: string;
    sourceTransactionId: string | null;
    sourceAdjustmentId: string | null;
    sourceObligationId: string | null;
    status: string;
    createdAt: string;
    metadata?: Record<string, unknown>;
}

export interface ReconciliationAdjustmentApplication {
    id: string;
    adjustmentId: string | null;
    sourceAdjustmentIdSnapshot: string;
    obligationId: string;
    appliedAmount: number;
    status: string;
    createdAt: string;
}

export type ReconciliationCategoryKey =
    | 'unapplied_payments'
    | 'payment_timing_allocations'
    | 'standalone_credits'
    | 'adjustments_and_credits'
    | 'order_obligation_differences';

export interface ReconciliationCategoryItem {
    id: string;
    date: string;
    label: string;
    subLabel?: string;
    amount: number;
    impact: number;
    kind: string;
}

export interface ReconciliationCategory {
    key: ReconciliationCategoryKey;
    title: string;
    description: string;
    impact: number;
    items: ReconciliationCategoryItem[];
}

export interface ReconciliationTransactionDrilldown {
    id: string;
    date: string;
    amount: number;
    description: string;
    allocatedInPeriod: number;
    allocatedAfterPeriod: number;
    unapplied: number;
    linkedCreditAmount: number;
}

export interface ReconciliationCreditDrilldown {
    id: string;
    date: string;
    source: string;
    amount: number;
    remainingAmount: number;
    classification: 'standalone' | 'linked_to_payment' | 'linked_to_adjustment';
    status: string;
}

export interface ReconciliationAdjustmentDrilldown {
    id: string;
    date: string;
    type: 'charge' | 'credit';
    amount: number;
    reason: string;
    appliedToObligations: number;
    unappliedRemainder: number;
}

export interface SupplierAccountReconciliationInput {
    dateRange: { start: string; end: string };
    statementEntering: number;
    statementClosing: number;
    statementOrders: ReconciliationStatementOrder[];
    statementTransactions: ReconciliationStatementTransaction[];
    statementAdjustments: ReconciliationStatementAdjustment[];
    obligations: ReconciliationObligation[];
    allocations: ReconciliationAllocation[];
    credits: ReconciliationCredit[];
    adjustmentApplications: ReconciliationAdjustmentApplication[];
}

export interface SupplierAccountReconciliationResult {
    dateRange: { start: string; end: string };
    statementEntering: number;
    statementClosing: number;
    obligationsEntering: number;
    obligationsClosing: number;
    enteringDifference: number;
    closingDifference: number;
    explainedTotal: number;
    unexplainedRemainder: number;
    isMatched: boolean;
    categories: ReconciliationCategory[];
    drilldown: {
        transactions: ReconciliationTransactionDrilldown[];
        credits: ReconciliationCreditDrilldown[];
        adjustments: ReconciliationAdjustmentDrilldown[];
    };
}

const EPSILON = 0.01;
const round2 = (n: number): number => Math.round((n + Number.EPSILON) * 100) / 100;
const dateOnly = (value?: string | null): string => (value || '').split('T')[0];
const cairoLedgerDate = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit', day: '2-digit',
});

function getCreditDate(credit: ReconciliationCredit): string {
    const metaDate = credit.metadata?.adjustmentDate;
    if (typeof metaDate === 'string' && metaDate.trim()) {
        return dateOnly(metaDate);
    }
    return dateOnly(credit.createdAt);
}

export function reconcileSupplierAccount(
    input: SupplierAccountReconciliationInput
): SupplierAccountReconciliationResult {
    const start = dateOnly(input.dateRange.start);
    const end = dateOnly(input.dateRange.end);
    const inClosingScope = (d: string) => !end || d <= end;

    const activeObligations = input.obligations.filter(
        (o) => o.status !== 'void' && o.status !== 'written_off'
    );
    const obligationById = new Map(activeObligations.map((o) => [o.id, o]));

    const activeAllocations = input.allocations.filter((a) => a.status === 'active');
    const activeAdjApps = input.adjustmentApplications.filter((a) => a.status === 'active');
    const activeCredits = input.credits.filter(
        (c) => c.status === 'active' || c.status === 'review'
    );

    const txById = new Map(
        input.statementTransactions.map((t) => [t.id, { ...t, date: dateOnly(t.date) }])
    );
    const adjById = new Map(
        input.statementAdjustments.map((a) => [a.id, { ...a, date: dateOnly(a.date) }])
    );

    const getAllocPayDate = (alloc: ReconciliationAllocation): string => {
        const paymentDate = txById.get(alloc.paymentTransactionId)?.date;
        const timestamp = new Date(alloc.allocatedAt);
        const applicationDate = Number.isFinite(timestamp.valueOf()) ? cairoLedgerDate.format(timestamp) : dateOnly(alloc.allocatedAt);
        if (!paymentDate || (alloc.directed && applicationDate > paymentDate)) return applicationDate;
        return paymentDate;
    };

    const getAdjAppDate = (app: ReconciliationAdjustmentApplication): string => {
        const adjId = app.adjustmentId || app.sourceAdjustmentIdSnapshot;
        const adj = adjId ? adjById.get(adjId) : undefined;
        return adj ? adj.date : dateOnly(app.createdAt);
    };

    // Group allocations and adjustment applications by obligationId
    const allocsByOblId = new Map<string, ReconciliationAllocation[]>();
    for (const alloc of activeAllocations) {
        const list = allocsByOblId.get(alloc.obligationId) ?? [];
        list.push(alloc);
        allocsByOblId.set(alloc.obligationId, list);
    }

    const adjAppsByOblId = new Map<string, ReconciliationAdjustmentApplication[]>();
    for (const app of activeAdjApps) {
        const list = adjAppsByOblId.get(app.obligationId) ?? [];
        list.push(app);
        adjAppsByOblId.set(app.obligationId, list);
    }

    const remainingAsOfClosing = (obl: ReconciliationObligation): number => {
        if (!end) return obl.remainingAmount;
        let rem = obl.remainingAmount;
        for (const alloc of allocsByOblId.get(obl.id) ?? []) {
            if (getAllocPayDate(alloc) > end) rem += alloc.allocatedAmount;
        }
        for (const app of adjAppsByOblId.get(obl.id) ?? []) {
            if (getAdjAppDate(app) > end) rem += app.appliedAmount;
        }
        return round2(rem);
    };

    const remainingBeforeStart = (obl: ReconciliationObligation): number => {
        if (!start) return 0;
        let rem = obl.remainingAmount;
        for (const alloc of allocsByOblId.get(obl.id) ?? []) {
            if (getAllocPayDate(alloc) >= start) rem += alloc.allocatedAmount;
        }
        for (const app of adjAppsByOblId.get(obl.id) ?? []) {
            if (getAdjAppDate(app) >= start) rem += app.appliedAmount;
        }
        return round2(rem);
    };

    // Standalone credits (counted ONCE: strictly no sourceTransactionId and no sourceAdjustmentId)
    const standaloneCredits = activeCredits.filter(
        (c) => c.sourceTransactionId === null && c.sourceAdjustmentId === null && c.remainingAmount > 0
    );

    const enteringStandaloneCredits = start
        ? standaloneCredits
              .filter((c) => getCreditDate(c) < start)
              .reduce((sum, c) => sum + c.remainingAmount, 0)
        : 0;

    const closingStandaloneCredits = standaloneCredits
        .filter((c) => inClosingScope(getCreditDate(c)))
        .reduce((sum, c) => sum + c.remainingAmount, 0);

    const enteringObligationsSum = start
        ? activeObligations
              .filter((o) => dateOnly(o.triggerDate) < start)
              .reduce((sum, o) => sum + remainingBeforeStart(o), 0)
        : 0;

    const closingObligationsSum = activeObligations
        .filter((o) => inClosingScope(dateOnly(o.triggerDate)))
        .reduce((sum, o) => sum + remainingAsOfClosing(o), 0);

    const obligationsEntering = round2(enteringObligationsSum - enteringStandaloneCredits);
    const obligationsClosing = round2(closingObligationsSum - closingStandaloneCredits);
    const enteringDifference = round2(input.statementEntering - obligationsEntering);
    const closingDifference = round2(input.statementClosing - obligationsClosing);

    // ── Disjoint Explanation Categories ─────────────────────────────────────────

    // 1. Unapplied payments
    const unappliedItems: ReconciliationCategoryItem[] = [];
    const allocsByTxId = new Map<string, ReconciliationAllocation[]>();
    for (const alloc of activeAllocations) {
        const list = allocsByTxId.get(alloc.paymentTransactionId) ?? [];
        list.push(alloc);
        allocsByTxId.set(alloc.paymentTransactionId, list);
    }

    const creditsByTxId = new Map<string, ReconciliationCredit[]>();
    for (const c of activeCredits) {
        if (c.sourceTransactionId) {
            const list = creditsByTxId.get(c.sourceTransactionId) ?? [];
            list.push(c);
            creditsByTxId.set(c.sourceTransactionId, list);
        }
    }

    const txDrilldown: ReconciliationTransactionDrilldown[] = [];
    for (const rawTx of input.statementTransactions) {
        const txDate = dateOnly(rawTx.date);
        if (!inClosingScope(txDate)) continue;
        const txAllocs = allocsByTxId.get(rawTx.id) ?? [];
        let allocatedInPeriod = 0;
        let allocatedAfterPeriod = 0;
        let totalAllocated = 0;

        for (const alloc of txAllocs) {
            totalAllocated += alloc.allocatedAmount;
            const obl = obligationById.get(alloc.obligationId);
            if (obl && inClosingScope(dateOnly(obl.triggerDate)) && inClosingScope(getAllocPayDate(alloc))) {
                allocatedInPeriod += alloc.allocatedAmount;
            } else {
                allocatedAfterPeriod += alloc.allocatedAmount;
            }
        }

        const unapplied = round2(rawTx.amount - totalAllocated);
        const linkedCreditAmount = round2(
            (creditsByTxId.get(rawTx.id) ?? []).reduce((s, c) => s + c.remainingAmount, 0)
        );

        txDrilldown.push({
            id: rawTx.id,
            date: txDate,
            amount: rawTx.amount,
            description: rawTx.description || 'سداد للمورد',
            allocatedInPeriod: round2(allocatedInPeriod),
            allocatedAfterPeriod: round2(allocatedAfterPeriod),
            unapplied,
            linkedCreditAmount,
        });

        if (Math.abs(unapplied) >= EPSILON) {
            unappliedItems.push({
                id: rawTx.id,
                date: txDate,
                label: rawTx.description || 'دفعة غير مخصصة',
                subLabel:
                    linkedCreditAmount > 0
                        ? `مربوط برصيد دائن (${linkedCreditAmount.toLocaleString('en-US')} ج.م) — محسوب مرة واحدة`
                        : undefined,
                amount: unapplied,
                impact: -unapplied,
                kind: 'unapplied_payment',
            });
        }
    }

    // 2. Payment timing / out-of-period allocations
    const timingItems: ReconciliationCategoryItem[] = [];
    for (const tx of txDrilldown) {
        if (Math.abs(tx.allocatedAfterPeriod) >= EPSILON) {
            timingItems.push({
                id: `after-${tx.id}`,
                date: tx.date,
                label: `${tx.description} (تخصيص بعد الفترة أو على التزام غير ظاهر فيها)`,
                amount: tx.allocatedAfterPeriod,
                impact: -tx.allocatedAfterPeriod,
                kind: 'allocated_after_period',
            });
        }
    }

    for (const alloc of activeAllocations) {
        const obl = obligationById.get(alloc.obligationId);
        if (!obl || !inClosingScope(dateOnly(obl.triggerDate))) continue;
        const payDate = getAllocPayDate(alloc);
        if (!inClosingScope(payDate)) continue;
        const tx = txById.get(alloc.paymentTransactionId);
        if (!tx || !inClosingScope(tx.date)) {
            timingItems.push({
                id: `missing-tx-${alloc.id}`,
                date: payDate,
                label: 'تخصيص على التزام بدون حركة سداد مطابقة في الفترة',
                amount: alloc.allocatedAmount,
                impact: alloc.allocatedAmount,
                kind: 'allocation_without_statement_tx',
            });
        }
    }

    // 3. Standalone supplier credits
    const standaloneCreditItems: ReconciliationCategoryItem[] = [];
    for (const c of standaloneCredits) {
        const cDate = getCreditDate(c);
        if (!inClosingScope(cDate)) continue;
        standaloneCreditItems.push({
            id: c.id,
            date: cDate,
            label: `رصيد دائن مستقل (${c.source})`,
            amount: c.remainingAmount,
            impact: c.remainingAmount,
            kind: 'standalone_credit',
        });
    }

    // 4. Adjustments & adjustment credits
    const adjustmentItems: ReconciliationCategoryItem[] = [];
    const adjAppsByAdjId = new Map<string, ReconciliationAdjustmentApplication[]>();
    for (const app of activeAdjApps) {
        const key = app.adjustmentId || app.sourceAdjustmentIdSnapshot;
        if (!key) continue;
        const list = adjAppsByAdjId.get(key) ?? [];
        list.push(app);
        adjAppsByAdjId.set(key, list);
    }

    const adjDrilldown: ReconciliationAdjustmentDrilldown[] = [];
    const matchedCreditAdjIds = new Set<string>();

    for (const rawAdj of input.statementAdjustments) {
        const adjDate = dateOnly(rawAdj.date);
        if (!inClosingScope(adjDate)) continue;

        if (rawAdj.type === 'charge') {
            const apps = adjAppsByAdjId.get(rawAdj.id) ?? [];
            let appliedInScope = 0;
            let appliedAfterPeriod = 0;

            for (const app of apps) {
                const obl = obligationById.get(app.obligationId);
                if (obl && inClosingScope(dateOnly(obl.triggerDate))) {
                    appliedInScope += app.appliedAmount;
                } else {
                    appliedAfterPeriod += app.appliedAmount;
                }
            }

            const unapplied = round2(rawAdj.amount - appliedInScope - appliedAfterPeriod);
            adjDrilldown.push({
                id: rawAdj.id,
                date: adjDate,
                type: rawAdj.type,
                amount: rawAdj.amount,
                reason: rawAdj.reason || 'تسوية خصم',
                appliedToObligations: round2(appliedInScope + appliedAfterPeriod),
                unappliedRemainder: unapplied,
            });

            if (Math.abs(appliedAfterPeriod) >= EPSILON) {
                adjustmentItems.push({
                    id: `adj-after-${rawAdj.id}`,
                    date: adjDate,
                    label: `${rawAdj.reason || 'تسوية'} (مطبقة على التزام بعد الفترة)`,
                    amount: appliedAfterPeriod,
                    impact: -appliedAfterPeriod,
                    kind: 'adjustment_applied_after_period',
                });
            }

            if (Math.abs(unapplied) >= EPSILON) {
                adjustmentItems.push({
                    id: `adj-unapplied-${rawAdj.id}`,
                    date: adjDate,
                    label: `${rawAdj.reason || 'تسوية خصم'} (غير مطبقة على التزام)`,
                    amount: unapplied,
                    impact: -unapplied,
                    kind: 'unapplied_adjustment',
                });
            }
        } else {
            // credit adjustment (increases owed to supplier)
            const obl = activeObligations.find(
                (o) => o.adjustmentId === rawAdj.id && inClosingScope(dateOnly(o.triggerDate))
            );
            if (obl) matchedCreditAdjIds.add(obl.id);
            const preAppNet = obl
                ? round2(
                      obl.netAmount +
                          (adjAppsByOblId.get(obl.id) ?? []).reduce(
                              (s, a) => s + a.appliedAmount,
                              0
                          )
                  )
                : 0;
            const diff = round2(rawAdj.amount - preAppNet);

            adjDrilldown.push({
                id: rawAdj.id,
                date: adjDate,
                type: rawAdj.type,
                amount: rawAdj.amount,
                reason: rawAdj.reason || 'تسوية إضافة',
                appliedToObligations: preAppNet,
                unappliedRemainder: diff,
            });

            if (Math.abs(diff) >= EPSILON) {
                adjustmentItems.push({
                    id: `adj-credit-${rawAdj.id}`,
                    date: adjDate,
                    label: `${rawAdj.reason || 'تسوية إضافة'} (${obl ? 'فرق مبلغ' : 'بدون التزام مقابل'})`,
                    amount: diff,
                    impact: diff,
                    kind: obl ? 'adjustment_amount_mismatch' : 'adjustment_missing_obligation',
                });
            }
        }
    }

    // Orderless obligations in scope without matching statement credit adjustment
    for (const obl of activeObligations) {
        if (obl.orderId !== null) continue;
        if (!inClosingScope(dateOnly(obl.triggerDate))) continue;
        if (matchedCreditAdjIds.has(obl.id)) continue;
        const preAppNet = round2(
            obl.netAmount +
                (adjAppsByOblId.get(obl.id) ?? []).reduce((s, a) => s + a.appliedAmount, 0)
        );
        if (Math.abs(preAppNet) >= EPSILON) {
            adjustmentItems.push({
                id: `orphan-obl-${obl.id}`,
                date: dateOnly(obl.triggerDate),
                label: obl.notes || `التزام تسوية بدون قيد مقابل (${obl.source})`,
                amount: preAppNet,
                impact: -preAppNet,
                kind: 'orphan_adjustment_obligation',
            });
        }
    }

    // 5. Order vs Obligation differences
    const orderDiffItems: ReconciliationCategoryItem[] = [];
    const stmtOrderById = new Map<string, { amount: number; date: string; caseId?: string; patientName?: string }>();
    for (const o of input.statementOrders) {
        const oDate = dateOnly(o.date);
        if (!inClosingScope(oDate)) continue;
        const prev = stmtOrderById.get(o.id);
        stmtOrderById.set(o.id, {
            amount: round2((prev?.amount ?? 0) + o.amount),
            date: prev?.date || oDate,
            caseId: o.caseId || prev?.caseId,
            patientName: o.patientName || prev?.patientName,
        });
    }

    const oblByOrderId = new Map<string, { preAppNet: number; date: string }>();
    for (const obl of activeObligations) {
        if (!obl.orderId) continue;
        const oblDate = dateOnly(obl.triggerDate);
        if (!inClosingScope(oblDate)) continue;
        const preAppNet = round2(
            obl.netAmount +
                (adjAppsByOblId.get(obl.id) ?? []).reduce((s, a) => s + a.appliedAmount, 0)
        );
        const prev = oblByOrderId.get(obl.orderId);
        oblByOrderId.set(obl.orderId, {
            preAppNet: round2((prev?.preAppNet ?? 0) + preAppNet),
            date: prev?.date || oblDate,
        });
    }

    const allOrderIds = new Set([...stmtOrderById.keys(), ...oblByOrderId.keys()]);
    for (const orderId of allOrderIds) {
        const stmt = stmtOrderById.get(orderId);
        const obl = oblByOrderId.get(orderId);
        const stmtAmt = stmt?.amount ?? 0;
        const oblAmt = obl?.preAppNet ?? 0;
        const diff = round2(stmtAmt - oblAmt);
        if (Math.abs(diff) >= EPSILON) {
            const labelBase = stmt?.caseId
                ? `حالة #${stmt.caseId}${stmt.patientName ? ` — ${stmt.patientName}` : ''}`
                : `حالة ${orderId.slice(0, 8)}`;
            const kind =
                oblAmt === 0
                    ? 'missing_obligation'
                    : stmtAmt === 0
                      ? 'orphan_obligation'
                      : 'amount_mismatch';
            orderDiffItems.push({
                id: orderId,
                date: stmt?.date || obl?.date || '',
                label: `${labelBase} (${kind === 'missing_obligation' ? 'بدون التزام' : kind === 'orphan_obligation' ? 'التزام غير ظاهر بالكشف' : 'فرق قيمة'})`,
                amount: diff,
                impact: diff,
                kind,
            });
        }
    }

    const categories: ReconciliationCategory[] = [
        {
            key: 'unapplied_payments',
            title: 'دفعات غير مخصصة',
            description: 'دفعات مسجلة في كشف الحساب ولم تُخصص بالكامل على التزامات مالية',
            impact: round2(unappliedItems.reduce((s, i) => s + i.impact, 0)),
            items: unappliedItems,
        },
        {
            key: 'payment_timing_allocations',
            title: 'فروق توقيت التخصيصات',
            description: 'تخصيصات دفعات على التزامات خارج الفترة أو بدون حركة سداد مطابقة',
            impact: round2(timingItems.reduce((s, i) => s + i.impact, 0)),
            items: timingItems,
        },
        {
            key: 'standalone_credits',
            title: 'أرصدة دائنة مستقلة',
            description: 'أرصدة دائنة للمعمل غير مرتبطة بدفعة أو تسوية في كشف الحساب',
            impact: round2(standaloneCreditItems.reduce((s, i) => s + i.impact, 0)),
            items: standaloneCreditItems,
        },
        {
            key: 'adjustments_and_credits',
            title: 'التسويات والأرصدة الدائنة',
            description: 'تسويات غير مطبقة أو مطبقة خارج الفترة أو فروق قيود التسوية',
            impact: round2(adjustmentItems.reduce((s, i) => s + i.impact, 0)),
            items: adjustmentItems,
        },
        {
            key: 'order_obligation_differences',
            title: 'فروق الحالات والالتزامات',
            description: 'حالات في الكشف بدون التزام مالي مقابل أو اختلاف في القيمة أو التاريخ',
            impact: round2(orderDiffItems.reduce((s, i) => s + i.impact, 0)),
            items: orderDiffItems,
        },
    ];

    const explainedTotal = round2(categories.reduce((s, c) => s + c.impact, 0));
    const unexplainedRemainder = round2(closingDifference - explainedTotal);
    const isMatched = Math.abs(enteringDifference) < EPSILON
        && Math.abs(closingDifference) < EPSILON && Math.abs(unexplainedRemainder) < EPSILON;

    const creditDrilldown: ReconciliationCreditDrilldown[] = activeCredits.map((c) => ({
        id: c.id,
        date: getCreditDate(c),
        source: c.source,
        amount: c.amount,
        remainingAmount: c.remainingAmount,
        classification: c.sourceTransactionId
            ? 'linked_to_payment'
            : c.sourceAdjustmentId
              ? 'linked_to_adjustment'
              : 'standalone',
        status: c.status,
    }));

    return {
        dateRange: { start, end },
        statementEntering: round2(input.statementEntering),
        statementClosing: round2(input.statementClosing),
        obligationsEntering,
        obligationsClosing,
        enteringDifference,
        closingDifference,
        explainedTotal,
        unexplainedRemainder,
        isMatched,
        categories,
        drilldown: {
            transactions: txDrilldown,
            credits: creditDrilldown,
            adjustments: adjDrilldown,
        },
    };
}
