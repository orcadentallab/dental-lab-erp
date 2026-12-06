import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { OrderClaimLink } from '../../src/services/supabase/labClaims';
import {
    buildOrderClaimBadges,
    buildSupplierStatementDeepLink,
    formatClaimMonthBadge,
    parseStatementDeepLinkParams,
} from '../../src/lib/supplierStatementClaims';
import { reconcileSupplierAccount } from '../../src/lib/supplierAccountReconciliation';

const LAB_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_LAB_ID = '22222222-2222-4222-8222-222222222222';

function makeClaimLink(overrides: Partial<OrderClaimLink>): OrderClaimLink {
    return {
        orderId: 'ord-1',
        claimId: 'claim-1',
        labId: LAB_ID,
        period: '2026-11-01',
        claimStatus: 'reviewed',
        lineId: 'line-1',
        lineNo: 1,
        claimedAmount: 500,
        decidedAmount: 500,
        decision: 'accept',
        ...overrides,
    };
}

describe('Supplier statement claim badges', () => {
    it('shows Arabic claim month badge for a December-delivered order in a November claim', () => {
        const links = new Map<string, OrderClaimLink[]>([
            [
                'ord-dec-delivery',
                [
                    makeClaimLink({
                        orderId: 'ord-dec-delivery',
                        period: '2026-11-01',
                        lineNo: 4,
                    }),
                ],
            ],
        ]);

        const badges = buildOrderClaimBadges(links, LAB_ID).get('ord-dec-delivery');
        expect(badges).toHaveLength(1);
        expect(badges?.[0].monthName).toBe('نوفمبر');
        expect(badges?.[0].year).toBe('2026');
        expect(badges?.[0].accessibleLabel).toBe('مطالبة نوفمبر 2026');
    });

    it('omits badges for unlinked orders, rejected links, and other-lab links', () => {
        const links = new Map<string, OrderClaimLink[]>([
            ['ord-unlinked', []],
            [
                'ord-rejected',
                [makeClaimLink({ orderId: 'ord-rejected', decision: 'reject' })],
            ],
            [
                'ord-other-lab',
                [makeClaimLink({ orderId: 'ord-other-lab', labId: OTHER_LAB_ID })],
            ],
        ]);

        const badgeMap = buildOrderClaimBadges(links, LAB_ID);
        expect(badgeMap.has('ord-unlinked')).toBe(false);
        expect(badgeMap.has('ord-rejected')).toBe(false);
        expect(badgeMap.has('ord-other-lab')).toBe(false);
    });

    it('shows all applicable claim months, deduplicates same-month lines, and distinguishes years in accessible text', () => {
        const links = new Map<string, OrderClaimLink[]>([
            [
                'ord-multi',
                [
                    makeClaimLink({ orderId: 'ord-multi', claimId: 'c-2026', period: '2026-11-01', lineId: 'l1', lineNo: 1 }),
                    makeClaimLink({ orderId: 'ord-multi', claimId: 'c-2026', period: '2026-11-01', lineId: 'l2', lineNo: 2 }),
                    makeClaimLink({ orderId: 'ord-multi', claimId: 'c-2025', period: '2025-11-01', lineId: 'l3', lineNo: 7 }),
                ],
            ],
        ]);

        const badges = buildOrderClaimBadges(links, LAB_ID).get('ord-multi');
        expect(badges).toHaveLength(2);
        expect(badges?.[0].monthName).toBe('نوفمبر');
        expect(badges?.[0].accessibleLabel).toBe('مطالبة نوفمبر 2025');
        expect(badges?.[1].monthName).toBe('نوفمبر');
        expect(badges?.[1].accessibleLabel).toBe('مطالبة نوفمبر 2026');
        expect(badges?.[1].lineNos).toEqual([1, 2]);
        expect(formatClaimMonthBadge('invalid')).toBeNull();
    });

    it('hides badges and reconciliation from print and excludes badges from PDF statement HTML', () => {
        const accountsSource = readFileSync(
            resolve(process.cwd(), 'src/pages/Accounts.tsx'),
            'utf8'
        );
        const reconciliationSource = readFileSync(
            resolve(process.cwd(), 'src/components/finance/SupplierAccountReconciliation.tsx'),
            'utf8'
        );

        expect(accountsSource).toContain('nav, aside, header, .print-hidden { display: none!important; }');
        expect(accountsSource).toContain('print:hidden print-hidden');
        expect(reconciliationSource).toContain('print:hidden print-hidden');
        // PDF export maps individualStatement.items without claim badges
        expect(accountsSource).not.toContain('supplierClaimBadges.get(i.id)');
    });
});

