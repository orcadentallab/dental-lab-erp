import { claimLabPolicy } from '../lib/claimImport/model';

export const SHEET_NUMBER_REQUIRED_MESSAGE = 'سجّل رقم الحالة في شيت المعمل الخارجي قبل إنشاء الأوردر.';
export function requiresExternalSheetNumber(name: string): boolean {
    return claimLabPolicy(name).serial;
}
export function normalizeSheetNumber(value: string): string {
    const number = value.trim().replace(/[٠-٩]/g, c => String(c.charCodeAt(0)-1632));
    if (!/^[1-9][0-9]*$/.test(number)) throw new Error(SHEET_NUMBER_REQUIRED_MESSAGE + ' استخدم رقمًا صحيحًا أكبر من صفر.');
    return number;
}
