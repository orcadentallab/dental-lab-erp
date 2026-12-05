import type { ClaimsTone } from '../components/finance/claimsUiTokens';

export const claimLineStatuses = {
    linkedPending: { label: 'تم الربط · المبلغ بانتظار القرار', tone: 'blue' },
    linkedMissingAmount: { label: 'تم الربط · مبلغ المطالبة غير مسجل', tone: 'blue' },
    acceptedBelowClaim: { label: 'المقبول أقل من المطالبة', tone: 'amber' },
    acceptedAboveClaim: { label: 'المقبول أعلى من المطالبة', tone: 'amber' },
    rejected: { label: 'مرفوض', tone: 'red' },
    conflicting: { label: 'راجع التكرار', tone: 'red' },
    exact: { label: 'مطابق تمامًا · بانتظار الربط', tone: 'emerald' },
    manualReview: { label: 'مراجعة يدوية', tone: 'amber' },
    undelivered: { label: 'التسليم غير مسجل', tone: 'red' },
    noMatch: { label: 'لا يوجد تطابق', tone: 'amber' },
    pending: { label: 'يحتاج مراجعة', tone: 'amber' },
    matched: { label: 'مطابق · المبلغ مقبول', tone: 'emerald' },
    reviewed: { label: 'تمت المراجعة', tone: 'emerald' },
    freePending: { label: 'مقترح: بند بلا مقابل', tone: 'amber' },
    freeResolved: { label: 'بند بلا مقابل · تم الحسم', tone: 'emerald' },
    void: { label: 'مشطوب · خارج الإجمالي', tone: 'slate' },
} satisfies Record<string, { label: string; tone: ClaimsTone }>;

export type ClaimLineStatus = keyof typeof claimLineStatuses;

export function isClaimLineStatus(value: string): value is ClaimLineStatus {
    return Object.hasOwn(claimLineStatuses, value);
}

export function getClaimLineStatus({
    claimed, accepted, linked, voidAtSource, freeModification, noCharge, rejected,
    conflict, exact, manualReview, hasNoMatch, equalCost, undelivered,
}: {
    claimed: number | null;
    accepted: number | null;
    linked: boolean;
    voidAtSource?: boolean;
    freeModification: boolean;
    noCharge?: boolean;
    rejected: boolean;
    conflict: boolean;
    exact: boolean;
    manualReview: boolean;
    hasNoMatch: boolean;
    equalCost: boolean;
    undelivered?: boolean;
}): ClaimLineStatus {
    if (voidAtSource) return 'void';
    if (freeModification) return noCharge ? 'freeResolved' : 'freePending';
    if (rejected) return 'rejected';
    if (undelivered) return 'undelivered';
    if (accepted !== null) {
        if (claimed !== null && accepted < claimed) return 'acceptedBelowClaim';
        if (claimed !== null && accepted > claimed) return 'acceptedAboveClaim';
        return equalCost ? 'matched' : 'reviewed';
    }
    if (linked) return claimed === null ? 'linkedMissingAmount' : 'linkedPending';
    if (conflict) return 'conflicting';
    if (exact) return 'exact';
    if (manualReview) return 'manualReview';
    if (hasNoMatch) return 'noMatch';
    return 'pending';
}
