import type { OrderClaimLink } from '../services/supabase/labClaims';

const ARABIC_GREGORIAN_MONTHS = [
    'يناير',
    'فبراير',
    'مارس',
    'أبريل',
    'مايو',
    'يونيو',
    'يوليو',
    'أغسطس',
    'سبتمبر',
    'أكتوبر',
    'نوفمبر',
    'ديسمبر',
] as const;

export interface OrderClaimMonthBadge {
    periodKey: string;
    period: string;
    year: string;
    monthName: string;
    accessibleLabel: string;
    lineNos: number[];
    claimIds: string[];
}

export interface StatementDeepLinkState {
    start: string;
    end: string;
    expandReconciliation: boolean;
    hasDateOverride: boolean;
}

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const PERIOD_RE = /^(\d{4})-(\d{2})(?:-\d{2})?$/;

export function formatClaimMonthBadge(
    period: string
): { periodKey: string; year: string; monthName: string; accessibleLabel: string } | null {
    const match = PERIOD_RE.exec((period || '').trim());
    if (!match) return null;
    const year = match[1];
    const monthNum = Number(match[2]);
    if (!Number.isInteger(monthNum) || monthNum < 1 || monthNum > 12) return null;
    const monthName = ARABIC_GREGORIAN_MONTHS[monthNum - 1];
    const periodKey = `${year}-${match[2]}`;
    return {
        periodKey,
        year,
        monthName,
        accessibleLabel: `مطالبة ${monthName} ${year}`,
    };
}

export function buildOrderClaimBadges(
    linksByOrderId: Map<string, OrderClaimLink[]>,
    supplierId: string
): Map<string, OrderClaimMonthBadge[]> {
    const result = new Map<string, OrderClaimMonthBadge[]>();
    if (!supplierId) return result;

    for (const [orderId, links] of linksByOrderId.entries()) {
        const byPeriod = new Map<string, OrderClaimMonthBadge>();
        for (const link of links) {
            if (link.labId !== supplierId) continue;
            if (link.decision === 'reject') continue;
            const formatted = formatClaimMonthBadge(link.period);
            if (!formatted) continue;

            const existing = byPeriod.get(formatted.periodKey);
            if (existing) {
                if (!existing.lineNos.includes(link.lineNo)) {
                    existing.lineNos.push(link.lineNo);
                    existing.lineNos.sort((a, b) => a - b);
                }
                if (!existing.claimIds.includes(link.claimId)) {
                    existing.claimIds.push(link.claimId);
                }
            } else {
                byPeriod.set(formatted.periodKey, {
                    periodKey: formatted.periodKey,
                    period: link.period,
                    year: formatted.year,
                    monthName: formatted.monthName,
                    accessibleLabel: formatted.accessibleLabel,
                    lineNos: [link.lineNo],
                    claimIds: [link.claimId],
                });
            }
        }

        if (byPeriod.size > 0) {
            const sorted = Array.from(byPeriod.values()).sort((a, b) =>
                a.periodKey.localeCompare(b.periodKey)
            );
            result.set(orderId, sorted);
        }
    }

    return result;
}

function monthPeriodToRange(period: string): { start: string; end: string } | null {
    const match = PERIOD_RE.exec((period || '').trim());
    if (!match) return null;
    const year = Number(match[1]);
    const month = Number(match[2]);
    if (!Number.isInteger(year) || !Number.isInteger(month) || month < 1 || month > 12) return null;
    const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
    return {
        start: `${match[1]}-${match[2]}-01`,
        end: `${match[1]}-${match[2]}-${String(lastDay).padStart(2, '0')}`,
    };
}

export function parseStatementDeepLinkParams(params: URLSearchParams): StatementDeepLinkState {
    const rawPeriod = params.get('period') || '';
    const periodRange = rawPeriod ? monthPeriodToRange(rawPeriod) : null;

    const rawStart = params.get('start') || '';
    const rawEnd = params.get('end') || '';
    const validStart = ISO_DATE_RE.test(rawStart) ? rawStart : '';
    const validEnd = ISO_DATE_RE.test(rawEnd) ? rawEnd : '';

    const start = validStart || periodRange?.start || '';
    const end = validEnd || periodRange?.end || '';
    const hasDateOverride = Boolean(validStart || validEnd || periodRange);

    const reconcileParam = (params.get('reconcile') || '').trim().toLowerCase();
    const expandReconciliation = reconcileParam === '1' || reconcileParam === 'true';

    return {
        start,
        end,
        expandReconciliation,
        hasDateOverride,
    };
}

export function buildSupplierStatementDeepLink(input: {
    supplierId: string;
    period?: string;
    start?: string;
    end?: string;
    reconcile?: boolean;
}): string {
    const params = new URLSearchParams();
    params.set('tab', 'suppliers');
    params.set('mode', 'detail');
    params.set('entity', input.supplierId);
    if (input.period) params.set('period', input.period);
    if (input.start) params.set('start', input.start);
    if (input.end) params.set('end', input.end);
    if (input.reconcile) params.set('reconcile', '1');
    return `/accounts?${params.toString()}`;
}
