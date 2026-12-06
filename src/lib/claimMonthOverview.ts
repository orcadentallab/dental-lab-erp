export const firstClaimMonth = '2026-10';

export interface MonthLabSummary {
    lab_id: string;
    lab_name: string;
    claim_id: string | null;
    claim_status: 'draft' | 'in_review' | 'reviewed' | null;
    work_count: number;
    locked: boolean;
    claimed: number | null;
    accepted: number;
    paid: number;
    remaining: number;
}

function cairoDate(now: Date) {
    return new Intl.DateTimeFormat('en-CA',{timeZone:'Africa/Cairo',year:'numeric',month:'2-digit',day:'2-digit'}).format(now);
}

export function previousClaimMonth(now: Date = new Date()) {
    const [year,month] = cairoDate(now).split('-').map(Number);
    return new Date(Date.UTC(year,month-2,1)).toISOString().slice(0,7);
}

export function isClaimOverdue(summary: MonthLabSummary, month: string, now: Date = new Date()) {
    const [year,monthNumber] = month.split('-').map(Number);
    const threshold = new Date(Date.UTC(year,monthNumber,6)).toISOString().slice(0,10);
    return !summary.claim_id && !summary.locked && summary.work_count>0 && cairoDate(now)>=threshold;
}

export function isNoActivityMonth(summary: MonthLabSummary) {
    return !summary.claim_id && !summary.locked && summary.work_count === 0 && summary.paid === 0;
}

export function claimMonthStatus(summary: MonthLabSummary) {
    if (summary.locked) return 'closed';
    if (isNoActivityMonth(summary)) return 'no_activity';
    if (!summary.claim_id) return 'missing';
    if (summary.claim_status!=='reviewed') return 'reviewing';
    if (summary.paid>0 && summary.remaining<=0) return 'paid';
    return 'reviewed';
}

export function claimMonthTotals(rows: MonthLabSummary[], uploadedClaimIds: ReadonlySet<string>) {
    const totals = {claimed:0,reconciled:0,accepted:0,paid:0,remaining:0};
    for (const row of rows) {
        const hasClaim = row.claim_id !== null && uploadedClaimIds.has(row.claim_id);
        if (!hasClaim && !row.locked) continue;

        const accepted = Math.round(row.accepted * 100);
        if (hasClaim) totals.claimed += Math.round((row.claimed ?? 0) * 100);
        else totals.reconciled += accepted;
        totals.accepted += accepted;
        totals.paid += Math.round(row.paid * 100);
        totals.remaining += Math.round(row.remaining * 100);
    }
    return totals;
}
