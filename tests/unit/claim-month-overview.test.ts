import { describe, expect, it } from 'vitest';
import {claimMonthStatus, claimMonthTotals, isClaimOverdue, isNoActivityMonth, previousClaimMonth, type MonthLabSummary} from '../../src/lib/claimMonthOverview';

const missing:MonthLabSummary = {
    lab_id:'lab', lab_name:'Sample', claim_id:null, claim_status:null,
    work_count:2,locked:false,claimed:null,accepted:0,paid:0,remaining:0,
};

describe('month-first claim overview',()=>{
    it('warns after the fifth of the next month in Cairo only if the lab has work',()=>{
        const before = new Date('2026-11-05T21:59:59Z');
        const after = new Date('2026-11-05T22:00:00Z');
        expect(isClaimOverdue(missing,'2026-10',before)).toBe(false);
        expect(isClaimOverdue(missing,'2026-10',after)).toBe(true);
        expect(isClaimOverdue({...missing,work_count:0},'2026-10',after)).toBe(false);
        expect(isClaimOverdue({...missing,claim_id:'claim'},'2026-10',after)).toBe(false);
        expect(isClaimOverdue({...missing,locked:true},'2026-10',after)).toBe(false);
    });

    it('defaults to the last completed month at the Cairo year boundary',()=>{
        expect(previousClaimMonth(new Date('2026-12-02T09:00:00Z'))).toBe('2026-11');
        expect(previousClaimMonth(new Date('2026-12-31T22:00:00Z'))).toBe('2026-12');
    });

    it('preserves claim review and close precedence over settlement, and sums piasters exactly',()=>{
        const paid:MonthLabSummary={...missing,claim_id:'claim',claim_status:'reviewed',claimed:1.19,accepted:1.02,paid:1.05,remaining:-0.03};
        expect(claimMonthStatus(missing)).toBe('missing');
        expect(claimMonthStatus({...paid,claim_status:'draft'})).toBe('reviewing');
        expect(claimMonthStatus({...paid,paid:0,remaining:1.02})).toBe('reviewed');
        expect(claimMonthStatus(paid)).toBe('paid');
        expect(claimMonthStatus({...paid,locked:true})).toBe('closed');
        expect(claimMonthTotals([paid,paid,missing])).toEqual({claimed:238,accepted:204,paid:210,remaining:-6});
    });

    it('marks a lab with no orders and no payments in the month as no_activity (OK / not needed)', () => {
        const noActivity: MonthLabSummary = { ...missing, work_count: 0, paid: 0 };
        const withPaymentOnly: MonthLabSummary = { ...missing, work_count: 0, paid: 500 };
        expect(isNoActivityMonth(noActivity)).toBe(true);
        expect(claimMonthStatus(noActivity)).toBe('no_activity');
        expect(isNoActivityMonth(withPaymentOnly)).toBe(false);
        expect(claimMonthStatus(withPaymentOnly)).toBe('missing');
    });
});
