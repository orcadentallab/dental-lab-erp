import { useState, useMemo, useEffect } from 'react';
import {
    X, CheckCheck, CheckCircle2, AlertTriangle, Lightbulb,
    ArrowLeftRight, Calendar, RefreshCw
} from 'lucide-react';
import clsx from 'clsx';
import { useAuth } from '../../context/AuthContext';
import { useToast } from '../../context/ToastContext';
import { financeService, type CashboxSummaryRow } from '../../services/financeService';
import DateField from '../ui/DateField';

interface MultiCashboxReconciliationModalProps {
    rows: CashboxSummaryRow[];
    onClose: () => void;
    onSuccess: () => void;
    onOpenTransfer?: (fromCashboxId: string, toCashboxId: string, amount: number) => void;
}

function formatCurrency(value: number) {
    return `${value.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ج.م`;
}

export default function MultiCashboxReconciliationModal({
    rows,
    onClose,
    onSuccess,
    onOpenTransfer
}: MultiCashboxReconciliationModalProps) {
    const { user } = useAuth();
    const { success: toastSuccess, error: toastError } = useToast();
    const today = new Date().toISOString().split('T')[0];

    const activeRows = useMemo(() => rows.filter(r => r.cashbox.isActive), [rows]);

    const [reconciliationDate, setReconciliationDate] = useState(today);
    const [generalNotes, setGeneralNotes] = useState('');
    const [isSubmitting, setIsSubmitting] = useState(false);
    const [showUnfilledWarning, setShowUnfilledWarning] = useState(false);

    const [entries, setEntries] = useState<Record<string, { actualBalance: string; notes: string; settleWithAdjustment: boolean }>>(() => {
        const init: Record<string, { actualBalance: string; notes: string; settleWithAdjustment: boolean }> = {};
        activeRows.forEach(r => {
            init[r.cashbox.id] = {
                actualBalance: '',
                notes: '',
                settleWithAdjustment: false
            };
        });
        return init;
    });

    useEffect(() => {
        const onKeyDown = (e: KeyboardEvent) => {
            if (e.key === 'Escape') onClose();
        };
        window.addEventListener('keydown', onKeyDown);
        return () => window.removeEventListener('keydown', onKeyDown);
    }, [onClose]);

    function handleSetActual(id: string, value: string) {
        setShowUnfilledWarning(false);
        setEntries(prev => ({
            ...prev,
            [id]: { ...(prev[id] || { notes: '', settleWithAdjustment: false }), actualBalance: value }
        }));
    }

    function handleSetNotes(id: string, notes: string) {
        setEntries(prev => ({
            ...prev,
            [id]: { ...(prev[id] || { actualBalance: '', settleWithAdjustment: false }), notes }
        }));
    }

    function handleSetSettle(id: string, settleWithAdjustment: boolean) {
        setEntries(prev => ({
            ...prev,
            [id]: { ...(prev[id] || { actualBalance: '', notes: '' }), settleWithAdjustment }
        }));
    }

    function handleMatchExpected(id: string, expected: number) {
        setShowUnfilledWarning(false);
        setEntries(prev => ({
            ...prev,
            [id]: { ...(prev[id] || { notes: '', settleWithAdjustment: false }), actualBalance: expected.toString(), settleWithAdjustment: false }
        }));
    }

    function handleMatchAllExpected() {
        setShowUnfilledWarning(false);
        const next: Record<string, { actualBalance: string; notes: string; settleWithAdjustment: boolean }> = {};
        activeRows.forEach(r => {
            next[r.cashbox.id] = {
                actualBalance: r.expectedBalance.toString(),
                notes: entries[r.cashbox.id]?.notes || '',
                settleWithAdjustment: false
            };
        });
        setEntries(next);
    }

    const sessionStats = useMemo(() => {
        let totalExpected = 0;
        let totalActual = 0;
        let filledCount = 0;
        let settleCount = 0;

        const boxDiffs: Array<{
            cashboxId: string;
            cashboxName: string;
            expected: number;
            actual: number;
            diff: number;
            notes: string;
            isFilled: boolean;
            willSettle: boolean;
        }> = [];

        activeRows.forEach(r => {
            const entry = entries[r.cashbox.id];
            const isFilled = !!entry && entry.actualBalance.trim() !== '';
            const actualVal = isFilled ? Number(entry.actualBalance) : r.expectedBalance;
            const diff = actualVal - r.expectedBalance;
            const willSettle = isFilled && Math.abs(diff) >= 0.01 && entry.settleWithAdjustment;

            totalExpected += r.expectedBalance;
            totalActual += actualVal;
            if (isFilled) filledCount++;
            if (willSettle) settleCount++;

            boxDiffs.push({
                cashboxId: r.cashbox.id,
                cashboxName: r.cashbox.name,
                expected: r.expectedBalance,
                actual: actualVal,
                diff,
                notes: entry?.notes || '',
                isFilled,
                willSettle
            });
        });

        const netDifference = totalActual - totalExpected;
        const surplusBoxes = boxDiffs.filter(b => b.diff > 0);
        const deficitBoxes = boxDiffs.filter(b => b.diff < 0);

        let offsetSuggestion: { fromBox: string; toBox: string; amount: number } | null = null;
        if (surplusBoxes.length > 0 && deficitBoxes.length > 0) {
            for (const s of surplusBoxes) {
                for (const d of deficitBoxes) {
                    if (Math.abs(s.diff - Math.abs(d.diff)) < 0.01) {
                        offsetSuggestion = {
                            fromBox: s.cashboxName,
                            toBox: d.cashboxName,
                            amount: s.diff
                        };
                        break;
                    }
                }
                if (offsetSuggestion) break;
            }
        }

        return {
            totalExpected,
            totalActual,
            netDifference,
            filledCount,
            settleCount,
            totalCount: activeRows.length,
            boxDiffs,
            offsetSuggestion
        };
    }, [activeRows, entries]);

    async function persistSession() {
        setIsSubmitting(true);
        try {
            const reconciliationsToSave = activeRows.map(r => {
                const entry = entries[r.cashbox.id];
                const isFilled = entry && entry.actualBalance.trim() !== '';
                const actual = isFilled ? Number(entry.actualBalance) : r.expectedBalance;
                const diff = Math.round((actual - r.expectedBalance) * 100) / 100;
                const notesParts: string[] = [];
                if (entry?.notes?.trim()) notesParts.push(entry.notes.trim());
                if (generalNotes.trim()) notesParts.push(`[جلسة موحدة: ${generalNotes.trim()}]`);

                return {
                    cashboxId: r.cashbox.id,
                    expectedBalance: r.expectedBalance,
                    actualBalance: actual,
                    difference: diff,
                    notes: notesParts.length > 0 ? notesParts.join(' - ') : undefined
                };
            });

            const savedReconciliations = await financeService.batchSaveCashboxReconciliations(
                reconciliationsToSave,
                reconciliationDate,
                user?.id || null
            );

            // Create linked cashbox adjustments only for opted-in rows with a real difference
            const recByCashbox = new Map(savedReconciliations.map(rec => [rec.cashboxId, rec]));
            let createdAdjustments = 0;
            for (const row of reconciliationsToSave) {
                const entry = entries[row.cashboxId];
                if (!entry?.settleWithAdjustment || Math.abs(row.difference) < 0.01) continue;
                const savedRec = recByCashbox.get(row.cashboxId);
                await financeService.addCashboxAdjustment({
                    cashboxId: row.cashboxId,
                    amount: Math.abs(row.difference),
                    type: row.difference > 0 ? 'increase' : 'decrease',
                    date: reconciliationDate,
                    reason: entry.notes?.trim() || 'تسوية فرق جلسة المطابقة الشاملة',
                    reconciliationId: savedRec?.id ?? null,
                    createdBy: user?.id ?? null
                });
                createdAdjustments++;
            }

            toastSuccess(
                createdAdjustments > 0
                    ? `تم حفظ المطابقة وإنشاء ${createdAdjustments} قيد تسوية لتحديث الرصيد الدفتري`
                    : `تم تسجيل جلسة المطابقة الشاملة لـ ${activeRows.length} صندوق بنجاح`
            );
            onSuccess();
            onClose();
        } catch (error) {
            console.error('Error saving multi-cashbox reconciliation:', error);
            toastError('حدث خطأ أثناء حفظ جلسة المطابقة');
        } finally {
            setIsSubmitting(false);
        }
    }

    function handleSubmit(e: React.FormEvent) {
        e.preventDefault();
        const unfilled = activeRows.filter(r => !entries[r.cashbox.id] || entries[r.cashbox.id].actualBalance.trim() === '');
        if (unfilled.length > 0 && !showUnfilledWarning) {
            setShowUnfilledWarning(true);
            return;
        }
        void persistSession();
    }

    const unfilledCount = sessionStats.totalCount - sessionStats.filledCount;

    return (
        <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-[#1f2e3c]/50 p-3 sm:p-4 backdrop-blur-sm"
            onClick={e => { if (e.target === e.currentTarget) onClose(); }}
        >
            <div className="relative flex flex-col max-h-[94vh] w-full max-w-5xl rounded-2xl border border-[#dce1e6] bg-white shadow-2xl overflow-hidden">
                {/* Header */}
                <div className="flex items-center justify-between border-b border-[#dce1e6] bg-[#f6f9fc] px-5 py-4">
                    <div className="flex items-center gap-3">
                        <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-[#2a70ab] text-white shrink-0">
                            <CheckCheck size={20} />
                        </div>
                        <div>
                            <h2 className="text-lg font-extrabold text-[#1f2e3c]">
                                جلسة مطابقة شاملة للصناديق
                            </h2>
                            <p className="text-xs text-[#42565a] mt-0.5">
                                مطابقة متزامنة لكافة الصناديق النشطة ({activeRows.length} صندوق) مع خيار تسوية الفروقات بقيد دفتري
                            </p>
                        </div>
                    </div>

                    <button
                        type="button"
                        onClick={onClose}
                        aria-label="إغلاق"
                        className="flex h-8 w-8 items-center justify-center rounded-lg text-[#42565a] hover:bg-[#eef3f7] hover:text-[#1f2e3c] transition-colors"
                    >
                        <X size={18} />
                    </button>
                </div>

                {/* Form */}
                <form onSubmit={handleSubmit} className="flex-1 flex flex-col overflow-hidden">
                    {/* Controls Strip */}
                    <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#dce1e6] bg-white px-5 py-3">
                        <div className="flex items-center gap-2">
                            <Calendar size={15} className="text-[#42565a]" />
                            <label className="text-xs font-bold text-[#42565a]">تاريخ المطابقة:</label>
                            <DateField
                                required
                                value={reconciliationDate}
                                onChange={setReconciliationDate}
                                ariaLabel="تاريخ المطابقة"
                                size="sm"
                                clearable={false}
                                className="w-40"
                            />
                        </div>

                        <button
                            type="button"
                            onClick={handleMatchAllExpected}
                            className="inline-flex items-center gap-1.5 rounded-lg border border-[#c9ddf0] bg-[#f0f6fb] px-3 py-1.5 text-xs font-bold text-[#2a70ab] hover:bg-[#e3eff9] transition-colors"
                        >
                            <CheckCircle2 size={13} />
                            ملء الكل بالرصيد الدفتري
                        </button>
                    </div>

                    {/* Table */}
                    <div className="flex-1 overflow-y-auto p-4 space-y-4 bg-[#eef3f7]/35">
                        <div className="overflow-x-auto rounded-xl border border-[#dce1e6] bg-white">
                            <table className="w-full text-right text-xs">
                                <thead className="bg-[#f6f9fc] text-[#42565a] font-bold border-b border-[#dce1e6]">
                                    <tr>
                                        <th className="p-3 w-52">الصندوق</th>
                                        <th className="p-3 w-36">الرصيد الدفتري</th>
                                        <th className="p-3 w-48">الرصيد الفعلي (المعدود)</th>
                                        <th className="p-3 w-48">الفرق وخيار التسوية</th>
                                        <th className="p-3">ملاحظات</th>
                                    </tr>
                                </thead>
                                <tbody className="divide-y divide-[#eef3f7]">
                                    {activeRows.map(row => {
                                        const entry = entries[row.cashbox.id];
                                        const actualStr = entry?.actualBalance || '';
                                        const isEntered = actualStr.trim() !== '';
                                        const actualNum = isEntered ? Number(actualStr) : row.expectedBalance;
                                        const diff = Math.round((actualNum - row.expectedBalance) * 100) / 100;
                                        const hasDiff = isEntered && Math.abs(diff) >= 0.01;

                                        return (
                                            <tr key={row.cashbox.id} className="hover:bg-[#eef3f7]/45 transition-colors">
                                                <td className="p-3">
                                                    <div className="font-bold text-[#1f2e3c] text-sm">{row.cashbox.name}</div>
                                                    <div className="mt-1 flex items-center gap-1.5">
                                                        <span className="inline-flex items-center rounded-full border border-[#dce1e6] bg-[#eef3f7] px-2 py-0.5 text-[10px] font-bold text-[#42565a]">
                                                            {row.cashbox.type === 'cash' ? 'نقدي' : row.cashbox.type === 'bank' ? 'حساب بنكي' : row.cashbox.type === 'wallet' ? 'محفظة' : 'أخرى'}
                                                        </span>
                                                        {row.cashbox.isSaving && (
                                                            <span className="inline-flex items-center rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-[10px] font-bold text-amber-800">
                                                                ادخار
                                                            </span>
                                                        )}
                                                    </div>
                                                </td>
                                                <td className="p-3 tabular-nums font-bold text-[#1f2e3c] text-sm whitespace-nowrap">
                                                    {formatCurrency(row.expectedBalance)}
                                                </td>
                                                <td className="p-3">
                                                    <div className="flex items-center gap-1.5">
                                                        <input
                                                            type="number"
                                                            step="0.01"
                                                            value={actualStr}
                                                            onChange={e => handleSetActual(row.cashbox.id, e.target.value)}
                                                            placeholder={row.expectedBalance.toFixed(2)}
                                                            className="w-32 rounded-lg border border-[#dce1e6] bg-white px-2.5 py-1.5 tabular-nums text-sm font-bold text-[#1f2e3c] focus:border-[#2a70ab] focus:outline-none"
                                                        />
                                                        <button
                                                            type="button"
                                                            onClick={() => handleMatchExpected(row.cashbox.id, row.expectedBalance)}
                                                            className="rounded-lg border border-[#dce1e6] bg-[#f6f9fc] px-2 py-1.5 text-[11px] font-bold text-[#42565a] hover:border-[#2a70ab] hover:text-[#2a70ab] transition-colors"
                                                        >
                                                            مطابق
                                                        </button>
                                                    </div>
                                                </td>
                                                <td className="p-3">
                                                    {!isEntered ? (
                                                        <span className="inline-flex items-center rounded-full border border-[#dce1e6] bg-[#eef3f7] px-2.5 py-0.5 text-[11px] font-semibold text-[#42565a]">
                                                            بانتظار الإدخال
                                                        </span>
                                                    ) : !hasDiff ? (
                                                        <span className="inline-flex items-center gap-1 rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-0.5 text-[11px] font-bold text-emerald-700">
                                                            <CheckCircle2 size={12} />
                                                            مطابق (0 ج.م)
                                                        </span>
                                                    ) : (
                                                        <div className="space-y-1.5">
                                                            <span className={clsx(
                                                                'inline-flex items-center rounded-full border px-2.5 py-0.5 tabular-nums text-[11px] font-bold',
                                                                diff > 0
                                                                    ? 'border-[#c9ddf0] bg-[#f0f6fb] text-[#2a70ab]'
                                                                    : 'border-rose-200 bg-rose-50 text-rose-700'
                                                            )}>
                                                                {diff > 0 ? `فائض +${formatCurrency(diff)}` : `عجز ${formatCurrency(diff)}`}
                                                            </span>
                                                            <label className="flex items-center gap-1.5 text-[11px] font-bold text-[#2a70ab] cursor-pointer">
                                                                <input
                                                                    type="checkbox"
                                                                    checked={entry?.settleWithAdjustment || false}
                                                                    onChange={e => handleSetSettle(row.cashbox.id, e.target.checked)}
                                                                    className="rounded border-[#dce1e6] text-[#2a70ab] focus:ring-[#2a70ab]"
                                                                />
                                                                تسوية الفرق بقيد
                                                            </label>
                                                        </div>
                                                    )}
                                                </td>
                                                <td className="p-3">
                                                    <input
                                                        type="text"
                                                        value={entry?.notes || ''}
                                                        onChange={e => handleSetNotes(row.cashbox.id, e.target.value)}
                                                        placeholder="سبب الفرق أو ملاحظة..."
                                                        className="w-full rounded-lg border border-[#dce1e6] bg-[#f6f9fc]/60 px-2.5 py-1.5 text-xs text-[#1f2e3c] placeholder:text-[#42565a]/50 focus:border-[#2a70ab] focus:bg-white focus:outline-none"
                                                    />
                                                </td>
                                            </tr>
                                        );
                                    })}
                                </tbody>
                            </table>
                        </div>

                        {/* Smart Cross-Analysis Offset Alert */}
                        {sessionStats.offsetSuggestion && (
                            <div className="rounded-xl border border-amber-200 bg-amber-50 p-4">
                                <div className="flex items-start gap-3">
                                    <span className="grid h-8 w-8 place-items-center rounded-lg bg-amber-100 text-amber-800 shrink-0">
                                        <Lightbulb size={17} />
                                    </span>
                                    <div className="flex-1">
                                        <h4 className="text-sm font-bold text-[#1f2e3c]">
                                            تحليل ذكي للفروقات: احتمال وجود تحويل داخلي غير مسجل
                                        </h4>
                                        <p className="text-xs text-amber-900 mt-1 leading-relaxed">
                                            يوجد فائض في <b>{sessionStats.offsetSuggestion.fromBox}</b> بمبلغ (<span className="tabular-nums font-bold">{formatCurrency(sessionStats.offsetSuggestion.amount)}</span>) يقابله عجز بنفس القيمة تماماً في <b>{sessionStats.offsetSuggestion.toBox}</b>.
                                        </p>
                                        {onOpenTransfer && (
                                            <button
                                                type="button"
                                                onClick={() => {
                                                    const fromRow = activeRows.find(r => r.cashbox.name === sessionStats.offsetSuggestion?.fromBox);
                                                    const toRow = activeRows.find(r => r.cashbox.name === sessionStats.offsetSuggestion?.toBox);
                                                    if (fromRow && toRow) {
                                                        onOpenTransfer(fromRow.cashbox.id, toRow.cashbox.id, sessionStats.offsetSuggestion!.amount);
                                                    }
                                                }}
                                                className="mt-2.5 inline-flex items-center gap-1.5 rounded-lg bg-[#1f2e3c] px-3 py-1.5 text-xs font-bold text-white hover:bg-[#16222d] transition-colors"
                                            >
                                                <ArrowLeftRight size={13} />
                                                تسجيل تحويل داخلي لتسوية الصندوقين
                                            </button>
                                        )}
                                    </div>
                                </div>
                            </div>
                        )}

                        {/* Totals Summary */}
                        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                            <div className="rounded-xl border border-[#dce1e6] bg-white p-3">
                                <span className="text-xs font-semibold text-[#42565a]">إجمالي الرصيد الدفتري</span>
                                <p className="mt-1 tabular-nums text-base font-extrabold text-[#1f2e3c]">
                                    {formatCurrency(sessionStats.totalExpected)}
                                </p>
                            </div>
                            <div className="rounded-xl border border-[#dce1e6] bg-white p-3">
                                <span className="text-xs font-semibold text-[#42565a]">إجمالي الرصيد الفعلي</span>
                                <p className="mt-1 tabular-nums text-base font-extrabold text-[#1f2e3c]">
                                    {formatCurrency(sessionStats.totalActual)}
                                </p>
                            </div>
                            <div className={clsx(
                                'rounded-xl border p-3',
                                Math.abs(sessionStats.netDifference) < 0.01
                                    ? 'border-emerald-200 bg-emerald-50/60'
                                    : sessionStats.netDifference > 0
                                        ? 'border-[#c9ddf0] bg-[#f0f6fb]'
                                        : 'border-rose-200 bg-rose-50/60'
                            )}>
                                <span className="text-xs font-semibold text-[#42565a]">صافي الفروقات الكلي</span>
                                <p className={clsx(
                                    'mt-1 tabular-nums text-base font-extrabold',
                                    Math.abs(sessionStats.netDifference) < 0.01
                                        ? 'text-emerald-700'
                                        : sessionStats.netDifference > 0
                                            ? 'text-[#2a70ab]'
                                            : 'text-rose-700'
                                )}>
                                    {Math.abs(sessionStats.netDifference) < 0.01
                                        ? '0.00 ج.م (مطابق)'
                                        : sessionStats.netDifference > 0
                                            ? `+${formatCurrency(sessionStats.netDifference)} (فائض)`
                                            : `${formatCurrency(sessionStats.netDifference)} (عجز)`}
                                </p>
                            </div>
                        </div>

                        {/* General Notes */}
                        <div className="rounded-xl border border-[#dce1e6] bg-white p-3">
                            <label className="block text-xs font-bold text-[#42565a] mb-1">
                                ملاحظات عامة على جلسة المطابقة (اختياري)
                            </label>
                            <input
                                type="text"
                                value={generalNotes}
                                onChange={e => setGeneralNotes(e.target.value)}
                                placeholder="مثال: جرد نهاية الأسبوع ومطابقة كشوف الحسابات..."
                                className="w-full rounded-lg border border-[#dce1e6] bg-[#f6f9fc] px-3 py-2 text-xs text-[#1f2e3c] focus:border-[#2a70ab] focus:bg-white focus:outline-none"
                            />
                        </div>

                        {showUnfilledWarning && unfilledCount > 0 && (
                            <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 flex items-center gap-2.5 text-xs font-bold text-amber-900">
                                <AlertTriangle size={16} className="shrink-0 text-amber-700" />
                                <span>
                                    يوجد {unfilledCount} صندوق لم يُدخل رصيده الفعلي — اضغط «تأكيد وحفظ المطابقة» لاعتبارهم مطابقين للرصيد الدفتري.
                                </span>
                            </div>
                        )}
                    </div>

                    {/* Footer */}
                    <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[#dce1e6] bg-[#f6f9fc] px-5 py-3.5">
                        <div className="text-xs font-semibold text-[#42565a] tabular-nums">
                            تم إدخال {sessionStats.filledCount} من {sessionStats.totalCount} صندوق
                            {sessionStats.settleCount > 0 && (
                                <span className="ms-2 text-[#2a70ab] font-bold">
                                    · سيتم إنشاء {sessionStats.settleCount} قيد تسوية
                                </span>
                            )}
                        </div>

                        <div className="flex items-center gap-2.5">
                            <button
                                type="button"
                                onClick={onClose}
                                className="rounded-lg border border-[#dce1e6] bg-white px-4 py-2 text-xs font-bold text-[#1f2e3c] hover:bg-[#eef3f7] transition-colors"
                            >
                                إلغاء
                            </button>
                            <button
                                type="submit"
                                disabled={isSubmitting}
                                className="inline-flex items-center gap-2 rounded-lg bg-[#2a70ab] px-5 py-2 text-xs font-bold text-white hover:bg-[#255989] transition-colors disabled:opacity-50"
                            >
                                {isSubmitting ? (
                                    <>
                                        <RefreshCw size={14} className="animate-spin" />
                                        جاري الحفظ...
                                    </>
                                ) : (
                                    <>
                                        <CheckCheck size={15} />
                                        {showUnfilledWarning && unfilledCount > 0
                                            ? 'تأكيد وحفظ المطابقة'
                                            : `اعتماد وحفظ المطابقة (${activeRows.length})`}
                                    </>
                                )}
                            </button>
                        </div>
                    </div>
                </form>
            </div>
        </div>
    );
}
