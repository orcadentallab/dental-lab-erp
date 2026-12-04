export function labMonthReadiness({
    claimReviewed,
    unmatchedLines,
    settlementCandidates,
    ourBalance,
    labBalanceInput,
}: {
    claimReviewed: boolean;
    unmatchedLines: number;
    settlementCandidates: number;
    ourBalance: number | undefined;
    labBalanceInput: string;
}) {
    const labBalance = labBalanceInput.trim() === '' ? NaN : Number(labBalanceInput);
    const balanceEntered = Number.isFinite(labBalance);
    const difference = ourBalance !== undefined && balanceEntered ? ourBalance - labBalance : null;
    const claimDone = claimReviewed && unmatchedLines === 0;
    const settlementDone = settlementCandidates === 0;
    const missing: string[] = [];

    if (unmatchedLines > 0) missing.push('مطابقة بنود المطالبة');
    else if (!claimReviewed) missing.push('اعتماد مراجعة المطالبة');
    if (!settlementDone) missing.push('تسوية الرصيد القديم');
    if (ourBalance === undefined) missing.push('تحميل رصيدنا');
    if (!balanceEntered) missing.push('إدخال رصيد المعمل');
    if (difference !== null && difference !== 0) missing.push('تصفير فرق الرصيد');

    return { claimDone, settlementDone, balanceEntered, difference, missing };
}
