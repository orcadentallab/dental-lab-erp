import { useEffect, useMemo, useState } from 'react';
import {
    AlertTriangle,
    CheckCircle2,
    ChevronDown,
    ChevronUp,
    Info,
    RefreshCw,
    Scale,
} from 'lucide-react';
import clsx from 'clsx';
import {
    reconcileSupplierAccount,
    type ReconciliationStatementAdjustment,
    type ReconciliationStatementOrder,
    type ReconciliationStatementTransaction,
} from '../../lib/supplierAccountReconciliation';
import {
    loadSupplierReconciliationData,
    type SupplierReconciliationRawData,
} from '../../services/supabase/supplierStatementReconciliation';

interface SupplierAccountReconciliationProps {
    supplierId: string;
    supplierName: string;
    dateRange: { start: string; end: string };
    defaultExpanded?: boolean;
    statementSummary: {
        openingBalance: number;
        totalDebit: number;
        totalCredit: number;
        balance: number;
    };
    statementOrders: ReconciliationStatementOrder[];
    statementTransactions: ReconciliationStatementTransaction[];
    statementAdjustments: ReconciliationStatementAdjustment[];
}

const fmt = (n: number) =>
    n.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 2 });

const fmtSigned = (n: number) => {
    if (Math.abs(n) < 0.01) return '0';
    return `${n > 0 ? '+' : '-'}${fmt(Math.abs(n))}`;
};

