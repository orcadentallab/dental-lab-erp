import { useState } from 'react';
import type { Order } from '../../services/db';
import { supabase } from '../../lib/supabase';
import { Button } from '../ui/Button';
import { Card } from '../ui/Card';
import DateField from '../ui/DateField';

export default function AccountingDeliveryDateEditor({
    order,
    onSaved,
}: {
    order: Order;
    onSaved?: (date: string | null) => void;
}) {
    const [savedDate, setSavedDate] = useState(order.accountingDeliveryDate ?? '');
    const [date, setDate] = useState(savedDate);
    const [reason, setReason] = useState('');
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState('');
    const [saved, setSaved] = useState(false);

    async function save() {
        setSaving(true);
        setSaved(false);
        setError('');
        try {
            const { error: failure } = await supabase.rpc('set_order_accounting_delivery_date', {
                p_order_id: order.id,
                p_date: date || null,
                p_expected_date: savedDate || null,
                p_reason: reason.trim(),
            });
            if (failure) {
                setError(failure.message);
                return;
            }
            setSavedDate(date);
            setReason('');
            setSaved(true);
            onSaved?.(date || null);
        } catch (failure) {
            setError(failure instanceof Error ? failure.message : 'تعذر حفظ تاريخ التسليم المحاسبي');
        } finally {
            setSaving(false);
        }
    }

    return (
        <Card className="space-y-2 p-3">
            <h3 className="text-sm font-bold">تاريخ التسليم المحاسبي</h3>
            <DateField ariaLabel="تاريخ التسليم المحاسبي" size="sm" value={date} onChange={setDate} disabled={saving} />
            {date && (
                <button type="button" className="text-xs underline" disabled={saving} onClick={() => setDate('')}>
                    استخدام التاريخ التلقائي
                </button>
            )}
            {date !== savedDate && (
                <label className="block text-xs">
                    سبب التغيير
                    <input className="mt-1 block w-full rounded border bg-transparent p-2"
                        value={reason} onChange={event => setReason(event.target.value)} disabled={saving} />
                </label>
            )}
            <Button type="button" size="sm" disabled={saving || date === savedDate || !reason.trim()} onClick={save}>
                {saving ? 'جارٍ الحفظ' : 'حفظ التاريخ المحاسبي'}
            </Button>
            {error && <p role="alert" className="text-xs text-red-700">{error}</p>}
            {saved && date === savedDate && <p role="status" className="text-xs">تم حفظ التاريخ المحاسبي</p>}
        </Card>
    );
}
