import { describe, expect, it } from 'vitest';
import { normalizeInvoiceName, previewInvoiceMatches, rankInvoiceLine, type InvoicePilotCase, type InvoicePilotLine } from '../../src/lib/invoiceMatchingPreview';

const line: InvoicePilotLine = { id: 'l1', supplierId: 'lab1', patientName: 'ألف', date: '2026-10-31', amount: 960, service: 'Zirconia', units: 2 };
const candidate: InvoicePilotCase = { id: 'o1', caseId: 'c1', supplierId: 'lab1', patientName: 'الف', date: '2026-11-02', amount: 960, services: [], units: null };

describe('invoice matching read-only pilot', () => {
    it('matches a single stored name only with stronger corroboration', () => {
        const invoiceLine = { ...line, patientName: 'عينة', service: 'زيركون' };
        const order = { ...candidate, patientName: 'عينة', date: line.date, units: line.units, services: ['Zr Preshade'] };
        const status = (orders: InvoicePilotCase[]) => previewInvoiceMatches([invoiceLine], orders).results[0].status;
        expect(status([order])).toBe('matched');
        expect(status([{ ...order, services: ['Guide'] }])).toBe('review_required');
        expect(status([{ ...order, issueState: 'doctor_rejected' }])).toBe('review_required');
        expect(status([order, { ...order, id: 'another' }])).toBe('review_required');
    });
    it('holds a doctor return for financial review even with an exact name and amount', () => {
        const invoiceLine = { ...line, patientName: 'عينة باء' };
        const returnedCase = { ...candidate, patientName: 'عينة باء', issueState: 'doctor_rejected' };
        const [row] = previewInvoiceMatches([invoiceLine], [returnedCase]).results;
        expect(row.status).toBe('review_required');
        expect(row.candidates[0].warnings).toContain('order_issue_requires_financial_review');
    });
    it('matches a unique full name with equal money across months without requiring missing service details', () => {
        const l = { ...line, patientName: 'عينة جيم' };
        const c = { ...candidate, patientName: 'عينة جيم' };
        expect(previewInvoiceMatches([l], [c]).results[0].status).toBe('matched');
        expect(previewInvoiceMatches([l], [{ ...c, previouslyBilled: true }]).results[0].status).toBe('review_required');
        expect(previewInvoiceMatches([{ ...l, uncertainFields: ['amount'] }], [c]).results[0].status).toBe('review_required');
        expect(previewInvoiceMatches([l], [c, { ...c, id: 'other' }]).results[0].status).toBe('review_required');
    });
    it('separates a zero-charge modification from the full case price', () => {
        const preview = previewInvoiceMatches([{ ...line, amount: 0, service: 'Modify' }], [candidate]);
        expect(preview.results[0].status).toBe('zero_charge');
        expect(preview.results[0].candidates[0].amountDifference).toBeNull();
        expect(preview.approvedCount).toBe(0);
    });
    it('normalizes Arabic spelling without inventing a patient identity', () => {
        expect(normalizeInvoiceName('  إختبَارــ نهائى ')).toBe('اختبار نهائي');
        expect(normalizeInvoiceName('Alif')).not.toBe(normalizeInvoiceName('الف'));
    });
    it('does not match price alone, another supplier, or a deleted case', () => {
        expect(rankInvoiceLine(line, [{ ...candidate, patientName: 'دال' }, { ...candidate, supplierId: 'lab2' }, { ...candidate, deleted: true }])).toEqual([]);
    });
    it('retains cross-month candidates and exposes missing details', () => {
        const [result] = rankInvoiceLine(line, [candidate]);
        expect(result.reasons).toContain('near_date');
        expect(result.warnings).toContain('missing_case_details');
        expect(previewInvoiceMatches([line], [candidate]).approvedCount).toBe(0);
    });
    it('keeps unknown amounts unknown and does not turn them into zero', () => {
        expect(rankInvoiceLine({ ...line, amount: null }, [candidate])[0].amountDifference).toBeNull();
    });
    it('does not confuse included try-in with full case cost', () => {
        const [result] = rankInvoiceLine({ ...line, amount: 0, includedTryIn: true }, [candidate]);
        expect(result.warnings).toContain('included_stage_not_whole_case_cost');
        expect(result.amountDifference).toBe(-960);
    });
    it('flags ambiguous names and repeated candidate consumption', () => {
        const preview = previewInvoiceMatches([line, { ...line, id: 'l2' }], [candidate, { ...candidate, id: 'o2', caseId: 'c2' }]);
        expect(preview.results[0].ambiguous).toBe(true);
        expect(preview.results[0].warnings).toContain('shared_top_candidate_requires_stage_review');
    });
    it('requires a verified scoped reference, never compares external numbers to internal suffixes', () => {
        const l = { ...line, patientName: null, externalReference: '98765' };
        expect(rankInvoiceLine(l, [candidate])).toEqual([]);
        expect(rankInvoiceLine(l, [{ ...candidate, verifiedExternalReferences: ['98765'] }])[0].reasons).toContain('verified_external_reference');
    });
    it('labels transliteration as a manual hint and never auto-approves', () => {
        const preview = previewInvoiceMatches([{ ...line, patientName: 'Alif', nameHints: ['الف'] }], [candidate]);
        expect(preview.results[0].candidates[0].warnings).toContain('manual_transliteration_hint');
        expect(preview.results[0].status).toBe('review_required');
    });
    it('is deterministic and leaves its input unchanged', () => {
        const before = JSON.stringify([line, candidate]);
        expect(previewInvoiceMatches([line], [candidate])).toEqual(previewInvoiceMatches([line], [candidate]));
        expect(JSON.stringify([line, candidate])).toBe(before);
    });
});
