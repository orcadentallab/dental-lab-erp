export interface RepeatReviewLine {
    id: string;
    supplierId: string;
    orderId?: string;
    amount: number | null;
    acceptedAmount?: number;
    separateWork?: boolean;
    held?: boolean;
}

/** Groups competing charges only within the supplied claim. Free, rejected and separate work do not compete. */
export function groupCompetingInvoiceLines<T extends RepeatReviewLine>(lines: T[]): T[][] {
    const groups = new Map<string, T[]>();
    for (const line of lines) {
        if (!line.orderId || line.amount === null || line.amount <= 0 || line.acceptedAmount === 0 || line.separateWork) continue;
        const key = JSON.stringify([line.supplierId, line.orderId]);
        const group = groups.get(key) ?? [];
        group.push(line);
        groups.set(key, group);
    }
    return [...groups.values()].filter(group => group.length > 1);
}

/** A proposal for explicit review. A matching price alone is never evidence that the other line is invalid. */
export function suggestInvoiceRepeatResolution<T extends RepeatReviewLine>(group: T[], expectedAmount: number | null) {
    if (group.length !== 2 || expectedAmount === null || group.some(line => line.held)) return null;
    const matches = group.filter(line => line.amount === expectedAmount);
    if (matches.length !== 1) return null;
    const keep = matches[0];
    const other = group.find(line => line.id !== keep.id);
    if (!other || (other.acceptedAmount ?? 0) > 0
        || (keep.acceptedAmount !== undefined && keep.acceptedAmount !== expectedAmount)) return null;
    return { keep, other };
}
