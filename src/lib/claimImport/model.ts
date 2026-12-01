export type ImportKind = 'table-pdf' | 'text-pdf' | 'harmony-photo' | 'manual';

const policies: Record<string, { kind: ImportKind; serial: boolean }> = {
    allstars: { kind: 'table-pdf', serial: true },
    drm: { kind: 'text-pdf', serial: true },
    drmlab: { kind: 'text-pdf', serial: true },
    harmony: { kind: 'harmony-photo', serial: false },
    harmonylab: { kind: 'harmony-photo', serial: false },
};

export function claimLabPolicy(name: string) {
    return policies[name.toLowerCase().replace(/[^a-z]/g, '')] ?? { kind: 'manual', serial: false };
}

export interface ImportLine {
    patient: string;
    serial: string;
    date: string;
    service: string;
    teeth: string;
    notes: string;
    units: number | null;
    unitPrice: number | null;
    gross: number | null;
    discount: number | null;
    charge: number | null;
    modify?: boolean;
    included?: boolean;
    sourceRow?: number;
    aiFields?: Partial<Record<keyof ImportLine, 'low' | 'review'>>;
}

export interface StatementDraft {
    kind: ImportKind;
    lines: ImportLine[];
    sourceTotal: number | null;
    sourceCount?: number;
    sourceUnits?: number;
    invoiceDate?: string;
}

export const emptyImportLine = (): ImportLine => ({
    patient: '', serial: '', date: '', service: '', teeth: '', notes: '',
    units: null, unitPrice: null, gross: null, discount: null, charge: null,
});

export function asciiDigits(value: string) {
    return value.replace(/[٠-٩۰-۹]/g, c => String(c.charCodeAt(0) & 15));
}

export function piasters(value: string): number | null {
    const normalized = asciiDigits(value).trim().replace(/٫/g, '.').replace(/٬/g, ',');
    if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,2})?$/.test(normalized)) return null;
    const [whole, fraction = ''] = normalized.replaceAll(',', '').split('.');
    const result = Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
    return Number.isSafeInteger(result) && result <= 999_999_999_999 ? result : null;
}

export function validateStatement(draft: StatementDraft, typedTotal: number | null) {
    const issues: string[] = [];
    const total = draft.lines.reduce((sum, row) => sum + (row.charge ?? 0), 0);
    const units = draft.lines.reduce((sum, row) => sum + (row.units ?? 0), 0);
    if (!draft.lines.length) issues.push('أضف بندًا واحدًا على الأقل.');
    draft.lines.forEach((row, index) => {
        const problems: string[] = [];
        if (!row.patient.trim()) problems.push('اسم الحالة');
        if (!row.service.trim()) problems.push('الخدمة');
        if (row.charge === null || !Number.isSafeInteger(row.charge) || row.charge < 0) problems.push('المبلغ');
        if (row.units === null || !Number.isSafeInteger(row.units) || row.units <= 0) problems.push('عدد الوحدات');
        if (draft.kind === 'table-pdf' && !/^\d+$/.test(row.serial)) problems.push('رقم الحالة');
        if (draft.kind === 'harmony-photo' || draft.kind === 'table-pdf') {
            if (!(row.modify || row.included) || row.charge !== 0) {
                if (row.units === null || row.unitPrice === null || row.gross !== row.units * row.unitPrice) problems.push('العدد × السعر');
            }
            if (row.gross === null || row.discount === null || row.charge !== row.gross - row.discount) problems.push('الإجمالي بعد الخصم');
        }
        if (problems.length) issues.push(`سطر ${index + 1}: ${problems.join('، ')}`);
    });
    if (typedTotal === null || typedTotal !== total) issues.push('مجموع البنود يجب أن يساوي الإجمالي المدخل.');
    if (draft.sourceTotal !== null && draft.sourceTotal !== total) issues.push('مجموع البنود مختلف عن إجمالي المستند.');
    if (draft.sourceCount !== undefined && draft.sourceCount !== draft.lines.length) issues.push('عدد البنود مختلف عن المستند.');
    if (draft.sourceUnits !== undefined && draft.sourceUnits !== units) issues.push('عدد الوحدات مختلف عن المستند.');
    return issues;
}
