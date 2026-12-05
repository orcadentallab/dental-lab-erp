import { useEffect, useState } from 'react';
import { CalendarClock, ChevronDown } from 'lucide-react';
import type { Order } from '../../services/db';
import { supabase } from '../../lib/supabase';
import { Button } from '../ui/Button';
import { Card } from '../ui/Card';
import DateField from '../ui/DateField';
import { formatIsoForDisplay } from '../../utils/smartDate';

interface AuditEntry {
    id: number;
    changed_at: string;
    actor_name: string | null;
    old_date: string | null;
    new_date: string | null;
    reason: string;
}

const auditTime = new Intl.DateTimeFormat('ar-EG', {
    dateStyle: 'medium', timeStyle: 'short', timeZone: 'Africa/Cairo',
});

export default function AccountingDeliveryDateEditor({
    order,
    onSaved,
}: {
    order: Order;
    onSaved?: (date: string | null) => void;
}) {
    const recordedDate = order.actualDeliveryDate ?? '';
    const [savedDate, setSavedDate] = useState(order.accountingDeliveryDate ?? '');
    const effectiveDate = savedDate || recordedDate;
    const dateId = `accounting-delivery-date-${order.id}`;
    const [date, setDate] = useState(savedDate || recordedDate);
    const targetDate = date === recordedDate ? '' : date;
    const hasChange = targetDate !== savedDate;
    const [reason, setReason] = useState('');
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState('');
    const [saved, setSaved] = useState(false);
    const [audit, setAudit] = useState<AuditEntry[]>([]);
    const [auditStatus, setAuditStatus] = useState<'loading' | 'ready' | 'error'>('loading');

    useEffect(() => {
        let active = true;
        void Promise.resolve(supabase.rpc('get_order_accounting_delivery_date_audit', { p_order_id: order.id }))
            .then(({ data, error: failure }) => {
                if (!active) return;
                if (failure) {
                    setAuditStatus('error');
                    return;
                }
                setAudit(data ?? []);
                setAuditStatus('ready');
            })
            .catch(() => { if (active) setAuditStatus('error'); });
        return () => { active = false; };
    }, [order.id, savedDate]);

    async function save() {
        setSaving(true);
        setSaved(false);
        setError('');
        try {
            const { error: failure } = await supabase.rpc('set_order_accounting_delivery_date', {
                p_order_id: order.id,
                p_date: targetDate || null,
                p_expected_date: savedDate || null,
                p_reason: reason.trim(),
            });
            if (failure) {
                setError(failure.message.startsWith('Accounting month is closed')
                    ? 'الشهر المحاسبي مغلق. يجب عكس الإقفال قبل تغيير التاريخ.'
                    : failure.message.startsWith('Accounting delivery date can only be changed')
                        ? 'تعديل التاريخ المحاسبي متاح بعد التسليم النهائي فقط.'
                        : failure.message);
                return;
            }
            setSavedDate(targetDate);
            setDate(targetDate || recordedDate);
            setReason('');
            setSaved(true);
            onSaved?.(targetDate || null);
        } catch (failure) {
            setError(failure instanceof Error ? failure.message : 'تعذر حفظ تاريخ التسليم المحاسبي');
        } finally {
            setSaving(false);
        }
    }

    return (
        <Card className="border-slate-200 p-0">
            <details className="group/correction">
                <summary className="flex list-none cursor-pointer items-center gap-2 rounded-2xl px-3 py-2.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary-500 [&::-webkit-details-marker]:hidden">
                    <span className="grid h-7 w-7 shrink-0 place-items-center rounded-lg bg-cyan-50 text-cyan-700">
                        <CalendarClock size={15} aria-hidden="true" />
                    </span>
                    <span className="min-w-0 flex-1">
                        <span className="block text-sm font-bold text-surface-800">تصحيح تاريخ التسليم</span>
                        <span className="mt-0.5 flex flex-wrap items-baseline gap-x-1.5 text-xs text-surface-600 group-open/correction:hidden">
                            المحاسبي
                            {effectiveDate
                                ? <time className="font-semibold tabular-nums text-surface-800" dateTime={effectiveDate} dir="ltr">{formatIsoForDisplay(effectiveDate)}</time>
                                : <span>غير مسجّل</span>}
                        </span>
                    </span>
                    <ChevronDown size={16} aria-hidden="true" className="shrink-0 text-surface-500 transition-transform group-open/correction:rotate-180" />
                </summary>
                <div className="space-y-2 border-t border-slate-100 px-3 pb-3 pt-2">
                    <p className="flex flex-wrap items-baseline justify-between gap-x-2 text-xs text-surface-600">
                        <span>التسليم المسجّل</span>
                        {recordedDate
                            ? <time className="whitespace-nowrap font-semibold tabular-nums" dateTime={recordedDate} dir="ltr">{formatIsoForDisplay(recordedDate)}</time>
                            : <span>غير مسجّل</span>}
                    </p>
                    <div className="grid grid-cols-[minmax(0,1fr)_minmax(8rem,1.55fr)] items-center gap-2">
                        <label htmlFor={dateId} className="text-xs font-semibold text-surface-600">التاريخ المحاسبي</label>
                        <DateField id={dateId} size="sm" value={date} onChange={setDate} disabled={saving} clearable={false} />
                    </div>
                    {savedDate && targetDate && (
                        <button type="button" className="min-h-8 text-xs font-semibold text-primary-700 hover:underline" disabled={saving} onClick={() => setDate(recordedDate)}>
                            الرجوع لتاريخ التسليم المسجّل
                        </button>
                    )}
                    {hasChange && (
                        <>
                            <label className="block text-xs font-semibold text-surface-700">
                                سبب التغيير (مطلوب)
                                <input className="mt-1 block min-h-9 w-full rounded-lg border border-surface-200 bg-surface-50 px-2 py-1.5 text-sm"
                                    aria-required="true" value={reason} onChange={event => setReason(event.target.value)} disabled={saving} />
                            </label>
                            <Button type="button" size="sm" disabled={saving || !reason.trim()} onClick={save}>
                                {saving ? 'جارٍ الحفظ' : savedDate && !targetDate ? 'تأكيد الرجوع' : 'حفظ التاريخ المحاسبي'}
                            </Button>
                        </>
                    )}
                    {error && <p role="alert" className="text-xs text-red-700">{error}</p>}
                    {saved && !hasChange && <p role="status" className="text-xs text-emerald-700">تم حفظ التاريخ المحاسبي</p>}
                    <details className="group/audit border-t border-surface-200 pt-1.5">
                        <summary className="flex min-h-7 list-none cursor-pointer items-center justify-between gap-2 text-xs font-semibold text-surface-700 [&::-webkit-details-marker]:hidden">
                            سجل التغييرات
                            <ChevronDown size={14} aria-hidden="true" className="shrink-0 text-surface-500 transition-transform group-open/audit:rotate-180" />
                        </summary>
                        {auditStatus === 'loading' && <p role="status" className="mt-1 text-xs">جارٍ تحميل السجل</p>}
                        {auditStatus === 'error' && <p role="alert" className="mt-1 text-xs">تعذر تحميل سجل التغييرات</p>}
                        {auditStatus === 'ready' && audit.length === 0 && <p className="mt-1 text-xs">لا توجد تغييرات مسجلة</p>}
                        <ul className="divide-y divide-surface-200">
                            {audit.map(entry => (
                                <li key={entry.id} className="space-y-1 py-1.5 text-xs">
                                    <p className="font-semibold">{entry.actor_name || 'مستخدم سابق'} · <time dateTime={entry.changed_at}>{auditTime.format(new Date(entry.changed_at))}</time></p>
                                    <p>من <bdi>{entry.old_date || 'التاريخ التلقائي'}</bdi> إلى <bdi>{entry.new_date || 'التاريخ التلقائي'}</bdi></p>
                                    <p>{entry.reason}</p>
                                </li>
                            ))}
                        </ul>
                    </details>
                </div>
            </details>
        </Card>
    );
}
