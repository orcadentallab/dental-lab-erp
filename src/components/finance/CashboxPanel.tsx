import { useEffect, useMemo, useState } from 'react';
import {
    ArrowLeftRight, Wallet, Plus, RefreshCw, Pencil, TrendingUp, TrendingDown,
    AlertTriangle, CheckCircle2, FileText, CheckCheck, Shield, Ban, Search, X,
    SlidersHorizontal
} from 'lucide-react';
import clsx from 'clsx';
import { useAuth } from '../../context/AuthContext';
import { useToast } from '../../context/ToastContext';
import {
    financeService,
    type CashboxSummaryRow,
    type CashboxType,
    type Cashbox,
    type CashboxReconciliation,
    type CashboxAdjustment
} from '../../services/financeService';
import DateField from '../ui/DateField';
import { formatAppDate } from '../../utils/dateFormat';
import { DateFilter, filterEntries, type FilterType } from './FinanceFilters';
import CashboxStatementModal from './CashboxStatementModal';
import MultiCashboxReconciliationModal from './MultiCashboxReconciliationModal';

const cashboxTypeLabels: Record<CashboxType, string> = {
    cash: 'نقدي',
    bank: 'حساب بنكي',
    wallet: 'محفظة',
    other: 'أخرى'
};

const today = new Date().toISOString().split('T')[0];

function formatCurrency(value: number) {
    return `${value.toLocaleString(undefined, { maximumFractionDigits: 2 })} ج.م`;
}

function toCashboxType(value: string): CashboxType {
    if (value === 'cash' || value === 'bank' || value === 'wallet' || value === 'other') {
        return value;
    }
    return 'cash';
}

const initialNewCashbox: {
    name: string;
    type: CashboxType;
    openingBalance: string;
    openingDate: string;
    feeEnabled: boolean;
    feePercentage: string;
    feeMinAmount: string;
    feeMaxAmount: string;
    isSaving: boolean;
} = {
    name: '',
    type: 'cash',
    openingBalance: '',
    openingDate: today,
    feeEnabled: false,
    feePercentage: '',
    feeMinAmount: '',
    feeMaxAmount: '',
    isSaving: false
};

type DrawerKind = null | 'cashbox' | 'transfer' | 'single-recon' | 'recon-adjust';

