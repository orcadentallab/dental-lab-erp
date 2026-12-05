import { describe, expect, it } from 'vitest';
import {
    claimOrderCostDifference,
    effectiveOrderLabCost,
    evaluateOrderCostMismatches,
    filterActiveUnclaimedOrders,
} from '../../src/lib/claimCostMatching';

describe('unified effective lab cost', () => {
    it('returns rejected_lab_cost (0) for doctor_rejected orders instead of original list price (500)', () => {
        const doctorRejected = {
            issue_state: 'doctor_rejected',
            lab_cost: 500,
            rejected_lab_cost: 0,
        };
        const zeroCost = {
            issue_state: 'none',
            lab_cost: 0,
            rejected_lab_cost: null,
        };
        expect(effectiveOrderLabCost(doctorRejected, 0)).toBe(0);
        expect(effectiveOrderLabCost(zeroCost, 0)).toBe(0);
    });

    it('returns undefined when adjustment total is unavailable, 1000 for verified 0, and 850 for verified -150', () => {
        const order = { issue_state: 'none', lab_cost: 1000 };
        expect(effectiveOrderLabCost(order, undefined)).toBeUndefined();
        expect(effectiveOrderLabCost(order, 0)).toBe(1000);
        expect(effectiveOrderLabCost(order, -150)).toBe(850);
    });

    it('applies obligation adjustments (1000 - 150 = 850) and returns 0 for cancelled/lab_rejected, null for deleted', () => {
        expect(effectiveOrderLabCost({ is_deleted: true, lab_cost: 700 }, 0)).toBeNull();
        expect(effectiveOrderLabCost({ issue_state: 'cancelled', lab_cost: 700 }, 0)).toBe(0);
        expect(effectiveOrderLabCost({ issue_state: 'lab_rejected', lab_cost: 700 }, 0)).toBe(0);
        const adjusted = effectiveOrderLabCost({ issue_state: 'none', lab_cost: 1000 }, -150);
        expect(adjusted).toBe(850);
        expect(
            evaluateOrderCostMismatches([
                {
                    lineId: 'l-adj-1',
                    lineNo: 1,
                    orderId: 'ord-1000',
                    caseId: 'CASE-1000',
                    patient: 'Patient',
                    decision: 'accept',
                    claimedAmount: 1000,
                    decidedAmount: 1000,
                    effectiveOrderCost: adjusted,
                },
            ]),
        ).toHaveLength(1);
        expect(
            evaluateOrderCostMismatches([
                {
                    lineId: 'l-adj-2',
                    lineNo: 1,
                    orderId: 'ord-1000',
                    caseId: 'CASE-1000',
                    patient: 'Patient',
                    decision: 'adjust',
                    claimedAmount: 1000,
                    decidedAmount: 850,
                    effectiveOrderCost: adjusted,
                },
            ]),
        ).toEqual([]);
    });
});

describe('claim line order cost difference', () => {
    it.each([
        [550, 500, 50],
        [450, 500, -50],
        [0, 500, -500],
        [500, 500, 0],
        [501.11, 500.89, 0.22],
        [null, 500, null],
        [undefined, 500, null],
        [500, null, null],
    ])('compares %s to the claimed amount %s', (orderCost, claimedAmount, difference) => {
        expect(claimOrderCostDifference(orderCost, claimedAmount)).toBe(difference);
    });
});

describe('unclaimed orders filtering', () => {
    it('excludes 0-cost orders, same-month linked orders (even rejected), and decided orders', () => {
        const orders = [
            { orderId: 'o-zero', cost: 0 },
            { orderId: 'o-linked-same-month', cost: 500 },
            { orderId: 'o-decided', cost: 800 },
            { orderId: 'o-open', cost: 1200 },
        ];
        const result = filterActiveUnclaimedOrders(
            orders,
            new Set(['o-linked-same-month']),
            new Set(['o-decided']),
        );
        expect(result.map((item) => item.orderId)).toEqual(['o-open']);
    });
});

describe('multi-line order cost matching', () => {
    it('accepts matched sum across multiple linked lines (e.g. 6005-260810-505: 9600 + 4320 = 13920)', () => {
        const mismatches = evaluateOrderCostMismatches([
            {
                lineId: 'l1',
                lineNo: 1,
                orderId: 'order-6005',
                caseId: '6005-260810-505',
                patient: 'Patient A',
                decision: 'accept',
                claimedAmount: 9600,
                decidedAmount: 9600,
                effectiveOrderCost: 13920,
            },
            {
                lineId: 'l2',
                lineNo: 2,
                orderId: 'order-6005',
                caseId: '6005-260810-505',
                patient: 'Patient A',
                decision: 'adjust',
                claimedAmount: 5000,
                decidedAmount: 4320,
                effectiveOrderCost: 13920,
            },
        ]);
        expect(mismatches).toEqual([]);
    });

    it('flags a mismatch when the sum of linked lines differs from effective order cost (reject = 0)', () => {
        const mismatches = evaluateOrderCostMismatches([
            {
                lineId: 'l1',
                lineNo: 1,
                orderId: 'order-6005',
                caseId: '6005-260810-505',
                patient: 'Patient A',
                decision: 'accept',
                claimedAmount: 9600,
                decidedAmount: 9600,
                effectiveOrderCost: 13920,
            },
            {
                lineId: 'l2',
                lineNo: 2,
                orderId: 'order-6005',
                caseId: '6005-260810-505',
                patient: 'Patient A',
                decision: 'reject',
                claimedAmount: 4320,
                decidedAmount: 0,
                effectiveOrderCost: 13920,
            },
        ]);
        expect(mismatches).toHaveLength(1);
        expect(mismatches[0]).toMatchObject({
            caseId: '6005-260810-505',
            lineCount: 2,
            decided: 9600,
            system: 13920,
            reason: 'cost_differs',
        });
    });
});
