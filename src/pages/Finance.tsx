/* eslint-disable @typescript-eslint/consistent-type-assertions */
import { LEGACY_EXTERNAL_REGISTRATION_ENABLED } from '../constants/externalRegistration';
import { useState, useEffect, useMemo, type FormEvent } from 'react';
import { Banknote, Users, Truck, Megaphone, Coffee, Package, Trash2, Edit2, Car, Landmark, Building2, Wrench, Receipt, ChevronDown, Search, Plus, X, Pencil, ClipboardList, FileSpreadsheet, FolderKanban, FlaskConical, CreditCard } from 'lucide-react';
import { EntitySearchSelect } from '../components/finance/EntitySearchSelect';
import { formatAppDate } from '../utils/dateFormat';
import { db, type Transaction, type Doctor, type Supplier, type User, type Order } from '../services/db';
import { isLedgerTransaction } from '../utils/transactions';
import clsx from 'clsx';
import { useAuth } from '../context/AuthContext';
import { AccountInfoPanel } from '../components/finance/AccountInfoPanel';
import FinancialSetup from '../components/finance/FinancialSetup';
import AdjustmentsPanel from '../components/finance/AdjustmentsPanel';
import FinancialObligationsReview from '../components/finance/FinancialObligationsReview';
import AllocationPreviewPanel from '../components/finance/AllocationPreviewPanel';
import HistoricalObligationsPreview from '../components/finance/HistoricalObligationsPreview';
import HistoricalObligationsBackfillDryRun from '../components/finance/HistoricalObligationsBackfillDryRun';
import { financeService } from '../services/financeService';
import type { Adjustment, Cashbox } from '../services/financeService';
import { DateFilter, filterEntries, calculateTotal } from '../components/finance/FinanceFilters';
import type { FilterType } from '../components/finance/FinanceFilters';
import { useToast } from '../context/ToastContext';
import { canViewSupplierAndDesignerStatements, isDesignerUser } from '../lib/userRoles';
import { useSearchParams, useLocation } from 'react-router-dom';
import CashboxPanel from '../components/finance/CashboxPanel';
import { ALL_EXPENSE_CATEGORIES, EXPENSE_CATEGORY, normalizeExpenseCategory } from '../constants/expenseCategories';
import DateField from '../components/ui/DateField';
import { SupplierPaymentConfirmation, SupplierPaymentTarget } from '../components/finance/SupplierPaymentTarget';
import { useLabSupplierPaymentOptions } from '../hooks/useLabSupplierPaymentOptions';
import {
    emptySupplierPaymentTarget, previewLabSupplierPayment, recordLabSupplierPayment, supplierPaymentArgs,
    type SupplierPaymentInput, type SupplierPaymentPreview,
} from '../services/supabase/labSupplierPayments';

type ActiveTab = 'dashboard' | 'expenses' | 'revenue' | 'doctors' | 'suppliers' | 'designers' | 'capital' | 'adjustments' | 'obligations' | 'allocationPreview' | 'historicalObligationsPreview' | 'historicalBackfillDryRun' | 'cashboxes';

/**
 * Finance is now a route per top-level tab (WORKSPACES.finance in
 * navigation.ts), each rendered by the shared WorkspaceTabs bar in the
 * layout rather than by a tab strip this page used to draw itself. The
 * :section param picks which group of sub-tabs is live; the sub-tab
 * itself (e.g. expenses vs revenue) stays local state, since it was never
 * its own destination.
 */
function resolveTabFromRoute(
    segment: string,
    hasSupplierParam: boolean,
    showPayableStatements: boolean,
    isFinanceAdminOrAccountant: boolean,
): ActiveTab {
    switch (segment) {
        case 'expenses':
        case 'transactions':
        case 'finance':
            return 'expenses';
        case 'doctors':
            return 'doctors';
        case 'ledgers':
            return hasSupplierParam && showPayableStatements ? 'suppliers' : 'doctors';
        case 'suppliers':
            return showPayableStatements ? 'suppliers' : 'doctors';
        case 'designers':
            return showPayableStatements ? 'designers' : 'doctors';
        case 'adjustments':
            return isFinanceAdminOrAccountant ? 'adjustments' : 'doctors';
        case 'revenue':
            return 'revenue';
        case 'cashboxes':
            return 'cashboxes';
        case 'capital':
            return 'capital';
        default:
            return 'expenses';
    }
}

