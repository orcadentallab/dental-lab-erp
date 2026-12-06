import { describe, expect, it } from 'vitest';
import { labMonthReadiness } from '../../src/lib/labMonthReadiness';

const reviewedMonth = {
    claimReviewed: true,
    unmatchedLines: 0,
    unclaimedOrders: 0,
    settlementCandidates: 0,
    ourBalance: 1250.5,
    labBalanceInput: '1250.50',
};

describe('lab month readiness', () => {
    it('can close a reviewed month with an outstanding balance', () => {
        expect(labMonthReadiness(reviewedMonth)).toMatchObject({
            claimDone: true, settlementDone: true, difference: 0, missing: [],
        });
    });

    it('lists each unresolved check once', () => {
        expect(labMonthReadiness({
            ...reviewedMonth, claimReviewed: false, unmatchedLines: 2, settlementCandidates: 1, labBalanceInput: '1000',
        })).toMatchObject({
            difference: 250.5,
            missing: ['مطابقة بنود المطالبة', 'تسوية الرصيد القديم'],
        });
    });

    it('requires the existing reviewed status after all lines are matched', () => {
        expect(labMonthReadiness({ ...reviewedMonth, claimReviewed: false }).missing).toEqual(['اعتماد مراجعة المطالبة']);
    });

    it('keeps balance comparison optional when a balance is missing or differs', () => {
        expect(labMonthReadiness({ ...reviewedMonth, ourBalance: 0, labBalanceInput: '' })).toMatchObject({
            balanceEntered: false, difference: null, missing: [],
        });
        expect(labMonthReadiness({ ...reviewedMonth, ourBalance: 0, labBalanceInput: '0' }).missing).toEqual([]);
        expect(labMonthReadiness({ ...reviewedMonth, ourBalance: undefined }).missing).toEqual([]);
        expect(labMonthReadiness({ ...reviewedMonth, labBalanceInput: '1000' })).toMatchObject({
            balanceEntered: true, difference: 250.5, missing: [],
        });
    });

    it('blocks month close while unclaimed orders remain, and unblocks once decided; old balance only blocks when candidates exist', () => {
        expect(labMonthReadiness({ ...reviewedMonth, unclaimedOrders: 3 })).toMatchObject({
            unclaimedDone: false,
            settlementDone: true,
            missing: ['حسم الأوردرات غير الواردة في المطالبة'],
        });
        expect(labMonthReadiness({ ...reviewedMonth, unclaimedOrders: 0, settlementCandidates: 0 }).missing).toEqual([]);
        expect(labMonthReadiness({ ...reviewedMonth, unclaimedOrders: undefined })).toMatchObject({
            unclaimedDone: false,
            missing: ['التحقق من الأوردرات غير الواردة في المطالبة'],
        });
    });
});
