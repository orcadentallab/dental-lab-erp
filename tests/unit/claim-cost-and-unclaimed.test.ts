import { describe, expect, it } from 'vitest';
import {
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
            adjustment_amount: 0,
        };
        const zeroCost = {
            issue_state: 'none',
            lab_cost: 0,
            rejected_lab_cost: null,
            adjustment_amount: 0,
        };
        expect(effectiveOrderLabCost(doctorRejected)).toBe(0);
        expect(effectiveOrderLabCost(zeroCost)).toBe(0);
    });

    it('applies obligation adjustments and returns 0 for cancelled/lab_rejected orders, null for deleted', () => {
        expect(effectiveOrderLabCost({ is_deleted: true, lab_cost: 700 })).toBeNull();
        expect(effectiveOrderLabCost({ issue_state: 'cancelled', lab_cost: 700 })).toBe(0);
        expect(effectiveOrderLabCost({ issue_state: 'lab_rejected', lab_cost: 700 })).toBe(0);
        expect(effectiveOrderLabCost({ issue_state: 'none', lab_cost: 1000, adjustment_amount: -150 })).toBe(850);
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