export default function Finance() {
    const { user } = useAuth();
    const showPayableStatements = canViewSupplierAndDesignerStatements(user?.role);
    const { success: toastSuccess, error: toastError } = useToast();
    const [searchParams] = useSearchParams();
    const isDev = searchParams.get('dev') === 'true';
    // /finance/transactions, /finance/ledgers, /finance/cashboxes and
    // /finance/capital each route to this same component -- the four
    // separate <Route> entries in App.tsx exist so Cash Boxes and Capital
    // can carry their own admin-only guard, not because this page needs
    // params. The last path segment is the section either way.
    const { pathname } = useLocation();
    const section = pathname.split('/').pop() || 'expenses';
    const [isSubmitting, setIsSubmitting] = useState(false);
    const todayDate = new Date().toISOString().split('T')[0];

    const isFinanceAdminOrAccountant = ['admin', 'accountant'].includes(user?.role || '');
    const routeTab = resolveTabFromRoute(section, searchParams.has('supplier'), showPayableStatements, isFinanceAdminOrAccountant);
    const [devTab, setDevTab] = useState<ActiveTab | null>(null);
    const activeTab: ActiveTab = isDev && isFinanceAdminOrAccountant && devTab ? devTab : routeTab;

    useEffect(() => {
        setDevTab(null);
        setFormOpen(true);
        setTableSearch('');
    }, [section]);
    const [formOpen, setFormOpen] = useState(true);
    const [tableSearch, setTableSearch] = useState('');
    const [pendingDeleteTx, setPendingDeleteTx] = useState<Transaction | null>(null);
    const [transactions, setTransactions] = useState<Transaction[]>([]);
    const [orders, setOrders] = useState<Order[]>([]);
    const [adjustments, setAdjustments] = useState<Adjustment[]>([]);
    const [cashboxes, setCashboxes] = useState<Cashbox[]>([]);
    const [selectedCashboxId, setSelectedCashboxId] = useState('');
    const [transferFeeAmount, setTransferFeeAmount] = useState(0);

    const [doctors, setDoctors] = useState<Doctor[]>([]);
    const [suppliers, setSuppliers] = useState<Supplier[]>([]);
    const [designers, setDesigners] = useState<User[]>([]);
    const [isLoading, setIsLoading] = useState(false);
    const [editingTransaction, setEditingTransaction] = useState<Transaction | null>(null);

    // Forms State
    const [amount, setAmount] = useState(0);
    const [description, setDescription] = useState('');
    const [category, setCategory] = useState(''); // For Expenses
    const [selectedId, setSelectedId] = useState(searchParams.get('supplier')??''); // For Doctors/Suppliers
    const [supplierTarget, setSupplierTarget] = useState(() => emptySupplierPaymentTarget(searchParams.get('claim')??''));
    const [supplierPreview, setSupplierPreview] = useState<{key:string;input:SupplierPaymentInput;plan:SupplierPaymentPreview}>();
    const selectedSupplier=suppliers.find(supplier=>supplier.id===selectedId);
    const directedLabId=activeTab==='suppliers' && !editingTransaction && user?.role==='admin' && selectedSupplier
        && (selectedSupplier.supplierType??'external_lab')==='external_lab' ? selectedSupplier.id : undefined;
    const {status:supplierOptions,refresh:refreshSupplierOptions}=useLabSupplierPaymentOptions(directedLabId);
    const [transactionDate, setTransactionDate] = useState(new Date().toISOString().split('T')[0]);
    const supplierPaymentInput:SupplierPaymentInput|undefined=directedLabId&&supplierOptions?.data?{
        ...supplierPaymentArgs(directedLabId,amount,supplierTarget,supplierOptions.data.sources),
        p_date:transactionDate,p_cashbox:amount>0?selectedCashboxId:null,p_description:description,
        p_fee:amount>0?transferFeeAmount:0,
    }:undefined;
    const currentSupplierPreview=JSON.stringify(supplierPreview?.input)===JSON.stringify(supplierPaymentInput)
        ?supplierPreview:undefined;
    const [effectiveDate, setEffectiveDate] = useState(new Date().toISOString().split('T')[0]);
    // Filters
    const [expenseFilter, setExpenseFilter] = useState<FilterType>('month');
    const [expenseCategoryFilter, setExpenseCategoryFilter] = useState('all');
    const [showBankFees, setShowBankFees] = useState(false);
    const [revenueFilter, setRevenueFilter] = useState<FilterType>('month');
    const [doctorPaymentFilter, setDoctorPaymentFilter] = useState<FilterType>('month');
    const [supplierPaymentFilter, setSupplierPaymentFilter] = useState<FilterType>('month');
    const [designerPaymentFilter, setDesignerPaymentFilter] = useState<FilterType>('month');

    // Expense Categories
    const expenseCategories = [
        { id: 'salaries', label: EXPENSE_CATEGORY.salaries, icon: Users },
        { id: 'shipping', label: EXPENSE_CATEGORY.shipping, icon: Truck },
        { id: 'transport', label: EXPENSE_CATEGORY.transport, icon: Car },
        { id: 'marketing', label: EXPENSE_CATEGORY.marketing, icon: Megaphone },
        { id: 'hospitality', label: EXPENSE_CATEGORY.hospitality, icon: Coffee },
        { id: 'materials', label: EXPENSE_CATEGORY.materials, icon: Package },
        { id: 'bankFees', label: EXPENSE_CATEGORY.bankFees, icon: Landmark },
        { id: 'rentUtilities', label: EXPENSE_CATEGORY.rentUtilities, icon: Building2 },
        { id: 'maintenance', label: EXPENSE_CATEGORY.maintenance, icon: Wrench },
        { id: 'other', label: EXPENSE_CATEGORY.other, icon: Banknote },
    ];

    useEffect(() => {
        const loadData = async () => {
            setIsLoading(true);
            try {
                // PERFORMANCE: Removed getAllOrdersUnpaginated() from eager load.
                // Orders are now loaded lazily when entity tabs are opened.
                // Dashboard metrics use server-side RPC instead.
                const [transactionsData, doctorsData, suppliersData, usersData, adjustmentsData, cashboxesData] = await Promise.all([
                    db.getTransactions(),
                    db.getDoctors(),
                    db.getSuppliers(),
                    db.getUsers(),
                    financeService.getAdjustments(),
                    financeService.getCashboxes()
                ]);
                setTransactions(transactionsData);
                setDoctors(doctorsData);
                setSuppliers(suppliersData);
                setDesigners(usersData.filter(u => isDesignerUser(u)));
                setAdjustments(adjustmentsData);
                setCashboxes(cashboxesData);
            } catch (error) {
                console.error('Error loading finance data:', error);
            } finally {
                setIsLoading(false);
            }
        };
        loadData();
    }, [user?.role]); // Load data when role is available

    // Lazy-load orders when entity tabs are activated
    const [ordersLoaded, setOrdersLoaded] = useState(false);
    useEffect(() => {
        if (['doctors', 'suppliers', 'designers', 'adjustments'].includes(activeTab) && !ordersLoaded) {
            db.getAllOrdersUnpaginated().then(data => {
                setOrders(data);
                setOrdersLoaded(true);
            }).catch(err => console.error('Error lazy-loading orders:', err));
        }
    }, [activeTab, ordersLoaded]);

    useEffect(() => {
        if (!pendingDeleteTx) return;
        const onKeyDown = (e: KeyboardEvent) => {
            if (e.key === 'Escape') setPendingDeleteTx(null);
        };
        window.addEventListener('keydown', onKeyDown);
        return () => window.removeEventListener('keydown', onKeyDown);
    }, [pendingDeleteTx]);

    // Memoized filtered transactions for different tabs
    const generalExpenses = useMemo(() =>
        transactions.filter(t => 
            t.type === 'expense' && 
            (t.entityType === 'general' || !t.entityType) &&
            isLedgerTransaction(t)
        ),
        [transactions]
    );

    const generalIncome = useMemo(() =>
        transactions.filter(t => t.type === 'income' && (t.entityType === 'general' || !t.entityType)),
        [transactions]
    );

    const doctorPayments = useMemo(() =>
        transactions.filter(t => t.type === 'income' && t.entityType === 'doctor'),
        [transactions]
    );

    const supplierPayments = useMemo(() =>
        transactions.filter(t => t.type === 'expense' && t.entityType === 'supplier'),
        [transactions]
    );

    const designerPayments = useMemo(() =>
        transactions.filter(t => t.type === 'expense' && t.entityType === 'designer'),
        [transactions]
    );

    // Filtered Lists
    const filteredExpenses = useMemo(() => {
        const dateFiltered = filterEntries(generalExpenses, expenseFilter);
        if (expenseCategoryFilter === 'all') return dateFiltered;
        return dateFiltered.filter(transaction => normalizeExpenseCategory(transaction.category) === expenseCategoryFilter);
    }, [generalExpenses, expenseFilter, expenseCategoryFilter]);
    const bankFeesTotal = useMemo(() => calculateTotal(filteredExpenses.filter(
        transaction => normalizeExpenseCategory(transaction.category) === EXPENSE_CATEGORY.bankFees
    )), [filteredExpenses]);
    const visibleExpenses = useMemo(() => {
        const base = showBankFees ? filteredExpenses : filteredExpenses.filter(
            transaction => normalizeExpenseCategory(transaction.category) !== EXPENSE_CATEGORY.bankFees
        );
        const q = tableSearch.trim().toLowerCase();
        if (!q) return base;
        return base.filter(t =>
            (t.description || '').toLowerCase().includes(q) ||
            (t.category || '').toLowerCase().includes(q) ||
            (cashboxes.find(c => c.id === t.cashboxId)?.name || '').toLowerCase().includes(q)
        );
    }, [filteredExpenses, showBankFees, tableSearch, cashboxes]);
    const filteredIncome = useMemo(() => filterEntries(generalIncome, revenueFilter), [generalIncome, revenueFilter]);
    const visibleIncome = useMemo(() => {
        const q = tableSearch.trim().toLowerCase();
        if (!q) return filteredIncome;
        return filteredIncome.filter(t =>
            (t.description || '').toLowerCase().includes(q) ||
            (cashboxes.find(c => c.id === t.cashboxId)?.name || '').toLowerCase().includes(q)
        );
    }, [filteredIncome, tableSearch, cashboxes]);
    const filteredDoctorPayments = useMemo(() => filterEntries(doctorPayments, doctorPaymentFilter), [doctorPayments, doctorPaymentFilter]);
    const visibleDoctorPayments = useMemo(() => {
        const q = tableSearch.trim().toLowerCase();
        if (!q) return filteredDoctorPayments;
        return filteredDoctorPayments.filter(t => {
            const doc = doctors.find(d => d.id === t.entityId);
            return (
                (doc?.name || '').toLowerCase().includes(q) ||
                (doc?.doctorCode || '').toLowerCase().includes(q) ||
                (t.description || '').toLowerCase().includes(q) ||
                (cashboxes.find(c => c.id === t.cashboxId)?.name || '').toLowerCase().includes(q)
            );
        });
    }, [filteredDoctorPayments, tableSearch, doctors, cashboxes]);
    const filteredSupplierPayments = useMemo(() => filterEntries(supplierPayments, supplierPaymentFilter), [supplierPayments, supplierPaymentFilter]);
    const visibleSupplierPayments = useMemo(() => {
        const q = tableSearch.trim().toLowerCase();
        if (!q) return filteredSupplierPayments;
        return filteredSupplierPayments.filter(t => {
            const sup = suppliers.find(s => s.id === t.entityId);
            return (
                (sup?.name || '').toLowerCase().includes(q) ||
                (t.description || '').toLowerCase().includes(q) ||
                (cashboxes.find(c => c.id === t.cashboxId)?.name || '').toLowerCase().includes(q)
            );
        });
    }, [filteredSupplierPayments, tableSearch, suppliers, cashboxes]);
    const filteredDesignerPayments = useMemo(() => filterEntries(designerPayments, designerPaymentFilter), [designerPayments, designerPaymentFilter]);
    const visibleDesignerPayments = useMemo(() => {
        const q = tableSearch.trim().toLowerCase();
        if (!q) return filteredDesignerPayments;
        return filteredDesignerPayments.filter(t => {
            const des = designers.find(d => d.id === t.entityId);
            return (
                (des?.name || '').toLowerCase().includes(q) ||
                (t.description || '').toLowerCase().includes(q) ||
                (cashboxes.find(c => c.id === t.cashboxId)?.name || '').toLowerCase().includes(q)
            );
        });
    }, [filteredDesignerPayments, tableSearch, designers, cashboxes]);

    const selectedCashbox = useMemo(() => cashboxes.find(c => c.id === selectedCashboxId), [cashboxes, selectedCashboxId]);
    const cashboxRequired = cashboxes.length > 0;
    const isLegacyCashboxlessEdit = Boolean(editingTransaction && !editingTransaction.cashboxId);
    const cashboxSelectionRequired = cashboxRequired && !isLegacyCashboxlessEdit;
    const isOutgoingCashboxFlow = ['expenses', 'suppliers', 'designers'].includes(activeTab);

    useEffect(() => {
        if (!selectedCashbox || !isOutgoingCashboxFlow || editingTransaction) {
            setTransferFeeAmount(0);
            return;
        }
        setTransferFeeAmount(financeService.calculateCashboxFee(selectedCashbox, amount));
    }, [amount, selectedCashbox, isOutgoingCashboxFlow, editingTransaction]);

    const getCashboxName = (cashboxId?: string) => cashboxes.find(c => c.id === cashboxId)?.name || 'غير حدد';

    const ensureCashboxSelected = () => {
        if (cashboxSelectionRequired && !selectedCashboxId) {
            toastError('يرجى تحديد الخزينة/الصندوق أولاً');
            return false;
        }
        return true;
    };

    const CashboxFields = ({ includeFee = false }: { includeFee?: boolean; tone?: 'red' | 'green' | 'blue' | 'teal' | 'pink' }) => {
        if (isLegacyCashboxlessEdit) {
            return (
                <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs font-bold leading-5 text-amber-800">
                    سجل قديم بدون صندوق — سيظل بدون صندوق، ولن يؤثر هذا التعديل على أرصدة الخزائن.
                </div>
            );
        }

        if (cashboxes.length === 0) {
            return (
                <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs font-bold text-amber-800">
                    لم يتم تهيئة أي صناديق بعد. يرجى تهيئتها من تبويب الخزينة أولاً للمتابعة.
                </div>
            );
        }

        return (
            <div className="space-y-3">
                <div>
                    <label className="block text-xs font-semibold text-[#42565a] mb-1.5">الصندوق / الخزينة</label>
                    <div className="relative">
                        <select
                            aria-label="الصندوق"
                            required={cashboxSelectionRequired}
                            value={selectedCashboxId}
                            onChange={e => setSelectedCashboxId(e.target.value)}
                            className="h-10 w-full appearance-none rounded-xl border border-[#dce1e6] bg-white px-3 ps-8 text-sm text-[#1f2e3c] focus:border-[#2a70ab] focus:outline-none focus:ring-2 focus:ring-[#2a70ab]/20"
                        >
                            <option value="">-- اختر الصندوق --</option>
                            {cashboxes
                                .filter(c => !c.isSaving || c.id === selectedCashboxId)
                                .map(c => <option key={c.id} value={c.id}>{c.name}</option>)
                            }
                        </select>
                        <ChevronDown size={15} aria-hidden="true" className="pointer-events-none absolute end-3 top-1/2 -translate-y-1/2 text-[#42565a]" />
                    </div>
                </div>
                {includeFee && selectedCashbox?.feeEnabled && (
                    <div>
                        <label className="block text-xs font-semibold text-[#42565a] mb-1.5">عمولة سحب/تحويل</label>
                        <input
                            aria-label="عمولة سحب أو تحويل"
                            type="number"
                            min="0"
                            step="0.01"
                            value={transferFeeAmount || ''}
                            onChange={e => setTransferFeeAmount(Number(e.target.value))}
                            className="h-10 w-full rounded-xl border border-[#dce1e6] bg-white px-3 text-sm font-bold tabular-nums text-[#1f2e3c] focus:border-[#2a70ab] focus:outline-none focus:ring-2 focus:ring-[#2a70ab]/20"
                            placeholder="0.00"
                        />
                        <p className="text-[11px] text-[#42565a] mt-1">
                            سيتم خصم هذه العمولة كمعاملة منفصلة من الصندوق.
                        </p>
                    </div>
                )}
            </div>
        );
    };

    const handleResetForm = () => {
        setAmount(0);
        setDescription('');
        setCategory('');
        setSelectedId('');
        setTransactionDate(new Date().toISOString().split('T')[0]);
        setEffectiveDate(new Date().toISOString().split('T')[0]);
        setSelectedCashboxId('');
        setTransferFeeAmount(0);
        setEditingTransaction(null);
    };

    const handleTransactionUpdate = async () => {
        // Refetch transactions to update lists and balances
        const updatedTx = await db.getTransactions();
        setTransactions(updatedTx);
    };

    const handleEditTransaction = (t: Transaction) => {
        setFormOpen(true);
        setEditingTransaction(t);
        setAmount(t.amount);
        setDescription(t.description);
        setCategory(t.category || '');
        setTransactionDate(new Date(t.date).toISOString().split('T')[0]);
        // The input is type="month", so it needs "YYYY-MM"
        const ed = t.effectiveDate ? t.effectiveDate : t.date;
        setEffectiveDate(new Date(ed).toISOString().substring(0, 7) + '-01');
        setSelectedId(t.entityId || '');
        setSelectedCashboxId(t.cashboxId || '');
        setTransferFeeAmount(0);
        // Scroll to form
        window.scrollTo({ top: 0, behavior: 'smooth' });
    };

    const handleAddExpense = async (e: FormEvent) => {
        e.preventDefault();
        if (isSubmitting) return;
        if (!ensureCashboxSelected()) return;
        setIsSubmitting(true);
        try {
            if (editingTransaction) {
                const updates: Partial<Transaction> = {
                    amount,
                    category: category,
                    description,
                    date: transactionDate,
                    effectiveDate
                };
                if (!isLegacyCashboxlessEdit) updates.cashboxId = selectedCashboxId;
                await db.updateTransaction(editingTransaction.id, updates);
            } else {
                await db.addTransactionWithTransferFee({
                    type: 'expense',
                    amount,
                    category: category,
                    description,
                    date: transactionDate,
                    effectiveDate,
                    entityType: 'general',
                    cashboxId: selectedCashboxId,
                    status: 'approved'
                }, transferFeeAmount, effectiveDate);
            }
            toastSuccess(editingTransaction ? 'تم تعديل المصروف بنجاح' : 'تم تسجيل المصروف بنجاح');
            await handleTransactionUpdate();
            handleResetForm();
        } catch (error) {
            console.error('Error adding expense:', error);
            toastError(error instanceof Error ? error.message : 'حدث خطأ أثناء تسجيل المصروف');
        } finally {
            setIsSubmitting(false);
        }
    };

    const handleAddRevenue = async (e: FormEvent) => {
        e.preventDefault();
        if (isSubmitting) return;
        if (!ensureCashboxSelected()) return;
        setIsSubmitting(true);
        try {
            if (editingTransaction) {
                await db.updateTransaction(editingTransaction.id, {
                    amount,
                    description,
                    date: transactionDate,
                    cashboxId: selectedCashboxId
                });
            } else {
                await db.addTransaction({
                    type: 'income',
                    amount,
                    category: 'إيراد عام',
                    description,
                    date: transactionDate,
                    entityType: 'general',
                    cashboxId: selectedCashboxId,
                    status: 'approved'
                });
            }
            toastSuccess(editingTransaction ? 'تم تعديل الإيراد بنجاح' : 'تم تسجيل الإيراد بنجاح');
            await handleTransactionUpdate();
            handleResetForm();
        } catch (error) {
            console.error('Error adding revenue:', error);
            toastError(error instanceof Error ? error.message : 'حدث خطأ أثناء تسجيل الإيراد');
        } finally {
            setIsSubmitting(false);
        }
    };

    const handleAddDoctorPayment = async (e: FormEvent) => {
        e.preventDefault();
        if (isSubmitting) return;
        if (!ensureCashboxSelected()) return;
        setIsSubmitting(true);
        try {
            const docName = doctors.find(d => d.id === selectedId)?.name;
            if (editingTransaction) {
                await db.updateTransaction(editingTransaction.id, {
                    amount,
                    description,
                    date: transactionDate,
                    entityId: selectedId,
                    cashboxId: selectedCashboxId
                });
            } else {
                await db.addTransaction({
                    type: 'income',
                    amount,
                    category: 'collection',
                    description: `تحصيل من د. ${docName} - ${description}`,
                    date: transactionDate,
                    entityType: 'doctor',
                    entityId: selectedId,
                    cashboxId: selectedCashboxId,
                    status: 'approved'
                });
            }
            toastSuccess(editingTransaction ? 'تم تعديل التحصيل بنجاح' : 'تم تسجيل التحصيل بنجاح');
            await handleTransactionUpdate();
            handleResetForm();
        } catch (error) {
            console.error('Error adding payment:', error);
            toastError(error instanceof Error ? error.message : 'حدث خطأ أثناء تسجيل التحصيل');
        } finally {
            setIsSubmitting(false);
        }
    };

    const handleAddSupplierPayment = async (e: FormEvent) => {
        e.preventDefault();
        if (isSubmitting) return;
        if ((!directedLabId || amount>0) && !ensureCashboxSelected()) return;
        setIsSubmitting(true);
        try {
            const supName = suppliers.find(s => s.id === selectedId)?.name;
            if (directedLabId) {
                if (!supplierPaymentInput) throw new Error('اختيارات السداد لسه ما اتحمّلتش');
                if (currentSupplierPreview) return;
                const plan=await previewLabSupplierPayment(supplierPaymentInput);
                setSupplierPreview({key:crypto.randomUUID(),input:supplierPaymentInput,plan});
                return;
            }
            if (editingTransaction) {
                await db.updateTransaction(editingTransaction.id, {
                    amount,
                    description,
                    date: transactionDate,
                    entityId: selectedId,
                    cashboxId: selectedCashboxId
                });
            } else {
                await db.addTransactionWithTransferFee({
                    type: 'expense',
                    amount,
                    category: 'supplier_payment',
                    description: `سداد للمورد ${supName} - ${description}`,
                    date: transactionDate,
                    entityType: 'supplier',
                    entityId: selectedId,
                    cashboxId: selectedCashboxId,
                    status: 'approved'
                }, transferFeeAmount);
            }
            toastSuccess(editingTransaction ? 'تم تعديل السداد بنجاح' : 'تم تسجيل السداد بنجاح');
            await handleTransactionUpdate();
            handleResetForm();
        } catch (error) {
            console.error('Error adding supplier payment:', error);
            toastError(error instanceof Error ? error.message : 'حدث خطأ أثناء تسجيل السداد');
        } finally {
            setIsSubmitting(false);
        }
    };

    const confirmSupplierPayment = async () => {
        if (!currentSupplierPreview || isSubmitting) return;
        setIsSubmitting(true);
        try {
            await recordLabSupplierPayment(currentSupplierPreview.key,currentSupplierPreview.input,currentSupplierPreview.plan);
            setSupplierPreview(undefined);
            setSupplierTarget(emptySupplierPaymentTarget());
            refreshSupplierOptions();
            toastSuccess(currentSupplierPreview.input.p_cash>0?'تم تسجيل السداد وتخصيصه':'تم تخصيص الرصيد السابق');
            await handleTransactionUpdate();
            handleResetForm();
        } catch (error) {
            if (error instanceof Error && error.message==='الأرصدة اتغيرت؛ راجع المعاينة الجديدة') {
                setSupplierPreview(undefined);
                refreshSupplierOptions();
            }
            toastError(error instanceof Error ? error.message : 'تعذر تأكيد السداد');
        } finally {
            setIsSubmitting(false);
        }
    };

    const handleAddDesignerPayment = async (e: FormEvent) => {
        e.preventDefault();
        if (isSubmitting) return;
        if (!ensureCashboxSelected()) return;
        setIsSubmitting(true);
        try {
            const desName = designers.find(d => d.id === selectedId)?.name;
            if (editingTransaction) {
                await db.updateTransaction(editingTransaction.id, {
                    amount,
                    description,
                    date: transactionDate,
                    entityId: selectedId,
                    cashboxId: selectedCashboxId
                });
            } else {
                await db.addTransactionWithTransferFee({
                    type: 'expense',
                    amount,
                    category: 'designer_payment',
                    description: `سداد للمصمم ${desName} - ${description}`,
                    date: transactionDate,
                    entityType: 'designer',
                    entityId: selectedId,
                    cashboxId: selectedCashboxId,
                    status: 'approved'
                }, transferFeeAmount);
            }
            toastSuccess(editingTransaction ? 'تم تعديل السداد بنجاح' : 'تم تسجيل السداد بنجاح');
            await handleTransactionUpdate();
            handleResetForm();
        } catch (error) {
            console.error('Error adding designer payment:', error);
            toastError(error instanceof Error ? error.message : 'حدث خطأ أثناء تسجيل السداد');
        } finally {
            setIsSubmitting(false);
        }
    };

    const selectedDoctorObj = doctors.find(d => d.id === selectedId);
    const selectedSupplierObj = suppliers.find(s => s.id === selectedId);
    const selectedDesignerObj = designers.find(d => d.id === selectedId);

    const doctorItems = useMemo(
        () => doctors.filter(d => !d.mergedInto && !d.parentId).map(d => ({ id: d.id, name: d.name, code: d.doctorCode })),
        [doctors]
    );
    const supplierItems = useMemo(
        () => suppliers.map(s => ({ id: s.id, name: s.name })),
        [suppliers]
    );
    const designerItems = useMemo(
        () => designers.map(d => ({ id: d.id, name: d.name })),
        [designers]
    );

    const confirmDeleteTransaction = async () => {
        if (!pendingDeleteTx) return;
        try {
            await db.deleteTransaction(pendingDeleteTx.id);
            setPendingDeleteTx(null);
            await handleTransactionUpdate();
            toastSuccess('تم حذف الحركة بنجاح');
        } catch (error) {
            console.error('Error deleting transaction:', error);
            toastError(error instanceof Error ? error.message : 'حدث خطأ أثناء حذف الحركة');
        }
    };

    const isTxView = activeTab === 'expenses' || activeTab === 'revenue';
    const isLedgerView = activeTab === 'doctors' || activeTab === 'suppliers' || activeTab === 'designers';

    return (
        <div className="space-y-5 pb-20">
            {isLoading && (
                <div className="fixed inset-0 bg-white/60 z-50 flex items-center justify-center">
                    <div className="animate-spin rounded-full h-10 w-10 border-b-2 border-[#2a70ab]"></div>
                </div>
            )}

            {/* Dev-only debug panels (?dev=true and admin/accountant) */}
            {isFinanceAdminOrAccountant && isDev && (
                <div className="flex flex-wrap items-center gap-2 rounded-xl border border-[#dce1e6] bg-white p-2">
                    <button type="button" onClick={() => setDevTab(null)} className={clsx('px-3 py-1.5 rounded-lg text-xs font-bold', !devTab ? 'bg-[#1f2e3c] text-white' : 'text-[#42565a] hover:bg-[#eef3f7]')}>
                        العودة للتاب الأساسي
                    </button>
                    <button type="button" onClick={() => setDevTab('obligations')} className={clsx('inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold', activeTab === 'obligations' ? 'bg-amber-100 text-amber-800' : 'text-[#42565a] hover:bg-[#eef3f7]')}>
                        <ClipboardList size={14} aria-hidden="true" /> مراجعة الالتزامات المالية
                    </button>
                    <button type="button" onClick={() => setDevTab('allocationPreview')} className={clsx('inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold', activeTab === 'allocationPreview' ? 'bg-amber-100 text-amber-800' : 'text-[#42565a] hover:bg-[#eef3f7]')}>
                        <FileSpreadsheet size={14} aria-hidden="true" /> معاينة توزيع الدفعات
                    </button>
                    <button type="button" onClick={() => setDevTab('historicalObligationsPreview')} className={clsx('inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold', activeTab === 'historicalObligationsPreview' ? 'bg-amber-100 text-amber-800' : 'text-[#42565a] hover:bg-[#eef3f7]')}>
                        <FolderKanban size={14} aria-hidden="true" /> معاينة الالتزامات القديمة
                    </button>
                    <button type="button" onClick={() => setDevTab('historicalBackfillDryRun')} className={clsx('inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold', activeTab === 'historicalBackfillDryRun' ? 'bg-amber-100 text-amber-800' : 'text-[#42565a] hover:bg-[#eef3f7]')}>
                        <FlaskConical size={14} aria-hidden="true" /> تجربة تجهيز الالتزامات القديمة
                    </button>
                </div>
            )}

            {/* EXPENSES & REVENUE */}
            {isTxView && (
                <div className="space-y-5">
                    {/* Toolbar: Collapsible Toggle + Desktop-only KPI Strip */}
                    <div className="flex flex-wrap items-center justify-between gap-3">
                        <button
                            type="button"
                            onClick={() => setFormOpen(prev => !prev)}
                            className="inline-flex items-center gap-2 rounded-xl border border-[#dce1e6] bg-white px-3.5 py-2 text-xs font-bold text-[#1f2e3c] hover:border-[#2a70ab] hover:text-[#2a70ab] transition-colors"
                        >
                            {formOpen ? <X size={15} /> : <Plus size={15} />}
                            <span>{formOpen ? 'إخفاء الفورم' : (activeTab === 'expenses' ? 'تسجيل مصروف' : 'تسجيل إيراد')}</span>
                        </button>

                        <div className="hidden sm:grid grid-cols-3 gap-3">
                            <div className="bg-white border border-[#dce1e6] rounded-xl px-4 py-2.5">
                                <div className="text-[11px] font-semibold text-[#42565a]">إجمالي الفترة</div>
                                <div className="text-base font-extrabold text-[#1f2e3c] tabular-nums mt-0.5">
                                    {calculateTotal(activeTab === 'expenses' ? visibleExpenses : visibleIncome).toLocaleString()} ج.م
                                </div>
                            </div>
                            <div className="bg-white border border-[#dce1e6] rounded-xl px-4 py-2.5">
                                <div className="text-[11px] font-semibold text-[#42565a]">عدد الحركات</div>
                                <div className="text-base font-extrabold text-[#1f2e3c] tabular-nums mt-0.5">
                                    {(activeTab === 'expenses' ? visibleExpenses : visibleIncome).length}
                                </div>
                            </div>
                            <div className="bg-white border border-[#dce1e6] rounded-xl px-4 py-2.5">
                                <div className="text-[11px] font-semibold text-[#42565a]">عمولات ورسوم بنكية</div>
                                <div className="text-base font-extrabold text-[#42565a] tabular-nums mt-0.5">
                                    {activeTab === 'expenses' ? `${bankFeesTotal.toLocaleString()} ج.م` : '—'}
                                </div>
                            </div>
                        </div>
                    </div>

                    <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
                        {formOpen && (
                            <div className="lg:col-span-4">
                                <section className="overflow-hidden rounded-2xl border border-[#dce1e6] bg-white" aria-label={activeTab === 'expenses' ? 'تسجيل مصروف' : 'تسجيل إيراد'}>
                                    <header className="flex items-center justify-between gap-3 border-b border-[#dce1e6] px-5 py-4">
                                        <div className="flex items-center gap-3">
                                            <span className={clsx('grid h-9 w-9 shrink-0 place-items-center rounded-xl border', activeTab === 'expenses' ? 'bg-rose-50 text-rose-700 border-rose-200' : 'bg-emerald-50 text-emerald-700 border-emerald-200')}>
                                                <Receipt size={18} aria-hidden="true" />
                                            </span>
                                            <div>
                                                <h3 className="text-sm font-bold text-[#1f2e3c]">
                                                    {editingTransaction
                                                        ? (activeTab === 'expenses' ? 'تعديل المصروف' : 'تعديل الإيراد')
                                                        : (activeTab === 'expenses' ? 'تسجيل مصروف' : 'تسجيل إيراد عام')}
                                                </h3>
                                                <p className="text-xs text-[#42565a]">سجّل المبلغ وحدّد تفاصيل الدفع</p>
                                            </div>
                                        </div>
                                        {editingTransaction && (
                                            <button type="button" onClick={handleResetForm} className="inline-flex items-center gap-1 rounded-lg border border-[#dce1e6] bg-[#eef3f7] px-2.5 py-1 text-xs font-bold text-[#42565a] hover:text-[#1f2e3c]">
                                                <X size={14} /> إلغاء التعديل
                                            </button>
                                        )}
                                    </header>

                                    {editingTransaction && (
                                        <div className="px-5 py-2.5 bg-[#f0f6fb] border-b border-[#c9ddf0] text-xs font-bold text-[#2a70ab] flex items-center gap-2">
                                            <Pencil size={14} aria-hidden="true" />
                                            <span>أنت الآن في وضع تعديل حركة مسجلة</span>
                                        </div>
                                    )}

                                    <form onSubmit={activeTab === 'expenses' ? handleAddExpense : handleAddRevenue} className="space-y-4 p-5">
                                        <div className="rounded-xl border border-[#dce1e6] bg-[#f6f9fc] px-4 py-3 focus-within:border-[#2a70ab] focus-within:bg-white focus-within:ring-2 focus-within:ring-[#2a70ab]/15 transition-colors">
                                            <label htmlFor="tx-amount" className="block text-xs font-semibold text-[#42565a]">المبلغ</label>
                                            <div className="mt-1 flex items-center gap-2">
                                                <input id="tx-amount" aria-label="المبلغ" required type="number" min="0" step="any" inputMode="decimal" value={amount || ''} onChange={e => setAmount(Number(e.target.value))} className="w-full bg-transparent py-0.5 text-2xl font-extrabold tabular-nums text-[#1f2e3c] placeholder:text-[#42565a]/40 focus:outline-none" placeholder="0.00" />
                                                <span className="shrink-0 rounded-lg border border-[#dce1e6] bg-white px-2.5 py-1 text-xs font-bold text-[#42565a]">ج.م</span>
                                            </div>
                                        </div>

                                        {activeTab === 'expenses' && (
                                            <div>
                                                <label htmlFor="expense-category" className="mb-1.5 block text-xs font-semibold text-[#42565a]">نوع المصروف</label>
                                                <div className="relative">
                                                    <select id="expense-category" required value={category} onChange={e => setCategory(e.target.value)} className="h-10 w-full appearance-none rounded-xl border border-[#dce1e6] bg-white px-3 ps-8 text-sm text-[#1f2e3c] focus:border-[#2a70ab] focus:outline-none focus:ring-2 focus:ring-[#2a70ab]/20">
                                                        <option value="" disabled>اختر نوع المصروف</option>
                                                        {expenseCategories.map(cat => <option key={cat.id} value={cat.label}>{cat.label}</option>)}
                                                    </select>
                                                    <ChevronDown size={15} aria-hidden="true" className="pointer-events-none absolute end-3 top-1/2 -translate-y-1/2 text-[#42565a]" />
                                                </div>
                                            </div>
                                        )}

                                        {activeTab === 'expenses' ? (
                                            <>
                                                <div className="grid grid-cols-1 sm:grid-cols-2 items-start gap-3">
                                                    <div><label className="mb-1.5 block text-xs font-semibold text-[#42565a]">تاريخ الدفع</label><DateField ariaLabel="تاريخ المعاملة" required clearable={false} max={todayDate} value={transactionDate} onChange={setTransactionDate} /></div>
                                                    <div><label htmlFor="expense-month" className="mb-1.5 block text-xs font-semibold text-[#42565a]">الشهر المالي</label><input id="expense-month" aria-label="الشهر المالي" required type="month" value={effectiveDate ? effectiveDate.substring(0, 7) : ''} onChange={e => setEffectiveDate(e.target.value ? e.target.value + '-01' : '')} className="min-h-10 w-full rounded-xl border border-[#dce1e6] bg-white px-2.5 py-2 text-sm tabular-nums text-[#1f2e3c] focus:border-[#2a70ab] focus:outline-none" /></div>
                                                </div>
                                                <p className="!mt-1.5 text-[11px] leading-relaxed text-[#42565a]">تاريخ الدفع للحركة النقدية، والشهر المالي لتوزيع الأرباح.</p>
                                            </>
                                        ) : (
                                            <div>
                                                <label className="mb-1.5 block text-xs font-semibold text-[#42565a]">تاريخ الإيراد</label>
                                                <DateField ariaLabel="تاريخ المعاملة" required clearable={false} max={todayDate} value={transactionDate} onChange={setTransactionDate} />
                                            </div>
                                        )}

                                        <CashboxFields includeFee={activeTab === 'expenses'} />

                                        <div>
                                            <label htmlFor="tx-notes" className="mb-1.5 block text-xs font-semibold text-[#42565a]">{activeTab === 'expenses' ? 'ملاحظات المصروف' : 'وصف الإيراد'}</label>
                                            <textarea id="tx-notes" aria-label="الوصف" required value={description} onChange={e => setDescription(e.target.value)} rows={2} className="min-h-20 w-full resize-y rounded-xl border border-[#dce1e6] bg-white p-3 text-sm text-[#1f2e3c] placeholder:text-[#42565a]/50 focus:border-[#2a70ab] focus:outline-none focus:ring-2 focus:ring-[#2a70ab]/20" placeholder={activeTab === 'expenses' ? 'المصروف كان مقابل إيه؟' : 'مصدر الإيراد...'} />
                                        </div>

                                        <button disabled={isSubmitting} type="submit" className="flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-[#2a70ab] hover:bg-[#255989] px-4 text-sm font-bold text-white transition-colors disabled:opacity-50">
                                            <Receipt size={16} aria-hidden="true" />
                                            <span>{isSubmitting ? 'جاري التسجيل...' : (editingTransaction ? 'حفظ التعديل' : (activeTab === 'expenses' ? 'تسجيل المصروف' : 'تسجيل الإيراد'))}</span>
                                        </button>
                                    </form>
                                </section>
                            </div>
                        )}

                        <div className={formOpen ? 'lg:col-span-8' : 'lg:col-span-12'}>
                            <div className="bg-white rounded-2xl border border-[#dce1e6] overflow-hidden">
                                <div className="p-4 border-b border-[#dce1e6] space-y-3">
                                    <div className="flex flex-wrap items-center justify-between gap-3">
                                        <h3 className="font-bold text-sm text-[#1f2e3c]">
                                            {activeTab === 'expenses' ? 'سجل المصروفات العامة' : 'سجل الإيرادات العامة'}
                                        </h3>
                                        <DateFilter
                                            activeFilter={activeTab === 'expenses' ? expenseFilter : revenueFilter}
                                            onFilterChange={activeTab === 'expenses' ? setExpenseFilter : setRevenueFilter}
                                            rollingPeriods
                                        />
                                    </div>
                                    <div className="flex flex-wrap items-center gap-3">
                                        <div className="relative">
                                            <Search size={14} className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-[#42565a]" aria-hidden="true" />
                                            <input
                                                type="search"
                                                value={tableSearch}
                                                onChange={e => setTableSearch(e.target.value)}
                                                placeholder="بحث في الوصف أو الخزينة..."
                                                className="h-9 w-52 sm:w-60 rounded-lg border border-[#dce1e6] bg-[#eef3f7]/55 pr-8 pl-2.5 text-xs text-[#1f2e3c] placeholder:text-[#42565a]/60 focus:bg-white focus:border-[#2a70ab] focus:outline-none"
                                            />
                                        </div>
                                        {activeTab === 'expenses' && (
                                            <>
                                                <select
                                                    aria-label="فلتر نوع المصروف"
                                                    value={expenseCategoryFilter}
                                                    onChange={event => {
                                                        setExpenseCategoryFilter(event.target.value);
                                                        if (event.target.value === EXPENSE_CATEGORY.bankFees) setShowBankFees(true);
                                                    }}
                                                    className="h-9 rounded-lg border border-[#dce1e6] bg-white px-2.5 text-xs font-semibold text-[#1f2e3c] focus:border-[#2a70ab] focus:outline-none"
                                                >
                                                    <option value="all">كل أنواع المصروفات</option>
                                                    {ALL_EXPENSE_CATEGORIES.map(expenseCategory => (
                                                        <option key={expenseCategory} value={expenseCategory}>{expenseCategory}</option>
                                                    ))}
                                                </select>
                                                <label className="inline-flex items-center gap-1.5 cursor-pointer text-xs font-semibold text-[#1f2e3c]">
                                                    <input
                                                        type="checkbox"
                                                        checked={showBankFees}
                                                        onChange={event => setShowBankFees(event.target.checked)}
                                                        className="h-4 w-4 rounded border-[#dce1e6] accent-[#2a70ab]"
                                                    />
                                                    إظهار العمولات البنكية
                                                </label>
                                            </>
                                        )}
                                    </div>
                                </div>

                                <div className="overflow-x-auto">
                                    <table className="w-full text-sm text-right">
                                        <thead className="text-xs text-[#42565a] bg-[#f6f9fc] border-b border-[#dce1e6]">
                                            <tr>
                                                <th className="p-3.5 font-bold">التاريخ</th>
                                                {activeTab === 'expenses' && <th className="p-3.5 font-bold">النوع</th>}
                                                <th className="p-3.5 font-bold">الوصف</th>
                                                <th className="p-3.5 font-bold">الصندوق</th>
                                                <th className="p-3.5 font-bold">المبلغ</th>
                                                {LEGACY_EXTERNAL_REGISTRATION_ENABLED && <th className="p-3.5 font-bold text-center">الحالة</th>}
                                                {isFinanceAdminOrAccountant && <th className="p-3.5 font-bold text-center">إجراءات</th>}
                                            </tr>
                                        </thead>
                                        <tbody className="divide-y divide-[#eef3f7]">
                                            {(activeTab === 'expenses' ? visibleExpenses : visibleIncome).length === 0 && (
                                                <tr>
                                                    <td colSpan={(isFinanceAdminOrAccountant ? 6 : 5) + (LEGACY_EXTERNAL_REGISTRATION_ENABLED ? 1 : 0)} className="p-8 text-center text-xs text-[#42565a]">
                                                        لا توجد حركات ظاهرة حسب الفلاتر الحالية
                                                    </td>
                                                </tr>
                                            )}
                                            {(activeTab === 'expenses' ? visibleExpenses : visibleIncome).map(t => (
                                                <tr key={t.id} className="hover:bg-[#eef3f7]/55 transition-colors">
                                                    <td className="p-3.5 text-xs text-[#42565a] tabular-nums whitespace-nowrap" dir="ltr">{formatAppDate(t.date)}</td>
                                                    {activeTab === 'expenses' && (
                                                        <td className="p-3.5 font-bold text-[#1f2e3c] whitespace-nowrap">{t.category}</td>
                                                    )}
                                                    <td className="p-3.5 text-[#42565a]">{t.description}</td>
                                                    <td className="p-3.5 text-xs text-[#42565a] whitespace-nowrap">{cashboxes.find(c => c.id === t.cashboxId)?.name || 'غير محدد'}</td>
                                                    <td className={clsx('p-3.5 font-bold tabular-nums whitespace-nowrap', activeTab === 'expenses' ? 'text-rose-700' : 'text-emerald-700')}>
                                                        {t.amount.toLocaleString()}
                                                    </td>
                                                    {LEGACY_EXTERNAL_REGISTRATION_ENABLED && (
                                                        <td className="p-3.5 text-center">
                                                            {t.isRegistered ? (
                                                                <span className="inline-flex items-center px-2 py-0.5 rounded-md text-xs font-medium bg-[#f0f6fb] text-[#2a70ab] border border-[#c9ddf0]">مسجل</span>
                                                            ) : (
                                                                <button type="button" onClick={() => { db.updateTransaction(t.id, { isRegistered: true }).then(handleTransactionUpdate); }} className="text-xs bg-[#eef3f7] hover:bg-[#2a70ab] hover:text-white px-2 py-1 rounded transition-colors">تسجيل</button>
                                                            )}
                                                        </td>
                                                    )}
                                                    {isFinanceAdminOrAccountant && (
                                                        <td className="p-3.5 text-center whitespace-nowrap">
                                                            <div className="inline-flex items-center gap-1">
                                                                <button type="button" onClick={() => handleEditTransaction(t)} className="p-1.5 text-[#2a70ab] hover:bg-[#f0f6fb] rounded-lg transition-colors" title="تعديل" aria-label="تعديل">
                                                                    <Edit2 size={15} />
                                                                </button>
                                                                {user?.role === 'admin' && (
                                                                    <button type="button" onClick={() => setPendingDeleteTx(t)} className="p-1.5 text-[#42565a] hover:text-rose-700 hover:bg-rose-50 rounded-lg transition-colors" title="حذف" aria-label="حذف">
                                                                        <Trash2 size={15} />
                                                                    </button>
                                                                )}
                                                            </div>
                                                        </td>
                                                    )}
                                                </tr>
                                            ))}
                                        </tbody>
                                        <tfoot className="bg-[#f6f9fc] font-bold border-t border-[#dce1e6]">
                                            <tr>
                                                <td colSpan={activeTab === 'expenses' ? 4 : 3} className="p-3.5 text-xs text-[#42565a]">
                                                    الإجمالي
                                                </td>
                                                <td className={clsx('p-3.5 tabular-nums', activeTab === 'expenses' ? 'text-rose-700' : 'text-emerald-700')}>
                                                    {calculateTotal(activeTab === 'expenses' ? visibleExpenses : visibleIncome).toLocaleString()} ج.م
                                                </td>
                                                {(LEGACY_EXTERNAL_REGISTRATION_ENABLED || isFinanceAdminOrAccountant) && (
                                                    <td colSpan={(LEGACY_EXTERNAL_REGISTRATION_ENABLED ? 1 : 0) + (isFinanceAdminOrAccountant ? 1 : 0)}></td>
                                                )}
                                            </tr>
                                        </tfoot>
                                    </table>
                                </div>
                            </div>
                        </div>
                    </div>
                </div>
            )}

            {/* DOCTORS, SUPPLIERS, DESIGNERS */}
            {isLedgerView && (
                <div className="space-y-5">
                    <div className="flex items-center justify-between">
                        <button
                            type="button"
                            onClick={() => setFormOpen(prev => !prev)}
                            className="inline-flex items-center gap-2 rounded-xl border border-[#dce1e6] bg-white px-3.5 py-2 text-xs font-bold text-[#1f2e3c] hover:border-[#2a70ab] hover:text-[#2a70ab] transition-colors"
                        >
                            {formOpen ? <X size={15} /> : <Plus size={15} />}
                            <span>{formOpen ? 'إخفاء نموذج التسجيل' : 'تسجيل دفعة جديدة'}</span>
                        </button>
                    </div>

                    {formOpen && (
                        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-stretch">
                            <div className="lg:col-span-6 bg-white rounded-2xl border border-[#dce1e6] overflow-hidden">
                                <header className="px-5 py-4 border-b border-[#dce1e6] flex items-center justify-between gap-3">
                                    <div className="flex items-center gap-3">
                                        <span className="grid h-9 w-9 place-items-center rounded-xl bg-[#eef3f7] text-[#2a70ab] border border-[#dce1e6]">
                                            <CreditCard size={18} aria-hidden="true" />
                                        </span>
                                        <div>
                                            <h3 className="text-sm font-bold text-[#1f2e3c]">
                                                {editingTransaction
                                                    ? 'تعديل الدفعة'
                                                    : activeTab === 'doctors'
                                                        ? 'تسجيل تحصيل من طبيب'
                                                        : activeTab === 'suppliers'
                                                            ? 'تسجيل سداد لمورد'
                                                            : 'تسجيل سداد لمصمم'}
                                            </h3>
                                            <p className="text-xs text-[#42565a]">
                                                {activeTab === 'doctors' ? 'ابحث بالاسم أو الكود واختر الطبيب' : activeTab === 'suppliers' ? 'ابحث بالاسم واختر المورد' : 'ابحث بالاسم واختر المصمم'}
                                            </p>
                                        </div>
                                    </div>
                                    {editingTransaction && (
                                        <button type="button" onClick={handleResetForm} className="inline-flex items-center gap-1 rounded-lg border border-[#dce1e6] bg-[#eef3f7] px-2.5 py-1 text-xs font-bold text-[#42565a] hover:text-[#1f2e3c]">
                                            <X size={14} /> إلغاء التعديل
                                        </button>
                                    )}
                                </header>

                                {editingTransaction && (
                                    <div className="px-5 py-2.5 bg-[#f0f6fb] border-b border-[#c9ddf0] text-xs font-bold text-[#2a70ab] flex items-center gap-2">
                                        <Pencil size={14} aria-hidden="true" />
                                        <span>أنت الآن في وضع تعديل دفعة مسجلة</span>
                                    </div>
                                )}

                                <form
                                    onSubmit={activeTab === 'doctors' ? handleAddDoctorPayment : activeTab === 'suppliers' ? handleAddSupplierPayment : handleAddDesignerPayment}
                                    onChange={() => { if (activeTab === 'suppliers') setSupplierPreview(undefined); }}
                                    className="p-5 space-y-4"
                                >
                                    <div>
                                        <label className="block text-xs font-semibold text-[#42565a] mb-1.5">
                                            {activeTab === 'doctors' ? 'الطبيب (بحث بالاسم أو الكود)' : activeTab === 'suppliers' ? 'المورد / المعمل الخارجي' : 'المصمم'}
                                        </label>
                                        <EntitySearchSelect
                                            items={activeTab === 'doctors' ? doctorItems : activeTab === 'suppliers' ? supplierItems : designerItems}
                                            value={selectedId}
                                            onChange={id => {
                                                setSelectedId(id);
                                                if (activeTab === 'suppliers') setSupplierTarget(emptySupplierPaymentTarget());
                                            }}
                                            placeholder={activeTab === 'doctors' ? 'اختر الطبيب...' : activeTab === 'suppliers' ? 'اختر المورد...' : 'اختر المصمم...'}
                                            ariaLabel="اختر الحساب"
                                            required
                                        />
                                    </div>

                                    <div className="rounded-xl border border-[#dce1e6] bg-[#f6f9fc] px-4 py-3 focus-within:border-[#2a70ab] focus-within:bg-white focus-within:ring-2 focus-within:ring-[#2a70ab]/15 transition-colors">
                                        <label htmlFor="ledger-amount" className="block text-xs font-semibold text-[#42565a]">المبلغ</label>
                                        <div className="mt-1 flex items-center gap-2">
                                            <input
                                                id="ledger-amount"
                                                aria-label={activeTab === 'suppliers' ? 'المبلغ المدفوع الآن' : 'المبلغ'}
                                                required={activeTab !== 'suppliers' || !directedLabId || supplierTarget.reuse <= 0}
                                                type="number"
                                                min="0"
                                                step={activeTab === 'suppliers' ? '0.01' : 'any'}
                                                inputMode="decimal"
                                                value={amount || ''}
                                                onChange={e => setAmount(Number(e.target.value))}
                                                className="w-full bg-transparent py-0.5 text-2xl font-extrabold tabular-nums text-[#1f2e3c] placeholder:text-[#42565a]/40 focus:outline-none"
                                                placeholder="0.00"
                                            />
                                            <span className="shrink-0 rounded-lg border border-[#dce1e6] bg-white px-2.5 py-1 text-xs font-bold text-[#42565a]">ج.م</span>
                                        </div>
                                    </div>

                                    <div>
                                        <label className="block text-xs font-semibold text-[#42565a] mb-1.5">التاريخ</label>
                                        <DateField ariaLabel="تاريخ المعاملة" required clearable={false} max={todayDate} value={transactionDate} onChange={setTransactionDate} />
                                    </div>

                                    {activeTab === 'suppliers' && directedLabId && (supplierOptions?.data ? (
                                        <SupplierPaymentTarget
                                            target={supplierTarget}
                                            options={supplierOptions.data}
                                            disabled={isSubmitting}
                                            onChange={setSupplierTarget}
                                        />
                                    ) : (
                                        <p role="status" className="text-xs text-[#42565a]">
                                            {supplierOptions?.error ?? 'جاري تحميل خيارات السداد…'}
                                        </p>
                                    ))}

                                    {(activeTab !== 'suppliers' || !directedLabId || amount > 0 || supplierTarget.reuse <= 0) && (
                                        <CashboxFields includeFee={activeTab !== 'doctors'} />
                                    )}

                                    <div>
                                        <label className="block text-xs font-semibold text-[#42565a] mb-1.5">البيان</label>
                                        <input
                                            aria-label="الوصف"
                                            value={description}
                                            onChange={e => setDescription(e.target.value)}
                                            className="h-10 w-full rounded-xl border border-[#dce1e6] bg-white px-3 text-sm text-[#1f2e3c] focus:border-[#2a70ab] focus:outline-none focus:ring-2 focus:ring-[#2a70ab]/20"
                                            placeholder={activeTab === 'doctors' ? 'مثال: دفعة من الحساب...' : activeTab === 'suppliers' ? 'مثال: فاتورة رقم...' : 'مثال: حساب الأسبوع...'}
                                        />
                                    </div>

                                    {activeTab === 'suppliers' && directedLabId && currentSupplierPreview ? (
                                        <SupplierPaymentConfirmation
                                            preview={currentSupplierPreview.plan}
                                            disabled={isSubmitting || (currentSupplierPreview.plan.applied === 0 && (amount === 0 || supplierTarget.mode !== 'general'))}
                                            onConfirm={() => void confirmSupplierPayment()}
                                        />
                                    ) : (
                                        <button
                                            disabled={isSubmitting || (activeTab === 'suppliers' && Boolean(directedLabId && !supplierOptions?.data))}
                                            type="submit"
                                            className="w-full h-11 rounded-xl bg-[#2a70ab] hover:bg-[#255989] text-white text-sm font-bold transition-colors disabled:opacity-50"
                                        >
                                            {isSubmitting
                                                ? 'جاري التحميل…'
                                                : activeTab === 'suppliers' && directedLabId
                                                    ? 'معاينة السداد'
                                                    : editingTransaction
                                                        ? 'حفظ التعديل'
                                                        : activeTab === 'doctors'
                                                            ? 'تسجيل التحصيل'
                                                            : 'تسجيل السداد'}
                                        </button>
                                    )}
                                </form>
                            </div>

                            <div className="lg:col-span-6">
                                <AccountInfoPanel
                                    entityId={selectedId}
                                    entityName={
                                        activeTab === 'doctors'
                                            ? (selectedDoctorObj?.name || '')
                                            : activeTab === 'suppliers'
                                                ? (selectedSupplierObj?.name || '')
                                                : (selectedDesignerObj?.name || '')
                                    }
                                    entityCode={
                                        activeTab === 'doctors'
                                            ? selectedDoctorObj?.doctorCode
                                            : undefined
                                    }
                                    entityType={activeTab === 'doctors' ? 'doctor' : activeTab === 'suppliers' ? 'supplier' : 'designer'}
                                    transactions={transactions}
                                    orders={orders}
                                    adjustments={adjustments}
                                    doctors={doctors}
                                    designers={designers}
                                />
                            </div>
                        </div>
                    )}

                    {/* History Table */}
                    <div className="bg-white rounded-2xl border border-[#dce1e6] overflow-hidden">
                        <div className="p-4 border-b border-[#dce1e6] flex flex-col md:flex-row md:items-center justify-between gap-3">
                            <h3 className="font-bold text-sm text-[#1f2e3c]">
                                {activeTab === 'doctors' ? 'سجل تحصيلات الأطباء' : activeTab === 'suppliers' ? 'سجل مدفوعات الموردين' : 'سجل مدفوعات المصممين'}
                            </h3>
                            <div className="flex flex-wrap items-center gap-2.5">
                                <div className="relative">
                                    <Search size={14} className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-[#42565a]" aria-hidden="true" />
                                    <input
                                        type="search"
                                        value={tableSearch}
                                        onChange={e => setTableSearch(e.target.value)}
                                        placeholder={activeTab === 'doctors' ? 'بحث بالاسم أو الكود أو البيان...' : 'بحث بالاسم أو البيان...'}
                                        className="h-9 w-52 sm:w-60 rounded-lg border border-[#dce1e6] bg-[#eef3f7]/55 pr-8 pl-2.5 text-xs text-[#1f2e3c] placeholder:text-[#42565a]/60 focus:bg-white focus:border-[#2a70ab] focus:outline-none"
                                    />
                                </div>
                                <DateFilter
                                    activeFilter={activeTab === 'doctors' ? doctorPaymentFilter : activeTab === 'suppliers' ? supplierPaymentFilter : designerPaymentFilter}
                                    onFilterChange={activeTab === 'doctors' ? setDoctorPaymentFilter : activeTab === 'suppliers' ? setSupplierPaymentFilter : setDesignerPaymentFilter}
                                    rollingPeriods
                                />
                            </div>
                        </div>
                        <div className="overflow-x-auto">
                            <table className="w-full text-sm text-right">
                                <thead className="text-xs text-[#42565a] bg-[#f6f9fc] border-b border-[#dce1e6]">
                                    <tr>
                                        <th className="p-3.5 font-bold">التاريخ</th>
                                        <th className="p-3.5 font-bold">{activeTab === 'doctors' ? 'الطبيب' : activeTab === 'suppliers' ? 'المورد' : 'المصمم'}</th>
                                        <th className="p-3.5 font-bold">البيان</th>
                                        <th className="p-3.5 font-bold">المبلغ</th>
                                        <th className="p-3.5 font-bold">الصندوق</th>
                                        {LEGACY_EXTERNAL_REGISTRATION_ENABLED && <th className="p-3.5 font-bold text-center">الحالة</th>}
                                        {isFinanceAdminOrAccountant && <th className="p-3.5 font-bold text-center">إجراءات</th>}
                                    </tr>
                                </thead>
                                <tbody className="divide-y divide-[#eef3f7]">
                                    {(activeTab === 'doctors' ? visibleDoctorPayments : activeTab === 'suppliers' ? visibleSupplierPayments : visibleDesignerPayments).map(t => {
                                        const entityName = activeTab === 'doctors'
                                            ? (doctors.find(d => d.id === t.entityId)?.name || 'غير معروف')
                                            : activeTab === 'suppliers'
                                                ? (suppliers.find(s => s.id === t.entityId)?.name || 'غير معروف')
                                                : (designers.find(d => d.id === t.entityId)?.name || 'غير معروف');
                                        return (
                                            <tr key={t.id} className="hover:bg-[#eef3f7]/55 transition-colors">
                                                <td className="p-3.5 text-xs text-[#42565a] tabular-nums whitespace-nowrap" dir="ltr">{formatAppDate(t.date)}</td>
                                                <td className="p-3.5 font-bold text-[#1f2e3c]">{entityName}</td>
                                                <td className="p-3.5 text-[#42565a]">{t.description}</td>
                                                <td className={clsx('p-3.5 font-bold tabular-nums whitespace-nowrap', activeTab === 'doctors' ? 'text-emerald-700' : 'text-rose-700')}>
                                                    {t.amount.toLocaleString()}
                                                </td>
                                                <td className="p-3.5 text-xs text-[#42565a] whitespace-nowrap">{getCashboxName(t.cashboxId)}</td>
                                                {LEGACY_EXTERNAL_REGISTRATION_ENABLED && (
                                                    <td className="p-3.5 text-center">
                                                        {t.isRegistered ? (
                                                            <span className="text-xs bg-[#f0f6fb] text-[#2a70ab] px-2 py-0.5 rounded-md border border-[#c9ddf0]">مسجل</span>
                                                        ) : (
                                                            <button type="button" onClick={() => db.updateTransaction(t.id, { isRegistered: true }).then(handleTransactionUpdate)} className="text-xs bg-[#eef3f7] hover:bg-[#2a70ab] hover:text-white px-2 py-1 rounded">تسجيل</button>
                                                        )}
                                                    </td>
                                                )}
                                                {isFinanceAdminOrAccountant && (
                                                    <td className="p-3.5 text-center whitespace-nowrap">
                                                        <div className="inline-flex items-center gap-1">
                                                            <button type="button" onClick={() => handleEditTransaction(t)} className="p-1.5 text-[#2a70ab] hover:bg-[#f0f6fb] rounded-lg transition-colors" title="تعديل" aria-label="تعديل">
                                                                <Edit2 size={15} />
                                                            </button>
                                                            {user?.role === 'admin' && (
                                                                <button type="button" onClick={() => setPendingDeleteTx(t)} className="p-1.5 text-[#42565a] hover:text-rose-700 hover:bg-rose-50 rounded-lg transition-colors" title="حذف" aria-label="حذف">
                                                                    <Trash2 size={15} />
                                                                </button>
                                                            )}
                                                        </div>
                                                    </td>
                                                )}
                                            </tr>
                                        );
                                    })}
                                </tbody>
                                <tfoot className="bg-[#f6f9fc] font-bold border-t border-[#dce1e6]">
                                    <tr>
                                        <td colSpan={3} className="p-3.5 text-xs text-[#42565a]">الإجمالي</td>
                                        <td className={clsx('p-3.5 tabular-nums', activeTab === 'doctors' ? 'text-emerald-700' : 'text-rose-700')}>
                                            {calculateTotal(activeTab === 'doctors' ? visibleDoctorPayments : activeTab === 'suppliers' ? visibleSupplierPayments : visibleDesignerPayments).toLocaleString()} ج.م
                                        </td>
                                        <td colSpan={1 + (LEGACY_EXTERNAL_REGISTRATION_ENABLED ? 1 : 0) + (isFinanceAdminOrAccountant ? 1 : 0)}></td>
                                    </tr>
                                </tfoot>
                            </table>
                        </div>
                    </div>
                </div>
            )}

            {/* CASHBOXES TAB (ADMIN ONLY) */}
            {activeTab === 'cashboxes' && (user?.role === 'admin' || user?.username === 'admin') && (
                <CashboxPanel />
            )}

            {/* CAPITAL & ASSETS TAB (ADMIN ONLY) */}
            {activeTab === 'capital' && user?.role === 'admin' && (
                <FinancialSetup />
            )}

            {/* ADJUSTMENTS TAB (ADMIN & ACCOUNTANT) */}
            {activeTab === 'adjustments' && isFinanceAdminOrAccountant && (
                <AdjustmentsPanel orders={orders} transactions={transactions} onChanged={() => void handleTransactionUpdate()} />
            )}

            {activeTab === 'obligations' && isFinanceAdminOrAccountant && isDev && (
                <FinancialObligationsReview />
            )}

            {activeTab === 'allocationPreview' && isFinanceAdminOrAccountant && isDev && (
                <AllocationPreviewPanel doctors={doctors} suppliers={suppliers} />
            )}

            {activeTab === 'historicalObligationsPreview' && isFinanceAdminOrAccountant && isDev && (
                <HistoricalObligationsPreview />
            )}

            {activeTab === 'historicalBackfillDryRun' && isFinanceAdminOrAccountant && isDev && (
                <HistoricalObligationsBackfillDryRun />
            )}

            {/* ORCA Delete Confirmation Modal */}
            {pendingDeleteTx && (
                <div
                    className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#1f2e3c]/40"
                    role="dialog"
                    aria-modal="true"
                    onClick={e => { if (e.target === e.currentTarget) setPendingDeleteTx(null); }}
                >
                    <div className="bg-white border border-[#dce1e6] rounded-2xl w-full max-w-md overflow-hidden shadow-xl">
                        <div className="px-5 py-4 border-b border-[#dce1e6] flex items-center gap-3">
                            <span className="grid h-9 w-9 place-items-center rounded-xl bg-rose-50 text-rose-700 border border-rose-200">
                                <Trash2 size={16} aria-hidden="true" />
                            </span>
                            <div>
                                <h3 className="text-sm font-bold text-[#1f2e3c]">تأكيد حذف الحركة</h3>
                                <p className="text-xs text-[#42565a]">لا يمكن التراجع عن هذا الإجراء بعد التأكيد</p>
                            </div>
                        </div>
                        <div className="p-5 text-sm text-[#1f2e3c]">
                            هل تريد حذف حركة <span className="font-bold">"{pendingDeleteTx.description}"</span> بقيمة <span className="font-bold tabular-nums">{pendingDeleteTx.amount.toLocaleString()} ج.م</span>؟
                        </div>
                        <div className="px-5 py-3 bg-[#eef3f7]/65 border-t border-[#dce1e6] flex justify-end gap-2">
                            <button
                                type="button"
                                onClick={() => setPendingDeleteTx(null)}
                                className="px-4 py-2 rounded-xl border border-[#dce1e6] bg-white hover:bg-[#eef3f7] text-xs font-bold text-[#1f2e3c]"
                            >
                                إلغاء
                            </button>
                            <button
                                type="button"
                                onClick={() => void confirmDeleteTransaction()}
                                className="px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-xs font-bold text-white"
                            >
                                تأكيد الحذف
                            </button>
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
}
