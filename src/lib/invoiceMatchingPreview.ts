/** Read-only pilot: ranking is evidence for review, never authority to post money. */
export interface InvoicePilotLine {
    id: string;
    supplierId: string;
    patientName: string | null;
    nameHints?: string[];
    date: string | null;
    amount: number | null;
    service: string | null;
    units: number | null;
    externalReference?: string;
    uncertainFields?: string[];
    includedTryIn?: boolean;
}

export interface InvoicePilotCase {
    id: string;
    caseId: string;
    supplierId: string;
    patientName: string;
    date: string | null;
    amount: number | null;
    services: string[];
    units: number | null;
    deleted?: boolean;
    verifiedExternalReferences?: string[];
    previouslyBilled?: boolean;
    issueState?: string | null;
}

export interface InvoicePilotCandidate {
    orderId: string;
    caseId: string;
    rankScore: number;
    reasons: string[];
    warnings: string[];
    amountDifference: number | null;
}

export function normalizeInvoiceName(value: string): string {
    return value.toLowerCase().normalize('NFKC')
        .replace(/[\u064B-\u065F\u0670\u0640]/g, '')
        .replace(/[أإآٱ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه')
        .replace(/[^\p{L}\p{N}]+/gu, ' ').trim().replace(/\s+/g, ' ');
}

function dayDistance(left: string | null, right: string | null): number | null {
    if (!left || !right) return null;
    const diff = Math.abs(Date.parse(left) - Date.parse(right)) / 86400000;
    return Number.isFinite(diff) ? diff : null;
}

function nameScore(left: string, right: string): number {
    const a = normalizeInvoiceName(left);
    const b = normalizeInvoiceName(right);
    if (!a || !b) return 0;
    if (a === b) return 50;
    const aa = a.split(' '), bb = b.split(' ');
    const overlap = aa.filter(token => bb.includes(token)).length;
    if (overlap === 0) return 0;
    return Math.round(30 * overlap / Math.max(aa.length, bb.length)) + (aa[0] === bb[0] ? 10 : 0);
}

function invoiceServiceKey(value: string): string {
    const normalized = normalizeInvoiceName(value);
    return normalized === 'زيركون' || normalized === 'zirconia' || /^zr\b/.test(normalized)
        ? 'zirconia' : normalized;
}

export function rankInvoiceLine(line: InvoicePilotLine, cases: InvoicePilotCase[]): InvoicePilotCandidate[] {
    return cases.filter(c => !c.deleted && c.supplierId === line.supplierId).flatMap(c => {
        const directName = nameScore(line.patientName || '', c.patientName);
        const hintName = Math.max(0, ...(line.nameHints || []).map(h => nameScore(h, c.patientName)));
        const reference = Boolean(line.externalReference && c.verifiedExternalReferences?.includes(line.externalReference));
        // Price or date alone must never manufacture an identity match.
        if (!reference && Math.max(directName, hintName) < 20) return [];
        let rankScore = reference ? 100 : Math.max(directName, hintName);
        const reasons: string[] = [reference ? 'verified_external_reference' : 'name_similarity'];
        const warnings: string[] = [];
        if (hintName > directName) warnings.push('manual_transliteration_hint');
        if (!reference) warnings.push('identity_not_verified');
        if (c.previouslyBilled) warnings.push('previously_billed');
        if (c.issueState && c.issueState !== 'none') warnings.push('order_issue_requires_financial_review');
        if (directName === 50 && normalizeInvoiceName(line.patientName || '').split(' ').length >= 2) reasons.push('exact_full_name');
        if (directName === 50) reasons.push('exact_name');
        if (line.uncertainFields?.length) warnings.push('source_fields_uncertain');
        const days = dayDistance(line.date, c.date);
        if (days === 0) reasons.push('same_date');
        if (days !== null && days <= 14) { rankScore += 10; reasons.push('near_date'); }
        if (days !== null && days > 31) warnings.push('date_far_apart');
        if (!c.services.length || c.units === null) warnings.push('missing_case_details');
        if (line.units !== null && c.units !== null) {
            if (line.units === c.units) { rankScore += 5; reasons.push('same_units'); }
            else warnings.push('different_units_or_stage');
        }
        const service = invoiceServiceKey(line.service || '');
        if (service && c.services.some(s => invoiceServiceKey(s) === service)) {
            rankScore += 5; reasons.push('same_service_label');
        }
        const freeModification = line.amount === 0 && normalizeInvoiceName(line.service || '') === 'modify';
        const amountDifference = !freeModification && line.amount !== null && c.amount !== null
            ? Math.round((line.amount - c.amount) * 100) / 100 : null;
        if (amountDifference === 0) { rankScore += 5; reasons.push('same_amount'); }
        else if (amountDifference !== null) warnings.push('amount_or_component_differs');
        if (line.includedTryIn) warnings.push('included_stage_not_whole_case_cost');
        if (freeModification) reasons.push('zero_charge_modification');
        return [{ orderId: c.id, caseId: c.caseId, rankScore, reasons, warnings, amountDifference }];
    }).sort((a, b) => b.rankScore - a.rankScore || a.caseId.localeCompare(b.caseId));
}

export function previewInvoiceMatches(lines: InvoicePilotLine[], cases: InvoicePilotCase[]) {
    const results = lines.map(line => {
        const ranked = rankInvoiceLine(line, cases);
        const warnings: string[] = [];
        return {
            lineId: line.id,
            status: ranked.length ? 'review_required' : 'no_candidate',
            ambiguous: ranked.length > 1 && ranked[0].rankScore - ranked[1].rankScore < 15,
            candidates: ranked.slice(0, 3),
            candidateCount: ranked.length,
            warnings,
        };
    });
    const uses = new Map<string, number>();
    for (const [index, result] of results.entries()) {
        const line = lines[index];
        if (line.includedTryIn && (line.amount === null || line.amount === 0)) continue;
        const id = result.candidates[0]?.orderId;
        if (id) uses.set(id, (uses.get(id) || 0) + 1);
    }
    for (const [index, result] of results.entries()) {
        const line = lines[index];
        const id = result.candidates[0]?.orderId;
        // May be legitimate try-in/final work: report a collision, do not call it fraud/duplicate.
        if (id && (uses.get(id) || 0) > 1) result.warnings.push('shared_top_candidate_requires_stage_review');
        const top = result.candidates[0];
        if (!top) continue;
        const freeModification = top.reasons.includes('zero_charge_modification');
        const safe = !result.ambiguous && !result.warnings.length && !top.warnings.some(w => ['previously_billed','source_fields_uncertain','different_units_or_stage','manual_transliteration_hint','order_issue_requires_financial_review'].includes(w));
        const exactSingleNameMatch = result.candidateCount === 1
            && ['exact_name', 'same_date', 'same_units', 'same_service_label'].every(reason => top.reasons.includes(reason));
        const identity = top.reasons.includes('verified_external_reference')
            || (top.reasons.includes('exact_full_name') && top.reasons.includes('near_date'))
            || exactSingleNameMatch;
        if (freeModification && !top.warnings.includes('source_fields_uncertain')) result.status = 'zero_charge';
        else if (!line.includedTryIn && safe && identity && top.amountDifference === 0) {
            result.status = 'matched';
            top.warnings = top.warnings.filter(warning => warning !== 'identity_not_verified');
        }
    }
    return { mode: 'preview_only' as const, approvedCount: 0, results };
}
