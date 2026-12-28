import { useState, useEffect, useMemo } from 'react';
import {
    X, Wallet, ArrowDownRight, ArrowUpLeft, ArrowLeftRight,
    Search, Printer, Download, RefreshCw, ArrowUpDown, Filter, SlidersHorizontal
} from 'lucide-react';
import clsx from 'clsx';
import { financeService, type Cashbox, type CashboxStatement } from '../../services/financeService';
import DateRangeField from '../ui/DateRangeField';
import { formatAppDate } from '../../utils/dateFormat';

interface CashboxStatementModalProps {
    cashbox: Cashbox | null;
    onClose: () => void;
}

function formatCurrency(value: number) {
    return `${value.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ج.م`;
}

export default function CashboxStatementModal({ cashbox, onClose }: CashboxStatementModalProps) {
    const [statement, setStatement] = useState<CashboxStatement | null>(null);
    const [isLoading, setIsLoading] = useState(true);
    const [searchQuery, setSearchQuery] = useState('');
    const [typeFilter, setTypeFilter] = useState<'all' | 'income' | 'expense' | 'transfer' | 'adjustment'>('all');
    const [datePreset, setDatePreset] = useState<'all' | 'this_month' | 'last_month' | 'last_30_days' | 'custom'>('all');
    const [startDate, setStartDate] = useState('');
    const [endDate, setEndDate] = useState('');
    const [sortOrder, setSortOrder] = useState<'desc' | 'asc'>('desc');

    useEffect(() => {
        if (!cashbox) return;
        let isMounted = true;
        financeService.getCashboxStatement(cashbox.id)
            .then(data => {
                if (isMounted) {
                    setStatement(data);
                    setIsLoading(false);
                }
            })
            .catch(err => {
                console.error('Error fetching cashbox statement:', err);
                if (isMounted) setIsLoading(false);
            });

        return () => {
            isMounted = false;
        };
    }, [cashbox]);

    useEffect(() => {
        const onKeyDown = (e: KeyboardEvent) => {
            if (e.key === 'Escape') onClose();
        };
        window.addEventListener('keydown', onKeyDown);
        return () => window.removeEventListener('keydown', onKeyDown);
    }, [onClose]);

    const handleDatePresetChange = (preset: 'all' | 'this_month' | 'last_month' | 'last_30_days' | 'custom') => {
        setDatePreset(preset);
        const now = new Date();
        if (preset === 'this_month') {
            const start = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-01`;
            const end = now.toISOString().split('T')[0];
            setStartDate(start);
            setEndDate(end);
        } else if (preset === 'last_month') {
            const prevMonth = new Date(now.getFullYear(), now.getMonth() - 1, 1);
            const lastDay = new Date(now.getFullYear(), now.getMonth(), 0);
            setStartDate(`${prevMonth.getFullYear()}-${String(prevMonth.getMonth() + 1).padStart(2, '0')}-01`);
            setEndDate(`${lastDay.getFullYear()}-${String(lastDay.getMonth() + 1).padStart(2, '0')}-${String(lastDay.getDate()).padStart(2, '0')}`);
        } else if (preset === 'last_30_days') {
            const past30 = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
            setStartDate(past30.toISOString().split('T')[0]);
            setEndDate(now.toISOString().split('T')[0]);
        } else if (preset === 'all') {
            setStartDate('');
            setEndDate('');
        }
    };

    const filteredItems = useMemo(() => {
        if (!statement) return [];
        let items = statement.items;

        if (startDate) {
            items = items.filter(it => it.date >= startDate);
        }
        if (endDate) {
            items = items.filter(it => it.date <= endDate);
        }

        if (typeFilter === 'income') {
            items = items.filter(it => it.type === 'income' || (it.type === 'opening' && it.inAmount > 0));
        } else if (typeFilter === 'expense') {
            items = items.filter(it => it.type === 'expense');
        } else if (typeFilter === 'transfer') {
            items = items.filter(it => it.type === 'transfer_in' || it.type === 'transfer_out');
        } else if (typeFilter === 'adjustment') {
            items = items.filter(it => it.type === 'adjustment_in' || it.type === 'adjustment_out');
        }

        if (searchQuery.trim()) {
            const q = searchQuery.toLowerCase().trim();
            items = items.filter(it =>
                (it.title && it.title.toLowerCase().includes(q)) ||
                (it.description && it.description.toLowerCase().includes(q)) ||
                (it.entityName && it.entityName.toLowerCase().includes(q)) ||
                (it.category && it.category.toLowerCase().includes(q)) ||
                (it.notes && it.notes.toLowerCase().includes(q)) ||
                (it.inAmount > 0 && it.inAmount.toString().includes(q)) ||
                (it.outAmount > 0 && it.outAmount.toString().includes(q)) ||
                (it.runningBalance.toString().includes(q))
            );
        }

        const sorted = [...items];
        if (sortOrder === 'desc') {
            sorted.reverse();
        }
        return sorted;
    }, [statement, startDate, endDate, typeFilter, searchQuery, sortOrder]);

    if (!cashbox) return null;

    const currentMonthName = new Date().toLocaleString('ar-EG', { month: 'long' });

    function handlePrint() {
        window.print();
    }

    function handleExportCSV() {
        if (!statement || !cashbox || filteredItems.length === 0) return;
        const headers = ['التاريخ', 'النوع', 'البيان', 'الجهة', 'البند', 'داخل (+)', 'خارج (-)', 'الرصيد بعد الحركة'];
        const rows = filteredItems.map(it => [
            it.date,
            it.type === 'income'
                ? 'إيراد / تحصيل'
                : it.type === 'expense'
                    ? 'مصروف / سداد'
                    : it.type === 'transfer_in'
                        ? 'تحويل وارد'
                        : it.type === 'transfer_out'
                            ? 'تحويل صادر'
                            : it.type === 'adjustment_in'
                                ? 'قيد تسوية (زيادة)'
                                : it.type === 'adjustment_out'
                                    ? 'قيد تسوية (عجز)'
                                    : it.type === 'reconciliation'
                                        ? 'مطابقة رصيد'
                                        : 'رصيد افتتاحي',
            `"${(it.title || '').replace(/"/g, '""')}"`,
            `"${(it.entityName || '').replace(/"/g, '""')}"`,
            `"${(it.category || '').replace(/"/g, '""')}"`,
            it.inAmount,
            it.outAmount,
            it.runningBalance
        ]);
        const csvContent = '\uFEFF' + [headers.join(','), ...rows.map(r => r.join(','))].join('\n');
        const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = `كشف_حساب_${cashbox.name}_${new Date().toISOString().split('T')[0]}.csv`;
        link.click();
        URL.revokeObjectURL(url);
    }

    return (
        <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-[#1f2e3c]/50 p-3 sm:p-4 backdrop-blur-sm print:p-0 print:bg-white print:static"
            onClick={e => { if (e.target === e.currentTarget) onClose(); }}
        >
            <div className="relative flex flex-col max-h-[92vh] w-full max-w-6xl rounded-2xl bg-white border border-[#dce1e6] shadow-2xl overflow-hidden print:max-h-none print:shadow-none print:rounded-none print:border-none">
                {/* Header */}
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#dce1e6] bg-[#f6f9fc] px-5 py-4 print:bg-transparent print:border-b-2 print:border-[#1f2e3c]">
                    <div className="flex items-center gap-3">
                        <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-[#2a70ab] text-white shrink-0">
                            <Wallet size={20} />
                        </div>
                        <div>
                            <div className="flex flex-wrap items-center gap-2">
                                <h2 className="text-lg font-extrabold text-[#1f2e3c]">
                                    كشف حساب: {cashbox.name}
                                </h2>
                                <span className="inline-flex items-center rounded-full border border-[#c9ddf0] bg-[#f0f6fb] px-2.5 py-0.5 text-[11px] font-bold text-[#2a70ab]">
                                    {cashbox.type === 'cash' ? 'نقدي' : cashbox.type === 'bank' ? 'حساب بنكي' : cashbox.type === 'wallet' ? 'محفظة' : 'أخرى'}
                                </span>
                                {cashbox.isSaving && (
                                    <span className="inline-flex items-center rounded-full border border-amber-200 bg-amber-50 px-2.5 py-0.5 text-[11px] font-bold text-amber-800">
                                        ادخار
                                    </span>
                                )}
                                {cashbox.feeEnabled && (
                                    <span className="inline-flex items-center rounded-full border border-rose-200 bg-rose-50 px-2.5 py-0.5 text-[11px] font-bold text-rose-700 tabular-nums">
                                        رسوم {cashbox.feePercentage}%
                                    </span>
                                )}
                            </div>
                            <p className="text-xs text-[#42565a] mt-0.5 tabular-nums">
                                رصيد البداية: {formatCurrency(cashbox.openingBalance)} (<span dir="ltr">{formatAppDate(cashbox.openingDate)}</span>)
                            </p>
                        </div>
                    </div>

                    <div className="flex items-center gap-2 print:hidden">
                        <button
                            type="button"
                            onClick={handleExportCSV}
                            className="inline-flex items-center gap-1.5 rounded-lg border border-[#dce1e6] bg-white px-3 py-1.5 text-xs font-bold text-[#1f2e3c] hover:bg-[#eef3f7] transition-colors"
                        >
                            <Download size={14} />
                            تصدير CSV
                        </button>
                        <button
                            type="button"
                            onClick={handlePrint}
                            className="inline-flex items-center gap-1.5 rounded-lg border border-[#dce1e6] bg-white px-3 py-1.5 text-xs font-bold text-[#1f2e3c] hover:bg-[#eef3f7] transition-colors"
                        >
                            <Printer size={14} />
                            طباعة
                        </button>
                        <button
                            type="button"
                            onClick={onClose}
                            aria-label="إغلاق"
                            className="flex h-8 w-8 items-center justify-center rounded-lg text-[#42565a] hover:bg-[#eef3f7] hover:text-[#1f2e3c] transition-colors"
                        >
                            <X size={18} />
                        </button>
                    </div>
                </div>

                {/* Summary Cards */}
                {statement && (
                    <div className={clsx(
                        'grid grid-cols-2 gap-3 border-b border-[#dce1e6] bg-white p-4',
                        statement.netAdjustments !== 0 ? 'md:grid-cols-6 print:grid-cols-6' : 'md:grid-cols-5 print:grid-cols-5'
                    )}>
                        <div className="rounded-xl border border-[#dce1e6] bg-[#f6f9fc] p-3">
                            <span className="text-[11px] font-semibold text-[#42565a]">رصيد الافتتاح</span>
                            <p className="mt-1 text-sm font-extrabold tabular-nums text-[#1f2e3c]">
                                {formatCurrency(statement.openingBalance)}
                            </p>
                            <span className="text-[10px] text-[#42565a] tabular-nums" dir="ltr">{formatAppDate(statement.openingDate)}</span>
                        </div>
                        <div className="rounded-xl border border-emerald-200 bg-emerald-50/40 p-3">
                            <span className="text-[11px] font-semibold text-emerald-800">إجمالي الداخل (+)</span>
                            <p className="mt-1 text-sm font-extrabold tabular-nums text-emerald-700">
                                +{formatCurrency(statement.totalInflow)}
                            </p>
                            <span className="text-[10px] text-[#42565a]">إيرادات وتحصيلات</span>
                        </div>
                        <div className="rounded-xl border border-rose-200 bg-rose-50/40 p-3">
                            <span className="text-[11px] font-semibold text-rose-800">إجمالي الخارج (-)</span>
                            <p className="mt-1 text-sm font-extrabold tabular-nums text-rose-700">
                                -{formatCurrency(statement.totalOutflow)}
                            </p>
                            <span className="text-[10px] text-[#42565a]">مصروفات ومدفوعات</span>
                        </div>
                        <div className="rounded-xl border border-[#c9ddf0] bg-[#f0f6fb] p-3">
                            <span className="text-[11px] font-semibold text-[#2a70ab]">صافي التحويلات</span>
                            <p className={clsx(
                                'mt-1 text-sm font-extrabold tabular-nums',
                                statement.netTransfers >= 0 ? 'text-[#2a70ab]' : 'text-amber-700'
                            )}>
                                {statement.netTransfers >= 0 ? '+' : ''}{formatCurrency(statement.netTransfers)}
                            </p>
                            <span className="text-[10px] text-[#42565a]">بين الصناديق</span>
                        </div>
                        {statement.netAdjustments !== 0 && (
                            <div className="rounded-xl border border-amber-200 bg-amber-50/50 p-3">
                                <span className="text-[11px] font-semibold text-amber-800">صافي التسويات</span>
                                <p className={clsx(
                                    'mt-1 text-sm font-extrabold tabular-nums',
                                    statement.netAdjustments >= 0 ? 'text-emerald-700' : 'text-rose-700'
                                )}>
                                    {statement.netAdjustments >= 0 ? '+' : ''}{formatCurrency(statement.netAdjustments)}
                                </p>
                                <span className="text-[10px] text-[#42565a]">قيود تسوية الصندوق</span>
                            </div>
                        )}
                        <div className="col-span-2 md:col-span-1 rounded-xl border border-[#16222d] bg-[#1f2e3c] p-3 text-white">
                            <span className="text-[11px] font-semibold text-white/75">الرصيد الدفتري الحالي</span>
                            <p className="mt-1 text-base font-extrabold tabular-nums">
                                {formatCurrency(statement.currentExpectedBalance)}
                            </p>
                            <span className="text-[10px] text-white/65">
                                {statement.lastReconciliation
                                    ? `آخر مطابقة: ${formatAppDate(statement.lastReconciliation.date)}`
                                    : 'لم تتم مطابقة بعد'}
                            </span>
                        </div>
                    </div>
                )}

                {/* Filters Toolbar */}
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#dce1e6] bg-[#eef3f7]/60 px-4 py-3 print:hidden">
                    <div className="flex flex-wrap items-center gap-2">
                        <div className="relative min-w-[200px]">
                            <Search size={14} className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-[#42565a]" />
                            <input
                                type="text"
                                value={searchQuery}
                                onChange={e => setSearchQuery(e.target.value)}
                                placeholder="بحث في البيان، الجهة، المبلغ..."
                                className="h-9 w-full rounded-lg border border-[#dce1e6] bg-white pr-8 pl-3 text-xs text-[#1f2e3c] placeholder:text-[#42565a]/60 focus:border-[#2a70ab] focus:outline-none"
                            />
                        </div>

                        <div className="inline-flex flex-wrap items-center rounded-lg border border-[#dce1e6] bg-white p-0.5 text-xs font-semibold">
                            {([
                                { id: 'all', label: 'الكل' },
                                { id: 'this_month', label: currentMonthName },
                                { id: 'last_month', label: 'السابق' },
                                { id: 'last_30_days', label: 'آخر 30 يوم' },
                                { id: 'custom', label: 'مخصص' },
                            ] as const).map(p => (
                                <button
                                    key={p.id}
                                    type="button"
                                    onClick={() => handleDatePresetChange(p.id)}
                                    className={clsx(
                                        'rounded-md px-2.5 py-1 transition-colors',
                                        datePreset === p.id ? 'bg-[#1f2e3c] text-white font-bold' : 'text-[#42565a] hover:text-[#1f2e3c]'
                                    )}
                                >
                                    {p.label}
                                </button>
                            ))}
                        </div>

                        {datePreset === 'custom' && (
                            <DateRangeField
                                start={startDate}
                                end={endDate}
                                onChange={({ start, end }) => { setStartDate(start); setEndDate(end); }}
                                size="sm"
                                presets={false}
                                className="w-[21rem] max-w-full"
                            />
                        )}

                        <div className="inline-flex flex-wrap items-center rounded-lg border border-[#dce1e6] bg-white p-0.5 text-xs font-semibold">
                            {([
                                { id: 'all', label: 'الكل' },
                                { id: 'income', label: 'وارد' },
                                { id: 'expense', label: 'صادر' },
                                { id: 'transfer', label: 'تحويلات' },
                                { id: 'adjustment', label: 'تسويات' },
                            ] as const).map(t => (
                                <button
                                    key={t.id}
                                    type="button"
                                    onClick={() => setTypeFilter(t.id)}
                                    className={clsx(
                                        'rounded-md px-2.5 py-1 transition-colors',
                                        typeFilter === t.id ? 'bg-[#2a70ab] text-white font-bold' : 'text-[#42565a] hover:text-[#1f2e3c]'
                                    )}
                                >
                                    {t.label}
                                </button>
                            ))}
                        </div>
                    </div>

                    <div className="flex items-center gap-2">
                        <button
                            type="button"
                            onClick={() => setSortOrder(prev => prev === 'desc' ? 'asc' : 'desc')}
                            className="inline-flex items-center gap-1.5 rounded-lg border border-[#dce1e6] bg-white px-2.5 py-1.5 text-xs font-bold text-[#1f2e3c] hover:bg-[#f6f9fc]"
                        >
                            <ArrowUpDown size={13} />
                            {sortOrder === 'desc' ? 'الأحدث أولاً' : 'الأقدم أولاً'}
                        </button>
                        <span className="text-xs font-bold text-[#42565a] tabular-nums">
                            {filteredItems.length} حركة
                        </span>
                    </div>
                </div>

                {/* Ledger Table */}
                <div className="flex-1 overflow-y-auto p-4 bg-[#eef3f7]/35">
                    {isLoading ? (
                        <div className="flex flex-col items-center justify-center p-12 text-[#42565a]">
                            <RefreshCw size={26} className="animate-spin text-[#2a70ab] mb-2" />
                            <p className="text-sm font-bold">جاري تحميل حركات كشف الحساب...</p>
                        </div>
                    ) : filteredItems.length === 0 ? (
                        <div className="flex flex-col items-center justify-center p-12 text-[#42565a]">
                            <Filter size={28} className="text-[#dce1e6] mb-2" />
                            <p className="text-sm font-bold text-[#1f2e3c]">لا توجد حركات مطابقة للفلاتر المحددة</p>
                            <p className="text-xs text-[#42565a] mt-1">جرّب تغيير نطاق التاريخ أو تصفية البحث</p>
                        </div>
                    ) : (
                        <div className="overflow-x-auto rounded-xl border border-[#dce1e6] bg-white">
                            <table className="w-full text-right text-xs">
                                <thead className="bg-[#f6f9fc] text-[#42565a] font-bold border-b border-[#dce1e6]">
                                    <tr>
                                        <th className="p-3 w-24">التاريخ</th>
                                        <th className="p-3 w-32">النوع</th>
                                        <th className="p-3">البيان والجهة</th>
                                        <th className="p-3 w-28">البند</th>
                                        <th className="p-3 w-28 text-emerald-700">داخل (+)</th>
                                        <th className="p-3 w-28 text-rose-700">خارج (-)</th>
                                        <th className="p-3 w-32 text-[#1f2e3c]">الرصيد بعد الحركة</th>
                                    </tr>
                                </thead>
                                <tbody className="divide-y divide-[#eef3f7]">
                                    {filteredItems.map(item => {
                                        const isOpening = item.type === 'opening';
                                        const isIncome = item.type === 'income';
                                        const isExpense = item.type === 'expense';
                                        const isTransferIn = item.type === 'transfer_in';
                                        const isTransferOut = item.type === 'transfer_out';
                                        const isAdjIn = item.type === 'adjustment_in';
                                        const isAdjOut = item.type === 'adjustment_out';

                                        return (
                                            <tr key={item.id} className={clsx('hover:bg-[#eef3f7]/50 transition-colors', isOpening && 'bg-amber-50/35')}>
                                                <td className="p-3 text-[#42565a] tabular-nums whitespace-nowrap" dir="ltr">{formatAppDate(item.date)}</td>
                                                <td className="p-3 whitespace-nowrap">
                                                    {isOpening && (
                                                        <span className="inline-flex items-center rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-[11px] font-bold text-amber-800">
                                                            رصيد بداية
                                                        </span>
                                                    )}
                                                    {isIncome && (
                                                        <span className="inline-flex items-center gap-1 rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[11px] font-bold text-emerald-700">
                                                            <ArrowDownRight size={12} />
                                                            وارد
                                                        </span>
                                                    )}
                                                    {isExpense && (
                                                        <span className="inline-flex items-center gap-1 rounded-full border border-rose-200 bg-rose-50 px-2 py-0.5 text-[11px] font-bold text-rose-700">
                                                            <ArrowUpLeft size={12} />
                                                            صادر
                                                        </span>
                                                    )}
                                                    {isTransferIn && (
                                                        <span className="inline-flex items-center gap-1 rounded-full border border-[#c9ddf0] bg-[#f0f6fb] px-2 py-0.5 text-[11px] font-bold text-[#2a70ab]">
                                                            <ArrowLeftRight size={12} />
                                                            تحويل وارد
                                                        </span>
                                                    )}
                                                    {isTransferOut && (
                                                        <span className="inline-flex items-center gap-1 rounded-full border border-[#dce1e6] bg-[#eef3f7] px-2 py-0.5 text-[11px] font-bold text-[#42565a]">
                                                            <ArrowLeftRight size={12} />
                                                            تحويل صادر
                                                        </span>
                                                    )}
                                                    {(isAdjIn || isAdjOut) && (
                                                        <span className="inline-flex items-center gap-1 rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-[11px] font-bold text-amber-800">
                                                            <SlidersHorizontal size={11} />
                                                            قيد تسوية
                                                        </span>
                                                    )}
                                                </td>
                                                <td className="p-3">
                                                    <div className="font-bold text-[#1f2e3c]">{item.title}</div>
                                                    {item.description && (
                                                        <div className="text-[11px] text-[#42565a] mt-0.5">{item.description}</div>
                                                    )}
                                                </td>
                                                <td className="p-3 text-[#42565a]">
                                                    {item.category ? (
                                                        <span className="inline-flex items-center rounded-md bg-[#eef3f7] border border-[#dce1e6] px-1.5 py-0.5 text-[11px] text-[#42565a]">
                                                            {item.category}
                                                        </span>
                                                    ) : (
                                                        <span className="text-[#42565a]/40">—</span>
                                                    )}
                                                </td>
                                                <td className="p-3 tabular-nums font-bold text-emerald-700 whitespace-nowrap">
                                                    {item.inAmount > 0 ? `+${formatCurrency(item.inAmount)}` : '—'}
                                                </td>
                                                <td className="p-3 tabular-nums font-bold text-rose-700 whitespace-nowrap">
                                                    {item.outAmount > 0 ? `-${formatCurrency(item.outAmount)}` : '—'}
                                                </td>
                                                <td className="p-3 tabular-nums font-extrabold text-[#1f2e3c] bg-[#f6f9fc]/70 whitespace-nowrap">
                                                    {formatCurrency(item.runningBalance)}
                                                </td>
                                            </tr>
                                        );
                                    })}
                                </tbody>
                            </table>
                        </div>
                    )}
                </div>

                {/* Footer */}
                <div className="flex items-center justify-between border-t border-[#dce1e6] bg-[#f6f9fc] px-5 py-3 print:hidden">
                    <div className="text-xs text-[#42565a] font-medium">
                        الرصيد الدفتري الحالي: <span className="font-extrabold text-[#1f2e3c] tabular-nums">{statement ? formatCurrency(statement.currentExpectedBalance) : '—'}</span>
                    </div>
                    <button
                        type="button"
                        onClick={onClose}
                        className="rounded-lg bg-[#1f2e3c] px-5 py-2 text-xs font-bold text-white hover:bg-[#16222d] transition-colors"
                    >
                        إغلاق
                    </button>
                </div>
            </div>
        </div>
    );
}
