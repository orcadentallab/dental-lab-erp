export interface TryInDraft { orderId: string; supplierId: string; amount: number; label: 'تراي إن'; postingStatus: 'draft'; }
export function createTryInDraft(orderId: string, supplierId: string, amount: number): TryInDraft {
    if (!orderId || !supplierId) throw new Error('اختر الحالة أولًا.');
    if (!Number.isFinite(amount) || amount <= 0 || Math.abs(Math.round(amount * 100) - amount * 100) > 0.000001) throw new Error('سجّل قيمة صحيحة للتراي إن أكبر من صفر، بحد أقصى منزلتين عشريتين.');
    return {orderId,supplierId,amount,label:'تراي إن',postingStatus:'draft'};
}