export default function SupplierAccountReconciliation({
    supplierId,
    supplierName,
    dateRange,
    defaultExpanded = false,
    statementSummary,
    statementOrders,
    statementTransactions,
    statementAdjustments,
}: SupplierAccountReconciliationProps) {
    const [expanded, setExpanded] = useState(defaultExpanded);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [rawData, setRawData] = useState<SupplierReconciliationRawData | null>(null);
    const [loadedSupplierId, setLoadedSupplierId] = useState<string>('');
    const [expandedCategory, setExpandedCategory] = useState<string | null>(null);
    const [drilldownTab, setDrilldownTab] = useState<'transactions' | 'credits' | 'adjustments'>(
        'transactions'
    );

    useEffect(() => {
        if (defaultExpanded) setExpanded(true);
    }, [defaultExpanded]);

    const fetchReconciliation = async (targetSupplierId: string) => {
        if (!targetSupplierId) return;
        setLoading(true);
        setError(null);
        try {
            const data = await loadSupplierReconciliationData(targetSupplierId);
            setRawData(data);
            setLoadedSupplierId(targetSupplierId);
        } catch (err) {
            setError(err instanceof Error ? err.message : 'تعذر تحميل بيانات المطابقة المالية');
        } finally {
            setLoading(false);
        }
    };

    useEffect(() => {
        if (!expanded || !supplierId) return;
        if (loadedSupplierId === supplierId && rawData) return;
        void fetchReconciliation(supplierId);
    }, [expanded, supplierId, loadedSupplierId, rawData]);

    const result = useMemo(() => {
        if (!rawData || loadedSupplierId !== supplierId) return null;
        return reconcileSupplierAccount({
            dateRange,
            statementEntering: statementSummary.openingBalance,
            statementClosing: statementSummary.balance,
            statementOrders,
            statementTransactions,
            statementAdjustments,
            obligations: rawData.obligations,
            allocations: rawData.allocations,
            credits: rawData.credits,
            adjustmentApplications: rawData.adjustmentApplications,
        });
    }, [
        rawData,
        loadedSupplierId,
        supplierId,
        dateRange,
        statementSummary.openingBalance,
        statementSummary.balance,
        statementOrders,
        statementTransactions,
        statementAdjustments,
    ]);

    const hasUnexplained = result ? Math.abs(result.unexplainedRemainder) >= 0.01 : false;

    return (
        <section
            aria-label="مطابقة الحساب"
            className="mb-4 rounded-2xl border border-indigo-200/80 bg-white shadow-sm print:hidden print-hidden"
        >
            <div className="flex items-center justify-between gap-3 px-4 py-3 sm:px-5">
                <button
                    type="button"
                    onClick={() => setExpanded((prev) => !prev)}
                    aria-expanded={expanded}
                    className="flex flex-1 items-center justify-between gap-3 text-right"
                >
                    <div className="flex items-center gap-3">
                        <div className="rounded-xl bg-indigo-50 p-2 text-indigo-700">
                            <Scale size={18} />
                        </div>
                        <div>
                            <div className="flex flex-wrap items-center gap-2">
                                <h3 className="text-sm font-bold text-slate-900 sm:text-base">
                                    مطابقة الحساب
                                </h3>
                                <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-semibold text-slate-600">
                                    للمعلومات فقط · مستقل عن إقفال المطالبات
                                </span>
                            </div>
                            <p className="mt-0.5 text-xs text-slate-500">
                                مقارنة كشف حساب {supplierName} مع دفتر الالتزامات المالية والتخصيصات والأرصدة الدائنة
                            </p>
                        </div>
                    </div>
                    <div className="flex items-center gap-2 text-slate-500">
                        {result && (
                            <span
                                className={clsx(
                                    'hidden rounded-full px-2.5 py-0.5 text-xs font-bold sm:inline-flex',
                                    result.isMatched
                                        ? 'bg-emerald-50 text-emerald-700'
                                        : hasUnexplained
                                          ? 'bg-rose-50 text-rose-700'
                                          : 'bg-amber-50 text-amber-800'
                                )}
                            >
                                {result.isMatched
                                    ? 'متطابق'
                                    : `فرق: ${fmtSigned(result.closingDifference)} ج.م`}
                            </span>
                        )}
                        {expanded ? <ChevronUp size={18} /> : <ChevronDown size={18} />}
                    </div>
                </button>

                {expanded && (
                    <button
                        type="button"
                        onClick={() => void fetchReconciliation(supplierId)}
                        disabled={loading}
                        title="تحديث بيانات المطابقة"
                        className="rounded-xl border border-slate-200 p-2 text-slate-600 hover:bg-slate-50 disabled:opacity-50"
                    >
                        <RefreshCw size={15} className={clsx(loading && 'animate-spin')} />
                    </button>
                )}
            </div>

            {expanded && (
                <div className="space-y-4 border-t border-slate-100 px-4 py-4 sm:px-5">
                    {loading && !result && (
                        <div className="py-6 text-center text-sm text-slate-500">
                            جارٍ تحميل بيانات المطابقة المالية...
                        </div>
                    )}

                    {error && (
                        <div className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-800">
                            <AlertTriangle size={16} className="mt-0.5 shrink-0" />
                            <div>
                                <p className="font-bold">تعذر تحميل بيانات المطابقة</p>
                                <p className="mt-0.5">{error}</p>
                            </div>
                        </div>
                    )}

                    {result && (
                        <>
                            {/* Summary Grid */}
                            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                                <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3">
                                    <p className="text-[11px] font-semibold text-slate-500">
                                        الرصيد الافتتاحي (الداخل)
                                    </p>
                                    <div className="mt-1.5 space-y-1 text-xs">
                                        <div className="flex justify-between">
                                            <span className="text-slate-600">كشف الحساب:</span>
                                            <span className="font-mono font-bold text-slate-900">
                                                {fmt(result.statementEntering)} ج.م
                                            </span>
                                        </div>
                                        <div className="flex justify-between">
                                            <span className="text-slate-600">الالتزامات المالية:</span>
                                            <span className="font-mono font-bold text-slate-900">
                                                {fmt(result.obligationsEntering)} ج.م
                                            </span>
                                        </div>
                                        <div className="flex justify-between border-t border-slate-200 pt-1">
                                            <span className="text-slate-500">فرق الداخل:</span>
                                            <span className="font-mono font-bold text-slate-700">
                                                {fmtSigned(result.enteringDifference)} ج.م
                                            </span>
                                        </div>
                                    </div>
                                </div>

                                <div className="rounded-xl border border-slate-200 bg-white p-3">
                                    <p className="text-[11px] font-semibold text-slate-500">
                                        رصيد إغلاق كشف الحساب
                                    </p>
                                    <p className="mt-2 font-mono text-lg font-black text-slate-900">
                                        {fmt(result.statementClosing)}{' '}
                                        <span className="text-xs font-normal text-slate-400">ج.م</span>
                                    </p>
                                    <p className="mt-1 text-[11px] text-slate-400">
                                        الحساب المستقل الحالي للكشف
                                    </p>
                                </div>

                                <div className="rounded-xl border border-slate-200 bg-white p-3">
                                    <p className="text-[11px] font-semibold text-slate-500">
                                        رصيد إغلاق الالتزامات المالية
                                    </p>
                                    <p className="mt-2 font-mono text-lg font-black text-indigo-700">
                                        {fmt(result.obligationsClosing)}{' '}
                                        <span className="text-xs font-normal text-slate-400">ج.م</span>
                                    </p>
                                    <p className="mt-1 text-[11px] text-slate-400">
                                        الالتزامات المفتوحة − الأرصدة الدائنة المستقلة
                                    </p>
                                </div>

                                <div
                                    className={clsx(
                                        'rounded-xl border p-3',
                                        result.isMatched
                                            ? 'border-emerald-200 bg-emerald-50/70'
                                            : hasUnexplained
                                              ? 'border-rose-200 bg-rose-50/70'
                                              : 'border-amber-200 bg-amber-50/70'
                                    )}
                                >
                                    <p className="text-[11px] font-semibold text-slate-600">
                                        الفرق بين الرصيدين
                                    </p>
                                    <p
                                        className={clsx(
                                            'mt-2 font-mono text-lg font-black',
                                            result.isMatched
                                                ? 'text-emerald-700'
                                                : hasUnexplained
                                                  ? 'text-rose-700'
                                                  : 'text-amber-800'
                                        )}
                                    >
                                        {fmtSigned(result.closingDifference)}{' '}
                                        <span className="text-xs font-normal">ج.م</span>
                                    </p>
                                    <p className="mt-1 text-[11px] text-slate-600">
                                        مفسّر: {fmtSigned(result.explainedTotal)} · غير مفسّر:{' '}
                                        <span className="font-mono font-bold">
                                            {fmtSigned(result.unexplainedRemainder)}
                                        </span>
                                    </p>
                                </div>
                            </div>

                            {/* Status Banner */}
                            {result.isMatched ? (
                                <div className="flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs font-semibold text-emerald-800">
                                    <CheckCircle2 size={16} className="shrink-0" />
                                    <span>
                                        رصيد كشف الحساب متطابق تماماً مع دفتر الالتزامات المالية لهذه الفترة.
                                    </span>
                                </div>
                            ) : hasUnexplained ? (
                                <div className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-900">
                                    <AlertTriangle size={16} className="mt-0.5 shrink-0 text-rose-600" />
                                    <div>
                                        <p className="font-bold">
                                            يوجد فرق غير مفسّر بمقدار{' '}
                                            <span className="font-mono">
                                                {fmtSigned(result.unexplainedRemainder)} ج.م
                                            </span>
                                        </p>
                                        <p className="mt-0.5 text-rose-700">
                                            الأدلة المتاحة من الحركات والتخصيصات والأرصدة الدائنة والتسويات لا تفسر هذا الجزء بالكامل.
                                        </p>
                                    </div>
                                </div>
                            ) : (
                                <div className="flex items-center gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs font-semibold text-amber-900">
                                    <Info size={16} className="shrink-0 text-amber-600" />
                                    <span>
                                        الفرق مفسّر بالكامل عبر البنود التفصيلية أدناه (المتبقي غير المفسّر = 0).
                                    </span>
                                </div>
                            )}

                            {/* Explanation Categories */}
                            <div className="space-y-2">
                                <h4 className="text-xs font-bold text-slate-700">
                                    تحليل أسباب الفرق
                                </h4>
                                <div className="divide-y divide-slate-100 rounded-xl border border-slate-200">
                                    {result.categories.map((cat) => {
                                        const isOpen = expandedCategory === cat.key;
                                        return (
                                            <div key={cat.key} className="bg-white">
                                                <button
                                                    type="button"
                                                    onClick={() =>
                                                        setExpandedCategory(isOpen ? null : cat.key)
                                                    }
                                                    disabled={cat.items.length === 0}
                                                    className="flex w-full items-center justify-between gap-3 px-3.5 py-2.5 text-right hover:bg-slate-50 disabled:cursor-default disabled:hover:bg-white"
                                                >
                                                    <div className="min-w-0">
                                                        <div className="flex items-center gap-2">
                                                            <span className="text-xs font-bold text-slate-800">
                                                                {cat.title}
                                                            </span>
                                                            <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-semibold text-slate-600">
                                                                {cat.items.length}
                                                            </span>
                                                        </div>
                                                        <p className="mt-0.5 text-[11px] text-slate-500">
                                                            {cat.description}
                                                        </p>
                                                    </div>
                                                    <div className="flex shrink-0 items-center gap-2">
                                                        <span
                                                            className={clsx(
                                                                'font-mono text-xs font-bold',
                                                                Math.abs(cat.impact) < 0.01
                                                                    ? 'text-slate-400'
                                                                    : cat.impact > 0
                                                                      ? 'text-amber-700'
                                                                      : 'text-indigo-700'
                                                            )}
                                                        >
                                                            {fmtSigned(cat.impact)} ج.م
                                                        </span>
                                                        {cat.items.length > 0 &&
                                                            (isOpen ? (
                                                                <ChevronUp size={14} className="text-slate-400" />
                                                            ) : (
                                                                <ChevronDown size={14} className="text-slate-400" />
                                                            ))}
                                                    </div>
                                                </button>
                                                {isOpen && cat.items.length > 0 && (
                                                    <div className="border-t border-slate-100 bg-slate-50/70 px-3.5 py-2">
                                                        <ul className="divide-y divide-slate-200/70 text-xs">
                                                            {cat.items.map((item) => (
                                                                <li
                                                                    key={item.id}
                                                                    className="flex items-center justify-between gap-3 py-1.5"
                                                                >
                                                                    <div className="min-w-0">
                                                                        <p className="truncate font-medium text-slate-800">
                                                                            {item.label}
                                                                        </p>
                                                                        {item.subLabel && (
                                                                            <p className="text-[10px] text-slate-500">
                                                                                {item.subLabel}
                                                                            </p>
                                                                        )}
                                                                    </div>
                                                                    <div className="flex shrink-0 items-center gap-3 font-mono">
                                                                        <span className="text-[11px] text-slate-400">
                                                                            {item.date || '—'}
                                                                        </span>
                                                                        <span className="font-bold text-slate-800">
                                                                            {fmtSigned(item.impact)} ج.م
                                                                        </span>
                                                                    </div>
                                                                </li>
                                                            ))}
                                                        </ul>
                                                    </div>
                                                )}
                                            </div>
                                        );
                                    })}
                                </div>
                            </div>

                            {/* Underlying Drill-down */}
                            <div className="space-y-2">
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                    <h4 className="text-xs font-bold text-slate-700">
                                        تفاصيل الحركات والتخصيصات والأرصدة الدائنة
                                    </h4>
                                    <div className="flex rounded-lg bg-slate-100 p-0.5 text-[11px] font-semibold">
                                        <button
                                            type="button"
                                            onClick={() => setDrilldownTab('transactions')}
                                            className={clsx(
                                                'rounded-md px-2.5 py-1',
                                                drilldownTab === 'transactions'
                                                    ? 'bg-white text-slate-900 shadow-sm'
                                                    : 'text-slate-500'
                                            )}
                                        >
                                            الدفعات ({result.drilldown.transactions.length})
                                        </button>
                                        <button
                                            type="button"
                                            onClick={() => setDrilldownTab('credits')}
                                            className={clsx(
                                                'rounded-md px-2.5 py-1',
                                                drilldownTab === 'credits'
                                                    ? 'bg-white text-slate-900 shadow-sm'
                                                    : 'text-slate-500'
                                            )}
                                        >
                                            الأرصدة الدائنة ({result.drilldown.credits.length})
                                        </button>
                                        <button
                                            type="button"
                                            onClick={() => setDrilldownTab('adjustments')}
                                            className={clsx(
                                                'rounded-md px-2.5 py-1',
                                                drilldownTab === 'adjustments'
                                                    ? 'bg-white text-slate-900 shadow-sm'
                                                    : 'text-slate-500'
                                            )}
                                        >
                                            التسويات ({result.drilldown.adjustments.length})
                                        </button>
                                    </div>
                                </div>

                                <div className="max-h-56 overflow-auto rounded-xl border border-slate-200 text-xs">
                                    {drilldownTab === 'transactions' && (
                                        result.drilldown.transactions.length === 0 ? (
                                            <p className="p-4 text-center text-slate-400">
                                                لا توجد دفعات في هذه الفترة
                                            </p>
                                        ) : (
                                            <table className="w-full text-right">
                                                <thead className="bg-slate-50 text-[11px] text-slate-500">
                                                    <tr>
                                                        <th className="px-3 py-2">التاريخ</th>
                                                        <th className="px-3 py-2">البيان</th>
                                                        <th className="px-3 py-2">المبلغ</th>
                                                        <th className="px-3 py-2">مخصص حتى نهاية الفترة</th>
                                                        <th className="px-3 py-2">تخصيص خارج الفترة</th>
                                                        <th className="px-3 py-2">غير مخصص</th>
                                                    </tr>
                                                </thead>
                                                <tbody className="divide-y divide-slate-100">
                                                    {result.drilldown.transactions.map((tx) => (
                                                        <tr key={tx.id}>
                                                            <td className="px-3 py-2 font-mono text-slate-500">
                                                                {tx.date}
                                                            </td>
                                                            <td className="px-3 py-2 text-slate-800">
                                                                {tx.description}
                                                            </td>
                                                            <td className="px-3 py-2 font-mono font-semibold">
                                                                {fmt(tx.amount)}
                                                            </td>
                                                            <td className="px-3 py-2 font-mono text-emerald-700">
                                                                {fmt(tx.allocatedInPeriod)}
                                                            </td>
                                                            <td className="px-3 py-2 font-mono text-slate-700">
                                                                {fmt(tx.allocatedAfterPeriod)}
                                                            </td>
                                                            <td className="px-3 py-2 font-mono font-bold text-amber-700">
                                                                {fmt(tx.unapplied)}
                                                            </td>
                                                        </tr>
                                                    ))}
                                                </tbody>
                                            </table>
                                        )
                                    )}

                                    {drilldownTab === 'credits' && (
                                        result.drilldown.credits.length === 0 ? (
                                            <p className="p-4 text-center text-slate-400">
                                                لا توجد أرصدة دائنة نشطة
                                            </p>
                                        ) : (
                                            <table className="w-full text-right">
                                                <thead className="bg-slate-50 text-[11px] text-slate-500">
                                                    <tr>
                                                        <th className="px-3 py-2">التاريخ</th>
                                                        <th className="px-3 py-2">المصدر</th>
                                                        <th className="px-3 py-2">التصنيف</th>
                                                        <th className="px-3 py-2">الأصل</th>
                                                        <th className="px-3 py-2">المتبقي</th>
                                                    </tr>
                                                </thead>
                                                <tbody className="divide-y divide-slate-100">
                                                    {result.drilldown.credits.map((c) => (
                                                        <tr key={c.id}>
                                                            <td className="px-3 py-2 font-mono text-slate-500">
                                                                {c.date}
                                                            </td>
                                                            <td className="px-3 py-2 text-slate-700">
                                                                {c.source}
                                                            </td>
                                                            <td className="px-3 py-2 text-slate-600">
                                                                {c.classification === 'standalone'
                                                                    ? 'رصيد مستقل'
                                                                    : c.classification === 'linked_to_payment'
                                                                      ? 'مرتبط بدفعة (محسوب مرة واحدة)'
                                                                      : 'مرتبط بتسوية (محسوب مرة واحدة)'}
                                                            </td>
                                                            <td className="px-3 py-2 font-mono">
                                                                {fmt(c.amount)}
                                                            </td>
                                                            <td className="px-3 py-2 font-mono font-bold text-indigo-700">
                                                                {fmt(c.remainingAmount)}
                                                            </td>
                                                        </tr>
                                                    ))}
                                                </tbody>
                                            </table>
                                        )
                                    )}

                                    {drilldownTab === 'adjustments' && (
                                        result.drilldown.adjustments.length === 0 ? (
                                            <p className="p-4 text-center text-slate-400">
                                                لا توجد تسويات في هذه الفترة
                                            </p>
                                        ) : (
                                            <table className="w-full text-right">
                                                <thead className="bg-slate-50 text-[11px] text-slate-500">
                                                    <tr>
                                                        <th className="px-3 py-2">التاريخ</th>
                                                        <th className="px-3 py-2">السبب</th>
                                                        <th className="px-3 py-2">النوع</th>
                                                        <th className="px-3 py-2">المبلغ</th>
                                                        <th className="px-3 py-2">المطبق على الالتزامات</th>
                                                    </tr>
                                                </thead>
                                                <tbody className="divide-y divide-slate-100">
                                                    {result.drilldown.adjustments.map((a) => (
                                                        <tr key={a.id}>
                                                            <td className="px-3 py-2 font-mono text-slate-500">
                                                                {a.date}
                                                            </td>
                                                            <td className="px-3 py-2 text-slate-800">
                                                                {a.reason}
                                                            </td>
                                                            <td className="px-3 py-2">
                                                                {a.type === 'charge' ? 'خصم' : 'إضافة'}
                                                            </td>
                                                            <td className="px-3 py-2 font-mono">
                                                                {fmt(a.amount)}
                                                            </td>
                                                            <td className="px-3 py-2 font-mono text-emerald-700">
                                                                {fmt(a.appliedToObligations)}
                                                            </td>
                                                        </tr>
                                                    ))}
                                                </tbody>
                                            </table>
                                        )
                                    )}
                                </div>
                            </div>
                        </>
                    )}
                </div>
            )}
        </section>
    );
}
