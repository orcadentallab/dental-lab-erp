import { expect, it } from 'vitest';
import { groupCompetingInvoiceLines, suggestInvoiceRepeatResolution } from '../../src/lib/invoiceRepeatReview';

const base = { supplierId: 'lab', orderId: 'order' };
const full = { ...base, id: 'first', amount: 800 };
const extra = { ...base, id: 'second', amount: 400 };

it('groups any overlapping amounts and excludes rejected or separate work', () => {
    const independent = { ...extra, id: 'third', separateWork: true };
    const rejected = { ...extra, id: 'fourth', acceptedAmount: 0 };
    expect(groupCompetingInvoiceLines([full, extra, independent, rejected])).toEqual([[full, extra]]);
    expect(groupCompetingInvoiceLines([full, independent, rejected])).toEqual([]);
    expect(groupCompetingInvoiceLines([full, { ...extra, supplierId: 'different' }])).toEqual([]);
});

it('suggests a unique matching line but holds equal-price or already accepted exceptions', () => {
    expect(suggestInvoiceRepeatResolution([full, extra], 800)).toEqual({ keep: full, other: extra });
    expect(suggestInvoiceRepeatResolution([full, { ...extra, amount: 800 }], 800)).toBeNull();
    expect(suggestInvoiceRepeatResolution([full, { ...extra, acceptedAmount: 400 }], 800)).toBeNull();
    expect(suggestInvoiceRepeatResolution([full, { ...extra, held: true }], 800)).toBeNull();
});