describe('External-lab account reconciliation', () => {
    it('reconciles matching balances with zero difference and zero unexplained remainder', () => {
        const result = reconcileSupplierAccount({
            dateRange: { start: '', end: '' },
            statementEntering: 0,
            statementClosing: 400,
            statementOrders: [
                { id: 'o1', caseId: '101', patientName: 'أحمد', date: '2026-11-10', amount: 1000 },
            ],
            statementTransactions: [
                { id: 't1', date: '2026-11-15', amount: 600, description: 'سداد' },
            ],
            statementAdjustments: [],
            obligations: [
                {
                    id: 'obl1',
                    orderId: 'o1',
                    adjustmentId: null,
                    triggerType: 'external_lab_ready',
                    triggerDate: '2026-11-10',
                    grossAmount: 1000,
                    adjustmentAmount: 0,
                    netAmount: 1000,
                    allocatedAmount: 600,
                    remainingAmount: 400,
                    status: 'partially_paid',
                    source: 'order_lifecycle',
                    notes: null,
                },
            ],
            allocations: [
                {
                    id: 'alloc1',
                    paymentTransactionId: 't1',
                    obligationId: 'obl1',
                    allocatedAmount: 600,
                    allocationMethod: 'manual',
                    status: 'active',
                    allocatedAt: '2026-11-15T10:00:00Z',
                },
            ],
            credits: [],
            adjustmentApplications: [],
        });

        expect(result.isMatched).toBe(true);
        expect(result.closingDifference).toBe(0);
        expect(result.unexplainedRemainder).toBe(0);
    });

    it('explains unapplied cash once even when a linked account_credit exists', () => {
        const result = reconcileSupplierAccount({
            dateRange: { start: '', end: '' },
            statementEntering: 0,
            statementClosing: 400,
            statementOrders: [
                { id: 'o1', caseId: '101', date: '2026-11-10', amount: 1000 },
            ],
            statementTransactions: [
                { id: 't1', date: '2026-11-15', amount: 600, description: 'دفعة جزئية' },
            ],
            statementAdjustments: [],
            obligations: [
                {
                    id: 'obl1',
                    orderId: 'o1',
                    adjustmentId: null,
                    triggerType: 'external_lab_ready',
                    triggerDate: '2026-11-10',
                    grossAmount: 1000,
                    adjustmentAmount: 0,
                    netAmount: 1000,
                    allocatedAmount: 200,
                    remainingAmount: 800,
                    status: 'partially_paid',
                    source: 'order_lifecycle',
                    notes: null,
                },
            ],
            allocations: [
                {
                    id: 'alloc1',
                    paymentTransactionId: 't1',
                    obligationId: 'obl1',
                    allocatedAmount: 200,
                    allocationMethod: 'manual',
                    status: 'active',
                    allocatedAt: '2026-11-15T10:00:00Z',
                },
            ],
            credits: [
                {
                    id: 'cred1',
                    amount: 400,
                    remainingAmount: 400,
                    source: 'overpayment',
                    sourceTransactionId: 't1',
                    sourceAdjustmentId: null,
                    sourceObligationId: null,
                    status: 'active',
                    createdAt: '2026-11-15T10:00:00Z',
                },
            ],
            adjustmentApplications: [],
        });

        expect(result.statementClosing).toBe(400);
        expect(result.obligationsClosing).toBe(800);
        expect(result.closingDifference).toBe(-400);
        expect(result.explainedTotal).toBe(-400);
        expect(result.unexplainedRemainder).toBe(0);
        const unappliedCat = result.categories.find((c) => c.key === 'unapplied_payments');
        expect(unappliedCat?.impact).toBe(-400);
    });

    it('explains standalone supplier credit without double-counting', () => {
        const result = reconcileSupplierAccount({
            dateRange: { start: '', end: '' },
            statementEntering: 0,
            statementClosing: 1000,
            statementOrders: [
                { id: 'o1', caseId: '101', date: '2026-11-10', amount: 1000 },
            ],
            statementTransactions: [],
            statementAdjustments: [],
            obligations: [
                {
                    id: 'obl1',
                    orderId: 'o1',
                    adjustmentId: null,
                    triggerType: 'external_lab_ready',
                    triggerDate: '2026-11-10',
                    grossAmount: 1000,
                    adjustmentAmount: 0,
                    netAmount: 1000,
                    allocatedAmount: 0,
                    remainingAmount: 1000,
                    status: 'unpaid',
                    source: 'order_lifecycle',
                    notes: null,
                },
            ],
            allocations: [],
            credits: [
                {
                    id: 'cred-standalone',
                    amount: 350,
                    remainingAmount: 350,
                    source: 'supplier_credit',
                    sourceTransactionId: null,
                    sourceAdjustmentId: null,
                    sourceObligationId: null,
                    status: 'active',
                    createdAt: '2026-11-12T00:00:00Z',
                },
            ],
            adjustmentApplications: [],
        });

        expect(result.statementClosing).toBe(1000);
        expect(result.obligationsClosing).toBe(650);
        expect(result.closingDifference).toBe(350);
        expect(result.explainedTotal).toBe(350);
        expect(result.unexplainedRemainder).toBe(0);
    });

    it('counts partially applied adjustment credit once and preserves unexplained remainder when evidence is missing', () => {
        const appliedResult = reconcileSupplierAccount({
            dateRange: { start: '', end: '' },
            statementEntering: 0,
            statementClosing: 500,
            statementOrders: [
                { id: 'o1', caseId: '101', date: '2026-11-10', amount: 1000 },
            ],
            statementTransactions: [],
            statementAdjustments: [
                { id: 'adj1', date: '2026-11-12', amount: 500, type: 'charge', reason: 'خصم مرتجع' },
            ],
            obligations: [
                {
                    id: 'obl1',
                    orderId: 'o1',
                    adjustmentId: null,
                    triggerType: 'external_lab_ready',
                    triggerDate: '2026-11-10',
                    grossAmount: 1000,
                    adjustmentAmount: 0,
                    netAmount: 700,
                    allocatedAmount: 0,
                    remainingAmount: 700,
                    status: 'unpaid',
                    source: 'order_lifecycle',
                    notes: null,
                },
            ],
            allocations: [],
            credits: [
                {
                    id: 'cred-adj',
                    amount: 500,
                    remainingAmount: 200,
                    source: 'supplier_credit',
                    sourceTransactionId: null,
                    sourceAdjustmentId: 'adj1',
                    sourceObligationId: null,
                    status: 'active',
                    createdAt: '2026-11-12T00:00:00Z',
                },
            ],
            adjustmentApplications: [
                {
                    id: 'app1',
                    adjustmentId: 'adj1',
                    sourceAdjustmentIdSnapshot: 'adj1',
                    obligationId: 'obl1',
                    appliedAmount: 300,
                    status: 'active',
                    createdAt: '2026-11-12T00:00:00Z',
                },
            ],
        });

        expect(appliedResult.closingDifference).toBe(-200);
        expect(appliedResult.explainedTotal).toBe(-200);
        expect(appliedResult.unexplainedRemainder).toBe(0);

        // Drift in remainingAmount must surface as unexplainedRemainder
        const driftResult = reconcileSupplierAccount({
            dateRange: { start: '2026-11-01', end: '2026-11-30' },
            statementEntering: 200,
            statementClosing: 700,
            statementOrders: [
                { id: 'o0', caseId: '100', date: '2026-10-20', amount: 200 },
                { id: 'o1', caseId: '101', date: '2026-11-10', amount: 500 },
            ],
            statementTransactions: [
                { id: 't-dec', date: '2026-12-05', amount: 500, description: 'سداد ديسمبر' },
            ],
            statementAdjustments: [],
            obligations: [
                {
                    id: 'obl0',
                    orderId: 'o0',
                    adjustmentId: null,
                    triggerType: 'external_lab_ready',
                    triggerDate: '2026-10-20',
                    grossAmount: 200,
                    adjustmentAmount: 0,
                    netAmount: 200,
                    allocatedAmount: 0,
                    remainingAmount: 200,
                    status: 'unpaid',
                    source: 'order_lifecycle',
                    notes: null,
                },
                {
                    id: 'obl1',
                    orderId: 'o1',
                    adjustmentId: null,
                    triggerType: 'external_lab_ready',
                    triggerDate: '2026-11-10',
                    grossAmount: 500,
                    adjustmentAmount: 0,
                    netAmount: 500,
                    allocatedAmount: 500,
                    remainingAmount: 75, // corrupted drift (should be 0 before Dec payment is added back)
                    status: 'partially_paid',
                    source: 'order_lifecycle',
                    notes: null,
                },
            ],
            allocations: [
                {
                    id: 'alloc-dec',
                    paymentTransactionId: 't-dec',
                    obligationId: 'obl1',
                    allocatedAmount: 500,
                    allocationMethod: 'manual',
                    status: 'active',
                    allocatedAt: '2026-12-05T10:00:00Z',
                },
            ],
            credits: [],
            adjustmentApplications: [],
        });

        expect(driftResult.obligationsEntering).toBe(200);
        expect(driftResult.enteringDifference).toBe(0);
        expect(driftResult.obligationsClosing).toBe(775);
        expect(driftResult.closingDifference).toBe(-75);
        expect(driftResult.unexplainedRemainder).toBe(-75);
    });
});

