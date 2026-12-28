import { useCallback, useEffect, useMemo, useState } from 'react';
import { X, RefreshCw } from 'lucide-react';
import clsx from 'clsx';
import { useAuth } from '../context/AuthContext';
import DateRangeField from '../components/ui/DateRangeField';
import { formatAppDateTime } from '../utils/dateFormat';
import BalanceSnapshot from './BalanceSnapshot';
import {
    approveFinancialSnapshot,
    buildFinancialSnapshotPayload,
    createFinancialSnapshot,
    getActionableFinancialWarningFlags,
    listFinancialSnapshots,
    type FinancialReportSnapshot,
    type FinancialSnapshotIssueSummary,
    type FinancialSnapshotPayload,
} from '../services/supabase/financialSnapshots';
import {
    listReconciliationFlags,
    resolveReconciliationFlag,
    type ReconciliationFlag,
} from '../services/supabase/reconciliationFlags';
import {
    formatOpenDateRangeLabel,
    isOpenDateRangeValid,
    OPEN_DATE_RANGE_END,
    OPEN_DATE_RANGE_START,
} from '../utils/dateRange';

const today = () => new Date().toISOString().slice(0, 10);
const monthStart = () => {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-01`;
};
const money = (value: number) => `${value.toLocaleString('en-EG', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
})} ج.م`;

const entityLabel: Record<string, string> = {
    doctor: 'طبيب',
    external_lab: 'مورد',
    designer: 'مصمم',
};

const warningFlagLabel: Record<string, string> = {
    missing_transactions: 'لا توجد حركات مالية مسجلة',
    obligations_without_transactions: 'التزامات بلا حركات مالية',
    payments_without_obligations: 'مدفوعات بلا التزام مقابل',
    issue_settlement_present: 'توجد تسوية رفض أو مشكلة',
    data_missing: 'بيانات مالية ناقصة',
    account_closing_or_dispute_settlement_needed: 'الحساب يحتاج إقفالًا أو تسوية نزاع',
};

const statusLabel: Record<string, string> = {
    approved: 'معتمد',
    corrective: 'تصحيحي',
    draft: 'مسودة',
};

const formatStoredRange = (start: string, end: string) => formatOpenDateRangeLabel({
    start: start === OPEN_DATE_RANGE_START ? undefined : start,
    end: end === OPEN_DATE_RANGE_END ? undefined : end,
});

type NoteModalState =
    | null
    | { kind: 'approve'; snapshot: FinancialReportSnapshot; note: string }
    | { kind: 'resolve'; flag: ReconciliationFlag; note: string };

export default function FinancialReview() {
    const { user } = useAuth();
    const [activeTab, setActiveTab] = useState<'comparison' | 'reconciliation_flags' | 'balance_snapshot'>('comparison');
    const [periodStart, setPeriodStart] = useState(monthStart);
    const [periodEnd, setPeriodEnd] = useState(today);
    const [label, setLabel] = useState('مراجعة الشهر الحالية');
    const [payload, setPayload] = useState<FinancialSnapshotPayload | null>(null);
    const [issues, setIssues] = useState<FinancialSnapshotIssueSummary | null>(null);
    const [snapshots, setSnapshots] = useState<FinancialReportSnapshot[]>([]);
    const [reconciliationFlags, setReconciliationFlags] = useState<ReconciliationFlag[]>([]);
    const [flagFilter, setFlagFilter] = useState<'open' | 'resolved' | 'all'>('open');
    const [flagLoading, setFlagLoading] = useState(false);
    const [resolvingId, setResolvingId] = useState<string | null>(null);
    const [loading, setLoading] = useState(false);
    const [message, setMessage] = useState<string | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [noteModal, setNoteModal] = useState<NoteModalState>(null);

    const isAdmin = user?.role === 'admin';
    const isAccountantOrAdmin = user?.role === 'admin' || user?.role === 'accountant';

    const refreshSnapshots = useCallback(async () => {
        const rows = await listFinancialSnapshots();
        setSnapshots(rows);
    }, []);

    const refreshFlags = useCallback(async () => {
        setFlagLoading(true);
        try {
            const rows = await listReconciliationFlags('all');
            setReconciliationFlags(rows);
        } catch (err) {
            console.error('Failed to load reconciliation flags:', err);
        } finally {
            setFlagLoading(false);
        }
    }, []);

    useEffect(() => {
        refreshSnapshots().catch(err => setError(err instanceof Error ? err.message : 'تعذر تحميل النسخ'));
        refreshFlags();
    }, [refreshSnapshots, refreshFlags]);

    useEffect(() => {
        if (!noteModal) return;
        const onKeyDown = (e: KeyboardEvent) => {
            if (e.key === 'Escape') setNoteModal(null);
        };
        window.addEventListener('keydown', onKeyDown);
        return () => window.removeEventListener('keydown', onKeyDown);
    }, [noteModal]);

    const runPreview = async () => {
        setLoading(true);
        setError(null);
        setMessage(null);
        try {
            const result = await buildFinancialSnapshotPayload(periodStart, periodEnd);
            setPayload(result.payload);
            setIssues(result.issues);
            setMessage('تم إنشاء المقارنة دون تغيير أي بيانات مالية.');
        } catch (err) {
            setError(err instanceof Error ? err.message : 'فشل إنشاء المقارنة');
        } finally {
            setLoading(false);
        }
    };

    const saveDraft = async () => {
        if (!payload || !issues) return;
        setLoading(true);
        setError(null);
        setMessage(null);
        try {
            await createFinancialSnapshot({
                periodStart: payload.periodStart,
                periodEnd: payload.periodEnd,
                label,
                payload,
                issues,
            });
            await refreshSnapshots();
            setMessage('تم حفظ نسخة مسودة للمراجعة.');
        } catch (err) {
            setError(err instanceof Error ? err.message : 'فشل حفظ النسخة');
        } finally {
            setLoading(false);
        }
    };

    const submitApprove = async (snapshot: FinancialReportSnapshot, reason?: string) => {
        setLoading(true);
        setError(null);
        setMessage(null);
        try {
            await approveFinancialSnapshot(snapshot.id, reason?.trim() || undefined);
            await refreshSnapshots();
            setMessage('تم اعتماد النسخة وأصبحت ثابتة غير قابلة للتعديل أو الحذف.');
        } catch (err) {
            setError(err instanceof Error ? err.message : 'فشل اعتماد النسخة');
        } finally {
            setLoading(false);
        }
    };

    const handleApproveClick = (snapshot: FinancialReportSnapshot) => {
        if (snapshot.warningCount > 0) {
            setNoteModal({ kind: 'approve', snapshot, note: '' });
            return;
        }
        void submitApprove(snapshot);
    };

    const submitResolveFlag = async (flag: ReconciliationFlag, notes: string) => {
        setResolvingId(flag.id);
        setError(null);
        setMessage(null);
        try {
            await resolveReconciliationFlag(flag.id, notes.trim() || undefined, user?.id || null);
            await refreshFlags();
            setMessage('تم تحديث حالة التسوية إلى "تم الحل" بنجاح.');
        } catch (err) {
            setError(err instanceof Error ? err.message : 'فشل تحديث التسوية');
        } finally {
            setResolvingId(null);
        }
    };

    const handleConfirmNoteModal = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!noteModal) return;
        if (noteModal.kind === 'approve') {
            if (!noteModal.note.trim()) return;
            const target = noteModal.snapshot;
            const note = noteModal.note;
            setNoteModal(null);
            await submitApprove(target, note);
        } else {
            const target = noteModal.flag;
            const note = noteModal.note;
            setNoteModal(null);
            await submitResolveFlag(target, note);
        }
    };

    const previewSummary = payload?.closing.summary;
    const criticalRows = issues?.critical ?? [];
    const warningRows = issues?.warnings ?? [];
    const canSave = isAdmin && payload && issues && !loading;

    const openFlagsCount = useMemo(() => reconciliationFlags.filter(f => f.status === 'open').length, [reconciliationFlags]);
    const filteredFlags = useMemo(() => {
        if (flagFilter === 'all') return reconciliationFlags;
        return reconciliationFlags.filter(f => f.status === flagFilter);
    }, [reconciliationFlags, flagFilter]);

    const groupedCounts = useMemo(() => ({
        doctors: payload?.closing.rows.filter(row => row.entityType === 'doctor').length ?? 0,
        suppliers: payload?.closing.rows.filter(row => row.entityType === 'external_lab').length ?? 0,
        designers: payload?.closing.rows.filter(row => row.entityType === 'designer').length ?? 0,
    }), [payload]);

    return (
        <div className="space-y-4" dir="rtl">
            <section className="rounded-2xl border border-[#dce1e6] bg-white overflow-hidden">
                <div className="px-5 pt-5 pb-3">
                    <h1 className="text-lg font-extrabold text-[#1f2e3c]">المراجعة المالية ولقطة الأرصدة</h1>
                    <p className="mt-1 text-xs text-[#42565a]">
                        مقارنة تقارير النظام مع الالتزامات الشهرية، متابعة التسويات المعلّقة، وحفظ لقطات مقارنة للأرصدة.
                    </p>
                </div>

                <div className="flex items-center gap-1 border-t border-[#eef3f7] px-4 overflow-x-auto">
                    <button
                        type="button"
                        onClick={() => setActiveTab('comparison')}
                        className={clsx(
                            'py-3 px-3 text-xs font-bold border-b-2 transition-colors whitespace-nowrap',
                            activeTab === 'comparison'
                                ? 'border-[#2a70ab] text-[#2a70ab]'
                                : 'border-transparent text-[#42565a] hover:text-[#1f2e3c]'
                        )}
                    >
                        المقارنة والاعتماد الشهري
                    </button>
                    <button
                        type="button"
                        onClick={() => setActiveTab('reconciliation_flags')}
                        className={clsx(
                            'py-3 px-3 text-xs font-bold border-b-2 transition-colors flex items-center gap-2 whitespace-nowrap',
                            activeTab === 'reconciliation_flags'
                                ? 'border-[#2a70ab] text-[#2a70ab]'
                                : 'border-transparent text-[#42565a] hover:text-[#1f2e3c]'
                        )}
                    >
                        <span>تسويات معلّقة</span>
                        {openFlagsCount > 0 && (
                            <span className="rounded-full border border-rose-200 bg-rose-50 px-2 py-0.5 text-[11px] font-bold text-rose-700 tabular-nums">
                                {openFlagsCount}
                            </span>
                        )}
                    </button>
                    <button
                        type="button"
                        onClick={() => setActiveTab('balance_snapshot')}
                        className={clsx(
                            'py-3 px-3 text-xs font-bold border-b-2 transition-colors whitespace-nowrap',
                            activeTab === 'balance_snapshot'
                                ? 'border-[#2a70ab] text-[#2a70ab]'
                                : 'border-transparent text-[#42565a] hover:text-[#1f2e3c]'
                        )}
                    >
                        لقطة الأرصدة
                    </button>
                </div>

                {(message || error) && (
                    <div className="px-5 pb-4 pt-1">
                        {message && <p className="rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs font-bold text-emerald-800">{message}</p>}
                        {error && <p className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs font-bold text-rose-700">{error}</p>}
                    </div>
                )}
            </section>

            {activeTab === 'comparison' && (
                <>
                    <section className="rounded-2xl border border-[#dce1e6] bg-white p-5">
                        <div className="grid gap-3 md:grid-cols-4">
                            <div className="md:col-span-2">
                                <span className="block text-xs font-semibold text-[#42565a]">الفترة</span>
                                <DateRangeField
                                    start={periodStart}
                                    end={periodEnd}
                                    onChange={({ start, end }) => { setPeriodStart(start); setPeriodEnd(end); }}
                                    className="mt-1"
                                />
                            </div>
                            <label className="text-xs font-semibold text-[#42565a] md:col-span-2">
                                اسم النسخة
                                <input
                                    value={label}
                                    onChange={event => setLabel(event.target.value)}
                                    className="mt-1 h-10 w-full rounded-xl border border-[#dce1e6] px-3 text-sm font-normal text-[#1f2e3c] focus:border-[#2a70ab] focus:outline-none"
                                />
                            </label>
                        </div>

                        <div className="mt-4 flex flex-wrap gap-2.5">
                            <button
                                type="button"
                                onClick={runPreview}
                                disabled={loading || !isOpenDateRangeValid({ start: periodStart, end: periodEnd })}
                                className="rounded-xl bg-[#2a70ab] hover:bg-[#255989] px-5 py-2.5 text-xs font-bold text-white disabled:opacity-50 transition-colors"
                            >
                                {loading ? 'جاري المراجعة...' : 'إنشاء مقارنة'}
                            </button>
                            {canSave && (
                                <button
                                    type="button"
                                    onClick={saveDraft}
                                    className="rounded-xl bg-[#1f2e3c] hover:bg-[#16222d] px-5 py-2.5 text-xs font-bold text-white transition-colors"
                                >
                                    حفظ نسخة مسودة
                                </button>
                            )}
                        </div>

                        <p className="mt-2.5 text-xs text-[#42565a]">
                            {formatOpenDateRangeLabel({ start: periodStart, end: periodEnd })}
                        </p>
                    </section>

                    {previewSummary && (
                        <>
                            <section className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
                                <SummaryCard label="الرصيد حسب التقارير الحالية" value={money(previewSummary.totalOfficialBalance)} />
                                <SummaryCard label="الرصيد حسب الالتزامات" value={money(previewSummary.totalObligationBasedBalance)} />
                                <SummaryCard
                                    label="إجمالي الفرق"
                                    value={money(previewSummary.totalDifference)}
                                    danger={Math.abs(previewSummary.totalDifference) >= 0.01}
                                />
                                <SummaryCard
                                    label="أطراف تحتاج مراجعة"
                                    value={String(previewSummary.entitiesWithDifference)}
                                    danger={previewSummary.entitiesWithDifference > 0}
                                />
                            </section>

                            <section className="overflow-hidden rounded-2xl border border-[#dce1e6] bg-white">
                                <div className="border-b border-[#dce1e6] px-5 py-4">
                                    <h2 className="text-sm font-bold text-[#1f2e3c]">تحذيرات مالية تحتاج مراجعة</h2>
                                    <p className="mt-1 text-xs text-[#42565a]">
                                        ملاحظة نطاق التاريخ معلوماتية فقط، ولا تُحتسب تحذيرًا. القائمة التالية تعرض التحذيرات القابلة للتصرف فقط.
                                    </p>
                                </div>
                                <div className="overflow-x-auto">
                                    <table className="min-w-full text-xs">
                                        <thead className="bg-[#f6f9fc] text-[#42565a] font-bold border-b border-[#dce1e6]">
                                            <tr>
                                                <th className="px-4 py-3 text-right">الطرف</th>
                                                <th className="px-4 py-3 text-right">النوع</th>
                                                <th className="px-4 py-3 text-right">سبب التحذير</th>
                                            </tr>
                                        </thead>
                                        <tbody className="divide-y divide-[#eef3f7]">
                                            {warningRows.map(row => (
                                                <tr key={`warning:${row.entityType}:${row.entityId}`}>
                                                    <td className="px-4 py-3 font-bold text-[#1f2e3c]">{row.entityName}</td>
                                                    <td className="px-4 py-3 text-[#42565a]">{entityLabel[row.entityType]}</td>
                                                    <td className="px-4 py-3 text-amber-800">
                                                        {getActionableFinancialWarningFlags(row.flags)
                                                            .map(flag => warningFlagLabel[flag] ?? flag)
                                                            .join(' · ')}
                                                    </td>
                                                </tr>
                                            ))}
                                            {warningRows.length === 0 && (
                                                <tr>
                                                    <td colSpan={3} className="px-4 py-8 text-center text-emerald-700 font-semibold">
                                                        لا توجد تحذيرات مالية قابلة للتصرف.
                                                    </td>
                                                </tr>
                                            )}
                                        </tbody>
                                    </table>
                                </div>
                            </section>

                            <section className="rounded-2xl border border-[#dce1e6] bg-white p-5">
                                <h2 className="text-sm font-bold text-[#1f2e3c]">
                                    الرصيد الختامي التراكمي — {formatOpenDateRangeLabel({ end: periodEnd })}
                                </h2>
                                <div className="mt-3 flex flex-wrap gap-2 text-xs">
                                    <Badge>أطباء: {groupedCounts.doctors}</Badge>
                                    <Badge>موردون: {groupedCounts.suppliers}</Badge>
                                    <Badge>مصممون: {groupedCounts.designers}</Badge>
                                    <Badge danger={criticalRows.length > 0}>أخطاء حرجة: {criticalRows.length}</Badge>
                                    <Badge>تحذيرات: {warningRows.length}</Badge>
                                </div>
                            </section>

                            <section className="overflow-hidden rounded-2xl border border-[#dce1e6] bg-white">
                                <div className="border-b border-[#dce1e6] px-5 py-4">
                                    <h2 className="text-sm font-bold text-[#1f2e3c]">الفروق التي تمنع الاعتماد</h2>
                                    <p className="mt-1 text-xs text-[#42565a]">
                                        لا يتم تعديل أي رقم من هذه الشاشة؛ الفروق للمراجعة والمعالجة فقط.
                                    </p>
                                </div>
                                <div className="overflow-x-auto">
                                    <table className="min-w-full text-xs">
                                        <thead className="bg-[#f6f9fc] text-[#42565a] font-bold border-b border-[#dce1e6]">
                                            <tr>
                                                <th className="px-4 py-3 text-right">الطرف</th>
                                                <th className="px-4 py-3 text-right">النوع</th>
                                                <th className="px-4 py-3 text-right">الحالي</th>
                                                <th className="px-4 py-3 text-right">قيد مدين</th>
                                                <th className="px-4 py-3 text-right">قيد دائن</th>
                                                <th className="px-4 py-3 text-right">بعد الالتزامات والقيود</th>
                                                <th className="px-4 py-3 text-right">الفرق</th>
                                            </tr>
                                        </thead>
                                        <tbody className="divide-y divide-[#eef3f7]">
                                            {(payload?.closing.rows ?? [])
                                                .filter(row => Math.abs(row.difference) >= 0.01)
                                                .map(row => (
                                                    <tr key={`${row.entityType}:${row.entityId}`}>
                                                        <td className="px-4 py-3 font-bold text-[#1f2e3c]">{row.entityName}</td>
                                                        <td className="px-4 py-3 text-[#42565a]">{entityLabel[row.entityType]}</td>
                                                        <td className="px-4 py-3 tabular-nums">{money(row.officialBalance)}</td>
                                                        <td className="px-4 py-3 tabular-nums">{money(row.adjustmentDebitTotal)}</td>
                                                        <td className="px-4 py-3 tabular-nums">{money(row.adjustmentCreditTotal)}</td>
                                                        <td className="px-4 py-3 tabular-nums">{money(row.obligationBasedBalance)}</td>
                                                        <td className="px-4 py-3 tabular-nums font-bold text-rose-700">{money(row.difference)}</td>
                                                    </tr>
                                                ))}
                                            {criticalRows.length === 0 && (
                                                <tr><td colSpan={7} className="px-4 py-8 text-center text-emerald-700 font-semibold">لا توجد فروق حرجة.</td></tr>
                                            )}
                                        </tbody>
                                    </table>
                                </div>
                            </section>

                            <section className="rounded-2xl border border-[#dce1e6] bg-white p-5">
                                <h2 className="text-sm font-bold text-[#1f2e3c]">تشخيص الفروق على مستوى الأوردر</h2>
                                <p className="mt-1 text-xs text-[#42565a]">
                                    عرض للقراءة فقط يوضح قيمة الأوردر الرسمية مقابل الالتزام الفعال أو الملغي.
                                </p>
                                <div className="mt-4 space-y-2.5">
                                    {(payload?.closing.rows ?? [])
                                        .filter(row => Math.abs(row.difference) >= 0.01)
                                        .map(row => (
                                            <details
                                                key={`details:${row.entityType}:${row.entityId}`}
                                                className="rounded-xl border border-[#dce1e6] bg-[#f6f9fc] overflow-hidden"
                                            >
                                                <summary className="cursor-pointer px-4 py-3 text-xs font-bold text-[#1f2e3c]">
                                                    {row.entityName} · {entityLabel[row.entityType]} · <span className="tabular-nums text-rose-700">{money(row.difference)}</span>
                                                    <span className="mr-2 font-normal text-[#42565a]">
                                                        ({row.orderDifferences.length} أوردر مختلف)
                                                    </span>
                                                </summary>
                                                <div className="overflow-x-auto border-t border-[#dce1e6] bg-white">
                                                    <table className="min-w-full text-xs">
                                                        <thead className="bg-[#f6f9fc] text-[#42565a]">
                                                            <tr>
                                                                <th className="px-3 py-2 text-right">الأوردر</th>
                                                                <th className="px-3 py-2 text-right">الحالة</th>
                                                                <th className="px-3 py-2 text-right">الرسمي</th>
                                                                <th className="px-3 py-2 text-right">التزام فعال</th>
                                                                <th className="px-3 py-2 text-right">التزام ملغي</th>
                                                                <th className="px-3 py-2 text-right">مصادر الالتزام الفعال</th>
                                                                <th className="px-3 py-2 text-right">التصنيف</th>
                                                                <th className="px-3 py-2 text-right">الفرق</th>
                                                            </tr>
                                                        </thead>
                                                        <tbody className="divide-y divide-[#eef3f7]">
                                                            {row.orderDifferences.map(item => (
                                                                <tr key={`${row.entityType}:${row.entityId}:${item.orderId}`}>
                                                                    <td className="px-3 py-2 font-bold tabular-nums">#{item.caseId}</td>
                                                                    <td className="px-3 py-2">{item.status}</td>
                                                                    <td className="px-3 py-2 tabular-nums">{money(item.officialAmount)}</td>
                                                                    <td className="px-3 py-2 tabular-nums">{money(item.activeObligationAmount)}</td>
                                                                    <td className="px-3 py-2 tabular-nums">{money(item.voidObligationAmount)}</td>
                                                                    <td className="px-3 py-2">
                                                                        {item.activeComponents
                                                                            .map(component => `${component.triggerType} · ${component.source} · ${money(component.amount)}`)
                                                                            .join(' | ') || '—'}
                                                                    </td>
                                                                    <td className="px-3 py-2">
                                                                        {item.classification === 'missing_obligation'
                                                                            ? 'التزام ناقص'
                                                                            : item.classification === 'date_range_mismatch'
                                                                                ? 'اختلاف فلتر التاريخ'
                                                                                : item.classification === 'orphan_obligation'
                                                                                    ? 'التزام دون قيمة رسمية'
                                                                                    : 'اختلاف مبلغ'}
                                                                    </td>
                                                                    <td className="px-3 py-2 tabular-nums font-bold text-rose-700">{money(item.difference)}</td>
                                                                </tr>
                                                            ))}
                                                            {row.orderDifferences.length === 0 && (
                                                                <tr>
                                                                    <td colSpan={8} className="px-3 py-5 text-center text-amber-800">
                                                                        الفرق ليس مرتبطًا بأوردر واحد داخل النطاق ويحتاج مراجعة تاريخ أو رصيد افتتاحي.
                                                                    </td>
                                                                </tr>
                                                            )}
                                                        </tbody>
                                                    </table>
                                                </div>
                                            </details>
                                        ))}
                                </div>
                            </section>
                        </>
                    )}

                    <section className="rounded-2xl border border-[#dce1e6] bg-white p-5">
                        <h2 className="text-sm font-bold text-[#1f2e3c]">النسخ المحفوظة للمراجعة</h2>
                        <div className="mt-3 space-y-2.5">
                            {snapshots.map(snapshot => (
                                <div key={snapshot.id} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#dce1e6] bg-[#f6f9fc] p-4">
                                    <div>
                                        <p className="font-bold text-sm text-[#1f2e3c]">{snapshot.label}</p>
                                        <p className="mt-1 text-xs text-[#42565a]">
                                            {formatStoredRange(snapshot.periodStart, snapshot.periodEnd)}
                                        </p>
                                        <div className="mt-2 flex gap-2 text-xs">
                                            <Badge danger={snapshot.criticalIssueCount > 0}>حرج: {snapshot.criticalIssueCount}</Badge>
                                            <Badge>تحذير: {snapshot.warningCount}</Badge>
                                        </div>
                                    </div>
                                    <div className="flex items-center gap-2">
                                        <span className={clsx(
                                            'rounded-full border px-3 py-1 text-xs font-bold',
                                            snapshot.status === 'approved'
                                                ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                                                : snapshot.status === 'corrective'
                                                    ? 'border-[#c9ddf0] bg-[#f0f6fb] text-[#2a70ab]'
                                                    : 'border-[#dce1e6] bg-white text-[#42565a]'
                                        )}>
                                            {statusLabel[snapshot.status] ?? snapshot.status}
                                        </span>
                                        {isAdmin && snapshot.status === 'draft' && (
                                            <button
                                                type="button"
                                                onClick={() => handleApproveClick(snapshot)}
                                                disabled={loading || snapshot.criticalIssueCount > 0}
                                                className="rounded-lg bg-emerald-600 hover:bg-emerald-700 px-3 py-1.5 text-xs font-bold text-white disabled:opacity-40 transition-colors"
                                            >
                                                اعتماد
                                            </button>
                                        )}
                                    </div>
                                </div>
                            ))}
                            {snapshots.length === 0 && <p className="py-5 text-center text-xs text-[#42565a]">لا توجد نسخ محفوظة بعد.</p>}
                        </div>
                    </section>
                </>
            )}

            {activeTab === 'reconciliation_flags' && (
                <section className="space-y-4">
                    <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[#dce1e6] bg-white p-4">
                        <div className="inline-flex rounded-xl border border-[#dce1e6] bg-[#eef3f7] p-0.5 text-xs font-semibold gap-0.5">
                            <button
                                type="button"
                                onClick={() => setFlagFilter('open')}
                                className={clsx(
                                    'rounded-lg px-3.5 py-1.5 transition-colors tabular-nums',
                                    flagFilter === 'open' ? 'bg-[#1f2e3c] text-white font-bold' : 'text-[#42565a] hover:text-[#1f2e3c]'
                                )}
                            >
                                المعلّقة ({openFlagsCount})
                            </button>
                            <button
                                type="button"
                                onClick={() => setFlagFilter('resolved')}
                                className={clsx(
                                    'rounded-lg px-3.5 py-1.5 transition-colors tabular-nums',
                                    flagFilter === 'resolved' ? 'bg-[#1f2e3c] text-white font-bold' : 'text-[#42565a] hover:text-[#1f2e3c]'
                                )}
                            >
                                تم الحل ({reconciliationFlags.filter(f => f.status === 'resolved').length})
                            </button>
                            <button
                                type="button"
                                onClick={() => setFlagFilter('all')}
                                className={clsx(
                                    'rounded-lg px-3.5 py-1.5 transition-colors tabular-nums',
                                    flagFilter === 'all' ? 'bg-[#1f2e3c] text-white font-bold' : 'text-[#42565a] hover:text-[#1f2e3c]'
                                )}
                            >
                                الكل ({reconciliationFlags.length})
                            </button>
                        </div>
                        <button
                            type="button"
                            onClick={refreshFlags}
                            disabled={flagLoading}
                            className="inline-flex items-center gap-1.5 rounded-xl border border-[#dce1e6] bg-white px-3.5 py-2 text-xs font-bold text-[#1f2e3c] hover:bg-[#f6f9fc] disabled:opacity-50"
                        >
                            <RefreshCw size={14} className={clsx(flagLoading && 'animate-spin')} />
                            {flagLoading ? 'جاري التحديث...' : 'تحديث القائمة'}
                        </button>
                    </div>

                    <div className="overflow-hidden rounded-2xl border border-[#dce1e6] bg-white">
                        <div className="border-b border-[#dce1e6] px-5 py-4">
                            <h2 className="text-sm font-bold text-[#1f2e3c]">سجل استثناءات التسوية والاستحقاقات المعلّقة</h2>
                            <p className="mt-1 text-xs text-[#42565a]">
                                توثيق لأي استثناءات أو التزامات تحتاج مراجعة يدوية.
                            </p>
                        </div>
                        <div className="overflow-x-auto">
                            <table className="min-w-full text-xs">
                                <thead className="bg-[#f6f9fc] text-[#42565a] font-bold border-b border-[#dce1e6]">
                                    <tr>
                                        <th className="px-4 py-3 text-right">التاريخ</th>
                                        <th className="px-4 py-3 text-right">الأوردر / الطرف</th>
                                        <th className="px-4 py-3 text-right">الدرجة</th>
                                        <th className="px-4 py-3 text-right">الرسالة والتفاصيل</th>
                                        <th className="px-4 py-3 text-right">الحالة</th>
                                        <th className="px-4 py-3 text-center">الإجراء</th>
                                    </tr>
                                </thead>
                                <tbody className="divide-y divide-[#eef3f7]">
                                    {filteredFlags.map(flag => (
                                        <tr key={flag.id} className={flag.status === 'open' ? 'bg-rose-50/20' : ''}>
                                            <td className="px-4 py-3 whitespace-nowrap text-[#42565a] tabular-nums" dir="ltr">
                                                {formatAppDateTime(flag.createdAt)}
                                            </td>
                                            <td className="px-4 py-3">
                                                {flag.orderId && <div className="tabular-nums font-semibold text-[#1f2e3c]">أوردر: {flag.orderId.slice(0, 8)}</div>}
                                                {flag.entityType && (
                                                    <div className="text-[#42565a]">
                                                        {entityLabel[flag.entityType] || flag.entityType}
                                                    </div>
                                                )}
                                                {!flag.orderId && !flag.entityType && <span className="text-[#42565a]/40">—</span>}
                                            </td>
                                            <td className="px-4 py-3 whitespace-nowrap">
                                                <span className={clsx(
                                                    'rounded-full border px-2.5 py-0.5 text-[11px] font-bold',
                                                    flag.severity === 'error'
                                                        ? 'border-rose-200 bg-rose-50 text-rose-700'
                                                        : 'border-amber-200 bg-amber-50 text-amber-800'
                                                )}>
                                                    {flag.severity === 'error' ? 'حرج' : 'تحذير'}
                                                </span>
                                            </td>
                                            <td className="px-4 py-3">
                                                <p className="font-semibold text-[#1f2e3c]">{flag.message}</p>
                                                {flag.resolutionNotes && (
                                                    <p className="mt-1 text-emerald-800 bg-emerald-50 p-2 rounded-lg border border-emerald-200">
                                                        <span className="font-bold">ملاحظة الحل:</span> {flag.resolutionNotes}
                                                    </p>
                                                )}
                                            </td>
                                            <td className="px-4 py-3 whitespace-nowrap">
                                                <span className={clsx(
                                                    'rounded-full border px-2.5 py-0.5 text-[11px] font-bold',
                                                    flag.status === 'resolved'
                                                        ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                                                        : 'border-rose-200 bg-rose-50 text-rose-700'
                                                )}>
                                                    {flag.status === 'resolved' ? 'تم الحل' : 'معلّق'}
                                                </span>
                                            </td>
                                            <td className="px-4 py-3 text-center whitespace-nowrap">
                                                {flag.status === 'open' && isAccountantOrAdmin && (
                                                    <button
                                                        type="button"
                                                        onClick={() => setNoteModal({ kind: 'resolve', flag, note: '' })}
                                                        disabled={resolvingId === flag.id}
                                                        className="rounded-lg border border-[#c9ddf0] bg-[#f0f6fb] px-3 py-1.5 text-xs font-bold text-[#2a70ab] hover:bg-[#e3eff9] disabled:opacity-50"
                                                    >
                                                        {resolvingId === flag.id ? 'جاري...' : 'تم الحل'}
                                                    </button>
                                                )}
                                                {flag.status === 'resolved' && (
                                                    <span className="text-[#42565a]">مكتمل</span>
                                                )}
                                            </td>
                                        </tr>
                                    ))}
                                    {filteredFlags.length === 0 && (
                                        <tr>
                                            <td colSpan={6} className="px-4 py-8 text-center text-[#42565a]">
                                                {flagLoading ? 'جاري تحميل البيانات...' : 'لا توجد تسويات في هذا الفلتر.'}
                                            </td>
                                        </tr>
                                    )}
                                </tbody>
                            </table>
                        </div>
                    </div>
                </section>
            )}

            {activeTab === 'balance_snapshot' && <BalanceSnapshot embedded />}

            {/* Inline Note Modal (replaces window.prompt) */}
            {noteModal && (
                <div
                    className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#1f2e3c]/45 backdrop-blur-sm"
                    onClick={e => { if (e.target === e.currentTarget) setNoteModal(null); }}
                >
                    <form
                        onSubmit={handleConfirmNoteModal}
                        className="bg-white border border-[#dce1e6] rounded-2xl w-full max-w-md overflow-hidden shadow-xl"
                    >
                        <div className="px-5 py-4 border-b border-[#dce1e6] bg-[#f6f9fc] flex items-center justify-between gap-2">
                            <h3 className="text-sm font-bold text-[#1f2e3c]">
                                {noteModal.kind === 'approve' ? 'اعتماد نسخة المراجعة' : 'معالجة تسوية معلّقة'}
                            </h3>
                            <button
                                type="button"
                                onClick={() => setNoteModal(null)}
                                aria-label="إغلاق"
                                className="grid h-8 w-8 place-items-center rounded-lg text-[#42565a] hover:bg-[#eef3f7]"
                            >
                                <X size={16} />
                            </button>
                        </div>
                        <div className="p-5 space-y-3">
                            <p className="text-xs text-[#42565a]">
                                {noteModal.kind === 'approve'
                                    ? 'توجد تحذيرات غير حرجة. اكتب سبب الاعتماد للمتابعة.'
                                    : 'ملاحظات معالجة التسوية (اختياري).'}
                            </p>
                            <textarea
                                required={noteModal.kind === 'approve'}
                                value={noteModal.note}
                                onChange={e => setNoteModal({ ...noteModal, note: e.target.value })}
                                rows={3}
                                placeholder="اكتب الملاحظة هنا..."
                                className="w-full rounded-xl border border-[#dce1e6] bg-white p-3 text-xs text-[#1f2e3c] focus:border-[#2a70ab] focus:outline-none"
                            />
                        </div>
                        <div className="px-5 py-3 bg-[#f6f9fc] border-t border-[#dce1e6] flex justify-end gap-2">
                            <button
                                type="button"
                                onClick={() => setNoteModal(null)}
                                className="px-4 py-2 rounded-xl border border-[#dce1e6] bg-white hover:bg-[#eef3f7] text-xs font-bold text-[#1f2e3c]"
                            >
                                إلغاء
                            </button>
                            <button
                                type="submit"
                                className="px-4 py-2 rounded-xl bg-[#2a70ab] hover:bg-[#255989] text-xs font-bold text-white"
                            >
                                {noteModal.kind === 'approve' ? 'تأكيد الاعتماد' : 'تم الحل'}
                            </button>
                        </div>
                    </form>
                </div>
            )}
        </div>
    );
}

function SummaryCard({ label, value, danger = false }: { label: string; value: string; danger?: boolean }) {
    return (
        <div className="rounded-2xl border border-[#dce1e6] bg-white p-4">
            <p className="text-xs font-semibold text-[#42565a]">{label}</p>
            <p className={clsx('mt-2 text-xl font-extrabold tabular-nums', danger ? 'text-rose-700' : 'text-[#1f2e3c]')}>{value}</p>
        </div>
    );
}

function Badge({ children, danger = false }: { children: React.ReactNode; danger?: boolean }) {
    return (
        <span className={clsx(
            'rounded-full border px-2.5 py-0.5 font-semibold tabular-nums',
            danger ? 'border-rose-200 bg-rose-50 text-rose-700' : 'border-[#dce1e6] bg-[#eef3f7] text-[#42565a]'
        )}>
            {children}
        </span>
    );
}
