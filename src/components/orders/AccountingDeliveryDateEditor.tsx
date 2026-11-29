import { useEffect, useState } from 'react';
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
        <Card className="space-y-2 p-3">
            <h3 className="text-sm font-bold">تاريخ التسليم المحاسبي</h3>
            <p className="flex flex-wrap items-baseline gap-x-2 text-sm">
                <span>تاريخ التسليم المسجّل</span>
                {recordedDate
                    ? <time className="whitespace-nowrap font-semibold tabular-nums" dateTime={recordedDate} dir="ltr">{formatIsoForDisplay(recordedDate)}</time>
                    : <span>غير مسجّل</span>}
            </p>
            <DateField id={`accounting-delivery-date-${order.id}`} label="التاريخ المستخدم في الفواتير والمطابقات"
                ariaLabel="تاريخ التسليم المحاسبي" value={date} onChange={setDate} disabled={saving} clearable={false} />
            {savedDate && targetDate && (
                <button type="button" className="text-xs underline" disabled={saving} onClick={() => setDate(recordedDate)}>
                    عكس التاريخ اليدوي
                </button>
            )}
            {hasChange && (
                <label className="block text-xs">
                    سبب التغيير (مطلوب)
                    <input className="mt-1 block w-full rounded border bg-transparent p-2"
                        aria-required="true" value={reason} onChange={event => setReason(event.target.value)} disabled={saving} />
                </label>
            )}
            <Button type="button" size="sm" disabled={saving || !hasChange || !reason.trim()} onClick={save}>
                {saving ? 'جارٍ الحفظ' : savedDate && !targetDate ? 'تأكيد العكس' : 'حفظ التاريخ المحاسبي'}
            </Button>
            {error && <p role="alert" className="text-xs text-red-700">{error}</p>}
            {saved && !hasChange && <p role="status" className="text-xs">تم حفظ التاريخ المحاسبي</p>}
            <details className="border-t border-surface-200 pt-2">
                <summary className="cursor-pointer text-sm font-semibold">سجل تغييرات التاريخ المحاسبي</summary>
                {auditStatus === 'loading' && <p role="status" className="mt-2 text-xs">جارٍ تحميل السجل</p>}
                {auditStatus === 'error' && <p role="alert" className="mt-2 text-xs">تعذر تحميل سجل التغييرات</p>}
                {auditStatus === 'ready' && audit.length === 0 && <p className="mt-2 text-xs">لا توجد تغييرات مسجلة</p>}
                <ul className="divide-y divide-surface-200">
                    {audit.map(entry => (
                        <li key={entry.id} className="space-y-1 py-2 text-xs">
                            <p className="font-semibold">{entry.actor_name || 'مستخدم سابق'} · <time dateTime={entry.changed_at}>{auditTime.format(new Date(entry.changed_at))}</time></p>
                            <p>من <bdi>{entry.old_date || 'التاريخ التلقائي'}</bdi> إلى <bdi>{entry.new_date || 'التاريخ التلقائي'}</bdi></p>
                            <p>{entry.reason}</p>
                        </li>
                    ))}
                </ul>
            </details>
        </Card>
    );
}