export default function CashboxPanel() {
    const { user } = useAuth();
    const { success: toastSuccess, error: toastError } = useToast();
    const isSuperAdmin = user?.username === 'admin';

    const [isLoading, setIsLoading] = useState(false);
    const [rows, setRows] = useState<CashboxSummaryRow[]>([]);
    const [totalExpected, setTotalExpected] = useState(0);
    const [currentMonthNetCashflow, setCurrentMonthNetCashflow] = useState(0);
    const [unreconciledCount, setUnreconciledCount] = useState(0);
    const [oldestReconciliationDays, setOldestReconciliationDays] = useState<number | null>(null);
    const [oldestReconciliationDate, setOldestReconciliationDate] = useState<string | null>(null);
    const [allActiveReconciled, setAllActiveReconciled] = useState(false);
    const [hasNeverReconciledActive, setHasNeverReconciledActive] = useState(false);
    const [transfers, setTransfers] = useState<Awaited<ReturnType<typeof financeService.getCashboxTransfers>>>([]);
    const [reconciliationsHistory, setReconciliationsHistory] = useState<CashboxReconciliation[]>([]);
    const [cashboxAdjustments, setCashboxAdjustments] = useState<CashboxAdjustment[]>([]);

    // UI Filters
    const [boxFilter, setBoxFilter] = useState<'all' | 'operational' | 'saving'>('all');
    const [boxSearch, setBoxSearch] = useState('');
    const [historyTab, setHistoryTab] = useState<'reconciliations' | 'transfers'>('reconciliations');
    const [historyDateFilter, setHistoryDateFilter] = useState<FilterType>('all');
    const [historySearch, setHistorySearch] = useState('');

    // Modals & Drawers
    const [activeDrawer, setActiveDrawer] = useState<DrawerKind>(null);
    const [selectedCashboxForStatement, setSelectedCashboxForStatement] = useState<Cashbox | null>(null);
    const [isMultiReconcileOpen, setIsMultiReconcileOpen] = useState(false);
    const [pendingDeactivateBox, setPendingDeactivateBox] = useState<Cashbox | null>(null);

    // Drawer Forms
    const [editingCashbox, setEditingCashbox] = useState<Cashbox | null>(null);
    const [newCashbox, setNewCashbox] = useState(initialNewCashbox);
    const [transferForm, setTransferForm] = useState({
        fromCashboxId: '',
        toCashboxId: '',
        amount: '',
        date: today,
        description: ''
    });
    const [reconciliationForm, setReconciliationForm] = useState({
        cashboxId: '',
        actualBalance: '',
        date: today,
        notes: '',
        settleWithAdjustment: false,
        adjustmentReason: ''
    });
    const [reconAdjustForm, setReconAdjustForm] = useState<{
        reconciliationId: string;
        cashboxId: string;
        cashboxName: string;
        direction: 'increase' | 'decrease';
        amount: string;
        date: string;
        reason: string;
    }>({
        reconciliationId: '',
        cashboxId: '',
        cashboxName: '',
        direction: 'increase',
        amount: '',
        date: today,
        reason: ''
    });

    const activeCashboxes = useMemo(() => rows.map(r => r.cashbox).filter(c => c.isActive), [rows]);
    const selectedReconciliationRow = rows.find(r => r.cashbox.id === reconciliationForm.cashboxId);

    const operationalTotal = useMemo(
        () => rows.filter(r => r.cashbox.isActive && !r.cashbox.isSaving).reduce((s, r) => s + r.expectedBalance, 0),
        [rows]
    );
    const operationalCount = useMemo(
        () => rows.filter(r => r.cashbox.isActive && !r.cashbox.isSaving).length,
        [rows]
    );
    const savingTotal = useMemo(
        () => rows.filter(r => r.cashbox.isActive && r.cashbox.isSaving).reduce((s, r) => s + r.expectedBalance, 0),
        [rows]
    );
    const savingCount = useMemo(
        () => rows.filter(r => r.cashbox.isActive && r.cashbox.isSaving).length,
        [rows]
    );

    const settledReconciliationIds = useMemo(() => {
        const set = new Set<string>();
        cashboxAdjustments.forEach(adj => {
            if (adj.reconciliationId) set.add(adj.reconciliationId);
        });
        return set;
    }, [cashboxAdjustments]);

    const visibleRows = useMemo(() => {
        const q = boxSearch.trim().toLowerCase();
        return rows.filter(r => {
            if (boxFilter === 'operational' && r.cashbox.isSaving) return false;
            if (boxFilter === 'saving' && !r.cashbox.isSaving) return false;
            if (q && !r.cashbox.name.toLowerCase().includes(q)) return false;
            return true;
        });
    }, [rows, boxFilter, boxSearch]);

    const visibleTotals = useMemo(() => ({
        balance: visibleRows.reduce((s, r) => s + r.expectedBalance, 0),
        inTotal: visibleRows.reduce((s, r) => s + r.income + r.transferIn + r.adjustmentIncrease, 0),
        outTotal: visibleRows.reduce((s, r) => s + r.expenses + r.transferOut + r.adjustmentDecrease, 0),
    }), [visibleRows]);

    const visibleReconciliations = useMemo(() => {
        const dated = filterEntries(reconciliationsHistory, historyDateFilter);
        const q = historySearch.trim().toLowerCase();
        if (!q) return dated;
        return dated.filter(rec => {
            const boxName = (rows.find(r => r.cashbox.id === rec.cashboxId)?.cashbox.name || '').toLowerCase();
            return boxName.includes(q) || (rec.notes || '').toLowerCase().includes(q);
        });
    }, [reconciliationsHistory, historyDateFilter, historySearch, rows]);

    const visibleTransfers = useMemo(() => {
        const dated = filterEntries(transfers, historyDateFilter);
        const q = historySearch.trim().toLowerCase();
        if (!q) return dated;
        return dated.filter(t => {
            const fromName = (rows.find(r => r.cashbox.id === t.fromCashboxId)?.cashbox.name || '').toLowerCase();
            const toName = (rows.find(r => r.cashbox.id === t.toCashboxId)?.cashbox.name || '').toLowerCase();
            return fromName.includes(q) || toName.includes(q) || (t.description || '').toLowerCase().includes(q);
        });
    }, [transfers, historyDateFilter, historySearch, rows]);

    async function loadData() {
        setIsLoading(true);
        try {
            const [summary, history] = await Promise.all([
                financeService.getCashboxSummary(),
                financeService.getCashboxReconciliationHistory()
            ]);
            setRows(summary.rows);
            setTotalExpected(summary.totalExpected);
            setCurrentMonthNetCashflow(summary.currentMonthNetCashflow);
            setUnreconciledCount(summary.unreconciledCount);
            setOldestReconciliationDays(summary.oldestReconciliationDays);
            setOldestReconciliationDate(summary.oldestReconciliationDate);
            setAllActiveReconciled(summary.allActiveReconciled);
            setHasNeverReconciledActive(summary.hasNeverReconciledActive);
            setTransfers(summary.transfers);
            setCashboxAdjustments(summary.cashboxAdjustments ?? []);
            setReconciliationsHistory(history);
        } catch (error) {
            console.error('Error loading cashboxes:', error);
            toastError('حدث خطأ أثناء تحميل الخزينة');
        } finally {
            setIsLoading(false);
        }
    }

    useEffect(() => {
        loadData();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    useEffect(() => {
        const onKeyDown = (e: KeyboardEvent) => {
            if (e.key === 'Escape') {
                setActiveDrawer(null);
                setPendingDeactivateBox(null);
            }
        };
        window.addEventListener('keydown', onKeyDown);
        return () => window.removeEventListener('keydown', onKeyDown);
    }, []);

    function openAddCashbox() {
        setEditingCashbox(null);
        setNewCashbox(initialNewCashbox);
        setActiveDrawer('cashbox');
    }

    function openEditCashbox(cashbox: Cashbox) {
        setEditingCashbox(cashbox);
        setNewCashbox({
            name: cashbox.name,
            type: cashbox.type,
            openingBalance: cashbox.openingBalance.toString(),
            openingDate: cashbox.openingDate,
            feeEnabled: cashbox.feeEnabled,
            feePercentage: cashbox.feePercentage.toString(),
            feeMinAmount: cashbox.feeMinAmount.toString(),
            feeMaxAmount: cashbox.feeMaxAmount ? cashbox.feeMaxAmount.toString() : '',
            isSaving: cashbox.isSaving || false
        });
        setActiveDrawer('cashbox');
    }

    function openReconAdjustDrawer(rec: CashboxReconciliation) {
        const boxName = rows.find(r => r.cashbox.id === rec.cashboxId)?.cashbox.name || 'صندوق';
        setReconAdjustForm({
            reconciliationId: rec.id,
            cashboxId: rec.cashboxId,
            cashboxName: boxName,
            direction: rec.difference > 0 ? 'increase' : 'decrease',
            amount: Math.abs(rec.difference).toString(),
            date: today,
            reason: `تسوية فرق مطابقة ${formatAppDate(rec.date)}`
        });
        setActiveDrawer('recon-adjust');
    }

    async function handleSaveCashbox(e: React.FormEvent) {
        e.preventDefault();
        if (!isSuperAdmin) return;
        try {
            if (editingCashbox) {
                await financeService.updateCashbox(editingCashbox.id, {
                    name: newCashbox.name,
                    type: newCashbox.type,
                    openingBalance: Number(newCashbox.openingBalance || 0),
                    openingDate: newCashbox.openingDate,
                    feeEnabled: newCashbox.feeEnabled,
                    feePercentage: Number(newCashbox.feePercentage || 0),
                    feeMinAmount: Number(newCashbox.feeMinAmount || 0),
                    feeMaxAmount: newCashbox.feeMaxAmount ? Number(newCashbox.feeMaxAmount) : null,
                    isSaving: newCashbox.isSaving
                });
                toastSuccess('تم تحديث الصندوق بنجاح');
            } else {
                await financeService.addCashbox({
                    name: newCashbox.name,
                    type: newCashbox.type,
                    openingBalance: Number(newCashbox.openingBalance || 0),
                    openingDate: newCashbox.openingDate,
                    isActive: true,
                    feeEnabled: newCashbox.feeEnabled,
                    feePercentage: Number(newCashbox.feePercentage || 0),
                    feeMinAmount: Number(newCashbox.feeMinAmount || 0),
                    feeMaxAmount: newCashbox.feeMaxAmount ? Number(newCashbox.feeMaxAmount) : null,
                    isSaving: newCashbox.isSaving
                });
                toastSuccess('تم إضافة الصندوق بنجاح');
            }
            setNewCashbox(initialNewCashbox);
            setEditingCashbox(null);
            setActiveDrawer(null);
            await loadData();
        } catch (error) {
            console.error('Error saving cashbox:', error);
            toastError('حدث خطأ أثناء حفظ الصندوق');
        }
    }

    async function confirmDeactivateCashbox() {
        if (!isSuperAdmin || !pendingDeactivateBox) return;
        try {
            await financeService.deactivateCashbox(pendingDeactivateBox.id);
            setPendingDeactivateBox(null);
            await loadData();
            toastSuccess('تم تعطيل الصندوق');
        } catch (error) {
            console.error('Error deactivating cashbox:', error);
            toastError('حدث خطأ أثناء تعطيل الصندوق');
        }
    }

    async function handleAddTransfer(e: React.FormEvent) {
        e.preventDefault();
        if (transferForm.fromCashboxId === transferForm.toCashboxId) {
            toastError('لا يمكن التحويل لنفس الصندوق');
            return;
        }
        try {
            await financeService.addCashboxTransfer({
                fromCashboxId: transferForm.fromCashboxId,
                toCashboxId: transferForm.toCashboxId,
                amount: Number(transferForm.amount),
                date: transferForm.date,
                description: transferForm.description,
                createdBy: user?.id || null
            });
            setTransferForm({ fromCashboxId: '', toCashboxId: '', amount: '', date: today, description: '' });
            setActiveDrawer(null);
            await loadData();
            toastSuccess('تم تسجيل التحويل الداخلي');
        } catch (error) {
            console.error('Error adding cashbox transfer:', error);
            toastError('حدث خطأ أثناء تسجيل التحويل');
        }
    }

    async function handleAddReconciliation(e: React.FormEvent) {
        e.preventDefault();
        if (!selectedReconciliationRow) return;
        const actual = Number(reconciliationForm.actualBalance);
        const diff = Math.round((actual - selectedReconciliationRow.expectedBalance) * 100) / 100;
        try {
            const savedRec = await financeService.addCashboxReconciliation({
                cashboxId: reconciliationForm.cashboxId,
                expectedBalance: selectedReconciliationRow.expectedBalance,
                actualBalance: actual,
                difference: diff,
                date: reconciliationForm.date,
                notes: reconciliationForm.notes,
                createdBy: user?.id || null
            });
            if (reconciliationForm.settleWithAdjustment && Math.abs(diff) >= 0.01) {
                await financeService.addCashboxAdjustment({
                    cashboxId: reconciliationForm.cashboxId,
                    amount: Math.abs(diff),
                    type: diff > 0 ? 'increase' : 'decrease',
                    date: reconciliationForm.date,
                    reason: reconciliationForm.adjustmentReason.trim() || reconciliationForm.notes.trim() || `تسوية فرق مطابقة ${formatAppDate(reconciliationForm.date)}`,
                    reconciliationId: savedRec.id,
                    createdBy: user?.id ?? null
                });
            }
            setReconciliationForm({
                cashboxId: '',
                actualBalance: '',
                date: today,
                notes: '',
                settleWithAdjustment: false,
                adjustmentReason: ''
            });
            setActiveDrawer(null);
            await loadData();
            toastSuccess(
                reconciliationForm.settleWithAdjustment && Math.abs(diff) >= 0.01
                    ? 'تم حفظ المطابقة وإنشاء قيد تسوية لتحديث الرصيد الدفتري'
                    : 'تم حفظ المطابقة'
            );
        } catch (error) {
            console.error('Error adding reconciliation:', error);
            toastError('حدث خطأ أثناء حفظ المطابقة');
        }
    }

    async function handleSaveReconAdjust(e: React.FormEvent) {
        e.preventDefault();
        const amt = Number(reconAdjustForm.amount);
        if (!Number.isFinite(amt) || amt <= 0) {
            toastError('يرجى إدخال مبلغ صحيح أكبر من صفر');
            return;
        }
        try {
            await financeService.addCashboxAdjustment({
                cashboxId: reconAdjustForm.cashboxId,
                amount: amt,
                type: reconAdjustForm.direction,
                date: reconAdjustForm.date,
                reason: reconAdjustForm.reason.trim(),
                reconciliationId: reconAdjustForm.reconciliationId || null,
                createdBy: user?.id ?? null
            });
            setActiveDrawer(null);
            await loadData();
            toastSuccess('تم تسجيل قيد التسوية وتصحيح الرصيد الدفتري');
        } catch (error) {
            console.error('Error adding cashbox adjustment:', error);
            toastError('حدث خطأ أثناء تسجيل قيد التسوية');
        }
    }

    const singleReconDiff = selectedReconciliationRow && reconciliationForm.actualBalance.trim() !== ''
        ? Math.round((Number(reconciliationForm.actualBalance) - selectedReconciliationRow.expectedBalance) * 100) / 100
        : null;

    const currentMonthLabel = new Date().toLocaleString('ar-EG', { month: 'long' });

    return (
        <div className="space-y-4">
            {/* Calm Status Strip */}
            {!allActiveReconciled ? (
                <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3">
                    <div className="flex items-center gap-3">
                        <span className="grid h-9 w-9 place-items-center rounded-lg bg-amber-100 text-amber-800 shrink-0">
                            <AlertTriangle size={18} />
                        </span>
                        <div>
                            <p className="font-bold text-[#1f2e3c] text-sm">
                                يوجد {unreconciledCount} صندوق نشط بحاجة لمطابقة
                            </p>
                            <p className="text-xs text-amber-900 mt-0.5">
                                {hasNeverReconciledActive
                                    ? 'يوجد صناديق نشطة لم تُطابق بعد — يُنصح بإجراء جلسة مطابقة أسبوعية.'
                                    : `أقدم مطابقة منذ ${oldestReconciliationDays} يوم${oldestReconciliationDate ? ` (${formatAppDate(oldestReconciliationDate)})` : ''}.`}
                            </p>
                        </div>
                    </div>
                    <button
                        type="button"
                        onClick={() => setIsMultiReconcileOpen(true)}
                        className="inline-flex items-center gap-2 rounded-lg bg-[#2a70ab] px-4 py-2 text-xs font-bold text-white hover:bg-[#255989] transition-colors shrink-0"
                    >
                        <CheckCheck size={15} />
                        بدء جلسة مطابقة شاملة
                    </button>
                </div>
            ) : (
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3">
                    <div className="flex items-center gap-3">
                        <span className="grid h-9 w-9 place-items-center rounded-lg bg-emerald-100 text-emerald-700 shrink-0">
                            <CheckCircle2 size={18} />
                        </span>
                        <div>
                            <p className="font-bold text-[#1f2e3c] text-sm">
                                جميع الصناديق النشطة ({activeCashboxes.length}) مطابقة ومحدثة
                            </p>
                            <p className="text-xs text-emerald-800 mt-0.5">
                                تمت مطابقة كافة الصناديق خلال آخر 7 أيام بنجاح.
                            </p>
                        </div>
                    </div>
                    <button
                        type="button"
                        onClick={() => setIsMultiReconcileOpen(true)}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-300 bg-white px-3.5 py-2 text-xs font-bold text-emerald-800 hover:bg-emerald-50 transition-colors shrink-0"
                    >
                        <CheckCheck size={14} />
                        جلسة مطابقة جديدة
                    </button>
                </div>
            )}

            {/* 4 KPI Cards */}
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                <div className="rounded-2xl border border-[#16222d] bg-[#1f2e3c] p-4 text-white">
                    <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-white/75">إجمالي الخزينة</span>
                        <span className="grid h-7 w-7 place-items-center rounded-lg bg-white/10 text-white">
                            <Wallet size={14} />
                        </span>
                    </div>
                    <p className="mt-2 text-xl sm:text-2xl font-extrabold tabular-nums">
                        {formatCurrency(totalExpected)}
                    </p>
                    <p className="text-[11px] text-white/65 mt-1 tabular-nums">
                        {activeCashboxes.length} صناديق نشطة
                    </p>
                </div>

                <div className="rounded-2xl border border-[#dce1e6] bg-white p-4">
                    <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-[#42565a]">السيولة التشغيلية</span>
                        <span className="grid h-7 w-7 place-items-center rounded-lg bg-[#f0f6fb] text-[#2a70ab]">
                            <Wallet size={14} />
                        </span>
                    </div>
                    <p className="mt-2 text-xl sm:text-2xl font-extrabold tabular-nums text-[#1f2e3c]">
                        {formatCurrency(operationalTotal)}
                    </p>
                    <p className="text-[11px] text-[#42565a] mt-1 tabular-nums">
                        {operationalCount} صناديق تشغيلية
                    </p>
                </div>

                <div className="rounded-2xl border border-[#dce1e6] bg-white p-4">
                    <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-[#42565a]">صناديق الادخار</span>
                        <span className="grid h-7 w-7 place-items-center rounded-lg bg-amber-50 text-amber-700">
                            <Shield size={14} />
                        </span>
                    </div>
                    <p className="mt-2 text-xl sm:text-2xl font-extrabold tabular-nums text-[#1f2e3c]">
                        {formatCurrency(savingTotal)}
                    </p>
                    <p className="text-[11px] text-[#42565a] mt-1 tabular-nums">
                        {savingCount} صندوق ادخار
                    </p>
                </div>

                <div className="rounded-2xl border border-[#dce1e6] bg-white p-4">
                    <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-[#42565a]">
                            صافي التدفق — {currentMonthLabel}
                        </span>
                        <span className={clsx(
                            'grid h-7 w-7 place-items-center rounded-lg',
                            currentMonthNetCashflow >= 0 ? 'bg-emerald-50 text-emerald-700' : 'bg-rose-50 text-rose-700'
                        )}>
                            {currentMonthNetCashflow >= 0 ? <TrendingUp size={14} /> : <TrendingDown size={14} />}
                        </span>
                    </div>
                    <p className={clsx(
                        'mt-2 text-xl sm:text-2xl font-extrabold tabular-nums',
                        currentMonthNetCashflow >= 0 ? 'text-emerald-700' : 'text-rose-700'
                    )}>
                        {currentMonthNetCashflow >= 0 ? '+' : ''}{formatCurrency(currentMonthNetCashflow)}
                    </p>
                    <p className="text-[11px] text-[#42565a] mt-1">
                        {currentMonthNetCashflow >= 0 ? 'تدفق إيجابي هذا الشهر' : 'تدفق سلبي هذا الشهر'}
                    </p>
                </div>
            </div>

            {/* Action & Filter Toolbar */}
            <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2">
                    <div className="inline-flex rounded-xl border border-[#dce1e6] bg-white p-0.5 text-xs font-semibold">
                        {([
                            { id: 'all', label: 'الكل' },
                            { id: 'operational', label: 'تشغيلي' },
                            { id: 'saving', label: 'ادخار' },
                        ] as const).map(f => (
                            <button
                                key={f.id}
                                type="button"
                                onClick={() => setBoxFilter(f.id)}
                                className={clsx(
                                    'rounded-lg px-3 py-1.5 transition-colors',
                                    boxFilter === f.id ? 'bg-[#1f2e3c] text-white font-bold' : 'text-[#42565a] hover:text-[#1f2e3c]'
                                )}
                            >
                                {f.label}
                            </button>
                        ))}
                    </div>

                    <div className="relative">
                        <Search size={14} className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-[#42565a]" />
                        <input
                            type="search"
                            value={boxSearch}
                            onChange={e => setBoxSearch(e.target.value)}
                            placeholder="بحث باسم الصندوق..."
                            className="h-9 w-48 sm:w-56 rounded-xl border border-[#dce1e6] bg-white pr-8 pl-3 text-xs text-[#1f2e3c] placeholder:text-[#42565a]/60 focus:border-[#2a70ab] focus:outline-none"
                        />
                    </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                    <button
                        type="button"
                        onClick={() => setActiveDrawer('single-recon')}
                        className="inline-flex items-center gap-1.5 rounded-xl border border-[#dce1e6] bg-white px-3 py-2 text-xs font-bold text-[#1f2e3c] hover:bg-[#f6f9fc] transition-colors"
                    >
                        <CheckCircle2 size={14} className="text-[#2a70ab]" />
                        مطابقة فردية
                    </button>
                    <button
                        type="button"
                        onClick={() => setActiveDrawer('transfer')}
                        className="inline-flex items-center gap-1.5 rounded-xl border border-[#c9ddf0] bg-[#f0f6fb] px-3 py-2 text-xs font-bold text-[#2a70ab] hover:bg-[#e3eff9] transition-colors"
                    >
                        <ArrowLeftRight size={14} />
                        تحويل بين الصناديق
                    </button>
                    {isSuperAdmin && (
                        <button
                            type="button"
                            onClick={openAddCashbox}
                            className="inline-flex items-center gap-1.5 rounded-xl bg-[#2a70ab] px-3.5 py-2 text-xs font-bold text-white hover:bg-[#255989] transition-colors"
                        >
                            <Plus size={14} />
                            إضافة صندوق
                        </button>
                    )}
                    <button
                        type="button"
                        onClick={loadData}
                        disabled={isLoading}
                        aria-label="تحديث"
                        className="inline-flex h-9 w-9 items-center justify-center rounded-xl border border-[#dce1e6] bg-white text-[#42565a] hover:bg-[#f6f9fc] hover:text-[#1f2e3c] transition-colors"
                    >
                        <RefreshCw size={15} className={clsx(isLoading && 'animate-spin')} />
                    </button>
                </div>
            </div>

            {/* Cashboxes Card (Desktop Table + Mobile Cards) */}
            <section className="rounded-2xl border border-[#dce1e6] bg-white overflow-hidden">
                <div className="px-5 py-3.5 border-b border-[#dce1e6] flex items-center justify-between gap-2">
                    <div>
                        <h3 className="text-sm font-bold text-[#1f2e3c]">الصناديق والحسابات النقدية</h3>
                        <p className="text-xs text-[#42565a] mt-0.5">اضغط على أي صندوق لعرض كشف الحساب التفصيلي</p>
                    </div>
                    <span className="rounded-full border border-[#dce1e6] bg-[#eef3f7] px-2.5 py-0.5 text-xs font-bold text-[#42565a] tabular-nums">
                        {visibleRows.length} صندوق
                    </span>
                </div>

                {/* Desktop Table */}
                <div className="hidden md:block overflow-x-auto">
                    <table className="w-full text-sm text-right">
                        <thead className="bg-[#f6f9fc] text-xs font-bold text-[#42565a] border-b border-[#dce1e6]">
                            <tr>
                                <th className="p-3.5">الصندوق</th>
                                <th className="p-3.5">الرصيد الدفتري</th>
                                <th className="p-3.5">الوارد / الصادر</th>
                                <th className="p-3.5">آخر مطابقة</th>
                                <th className="p-3.5 text-left">إجراءات</th>
                            </tr>
                        </thead>
                        <tbody className="divide-y divide-[#eef3f7]">
                            {visibleRows.map(row => {
                                const totalIn = row.income + row.transferIn + row.adjustmentIncrease;
                                const totalOut = row.expenses + row.transferOut + row.adjustmentDecrease;
                                const lastDiff = row.lastReconciliation?.difference ?? 0;

                                return (
                                    <tr
                                        key={row.cashbox.id}
                                        onClick={() => setSelectedCashboxForStatement(row.cashbox)}
                                        className={clsx(
                                            'cursor-pointer hover:bg-[#eef3f7]/55 transition-colors',
                                            !row.cashbox.isActive && 'opacity-50'
                                        )}
                                    >
                                        <td className="p-3.5">
                                            <div className="font-bold text-[#1f2e3c]">{row.cashbox.name}</div>
                                            <div className="mt-1 flex flex-wrap items-center gap-1.5">
                                                <span className="rounded-full border border-[#dce1e6] bg-[#eef3f7] px-2 py-0.5 text-[10px] font-bold text-[#42565a]">
                                                    {cashboxTypeLabels[row.cashbox.type]}
                                                </span>
                                                {row.cashbox.isSaving && (
                                                    <span className="rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-[10px] font-bold text-amber-800">
                                                        ادخار
                                                    </span>
                                                )}
                                                {row.cashbox.feeEnabled && (
                                                    <span className="rounded-full border border-rose-200 bg-rose-50 px-2 py-0.5 text-[10px] font-bold text-rose-700 tabular-nums">
                                                        رسوم {row.cashbox.feePercentage}%
                                                        {(row.cashbox.feeMinAmount > 0 || row.cashbox.feeMaxAmount) && (
                                                            <> ({row.cashbox.feeMinAmount || 0}–{row.cashbox.feeMaxAmount ?? '∞'} ج.م)</>
                                                        )}
                                                    </span>
                                                )}
                                            </div>
                                        </td>
                                        <td className="p-3.5 tabular-nums font-extrabold text-[#1f2e3c] whitespace-nowrap">
                                            {formatCurrency(row.expectedBalance)}
                                        </td>
                                        <td className="p-3.5 tabular-nums text-xs leading-relaxed whitespace-nowrap">
                                            <div className="text-emerald-700 font-bold">+ {formatCurrency(totalIn)}</div>
                                            <div className="text-rose-700 font-bold">- {formatCurrency(totalOut)}</div>
                                        </td>
                                        <td className="p-3.5 whitespace-nowrap">
                                            <div className="text-xs font-semibold text-[#1f2e3c] tabular-nums" dir="ltr">
                                                {row.lastReconciliation ? formatAppDate(row.lastReconciliation.date) : '—'}
                                            </div>
                                            <div className="mt-1 flex flex-wrap items-center gap-1.5">
                                                {row.reconciliationStatus === 'today' && (
                                                    <span className="rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[10px] font-bold text-emerald-700">
                                                        اليوم
                                                    </span>
                                                )}
                                                {row.reconciliationStatus === 'recent' && (
                                                    <span className="rounded-full border border-[#c9ddf0] bg-[#f0f6fb] px-2 py-0.5 text-[10px] font-bold text-[#2a70ab] tabular-nums">
                                                        منذ {row.daysSinceLastReconciliation} أيام
                                                    </span>
                                                )}
                                                {row.reconciliationStatus === 'overdue' && (
                                                    <span className="rounded-full border border-rose-200 bg-rose-50 px-2 py-0.5 text-[10px] font-bold text-rose-700 tabular-nums">
                                                        متأخرة ({row.daysSinceLastReconciliation} يوم)
                                                    </span>
                                                )}
                                                {row.reconciliationStatus === 'never' && (
                                                    <span className="rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-[10px] font-bold text-amber-800">
                                                        لم تُطابق بعد
                                                    </span>
                                                )}
                                                {row.lastReconciliation && Math.abs(lastDiff) >= 0.01 && (
                                                    <span className="text-[10px] font-bold text-amber-700 tabular-nums">
                                                        فرق: {lastDiff > 0 ? '+' : ''}{formatCurrency(lastDiff)}
                                                    </span>
                                                )}
                                            </div>
                                        </td>
                                        <td className="p-3.5 text-left whitespace-nowrap" onClick={e => e.stopPropagation()}>
                                            <div className="inline-flex items-center gap-1.5">
                                                <button
                                                    type="button"
                                                    onClick={() => setSelectedCashboxForStatement(row.cashbox)}
                                                    className="inline-flex items-center gap-1 rounded-lg border border-[#c9ddf0] bg-[#f0f6fb] px-2.5 py-1.5 text-xs font-bold text-[#2a70ab] hover:bg-[#e3eff9] transition-colors"
                                                >
                                                    <FileText size={13} />
                                                    كشف الحساب
                                                </button>
                                                {isSuperAdmin && (
                                                    <>
                                                        <button
                                                            type="button"
                                                            onClick={() => openEditCashbox(row.cashbox)}
                                                            aria-label="تعديل الصندوق"
                                                            title="تعديل"
                                                            className="grid h-8 w-8 place-items-center rounded-lg text-[#42565a] hover:bg-[#eef3f7] hover:text-[#2a70ab] transition-colors"
                                                        >
                                                            <Pencil size={14} />
                                                        </button>
                                                        {row.cashbox.isActive && (
                                                            <button
                                                                type="button"
                                                                onClick={() => setPendingDeactivateBox(row.cashbox)}
                                                                aria-label="تعطيل الصندوق"
                                                                title="تعطيل"
                                                                className="grid h-8 w-8 place-items-center rounded-lg text-[#42565a] hover:bg-rose-50 hover:text-rose-700 transition-colors"
                                                            >
                                                                <Ban size={14} />
                                                            </button>
                                                        )}
                                                    </>
                                                )}
                                            </div>
                                        </td>
                                    </tr>
                                );
                            })}
                            {visibleRows.length === 0 && (
                                <tr>
                                    <td colSpan={5} className="p-8 text-center text-xs text-[#42565a]">
                                        {boxSearch ? 'لا توجد صناديق مطابقة للبحث' : 'لم يتم إضافة صناديق بعد'}
                                    </td>
                                </tr>
                            )}
                        </tbody>
                        {visibleRows.length > 0 && (
                            <tfoot className="bg-[#f6f9fc] border-t border-[#dce1e6] text-xs font-extrabold text-[#1f2e3c]">
                                <tr>
                                    <td className="p-3.5">إجمالي المعروض ({visibleRows.length})</td>
                                    <td className="p-3.5 tabular-nums whitespace-nowrap">{formatCurrency(visibleTotals.balance)}</td>
                                    <td className="p-3.5 tabular-nums whitespace-nowrap">
                                        <span className="text-emerald-700">+{formatCurrency(visibleTotals.inTotal)}</span>
                                        {' / '}
                                        <span className="text-rose-700">-{formatCurrency(visibleTotals.outTotal)}</span>
                                    </td>
                                    <td colSpan={2} />
                                </tr>
                            </tfoot>
                        )}
                    </table>
                </div>

                {/* Mobile Cards */}
                <div className="md:hidden p-3 space-y-2.5">
                    {visibleRows.map(row => {
                        const totalIn = row.income + row.transferIn + row.adjustmentIncrease;
                        const totalOut = row.expenses + row.transferOut + row.adjustmentDecrease;
                        return (
                            <div
                                key={row.cashbox.id}
                                onClick={() => setSelectedCashboxForStatement(row.cashbox)}
                                className="rounded-xl border border-[#dce1e6] bg-white p-3.5 space-y-2.5"
                            >
                                <div className="flex items-start justify-between gap-2">
                                    <div>
                                        <div className="font-bold text-sm text-[#1f2e3c]">{row.cashbox.name}</div>
                                        <div className="mt-1 flex flex-wrap gap-1">
                                            <span className="rounded-full border border-[#dce1e6] bg-[#eef3f7] px-2 py-0.5 text-[10px] font-bold text-[#42565a]">
                                                {cashboxTypeLabels[row.cashbox.type]}
                                            </span>
                                            {row.cashbox.isSaving && (
                                                <span className="rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-[10px] font-bold text-amber-800">ادخار</span>
                                            )}
                                        </div>
                                    </div>
                                    <div className="tabular-nums font-extrabold text-base text-[#1f2e3c]">
                                        {formatCurrency(row.expectedBalance)}
                                    </div>
                                </div>
                                <div className="grid grid-cols-2 gap-2 text-xs tabular-nums">
                                    <div className="rounded-lg bg-[#f6f9fc] p-2">
                                        <span className="block text-[10px] text-[#42565a]">وارد</span>
                                        <strong className="text-emerald-700">+ {formatCurrency(totalIn)}</strong>
                                    </div>
                                    <div className="rounded-lg bg-[#f6f9fc] p-2">
                                        <span className="block text-[10px] text-[#42565a]">صادر</span>
                                        <strong className="text-rose-700">- {formatCurrency(totalOut)}</strong>
                                    </div>
                                </div>
                                <div className="flex items-center justify-between gap-2 pt-1 text-xs" onClick={e => e.stopPropagation()}>
                                    <span className="text-[#42565a] tabular-nums" dir="ltr">
                                        {row.lastReconciliation ? formatAppDate(row.lastReconciliation.date) : 'لم تُطابق'}
                                    </span>
                                    <div className="flex items-center gap-1.5">
                                        {isSuperAdmin && (
                                            <button
                                                type="button"
                                                onClick={() => openEditCashbox(row.cashbox)}
                                                className="rounded-lg border border-[#dce1e6] bg-white px-2.5 py-1 text-xs font-bold text-[#42565a]"
                                            >
                                                تعديل
                                            </button>
                                        )}
                                        <button
                                            type="button"
                                            onClick={() => setSelectedCashboxForStatement(row.cashbox)}
                                            className="rounded-lg border border-[#c9ddf0] bg-[#f0f6fb] px-2.5 py-1 text-xs font-bold text-[#2a70ab]"
                                        >
                                            كشف الحساب
                                        </button>
                                    </div>
                                </div>
                            </div>
                        );
                    })}
                </div>
            </section>

            {/* Bottom Tabbed History Card */}
            <section className="rounded-2xl border border-[#dce1e6] bg-white overflow-hidden">
                <div className="flex items-center gap-1 border-b border-[#dce1e6] px-4 overflow-x-auto">
                    <button
                        type="button"
                        onClick={() => setHistoryTab('reconciliations')}
                        className={clsx(
                            'py-3 px-3 text-xs font-bold border-b-2 transition-colors whitespace-nowrap',
                            historyTab === 'reconciliations'
                                ? 'border-[#2a70ab] text-[#2a70ab]'
                                : 'border-transparent text-[#42565a] hover:text-[#1f2e3c]'
                        )}
                    >
                        سجل المطابقات
                    </button>
                    <button
                        type="button"
                        onClick={() => setHistoryTab('transfers')}
                        className={clsx(
                            'py-3 px-3 text-xs font-bold border-b-2 transition-colors whitespace-nowrap',
                            historyTab === 'transfers'
                                ? 'border-[#2a70ab] text-[#2a70ab]'
                                : 'border-transparent text-[#42565a] hover:text-[#1f2e3c]'
                        )}
                    >
                        التحويلات الداخلية
                    </button>
                </div>

                <div className="p-4 border-b border-[#dce1e6] flex flex-wrap items-center justify-between gap-2.5">
                    <DateFilter activeFilter={historyDateFilter} onFilterChange={setHistoryDateFilter} rollingPeriods />
                    <div className="relative">
                        <Search size={14} className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-[#42565a]" />
                        <input
                            type="search"
                            value={historySearch}
                            onChange={e => setHistorySearch(e.target.value)}
                            placeholder="بحث في السجل..."
                            className="h-9 w-52 sm:w-60 rounded-lg border border-[#dce1e6] bg-[#eef3f7]/55 pr-8 pl-2.5 text-xs text-[#1f2e3c] placeholder:text-[#42565a]/60 focus:bg-white focus:border-[#2a70ab] focus:outline-none"
                        />
                    </div>
                </div>

                {historyTab === 'reconciliations' ? (
                    <div className="overflow-x-auto">
                        <table className="w-full text-sm text-right">
                            <thead className="bg-[#f6f9fc] text-xs font-bold text-[#42565a] border-b border-[#dce1e6]">
                                <tr>
                                    <th className="p-3.5">التاريخ</th>
                                    <th className="p-3.5">الصندوق</th>
                                    <th className="p-3.5">الدفتري</th>
                                    <th className="p-3.5">الفعلي</th>
                                    <th className="p-3.5">الفرق</th>
                                    <th className="p-3.5">ملاحظات</th>
                                    <th className="p-3.5 text-left">تسوية</th>
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-[#eef3f7]">
                                {visibleReconciliations.map(rec => {
                                    const box = rows.find(r => r.cashbox.id === rec.cashboxId)?.cashbox;
                                    const diff = rec.difference;
                                    const hasDiff = Math.abs(diff) >= 0.01;
                                    const isSettled = settledReconciliationIds.has(rec.id);

                                    return (
                                        <tr key={rec.id} className="hover:bg-[#eef3f7]/45 transition-colors">
                                            <td className="p-3.5 text-xs text-[#42565a] tabular-nums whitespace-nowrap" dir="ltr">{formatAppDate(rec.date)}</td>
                                            <td className="p-3.5 font-bold text-[#1f2e3c]">{box?.name || 'صندوق محذوف'}</td>
                                            <td className="p-3.5 tabular-nums text-[#42565a] whitespace-nowrap">{formatCurrency(rec.expectedBalance)}</td>
                                            <td className="p-3.5 tabular-nums font-bold text-[#1f2e3c] whitespace-nowrap">{formatCurrency(rec.actualBalance)}</td>
                                            <td className="p-3.5 whitespace-nowrap">
                                                {!hasDiff ? (
                                                    <span className="inline-flex items-center gap-1 rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-0.5 text-[11px] font-bold text-emerald-700">
                                                        مطابق
                                                    </span>
                                                ) : diff > 0 ? (
                                                    <span className="inline-flex items-center rounded-full border border-[#c9ddf0] bg-[#f0f6fb] px-2.5 py-0.5 tabular-nums text-[11px] font-bold text-[#2a70ab]">
                                                        فائض +{formatCurrency(diff)}
                                                    </span>
                                                ) : (
                                                    <span className="inline-flex items-center rounded-full border border-rose-200 bg-rose-50 px-2.5 py-0.5 tabular-nums text-[11px] font-bold text-rose-700">
                                                        عجز {formatCurrency(diff)}
                                                    </span>
                                                )}
                                            </td>
                                            <td className="p-3.5 text-xs text-[#42565a]">{rec.notes || '—'}</td>
                                            <td className="p-3.5 text-left whitespace-nowrap">
                                                {!hasDiff ? (
                                                    <span className="text-xs text-[#42565a]/40">—</span>
                                                ) : isSettled ? (
                                                    <span className="inline-flex items-center gap-1 rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-0.5 text-[11px] font-bold text-emerald-700">
                                                        <CheckCircle2 size={12} />
                                                        تمت التسوية بقيد
                                                    </span>
                                                ) : (
                                                    <button
                                                        type="button"
                                                        onClick={() => openReconAdjustDrawer(rec)}
                                                        className="inline-flex items-center gap-1 rounded-lg border border-[#c9ddf0] bg-[#f0f6fb] px-2.5 py-1 text-xs font-bold text-[#2a70ab] hover:bg-[#e3eff9] transition-colors"
                                                    >
                                                        <SlidersHorizontal size={12} />
                                                        تسوية بقيد
                                                    </button>
                                                )}
                                            </td>
                                        </tr>
                                    );
                                })}
                                {visibleReconciliations.length === 0 && (
                                    <tr>
                                        <td colSpan={7} className="p-8 text-center text-xs text-[#42565a]">لا توجد مطابقات مطابقة للفلاتر</td>
                                    </tr>
                                )}
                            </tbody>
                            {visibleReconciliations.length > 0 && (
                                <tfoot className="bg-[#f6f9fc] border-t border-[#dce1e6] text-xs font-extrabold text-[#1f2e3c]">
                                    <tr>
                                        <td colSpan={4} className="p-3.5">صافي الفروقات المعروضة ({visibleReconciliations.length})</td>
                                        <td colSpan={3} className="p-3.5 tabular-nums">
                                            {formatCurrency(visibleReconciliations.reduce((s, r) => s + r.difference, 0))}
                                        </td>
                                    </tr>
                                </tfoot>
                            )}
                        </table>
                    </div>
                ) : (
                    <div className="overflow-x-auto">
                        <table className="w-full text-sm text-right">
                            <thead className="bg-[#f6f9fc] text-xs font-bold text-[#42565a] border-b border-[#dce1e6]">
                                <tr>
                                    <th className="p-3.5">التاريخ</th>
                                    <th className="p-3.5">من صندوق</th>
                                    <th className="p-3.5">إلى صندوق</th>
                                    <th className="p-3.5">المبلغ</th>
                                    <th className="p-3.5">البيان</th>
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-[#eef3f7]">
                                {visibleTransfers.map(transfer => (
                                    <tr key={transfer.id} className="hover:bg-[#eef3f7]/45 transition-colors">
                                        <td className="p-3.5 text-xs text-[#42565a] tabular-nums whitespace-nowrap" dir="ltr">{formatAppDate(transfer.date)}</td>
                                        <td className="p-3.5 font-bold text-[#1f2e3c]">{rows.find(r => r.cashbox.id === transfer.fromCashboxId)?.cashbox.name || 'غير معروف'}</td>
                                        <td className="p-3.5 font-bold text-[#1f2e3c]">{rows.find(r => r.cashbox.id === transfer.toCashboxId)?.cashbox.name || 'غير معروف'}</td>
                                        <td className="p-3.5 font-extrabold tabular-nums text-[#2a70ab] whitespace-nowrap">{formatCurrency(transfer.amount)}</td>
                                        <td className="p-3.5 text-xs text-[#42565a]">{transfer.description || '—'}</td>
                                    </tr>
                                ))}
                                {visibleTransfers.length === 0 && (
                                    <tr>
                                        <td colSpan={5} className="p-8 text-center text-xs text-[#42565a]">لا توجد تحويلات مطابقة للفلاتر</td>
                                    </tr>
                                )}
                            </tbody>
                            {visibleTransfers.length > 0 && (
                                <tfoot className="bg-[#f6f9fc] border-t border-[#dce1e6] text-xs font-extrabold text-[#1f2e3c]">
                                    <tr>
                                        <td colSpan={3} className="p-3.5">إجمالي التحويلات المعروضة ({visibleTransfers.length})</td>
                                        <td colSpan={2} className="p-3.5 tabular-nums">
                                            {formatCurrency(visibleTransfers.reduce((s, t) => s + t.amount, 0))}
                                        </td>
                                    </tr>
                                </tfoot>
                            )}
                        </table>
                    </div>
                )}
            </section>

            {/* Slide-Over Drawer */}
            {activeDrawer && (
                <div
                    className="fixed inset-0 z-50 flex justify-end bg-[#1f2e3c]/45 backdrop-blur-sm"
                    onClick={e => { if (e.target === e.currentTarget) setActiveDrawer(null); }}
                >
                    <div className="w-full max-w-md h-full bg-white border-r border-[#dce1e6] shadow-2xl flex flex-col overflow-hidden">
                        <div className="px-5 py-4 border-b border-[#dce1e6] bg-[#f6f9fc] flex items-center justify-between gap-3">
                            <div>
                                <h3 className="text-sm font-extrabold text-[#1f2e3c]">
                                    {activeDrawer === 'cashbox' && (editingCashbox ? `تعديل صندوق: ${editingCashbox.name}` : 'إضافة صندوق جديد')}
                                    {activeDrawer === 'transfer' && 'تحويل بين الصناديق'}
                                    {activeDrawer === 'single-recon' && 'مطابقة فردية لصندوق'}
                                    {activeDrawer === 'recon-adjust' && 'قيد تسوية فرق مطابقة'}
                                </h3>
                                <p className="text-xs text-[#42565a] mt-0.5">
                                    {activeDrawer === 'cashbox' && 'بيانات الحساب والرسوم البنكية إن وجدت'}
                                    {activeDrawer === 'transfer' && 'نقل سيولة داخلي لا يؤثر على صافي الأرباح'}
                                    {activeDrawer === 'single-recon' && 'مقارنة الدفتري بالفعلي مع خيار التسوية بقيد'}
                                    {activeDrawer === 'recon-adjust' && `تصحيح الرصيد الدفتري لصندوق ${reconAdjustForm.cashboxName}`}
                                </p>
                            </div>
                            <button
                                type="button"
                                onClick={() => setActiveDrawer(null)}
                                aria-label="إغلاق"
                                className="grid h-8 w-8 place-items-center rounded-lg text-[#42565a] hover:bg-[#eef3f7] hover:text-[#1f2e3c]"
                            >
                                <X size={18} />
                            </button>
                        </div>

                        <div className="flex-1 overflow-y-auto p-5">
                            {activeDrawer === 'cashbox' && (
                                <form onSubmit={handleSaveCashbox} className="space-y-4">
                                    <div className="rounded-xl border border-[#dce1e6] bg-[#f6f9fc] px-4 py-3 focus-within:border-[#2a70ab] focus-within:bg-white focus-within:ring-2 focus-within:ring-[#2a70ab]/15 transition-colors">
                                        <label htmlFor="cb-opening" className="block text-xs font-semibold text-[#42565a]">رصيد البداية</label>
                                        <div className="mt-1 flex items-center gap-2">
                                            <input
                                                id="cb-opening"
                                                required
                                                type="number"
                                                min="0"
                                                step="0.01"
                                                inputMode="decimal"
                                                value={newCashbox.openingBalance}
                                                onChange={e => setNewCashbox({ ...newCashbox, openingBalance: e.target.value })}
                                                placeholder="0.00"
                                                className="w-full bg-transparent py-0.5 text-2xl font-extrabold tabular-nums text-[#1f2e3c] placeholder:text-[#42565a]/40 focus:outline-none"
                                            />
                                            <span className="shrink-0 rounded-lg border border-[#dce1e6] bg-white px-2.5 py-1 text-xs font-bold text-[#42565a]">ج.م</span>
                                        </div>
                                    </div>

                                    <div>
                                        <label className="block text-xs font-semibold text-[#42565a] mb-1.5">اسم الصندوق</label>
                                        <input
                                            required
                                            value={newCashbox.name}
                                            onChange={e => setNewCashbox({ ...newCashbox, name: e.target.value })}
                                            placeholder="مثال: حساب البنك الأهلي"
                                            className="h-10 w-full rounded-xl border border-[#dce1e6] bg-white px-3 text-sm text-[#1f2e3c] focus:border-[#2a70ab] focus:outline-none"
                                        />
                                    </div>

                                    <div className="grid grid-cols-2 gap-3">
                                        <div>
                                            <label className="block text-xs font-semibold text-[#42565a] mb-1.5">النوع</label>
                                            <select
                                                value={newCashbox.type}
                                                onChange={e => setNewCashbox({ ...newCashbox, type: toCashboxType(e.target.value) })}
                                                className="h-10 w-full rounded-xl border border-[#dce1e6] bg-white px-3 text-sm text-[#1f2e3c] focus:border-[#2a70ab] focus:outline-none"
                                            >
                                                {Object.entries(cashboxTypeLabels).map(([value, label]) => (
                                                    <option key={value} value={value}>{label}</option>
                                                ))}
                                            </select>
                                        </div>
                                        <div>
                                            <label className="block text-xs font-semibold text-[#42565a] mb-1.5">تاريخ الافتتاح</label>
                                            <DateField
                                                required
                                                value={newCashbox.openingDate}
                                                onChange={openingDate => setNewCashbox({ ...newCashbox, openingDate })}
                                                ariaLabel="تاريخ الافتتاح"
                                                clearable={false}
                                            />
                                        </div>
                                    </div>

                                    <label className="flex items-center justify-between gap-3 rounded-xl border border-[#dce1e6] bg-[#f6f9fc] p-3 cursor-pointer">
                                        <div>
                                            <span className="block text-xs font-bold text-[#1f2e3c]">صندوق ادخار</span>
                                            <span className="block text-[11px] text-[#42565a]">لا يظهر في العمليات اليومية</span>
                                        </div>
                                        <input
                                            type="checkbox"
                                            checked={newCashbox.isSaving}
                                            onChange={e => setNewCashbox({ ...newCashbox, isSaving: e.target.checked })}
                                            className="rounded border-[#dce1e6] text-[#2a70ab] focus:ring-[#2a70ab]"
                                        />
                                    </label>

                                    <label className="flex items-center justify-between gap-3 rounded-xl border border-[#dce1e6] bg-[#f6f9fc] p-3 cursor-pointer">
                                        <div>
                                            <span className="block text-xs font-bold text-[#1f2e3c]">تفعيل مصاريف بنك/محفظة</span>
                                            <span className="block text-[11px] text-[#42565a]">تُحسب تلقائياً عند السداد أو التحويل</span>
                                        </div>
                                        <input
                                            type="checkbox"
                                            checked={newCashbox.feeEnabled}
                                            onChange={e => setNewCashbox({ ...newCashbox, feeEnabled: e.target.checked })}
                                            className="rounded border-[#dce1e6] text-[#2a70ab] focus:ring-[#2a70ab]"
                                        />
                                    </label>

                                    {newCashbox.feeEnabled && (
                                        <div className="rounded-xl border border-[#dce1e6] bg-[#f6f9fc] p-3.5 space-y-2.5">
                                            <div className="text-xs font-bold text-[#1f2e3c]">إعدادات الرسوم والعمولة</div>
                                            <div className="grid grid-cols-3 gap-2">
                                                <div>
                                                    <label className="block text-[11px] font-semibold text-[#42565a] mb-1">النسبة (%)</label>
                                                    <input
                                                        type="number"
                                                        min="0"
                                                        step="0.0001"
                                                        value={newCashbox.feePercentage}
                                                        onChange={e => setNewCashbox({ ...newCashbox, feePercentage: e.target.value })}
                                                        placeholder="1"
                                                        className="h-9 w-full rounded-lg border border-[#dce1e6] bg-white px-2.5 text-xs tabular-nums text-[#1f2e3c] focus:border-[#2a70ab] focus:outline-none"
                                                    />
                                                </div>
                                                <div>
                                                    <label className="block text-[11px] font-semibold text-[#42565a] mb-1">حد أدنى (ج.م)</label>
                                                    <input
                                                        type="number"
                                                        min="0"
                                                        step="0.01"
                                                        value={newCashbox.feeMinAmount}
                                                        onChange={e => setNewCashbox({ ...newCashbox, feeMinAmount: e.target.value })}
                                                        placeholder="0"
                                                        className="h-9 w-full rounded-lg border border-[#dce1e6] bg-white px-2.5 text-xs tabular-nums text-[#1f2e3c] focus:border-[#2a70ab] focus:outline-none"
                                                    />
                                                </div>
                                                <div>
                                                    <label className="block text-[11px] font-semibold text-[#42565a] mb-1">حد أقصى (ج.م)</label>
                                                    <input
                                                        type="number"
                                                        min="0"
                                                        step="0.01"
                                                        value={newCashbox.feeMaxAmount}
                                                        onChange={e => setNewCashbox({ ...newCashbox, feeMaxAmount: e.target.value })}
                                                        placeholder="اختياري"
                                                        className="h-9 w-full rounded-lg border border-[#dce1e6] bg-white px-2.5 text-xs tabular-nums text-[#1f2e3c] focus:border-[#2a70ab] focus:outline-none"
                                                    />
                                                </div>
                                            </div>
                                        </div>
                                    )}

                                    <button
                                        type="submit"
                                        className="w-full h-11 rounded-xl bg-[#2a70ab] hover:bg-[#255989] text-white text-sm font-bold transition-colors"
                                    >
                                        {editingCashbox ? 'حفظ التعديلات' : 'حفظ الصندوق'}
                                    </button>
                                </form>
                            )}

                            {activeDrawer === 'transfer' && (
                                <form onSubmit={handleAddTransfer} className="space-y-4">
                                    <div className="rounded-xl border border-[#dce1e6] bg-[#f6f9fc] px-4 py-3 focus-within:border-[#2a70ab] focus-within:bg-white focus-within:ring-2 focus-within:ring-[#2a70ab]/15 transition-colors">
                                        <label htmlFor="tr-amount" className="block text-xs font-semibold text-[#42565a]">مبلغ التحويل</label>
                                        <div className="mt-1 flex items-center gap-2">
                                            <input
                                                id="tr-amount"
                                                required
                                                type="number"
                                                min="0.01"
                                                step="0.01"
                                                inputMode="decimal"
                                                value={transferForm.amount}
                                                onChange={e => setTransferForm({ ...transferForm, amount: e.target.value })}
                                                placeholder="0.00"
                                                className="w-full bg-transparent py-0.5 text-2xl font-extrabold tabular-nums text-[#1f2e3c] placeholder:text-[#42565a]/40 focus:outline-none"
                                            />
                                            <span className="shrink-0 rounded-lg border border-[#dce1e6] bg-white px-2.5 py-1 text-xs font-bold text-[#42565a]">ج.م</span>
                                        </div>
                                    </div>

                                    <div>
                                        <label className="block text-xs font-semibold text-[#42565a] mb-1.5">من صندوق</label>
                                        <select
                                            required
                                            value={transferForm.fromCashboxId}
                                            onChange={e => setTransferForm({ ...transferForm, fromCashboxId: e.target.value })}
                                            className="h-10 w-full rounded-xl border border-[#dce1e6] bg-white px-3 text-sm text-[#1f2e3c] focus:border-[#2a70ab] focus:outline-none"
                                        >
                                            <option value="">اختر الصندوق المصدر</option>
                                            {activeCashboxes.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
                                        </select>
                                    </div>

                                    <div>
                                        <label className="block text-xs font-semibold text-[#42565a] mb-1.5">إلى صندوق</label>
                                        <select
                                            required
                                            value={transferForm.toCashboxId}
                                            onChange={e => setTransferForm({ ...transferForm, toCashboxId: e.target.value })}
                                            className="h-10 w-full rounded-xl border border-[#dce1e6] bg-white px-3 text-sm text-[#1f2e3c] focus:border-[#2a70ab] focus:outline-none"
                                        >
                                            <option value="">اختر الصندوق المستلم</option>
                                            {activeCashboxes.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
                                        </select>
                                    </div>

                                    <div>
                                        <label className="block text-xs font-semibold text-[#42565a] mb-1.5">التاريخ</label>
                                        <DateField
                                            required
                                            value={transferForm.date}
                                            onChange={date => setTransferForm({ ...transferForm, date })}
                                            ariaLabel="تاريخ التحويل"
                                            clearable={false}
                                        />
                                    </div>

                                    <div>
                                        <label className="block text-xs font-semibold text-[#42565a] mb-1.5">البيان</label>
                                        <input
                                            value={transferForm.description}
                                            onChange={e => setTransferForm({ ...transferForm, description: e.target.value })}
                                            placeholder="مثال: تمويل الخزينة النقدية"
                                            className="h-10 w-full rounded-xl border border-[#dce1e6] bg-white px-3 text-sm text-[#1f2e3c] focus:border-[#2a70ab] focus:outline-none"
                                        />
                                    </div>

                                    <button
                                        type="submit"
                                        className="w-full h-11 rounded-xl bg-[#2a70ab] hover:bg-[#255989] text-white text-sm font-bold transition-colors"
                                    >
                                        تسجيل التحويل
                                    </button>
                                </form>
                            )}

                            {activeDrawer === 'single-recon' && (
                                <form onSubmit={handleAddReconciliation} className="space-y-4">
                                    <div>
                                        <label className="block text-xs font-semibold text-[#42565a] mb-1.5">الصندوق</label>
                                        <select
                                            required
                                            value={reconciliationForm.cashboxId}
                                            onChange={e => setReconciliationForm({ ...reconciliationForm, cashboxId: e.target.value, settleWithAdjustment: false })}
                                            className="h-10 w-full rounded-xl border border-[#dce1e6] bg-white px-3 text-sm text-[#1f2e3c] focus:border-[#2a70ab] focus:outline-none"
                                        >
                                            <option value="">اختر صندوق</option>
                                            {activeCashboxes.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
                                        </select>
                                    </div>

                                    {selectedReconciliationRow && (
                                        <div className="rounded-xl border border-[#dce1e6] bg-[#f6f9fc] p-3 flex items-center justify-between text-xs font-bold">
                                            <span className="text-[#42565a]">الرصيد الدفتري الحالي</span>
                                            <span className="tabular-nums text-sm text-[#1f2e3c]">{formatCurrency(selectedReconciliationRow.expectedBalance)}</span>
                                        </div>
                                    )}

                                    <div className="rounded-xl border border-[#dce1e6] bg-[#f6f9fc] px-4 py-3 focus-within:border-[#2a70ab] focus-within:bg-white focus-within:ring-2 focus-within:ring-[#2a70ab]/15 transition-colors">
                                        <label htmlFor="sr-actual" className="block text-xs font-semibold text-[#42565a]">الرصيد الفعلي (المعدود)</label>
                                        <div className="mt-1 flex items-center gap-2">
                                            <input
                                                id="sr-actual"
                                                required
                                                type="number"
                                                min="0"
                                                step="0.01"
                                                inputMode="decimal"
                                                value={reconciliationForm.actualBalance}
                                                onChange={e => setReconciliationForm({ ...reconciliationForm, actualBalance: e.target.value })}
                                                placeholder="0.00"
                                                className="w-full bg-transparent py-0.5 text-2xl font-extrabold tabular-nums text-[#1f2e3c] placeholder:text-[#42565a]/40 focus:outline-none"
                                            />
                                            <span className="shrink-0 rounded-lg border border-[#dce1e6] bg-white px-2.5 py-1 text-xs font-bold text-[#42565a]">ج.م</span>
                                        </div>
                                    </div>

                                    {singleReconDiff !== null && (
                                        <div className={clsx(
                                            'rounded-xl border p-3 text-xs font-bold tabular-nums',
                                            Math.abs(singleReconDiff) < 0.01
                                                ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                                                : singleReconDiff > 0
                                                    ? 'border-[#c9ddf0] bg-[#f0f6fb] text-[#2a70ab]'
                                                    : 'border-rose-200 bg-rose-50 text-rose-700'
                                        )}>
                                            {Math.abs(singleReconDiff) < 0.01
                                                ? 'مطابق تماماً — لا يوجد فرق'
                                                : singleReconDiff > 0
                                                    ? `فائض: +${formatCurrency(singleReconDiff)}`
                                                    : `عجز: ${formatCurrency(singleReconDiff)}`}
                                        </div>
                                    )}

                                    {singleReconDiff !== null && Math.abs(singleReconDiff) >= 0.01 && (
                                        <>
                                            <label className="flex items-center justify-between gap-3 rounded-xl border border-[#c9ddf0] bg-[#f0f6fb] p-3 cursor-pointer">
                                                <div>
                                                    <span className="block text-xs font-bold text-[#1f2e3c]">إنشاء قيد تسوية صندوق بالفرق</span>
                                                    <span className="block text-[11px] text-[#42565a]">يعدّل الرصيد الدفتري ليطابق الفعلي فوراً</span>
                                                </div>
                                                <input
                                                    type="checkbox"
                                                    checked={reconciliationForm.settleWithAdjustment}
                                                    onChange={e => setReconciliationForm({ ...reconciliationForm, settleWithAdjustment: e.target.checked })}
                                                    className="rounded border-[#dce1e6] text-[#2a70ab] focus:ring-[#2a70ab]"
                                                />
                                            </label>
                                            {reconciliationForm.settleWithAdjustment && (
                                                <div>
                                                    <label className="block text-xs font-semibold text-[#42565a] mb-1.5">سبب التسوية</label>
                                                    <input
                                                        value={reconciliationForm.adjustmentReason}
                                                        onChange={e => setReconciliationForm({ ...reconciliationForm, adjustmentReason: e.target.value })}
                                                        placeholder="مثال: فرق جرد فعلي غير معروف سببه"
                                                        className="h-10 w-full rounded-xl border border-[#dce1e6] bg-white px-3 text-sm text-[#1f2e3c] focus:border-[#2a70ab] focus:outline-none"
                                                    />
                                                </div>
                                            )}
                                        </>
                                    )}

                                    <div>
                                        <label className="block text-xs font-semibold text-[#42565a] mb-1.5">تاريخ المطابقة</label>
                                        <DateField
                                            required
                                            value={reconciliationForm.date}
                                            onChange={date => setReconciliationForm({ ...reconciliationForm, date })}
                                            ariaLabel="تاريخ المطابقة"
                                            clearable={false}
                                        />
                                    </div>

                                    <div>
                                        <label className="block text-xs font-semibold text-[#42565a] mb-1.5">ملاحظات</label>
                                        <input
                                            value={reconciliationForm.notes}
                                            onChange={e => setReconciliationForm({ ...reconciliationForm, notes: e.target.value })}
                                            placeholder="ملاحظات المطابقة..."
                                            className="h-10 w-full rounded-xl border border-[#dce1e6] bg-white px-3 text-sm text-[#1f2e3c] focus:border-[#2a70ab] focus:outline-none"
                                        />
                                    </div>

                                    <button
                                        type="submit"
                                        className="w-full h-11 rounded-xl bg-[#2a70ab] hover:bg-[#255989] text-white text-sm font-bold transition-colors"
                                    >
                                        حفظ المطابقة
                                    </button>
                                </form>
                            )}

                            {activeDrawer === 'recon-adjust' && (
                                <form onSubmit={handleSaveReconAdjust} className="space-y-4">
                                    <div className="rounded-xl border border-[#dce1e6] bg-[#f6f9fc] px-4 py-3 focus-within:border-[#2a70ab] focus-within:bg-white focus-within:ring-2 focus-within:ring-[#2a70ab]/15 transition-colors">
                                        <label htmlFor="ra-amount" className="block text-xs font-semibold text-[#42565a]">مبلغ التسوية</label>
                                        <div className="mt-1 flex items-center gap-2">
                                            <input
                                                id="ra-amount"
                                                required
                                                type="number"
                                                min="0.01"
                                                step="0.01"
                                                inputMode="decimal"
                                                value={reconAdjustForm.amount}
                                                onChange={e => setReconAdjustForm({ ...reconAdjustForm, amount: e.target.value })}
                                                className="w-full bg-transparent py-0.5 text-2xl font-extrabold tabular-nums text-[#1f2e3c] focus:outline-none"
                                            />
                                            <span className="shrink-0 rounded-lg border border-[#dce1e6] bg-white px-2.5 py-1 text-xs font-bold text-[#42565a]">ج.م</span>
                                        </div>
                                    </div>

                                    <div className={clsx(
                                        'rounded-xl border p-3 text-xs font-bold',
                                        reconAdjustForm.direction === 'increase'
                                            ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                                            : 'border-rose-200 bg-rose-50 text-rose-700'
                                    )}>
                                        {reconAdjustForm.direction === 'increase'
                                            ? 'زيادة رصيد الصندوق (+) لتعويض فائض الجرد'
                                            : 'تخفيض رصيد الصندوق (-) لتسوية عجز الجرد'}
                                    </div>

                                    <div>
                                        <label className="block text-xs font-semibold text-[#42565a] mb-1.5">التاريخ</label>
                                        <DateField
                                            required
                                            value={reconAdjustForm.date}
                                            onChange={date => setReconAdjustForm({ ...reconAdjustForm, date })}
                                            ariaLabel="تاريخ القيد"
                                            clearable={false}
                                        />
                                    </div>

                                    <div>
                                        <label className="block text-xs font-semibold text-[#42565a] mb-1.5">السبب / البيان</label>
                                        <input
                                            required
                                            value={reconAdjustForm.reason}
                                            onChange={e => setReconAdjustForm({ ...reconAdjustForm, reason: e.target.value })}
                                            className="h-10 w-full rounded-xl border border-[#dce1e6] bg-white px-3 text-sm text-[#1f2e3c] focus:border-[#2a70ab] focus:outline-none"
                                        />
                                    </div>

                                    <button
                                        type="submit"
                                        className="w-full h-11 rounded-xl bg-[#2a70ab] hover:bg-[#255989] text-white text-sm font-bold transition-colors"
                                    >
                                        حفظ القيد وتصحيح الرصيد الدفتري
                                    </button>
                                </form>
                            )}
                        </div>
                    </div>
                </div>
            )}

            {/* Deactivate Confirm Modal */}
            {pendingDeactivateBox && (
                <div
                    className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#1f2e3c]/45 backdrop-blur-sm"
                    onClick={e => { if (e.target === e.currentTarget) setPendingDeactivateBox(null); }}
                >
                    <div className="bg-white border border-[#dce1e6] rounded-2xl w-full max-w-md overflow-hidden shadow-xl">
                        <div className="px-5 py-4 border-b border-[#dce1e6] flex items-center gap-3">
                            <span className="grid h-9 w-9 place-items-center rounded-xl bg-rose-50 text-rose-700 border border-rose-200">
                                <Ban size={16} />
                            </span>
                            <div>
                                <h3 className="text-sm font-bold text-[#1f2e3c]">تأكيد تعطيل الصندوق</h3>
                                <p className="text-xs text-[#42565a]">{pendingDeactivateBox.name}</p>
                            </div>
                        </div>
                        <div className="p-5 text-sm text-[#1f2e3c]">
                            هل تريد تعطيل هذا الصندوق؟ لن يظهر في القوائم اليومية مع الحفاظ على تاريخه وحركاته بالكامل.
                        </div>
                        <div className="px-5 py-3 bg-[#f6f9fc] border-t border-[#dce1e6] flex justify-end gap-2">
                            <button
                                type="button"
                                onClick={() => setPendingDeactivateBox(null)}
                                className="px-4 py-2 rounded-xl border border-[#dce1e6] bg-white hover:bg-[#eef3f7] text-xs font-bold text-[#1f2e3c]"
                            >
                                إلغاء
                            </button>
                            <button
                                type="button"
                                onClick={() => void confirmDeactivateCashbox()}
                                className="px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-xs font-bold text-white"
                            >
                                تأكيد التعطيل
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {/* Cashbox Statement Modal */}
            {selectedCashboxForStatement && (
                <CashboxStatementModal
                    cashbox={selectedCashboxForStatement}
                    onClose={() => setSelectedCashboxForStatement(null)}
                />
            )}

            {/* Multi-Cashbox Unified Reconciliation Modal */}
            {isMultiReconcileOpen && (
                <MultiCashboxReconciliationModal
                    rows={rows}
                    onClose={() => setIsMultiReconcileOpen(false)}
                    onSuccess={loadData}
                    onOpenTransfer={(fromId, toId, amount) => {
                        setIsMultiReconcileOpen(false);
                        setTransferForm({
                            fromCashboxId: fromId,
                            toCashboxId: toId,
                            amount: amount.toString(),
                            date: today,
                            description: 'تسوية فروقات مطابقة'
                        });
                        setActiveDrawer('transfer');
                    }}
                />
            )}
        </div>
    );
}
