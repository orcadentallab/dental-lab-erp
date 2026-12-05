export function labMonthReadiness({
    claimReviewed,
    unmatchedLines,
    unclaimedOrders,
    settlementCandidates,
    ourBalance,
    labBalanceInput,
}: {
    claimReviewed: boolean;
    unmatchedLines: number;
    unclaimedOrders?: number;
    settlementCandidates: number;
    ourBalance: number | undefined;
    labBalanceInput: string;
}) {
    const labBalance = labBalanceInput.trim() === '' ? NaN : Number(labBalanceInput);
    const balanceEntered = Number.isFinite(labBalance);
    const difference = ourBalance !== undefined && balanceEntered ? ourBalance - labBalance : null;
    const claimDone = claimReviewed && unmatchedLines === 0;
    const unclaimedDone = unclaimedOrders === 0;
    const settlementDone = settlementCandidates === 0;
    const missing: string[] = [];

    if (unmatchedLines > 0) missing.push('مطابقة بنود المطالبة');
    else if (!claimReviewed) missing.push('اعتماد مراجعة المطالبة');
    if (unclaimedOrders === undefined) missing.push('التحقق من الأوردرات غير الواردة في المطالبة');
    else if (unclaimedOrders > 0) missing.push('حسم الأوردرات غير الواردة في المطالبة');
    if (!settlementDone) missing.push('تسوية الرصيد القديم');
    if (ourBalance === undefined) missing.push('تحميل رصيدنا');
    if (!balanceEntered) missing.push('إدخال رصيد المعمل');
    if (difference !== null && difference !== 0) missing.push('تصفير فرق الرصيد');

    return { claimDone, unclaimedDone, settlementDone, balanceEntered, difference, missing };
}
