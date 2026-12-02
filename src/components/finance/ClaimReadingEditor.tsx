import { useState } from 'react';
import { asciiDigits, claimWorkDate, piasters } from '../../lib/claimImport/model';
import type { ClaimFile, ClaimLine, ClaimReading } from '../../services/supabase/labClaims';
import { ClaimsAlertBanner } from './claimsUi';
import { claimsButtonPrimary, claimsCardClass, claimsFieldClass } from './claimsUiTokens';

export default function ClaimReadingEditor({ line, files = [], period, busy, useSerial, onSave }: {
    line?: ClaimLine;
    files?: ClaimFile[];
    period: string;
    busy: boolean;
    useSerial: boolean;
    onSave: (reading: ClaimReading, amount: number | null, fileId: string | null) => Promise<boolean>;
}) {
    const [error, setError] = useState('');
    const [open, setOpen] = useState(false);
    const raw = line?.raw_text;
    const price = raw?.unitPricePiasters ?? (line?.reading_revision ? null : raw?.importAmounts?.unitPrice);
    const amount = raw && 'sourceAmountPiasters' in raw
        ? raw.sourceAmountPiasters : line?.claimed_amount == null ? null : Math.round(line.claimed_amount * 100);

    return (
        <details className={claimsCardClass} open={open} onToggle={event => setOpen(event.currentTarget.open)}>
            <summary className="cursor-pointer text-sm font-bold text-surface-900">
                {line ? 'تصحيح قراءة البند' : 'إضافة بند يدويًا'}
            </summary>
            <form className="mt-4 space-y-3" onSubmit={async event => {
                event.preventDefault();
                const form = event.currentTarget;
                const values = new FormData(form);
                const read = (name: string) => String(values.get(name) ?? '').trim();
                const date = claimWorkDate(read('date'), period);
                const unitsText = asciiDigits(read('units'));
                const unitPrice = piasters(read('unitPrice'));
                const lineAmount = piasters(read('amount'));
                if (read('date') && !date || unitsText && !/^[1-9][0-9]{0,8}$/.test(unitsText) ||
                    read('unitPrice') && unitPrice === null || read('amount') && lineAmount === null) {
                    setError('راجع التاريخ وعدد الوحدات وسعر الوحدة ومبلغ البند.');
                    return;
                }
                setError('');
                const saved = await onSave({
                    patientName: read('patient'),
                    service: read('service'),
                    date,
                    sourceSheet: read('sheet') || undefined,
                    externalReference: read('reference') || undefined,
                    teeth: read('teeth') || undefined,
                    units: unitsText ? Number(unitsText) : undefined,
                    unitPricePiasters: unitPrice ?? undefined,
                    sourceWarning: read('notes') || undefined,
                    voidAtSource: values.has('crossedOut'),
                    includedTryIn: raw?.includedTryIn,
                }, lineAmount, read('file') || null);
                if (saved) {
                    if (!line) form.reset();
                    setOpen(false);
                }
            }}>
                <fieldset disabled={busy} className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                    {[
                        { name: 'sheet', label: 'صفحة أو رقم الشيت', value: raw?.sourceSheet },
                        { name: 'patient', label: 'اسم المريض', value: raw?.patientName, required: !line },
                        { name: 'date', label: 'تاريخ البند', value: raw?.date, type: 'date' },
                        { name: 'service', label: 'الخدمة', value: raw?.service, required: !line },
                        { name: 'teeth', label: 'أرقام الأسنان', value: raw?.teeth },
                        { name: 'units', label: 'عدد الوحدات', value: raw?.units, inputMode: 'numeric' as const },
                        { name: 'unitPrice', label: 'سعر الوحدة (ج.م)', value: price == null ? '' : price / 100, inputMode: 'decimal' as const },
                        { name: 'amount', label: 'المبلغ المكتوب في البند (ج.م)', value: amount == null ? '' : amount / 100, inputMode: 'decimal' as const },
                        ...(useSerial ? [{ name: 'reference', label: 'رقم الحالة في شيت المعمل', value: raw?.externalReference }] : []),
                    ].map(field => (
                        <label key={field.name} className="text-xs font-semibold text-surface-700">
                            {field.label}
                            <input name={field.name} className={claimsFieldClass + ' mt-1'} type={field.type ?? 'text'}
                                inputMode={field.inputMode} defaultValue={field.value ?? ''} required={field.required} />
                        </label>
                    ))}
                    <label className="text-xs font-semibold text-surface-700">
                        ملاحظات البند
                        <input name="notes" className={claimsFieldClass + ' mt-1'} defaultValue={raw?.sourceWarning ?? ''} />
                    </label>
                    {!line && files.length > 0 && (
                        <label className="text-xs font-semibold text-surface-700">
                            المستند المصدر
                            <select name="file" className={claimsFieldClass + ' mt-1'} defaultValue={files.length === 1 ? files[0].id : ''}>
                                <option value="">بند إضافي بدون مرفق</option>
                                {files.map(file => <option key={file.id} value={file.id}>{file.original_name}</option>)}
                            </select>
                        </label>
                    )}
                    <label className="flex items-center gap-2 text-xs font-semibold text-surface-700">
                        <input type="checkbox" name="crossedOut" defaultChecked={raw?.voidAtSource} />
                        مشطوب في المستند
                    </label>
                </fieldset>
                {error && <ClaimsAlertBanner tone="error" message={error} />}
                <button type="submit" className={claimsButtonPrimary} disabled={busy}>
                    {line ? 'حفظ تصحيح القراءة' : 'حفظ البند اليدوي'}
                </button>
            </form>
        </details>
    );
}