describe('Directed supplier payments in an earlier statement period', () => {
    it('leaves cash unapplied at the cutoff when its allocation happens in a later period', () => {
        const result = reconcileSupplierAccount({
            dateRange: {start:'2026-11-01',end:'2026-11-30'},
            statementEntering:-250,
            statementClosing:50,
            statementOrders:[{id:'order',date:'2026-11-30',amount:300}],
            statementTransactions:[{id:'payment',date:'2026-10-28',amount:250}],
            statementAdjustments:[],
            obligations:[{
                id:'payable',orderId:'order',adjustmentId:null,triggerType:'external_lab_ready',
                triggerDate:'2026-11-30',grossAmount:300,adjustmentAmount:0,netAmount:300,allocatedAmount:250,
                remainingAmount:50,status:'partially_paid',source:'order_lifecycle',notes:null,
            }],
            allocations:[{
                id:'allocation',paymentTransactionId:'payment',obligationId:'payable',allocatedAmount:250,
                allocationMethod:'manual',status:'active',allocatedAt:'2026-11-30T22:15:00Z',directed:true,
            }],
            credits:[],
            adjustmentApplications:[],
        });

        expect(result.obligationsClosing).toBe(300);
        expect(result.closingDifference).toBe(-250);
        expect(result.unexplainedRemainder).toBe(0);
        expect(result.drilldown.transactions[0]).toMatchObject({allocatedInPeriod:0,allocatedAfterPeriod:250});
    });
});

describe('Deep-link parameter parsing for external-lab statements', () => {
    it('parses period, explicit dates, and reconcile flag', () => {
        const byPeriod = parseStatementDeepLinkParams(
            new URLSearchParams('tab=suppliers&mode=detail&entity=lab-1&period=2026-11&reconcile=1')
        );
        expect(byPeriod).toEqual({
            start: '2026-11-01',
            end: '2026-11-30',
            expandReconciliation: true,
            hasDateOverride: true,
        });

        const byDates = parseStatementDeepLinkParams(
            new URLSearchParams('start=2026-11-05&end=2026-11-20')
        );
        expect(byDates).toEqual({
            start: '2026-11-05',
            end: '2026-11-20',
            expandReconciliation: false,
            hasDateOverride: true,
        });

        const link = buildSupplierStatementDeepLink({
            supplierId: 'lab-1',
            period: '2026-11',
            reconcile: true,
        });
        expect(link).toBe('/accounts?tab=suppliers&mode=detail&entity=lab-1&period=2026-11&reconcile=1');
    });
});
