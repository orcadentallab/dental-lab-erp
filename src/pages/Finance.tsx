/* eslint-disable @typescript-eslint/consistent-type-assertions */
import { LEGACY_EXTERNAL_REGISTRATION_ENABLED } from '../constants/externalRegistration';
import { useState, useEffect, useMemo, type FormEvent } from 'react';
import { Banknote, Users, Truck, Megaphone, Coffee, Package, Trash2, Edit2, Car, Landmark, Building2, Wrench, Receipt, ChevronDown } from 'lucide-react';
import { db, type Transaction, type Doctor, type Supplier, type User, type Order } from '../services/db';
import { isLedgerTransaction } from '../utils/transactions';
import clsx from 'clsx';
import { useAuth } from '../context/AuthContext';
import { AccountInfoPanel } from '../components/finance/AccountInfoPanel';
import { DoctorSelect } from '../components/orders/DoctorSelect';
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
import { useSearchParams, useLocation, useNavigate } from 'react-router-dom';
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
const SECTION_TABS: Record<string, ActiveTab[]> = {
    transactions: ['expenses', 'revenue'],
    ledgers: ['doctors', 'suppliers', 'designers', 'adjustments', 'obligations', 'allocationPreview', 'historicalObligationsPreview', 'historicalBackfillDryRun'],
    cashboxes: ['cashboxes'],
    capital: ['capital'],
};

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
    const section = pathname.split('/').pop() || 'transactions';
    const navigate = useNavigate();
    const [isSubmitting, setIsSubmitting] = useState(false);
    const todayDate = new Date().toISOString().split('T')[0];

    const sectionTabs = SECTION_TABS[section] || SECTION_TABS.transactions;
    const [selectedTab, setActiveTab] = useState<ActiveTab>(section==='ledgers'&&searchParams.has('supplier')?'suppliers':sectionTabs[0]);
    const activeTab = !showPayableStatements && (selectedTab === 'suppliers' || selectedTab === 'designers')
        ? sectionTabs[0]
        : selectedTab;

    // An unknown :section (or one this role cannot open) sends the visitor
    // back to the tab everyone with view_finance can reach, instead of a
    // blank page. Switching sections resets the sub-tab to that section's
    // default rather than keeping a stale one from the previous section.
    useEffect(() => {
        if (!SECTION_TABS[section]) {
            navigate('/finance/transactions', { replace: true });
            return;
        }
        setActiveTab(prev => (sectionTabs.includes(prev) ? prev : sectionTabs[0]));
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [section]);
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
        if (['doctors', 'suppliers', 'designers'].includes(activeTab) && !ordersLoaded) {
            db.getAllOrdersUnpaginated().then(data => {
                setOrders(data);
                setOrdersLoaded(true);
            }).catch(err => console.error('Error lazy-loading orders:', err));
        }
    }, [activeTab, ordersLoaded]);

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
    const visibleExpenses = useMemo(() => showBankFees ? filteredExpenses : filteredExpenses.filter(
        transaction => normalizeExpenseCategory(transaction.category) !== EXPENSE_CATEGORY.bankFees
    ), [filteredExpenses, showBankFees]);
    const filteredIncome = useMemo(() => filterEntries(generalIncome, revenueFilter), [generalIncome, revenueFilter]);
    const filteredDoctorPayments = useMemo(() => filterEntries(doctorPayments, doctorPaymentFilter), [doctorPayments, doctorPaymentFilter]);
    const filteredSupplierPayments = useMemo(() => filterEntries(supplierPayments, supplierPaymentFilter), [supplierPayments, supplierPaymentFilter]);
    const filteredDesignerPayments = useMemo(() => filterEntries(designerPayments, designerPaymentFilter), [designerPayments, designerPaymentFilter]);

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

    const CashboxFields = ({ includeFee = false, tone = 'blue' }: { includeFee?: boolean; tone?: 'red' | 'green' | 'blue' | 'teal' | 'pink' }) => {
        if (isLegacyCashboxlessEdit) {
            return (
                <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs font-bold leading-5 text-amber-700">
                    سجل قديم بدون صندوق — سيظل بدون صندوق، ولن يؤثر هذا التعديل على أرصدة الخزائن.
                </div>
            );
        }

        if (cashboxes.length === 0) {
            return (
                <div className="rounded-xl bg-amber-50 p-3 text-xs font-bold text-amber-700">
                    لم يتم تهيئة أي صناديق بعد. يرجى تهيئتها من تبويب الصناديق أولاً للمتابعة.
                </div>
            );
        }

        const ringColor = {
            red: 'focus:ring-red-500',
            green: 'focus:ring-green-500',
            blue: 'focus:ring-blue-500',
            teal: 'focus:ring-teal-500',
            pink: 'focus:ring-pink-500',
        }[tone];

        return (
            <div className="space-y-3">
                <div>
                    <label className="block text-sm font-medium text-gray-700 mb-2">الصندوق</label>
                    <select
                        aria-label="الصندوق"
                        required={cashboxSelectionRequired}
                        value={selectedCashboxId}
                        onChange={e => setSelectedCashboxId(e.target.value)}
                        className={`w-full p-2.5 bg-gray-50 border border-gray-200 rounded-xl focus:ring-2 ${ringColor} transition-all`}
                    >
                        <option value="">-- اختر الصندوق --</option>
                        {cashboxes
                            .filter(c => !c.isSaving || c.id === selectedCashboxId)
                            .map(c => <option key={c.id} value={c.id}>{c.name}</option>)
                        }
                    </select>
                </div>
                {includeFee && selectedCashbox?.feeEnabled && (
                    <div>
                        <label className="block text-sm font-medium text-gray-700 mb-2">عمولة سحب/تحويل</label>
                        <input
                            aria-label="عمولة سحب أو تحويل"
                            type="number"
                            min="0"
                            step="0.01"
                            value={transferFeeAmount || ''}
                            onChange={e => setTransferFeeAmount(Number(e.target.value))}
                            className={`w-full p-2.5 bg-gray-50 border border-gray-200 rounded-xl focus:ring-2 ${ringColor} font-bold`}
                            placeholder="0.00"
                        />
                        <p className="text-xs text-gray-500 mt-1">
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

    return (
        <div className="space-y-6 pb-20">
            {/* Header */}
            <div className="flex justify-between items-center pb-4 border-b border-gray-100">
                <div>
                    <h1 className="text-xl font-bold text-gray-800">الإدارة المالية</h1>
                    <p className="text-sm text-gray-500">متابعة المصروفات والإيرادات وحسابات العملاء</p>
                </div>
            </div>

            {isLoading && (
                <div className="fixed inset-0 bg-white/50 z-50 flex items-center justify-center">
                    <div className="animate-spin rounded-full h-10 w-10 border-b-2 border-blue-600"></div>
                </div>
            )}

            {/* The top-level tab bar used to live here (المعاملات اليومية،
                الحسابات، الخزائن، رأس المال...). It is now WORKSPACES.finance
                in navigation.ts, rendered once by WorkspaceTabs in the
                layout -- so it carries a real URL per tab, and every other
                workspace gets the same tab bar for free. What is left below
                is the sub-navigation *within* the section the URL selected:
                these were never their own destinations. */}
            {['expenses', 'revenue'].includes(activeTab) && (
                <div className="flex justify-center gap-2 mb-6">
                    <button onClick={() => setActiveTab('expenses')} className={clsx("px-4 py-1.5 rounded-full text-sm font-bold", activeTab === 'expenses' ? "bg-red-100 text-red-700" : "bg-gray-100 text-gray-600 hover:bg-gray-200")}>المصروفات</button>
                    <button onClick={() => setActiveTab('revenue')} className={clsx("px-4 py-1.5 rounded-full text-sm font-bold", activeTab === 'revenue' ? "bg-green-100 text-green-700" : "bg-gray-100 text-gray-600 hover:bg-gray-200")}>الإيرادات</button>
                </div>
            )}

            {['doctors', 'suppliers', 'designers', 'adjustments', 'obligations', 'allocationPreview', 'historicalObligationsPreview', 'historicalBackfillDryRun'].includes(activeTab) && (
                <div className="flex justify-center flex-wrap gap-2 mb-6">
                    <button onClick={() => setActiveTab('doctors')} className={clsx("px-4 py-1.5 rounded-full text-sm font-bold", activeTab === 'doctors' ? "bg-blue-100 text-blue-700" : "bg-gray-100 text-gray-600 hover:bg-gray-200")}>حسابات الأطباء</button>
                    {showPayableStatements && <>
                        <button onClick={() => setActiveTab('suppliers')} className={clsx("px-4 py-1.5 rounded-full text-sm font-bold", activeTab === 'suppliers' ? "bg-teal-100 text-teal-700" : "bg-gray-100 text-gray-600 hover:bg-gray-200")}>حسابات الموردين</button>
                        <button onClick={() => setActiveTab('designers')} className={clsx("px-4 py-1.5 rounded-full text-sm font-bold", activeTab === 'designers' ? "bg-pink-100 text-pink-700" : "bg-gray-100 text-gray-600 hover:bg-gray-200")}>حسابات المصممين</button>
                    </>}
                    {['admin', 'accountant'].includes(user?.role || '') && (
                        <button onClick={() => setActiveTab('adjustments')} className={clsx("px-4 py-1.5 rounded-full text-sm font-bold", activeTab === 'adjustments' ? "bg-teal-100 text-teal-700" : "bg-gray-100 text-gray-600 hover:bg-gray-200")}>القيود والتسويات</button>
                    )}
                    {/* Dev-only debug panels for the obligations migration,
                        gated the same way they always were: ?dev=true and
                        admin/accountant. */}
                    {['admin', 'accountant'].includes(user?.role || '') && isDev && (
                        <>
                            <button onClick={() => setActiveTab('obligations')} className={clsx("px-4 py-1.5 rounded-full text-sm font-bold", activeTab === 'obligations' ? "bg-amber-100 text-amber-700" : "bg-gray-100 text-gray-600 hover:bg-gray-200")}>📋 مراجعة الالتزامات المالية</button>
                            <button onClick={() => setActiveTab('allocationPreview')} className={clsx("px-4 py-1.5 rounded-full text-sm font-bold", activeTab === 'allocationPreview' ? "bg-amber-100 text-amber-700" : "bg-gray-100 text-gray-600 hover:bg-gray-200")}>🧾 معاينة توزيع الدفعات</button>
                            <button onClick={() => setActiveTab('historicalObligationsPreview')} className={clsx("px-4 py-1.5 rounded-full text-sm font-bold", activeTab === 'historicalObligationsPreview' ? "bg-amber-100 text-amber-700" : "bg-gray-100 text-gray-600 hover:bg-gray-200")}>🗂️ معاينة الالتزامات القديمة</button>
                            <button onClick={() => setActiveTab('historicalBackfillDryRun')} className={clsx("px-4 py-1.5 rounded-full text-sm font-bold", activeTab === 'historicalBackfillDryRun' ? "bg-amber-100 text-amber-700" : "bg-gray-100 text-gray-600 hover:bg-gray-200")}>🧪 تجربة تجهيز الالتزامات القديمة</button>
                        </>
                    )}
                </div>
            )}


            {/* EXPENSES */}
            {activeTab === 'expenses' && (
                <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
                    <div className="lg:col-span-1 lg:self-start">
                        <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm" aria-label="تسجيل مصروف">
                            <header className="flex items-center gap-3 border-b border-slate-100 px-5 py-4">
                                <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-red-50 text-red-600"><Receipt size={20} aria-hidden="true" /></span>
                                <div><h3 className="text-base font-bold text-slate-900">{editingTransaction ? 'تعديل المصروف' : 'تسجيل مصروف'}</h3><p className="mt-0.5 text-xs text-slate-500">سجّل المبلغ وحدّد تفاصيل الدفع</p></div>
                            </header>
                            <form onSubmit={handleAddExpense} className="space-y-4 p-5 [&_label]:text-xs [&_label]:font-semibold [&_label]:text-slate-600 [&_select]:cursor-pointer [&_select]:bg-white [&_select]:min-h-11 [&_input]:min-w-0 [&_input]:max-w-full">
                                <div className="rounded-xl border border-red-100 bg-red-50/50 px-4 py-3">
                                    <label htmlFor="expense-amount" className="block">المبلغ المطلوب دفعه</label>
                                    <div className="mt-1 flex items-center gap-3">
                                        <input id="expense-amount" aria-label="المبلغ" required type="number" min="0" step="any" inputMode="decimal" value={amount || ''} onChange={e => setAmount(Number(e.target.value))} className="w-full rounded-md bg-transparent py-1 text-3xl font-bold tabular-nums text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-red-400" placeholder="0.00" />
                                        <span className="shrink-0 text-sm font-medium text-slate-500">ج.م</span>
                                    </div>
                                </div>
                                <div>
                                    <label htmlFor="expense-category" className="mb-2 block">نوع المصروف</label>
                                    <div className="relative">
                                        <select id="expense-category" required value={category} onChange={e => setCategory(e.target.value)} className="min-h-11 w-full appearance-none rounded-xl border border-slate-200 py-2.5 ps-3 pe-10 text-sm text-slate-800 transition-colors hover:border-slate-300 focus:outline-none focus:ring-2 focus:ring-red-400">
                                            <option value="" disabled>اختر نوع المصروف</option>
                                            {expenseCategories.map(cat => <option key={cat.id} value={cat.label}>{cat.label}</option>)}
                                        </select>
                                        <ChevronDown size={16} aria-hidden="true" className="pointer-events-none absolute end-3 top-1/2 -translate-y-1/2 text-slate-400" />
                                    </div>
                                </div>
                                <div className="grid grid-cols-2 items-start gap-3">
                                    <div><label className="mb-2 block">تاريخ الدفع</label><DateField ariaLabel="تاريخ المعاملة" required clearable={false} max={todayDate} value={transactionDate} onChange={setTransactionDate} /></div>
                                    <div><label htmlFor="expense-month" className="mb-2 block">الشهر المالي</label><input id="expense-month" aria-label="الشهر المالي" required type="month" value={effectiveDate ? effectiveDate.substring(0, 7) : ''} onChange={e => setEffectiveDate(e.target.value ? e.target.value+'-01' : '')} className="min-h-11 w-full rounded-xl border border-slate-200 bg-white px-2 py-2.5 text-sm text-slate-800 focus:outline-none focus:ring-2 focus:ring-red-400" /></div>
                                </div>
                                <p className="!mt-2 text-[11px] leading-relaxed text-slate-500">تاريخ الدفع للحركة النقدية، والشهر المالي لتوزيع الأرباح.</p>
                                <CashboxFields includeFee tone="red" />
                                <div><label htmlFor="expense-notes" className="mb-2 block">ملاحظات المصروف</label><textarea id="expense-notes" aria-label="الوصف" required value={description} onChange={e => setDescription(e.target.value)} rows={2} className="min-h-20 w-full resize-y rounded-xl border border-slate-200 bg-white p-3 text-sm text-slate-800 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-red-400" placeholder="المصروف كان مقابل إيه؟" /></div>
                                <button disabled={isSubmitting} type="submit" className="flex min-h-12 w-full cursor-pointer items-center justify-center gap-2 rounded-xl bg-red-600 px-4 py-3 text-sm font-bold text-white transition-colors hover:bg-red-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-500 focus-visible:ring-offset-2 disabled:cursor-wait disabled:opacity-50"><Receipt size={17} aria-hidden="true" />{isSubmitting ? 'جاري التسجيل...' : (editingTransaction ? 'تحديث المصروف' : 'تسجيل المصروف')}</button>
                            </form>
                        </section>
                    </div>
                    <div className="lg:col-span-2 space-y-4">
                        <div className="bg-white rounded-2xl shadow-sm border border-gray-100 overflow-hidden">
                            <div className="p-4 border-b border-gray-100 bg-gray-50/50 flex flex-col xl:flex-row justify-between items-center gap-4">
                                <h3 className="font-bold text-gray-800">سجل المصروفات العامة</h3>
                                <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3 w-full xl:w-auto">
                                    <select
                                        aria-label="فلتر نوع المصروف"
                                        value={expenseCategoryFilter}
                                        onChange={event => {
                                            setExpenseCategoryFilter(event.target.value);
                                            if (event.target.value === EXPENSE_CATEGORY.bankFees) setShowBankFees(true);
                                        }}
                                        className="min-w-48 rounded-xl border border-gray-200 bg-white px-3 py-2 text-sm font-medium text-gray-700 focus:border-red-400 focus:outline-none focus:ring-2 focus:ring-red-100"
                                    >
                                        <option value="all">كل أنواع المصروفات</option>
                                        {ALL_EXPENSE_CATEGORIES.map(expenseCategory => (
                                            <option key={expenseCategory} value={expenseCategory}>{expenseCategory}</option>
                                        ))}
                                    </select>
                                    <DateFilter activeFilter={expenseFilter} onFilterChange={setExpenseFilter} rollingPeriods />
                                </div>
                            </div>
                            <div className="px-4 py-3 border-b border-gray-100 flex flex-wrap items-center justify-between gap-3 text-sm">
                                <p className="text-gray-600">
                                    إجمالي العمولات والرسوم البنكية:
                                    <span className="font-bold text-red-600 ms-2">{bankFeesTotal.toLocaleString()} ج.م</span>
                                </p>
                                <label className="inline-flex items-center gap-2 cursor-pointer text-gray-700">
                                    <input
                                        type="checkbox"
                                        checked={showBankFees}
                                        onChange={event => setShowBankFees(event.target.checked)}
                                        className="h-4 w-4 rounded border-gray-300 accent-red-600"
                                    />
                                    إظهار العمولات والرسوم البنكية
                                </label>
                            </div>
                            <div className="overflow-x-auto">
                                <table className="w-full text-sm text-right">
                                    <thead className="text-gray-500 bg-gray-50/50"><tr><th className="p-4 font-medium">التاريخ</th><th className="p-4 font-medium">النوع</th><th className="p-4 font-medium">الوصف</th><th className="p-4 font-medium">الصندوق</th><th className="p-4 font-medium">المبلغ</th>{LEGACY_EXTERNAL_REGISTRATION_ENABLED && <th className="p-4 font-medium text-center">الحالة</th>}{['admin', 'accountant'].includes(user?.role || '') && <th className="p-4 font-medium text-center">إجراءات</th>}</tr></thead>
                                    <tbody className="divide-y divide-gray-50">
                                        {visibleExpenses.length === 0 && (
                                            <tr>
                                                <td colSpan={(['admin', 'accountant'].includes(user?.role || '') ? 6 : 5) + (LEGACY_EXTERNAL_REGISTRATION_ENABLED ? 1 : 0)} className="p-6 text-center text-gray-500">
                                                    لا توجد مصروفات ظاهرة حسب الفلاتر الحالية
                                                </td>
                                            </tr>
                                        )}
                                        {visibleExpenses.map(t => (
                                            <tr key={t.id} className="hover:bg-gray-50 transition-colors group">
                                                <td className="p-4 text-gray-500">{new Date(t.date).toLocaleDateString()}</td>
                                                <td className="p-4 font-bold text-gray-800">{t.category}</td>
                                                <td className="p-4 text-gray-600">{t.description}</td>
                                                <td className="p-4 text-gray-500">{cashboxes.find(c => c.id === t.cashboxId)?.name || 'غير محدد'}</td>
                                                <td className="p-4 font-bold text-red-600">{t.amount.toLocaleString()}</td>
                                                {LEGACY_EXTERNAL_REGISTRATION_ENABLED && (<td className="p-4 text-center">
                                                    {t.isRegistered ? (
                                                        <span className="inline-flex items-center px-2 py-1 rounded-md text-xs font-medium bg-blue-50 text-blue-700 ring-1 ring-inset ring-blue-700/10">مسجل</span>
                                                    ) : (
                                                        <button onClick={() => { db.updateTransaction(t.id, { isRegistered: true }).then(handleTransactionUpdate); }} className="text-xs bg-gray-100 hover:bg-blue-600 hover:text-white px-2 py-1 rounded transition-colors">تسجيل</button>
                                                    )}
                                                </td>)}
                                                {['admin', 'accountant'].includes(user?.role || '') && (
                                                    <td className="p-4 text-center">
                                                        <div className="flex items-center justify-center gap-2">
                                                            {['admin', 'accountant'].includes(user?.role || '') && (
                                                                <button onClick={() => handleEditTransaction(t)} className="p-2 text-blue-400 hover:text-blue-600 hover:bg-blue-50 rounded-lg transition-all" title="تعديل"><Edit2 size={16} /></button>
                                                            )}
                                                            {user?.role === 'admin' && (
                                                                <button onClick={() => { if (confirm('حذف؟')) db.deleteTransaction(t.id).then(handleTransactionUpdate); }} className="p-2 text-gray-400 hover:text-red-500 hover:bg-red-50 rounded-lg opacity-0 group-hover:opacity-100 transition-all" title="حذف" aria-label="حذف"><Trash2 size={16} /></button>
                                                            )}
                                                        </div>
                                                    </td>
                                                )}
                                            </tr>
                                        ))}
                                    </tbody>
                                    <tfoot className="bg-gray-50 font-bold border-t border-gray-200">
                                        <tr>
                                            <td colSpan={4} className="p-4 text-gray-700">الإجمالي شامل العمولات والرسوم البنكية</td>
                                            <td className="p-4 text-red-700">{calculateTotal(filteredExpenses).toLocaleString()} ج.م</td>
                                            {(LEGACY_EXTERNAL_REGISTRATION_ENABLED || ['admin', 'accountant'].includes(user?.role || '')) && <td colSpan={(LEGACY_EXTERNAL_REGISTRATION_ENABLED ? 1 : 0) + (['admin', 'accountant'].includes(user?.role || '') ? 1 : 0)}></td>}
                                        </tr>
                                    </tfoot>
                                </table>
                            </div>
                        </div>
                    </div>
                </div>
            )}

            {/* REVENUE */}
            {activeTab === 'revenue' && (
                <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
                    <div className="lg:col-span-1">
                        <div className="bg-white p-6 rounded-2xl shadow-sm border border-gray-100 sticky top-4">
                            <h3 className="font-bold text-lg mb-6 flex items-center gap-2">
                                <span className="w-1 h-6 bg-green-500 rounded-full"></span>
                                تسجيل إيراد عام
                            </h3>
                            <form onSubmit={handleAddRevenue} className="space-y-5">
                                <div>
                                    <label className="block text-sm font-medium text-gray-700 mb-2">تاريخ الإيراد</label>
                                    <DateField ariaLabel="تاريخ المعاملة" required clearable={false} max={todayDate} value={transactionDate} onChange={setTransactionDate} />
                                </div>
                                <div>
                                    <label className="block text-sm font-medium text-gray-700 mb-2">المبلغ (ج.م)</label>
                                    <input aria-label="المبلغ" required type="number" min="0" value={amount || ''} onChange={e => setAmount(Number(e.target.value))} className="w-full p-2.5 bg-gray-50 border border-gray-200 rounded-xl focus:ring-2 focus:ring-green-500 transition-all font-bold text-lg" placeholder="0.00" />
                                </div>
                                <CashboxFields tone="green" />
                                <div>
                                    <label className="block text-sm font-medium text-gray-700 mb-2">وصف الإيراد</label>
                                    <textarea aria-label="الوصف" required value={description} onChange={e => setDescription(e.target.value)} rows={3} className="w-full p-2.5 bg-gray-50 border border-gray-200 rounded-xl focus:ring-2 focus:ring-green-500 transition-all" placeholder="مصدر الإيراد..." />
                                </div>
                                <button disabled={isSubmitting} type="submit" className={clsx("w-full bg-green-600 text-white py-3 rounded-xl font-bold hover:bg-green-700 shadow-lg shadow-green-200 transition-all active:scale-[0.98]", isSubmitting && "opacity-50 cursor-not-allowed")}>
                                    {isSubmitting ? 'جاري التسجيل...' : (editingTransaction ? 'تحديث الإيراد' : 'تسجيل الإيراد')}
                                </button>
                            </form>
                        </div>
                    </div>
                    <div className="lg:col-span-2">
                        <div className="bg-white rounded-2xl shadow-sm border border-gray-100 overflow-hidden">
                            <div className="p-4 border-b border-gray-100 bg-gray-50/50 flex flex-col md:flex-row justify-between items-center gap-4">
                                <h3 className="font-bold text-gray-800">سجل الإيرادات العامة</h3>
                                <DateFilter activeFilter={revenueFilter} onFilterChange={setRevenueFilter} rollingPeriods />
                            </div>
                            <table className="w-full text-sm text-right">
                                <thead className="text-gray-500 bg-gray-50/50"><tr><th className="p-4 font-medium">التاريخ</th><th className="p-4 font-medium">الوصف</th><th className="p-4 font-medium">الصندوق</th><th className="p-4 font-medium">المبلغ</th>{LEGACY_EXTERNAL_REGISTRATION_ENABLED && <th className="p-4 font-medium text-center">الحالة</th>}{['admin', 'accountant'].includes(user?.role || '') && <th className="p-4 font-medium text-center">إجراءات</th>}</tr></thead>
                                <tbody className="divide-y divide-gray-50">
                                    {filteredIncome.map(t => (
                                        <tr key={t.id} className="hover:bg-gray-50 transition-colors group">
                                            <td className="p-4 text-gray-500">{new Date(t.date).toLocaleDateString()}</td>
                                            <td className="p-4 text-gray-800">{t.description}</td>
                                            <td className="p-4 text-gray-500">{cashboxes.find(c => c.id === t.cashboxId)?.name || 'غير محدد'}</td>
                                            <td className="p-4 font-bold text-green-600">{t.amount.toLocaleString()}</td>
                                            {LEGACY_EXTERNAL_REGISTRATION_ENABLED && (<td className="p-4 text-center">
                                                {t.isRegistered ? <span className="text-xs bg-blue-50 text-blue-700 px-2 py-1 rounded-md ring-1 ring-blue-700/10">مسجل</span> : <button onClick={() => db.updateTransaction(t.id, { isRegistered: true }).then(handleTransactionUpdate)} className="text-xs bg-gray-100 hover:bg-blue-600 hover:text-white px-2 py-1 rounded">تسجيل</button>}
                                            </td>)}
                                            {['admin', 'accountant'].includes(user?.role || '') && (
                                                <td className="p-4 text-center">
                                                    <div className="flex items-center justify-center gap-2">
                                                        {['admin', 'accountant'].includes(user?.role || '') && (
                                                            <button onClick={() => handleEditTransaction(t)} className="p-2 text-blue-400 hover:text-blue-600 hover:bg-blue-50 rounded-lg transition-all" title="تعديل"><Edit2 size={16} /></button>
                                                        )}
                                                        {user?.role === 'admin' && (
                                                            <button onClick={() => { if (confirm('حذف؟')) db.deleteTransaction(t.id).then(handleTransactionUpdate); }} className="p-2 text-gray-400 hover:text-red-500 hover:bg-red-50 rounded-lg opacity-0 group-hover:opacity-100 transition-all" title="حذف" aria-label="حذف"><Trash2 size={16} /></button>
                                                        )}
                                                    </div>
                                                </td>
                                            )}
                                        </tr>
                                    ))}
                                </tbody>
                                <tfoot className="bg-gray-50 font-bold border-t border-gray-200">
                                    <tr>
                                        <td colSpan={3} className="p-4 text-gray-700">الإجمالي</td>
                                        <td className="p-4 text-green-700">{calculateTotal(filteredIncome).toLocaleString()} ج.م</td>
                                        {(LEGACY_EXTERNAL_REGISTRATION_ENABLED || ['admin', 'accountant'].includes(user?.role || '')) && <td colSpan={(LEGACY_EXTERNAL_REGISTRATION_ENABLED ? 1 : 0) + (['admin', 'accountant'].includes(user?.role || '') ? 1 : 0)}></td>}
                                    </tr>
                                </tfoot>
                            </table>
                        </div>
                    </div>
                </div>
            )}

            {/* DOCTORS TAB - REDESIGNED */}
            {activeTab === 'doctors' && (
                <div className="space-y-6">
                    <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                        {/* Transaction Form */}
                        <div className="bg-white p-6 rounded-2xl shadow-sm border border-gray-100">
                            <h3 className="font-bold text-lg mb-6 flex items-center gap-2">
                                <span className="w-1 h-6 bg-blue-500 rounded-full"></span>
                                تسجيل تحصيل (دفعة)
                            </h3>
                            <form onSubmit={handleAddDoctorPayment} className="space-y-5">
                                <div className="grid grid-cols-2 gap-4">
                                    <div className="col-span-2">
                                        <label className="block text-sm font-medium text-gray-700 mb-2">الطبيب</label>
                                        <DoctorSelect
                                            value={selectedId}
                                            onChange={setSelectedId}
                                            onlyPrimary={true}
                                        />
                                        <input
                                            type="hidden"
                                            required
                                            value={selectedId}
                                            onInvalid={(e) => (e.target as HTMLInputElement).setCustomValidity('يرجى اختيار الطبيب')}
                                            onInput={(e) => (e.target as HTMLInputElement).setCustomValidity('')}
                                        />
                                    </div>
                                    <div>
                                        <label className="block text-sm font-medium text-gray-700 mb-2">التاريخ</label>
                                        <DateField ariaLabel="تاريخ المعاملة" required clearable={false} max={todayDate} value={transactionDate} onChange={setTransactionDate} />
                                    </div>
                                    <div>
                                        <label className="block text-sm font-medium text-gray-700 mb-2">المبلغ</label>
                                        <input aria-label="المبلغ" required type="number" min="0" value={amount || ''} onChange={e => setAmount(Number(e.target.value))} className="w-full p-2.5 bg-gray-50 border border-gray-200 rounded-xl focus:ring-2 focus:ring-blue-500 font-bold" />
                                    </div>
                                </div>
                                <CashboxFields tone="blue" />
                                <div>
                                    <label className="block text-sm font-medium text-gray-700 mb-2">بيان</label>
                                    <input aria-label="الوصف" value={description} onChange={e => setDescription(e.target.value)} className="w-full p-2.5 bg-gray-50 border border-gray-200 rounded-xl focus:ring-2 focus:ring-blue-500" placeholder="مثال: دفعة من الحساب..." />
                                </div>
                                <button disabled={isSubmitting} type="submit" className={clsx("w-full bg-blue-600 text-white py-3 rounded-xl font-bold hover:bg-blue-700 shadow-lg shadow-blue-200 transition-all active:scale-[0.98]", isSubmitting && "opacity-50 cursor-not-allowed")}>
                                    {isSubmitting ? 'جاري التسجيل...' : (editingTransaction ? 'تحديث التحصيل' : 'تسجيل التحصيل')}
                                </button>
                            </form>
                        </div>

                        {/* Account Info Panel */}
                        <div className="h-full">
                            <AccountInfoPanel
                                entityId={selectedId}
                                entityName={doctors.find(d => d.id === selectedId)?.name || ''}
                                entityType="doctor"
                                transactions={transactions}
                                orders={orders}
                                adjustments={adjustments}
                                doctors={doctors}
                                className="h-full min-h-[300px]"
                            />
                        </div>
                    </div>

                    {/* History Table */}
                    <div className="bg-white rounded-2xl shadow-sm border border-gray-100 overflow-hidden">
                        <div className="p-4 border-b border-gray-100 bg-gray-50/50 flex flex-col md:flex-row justify-between items-center gap-4">
                            <h3 className="font-bold text-gray-800">سجل تحصيلات الأطباء</h3>
                            <DateFilter activeFilter={doctorPaymentFilter} onFilterChange={setDoctorPaymentFilter} rollingPeriods />
                        </div>
                        <table className="w-full text-sm text-right">
                            <thead className="text-gray-500 bg-gray-50/50"><tr><th className="p-4 font-medium">التاريخ</th><th className="p-4 font-medium">الطبيب</th><th className="p-4 font-medium">البيان</th><th className="p-4 font-medium">المبلغ</th><th className="p-4 font-medium">الصندوق</th>{LEGACY_EXTERNAL_REGISTRATION_ENABLED && <th className="p-4 font-medium text-center">الحالة</th>}{['admin', 'accountant'].includes(user?.role || '') && <th className="p-4 font-medium text-center">إجراءات</th>}</tr></thead>
                            <tbody className="divide-y divide-gray-50">
                                {filteredDoctorPayments.map(t => (
                                    <tr key={t.id} className="hover:bg-gray-50 transition-colors group">
                                        <td className="p-4 text-gray-500">{new Date(t.date).toLocaleDateString()}</td>
                                        <td className="p-4 font-bold text-blue-700">{doctors.find(d => d.id === t.entityId)?.name || 'غير معروف'}</td>
                                        <td className="p-4 text-gray-600">{t.description}</td>
                                        <td className="p-4 font-bold text-green-600">{t.amount.toLocaleString()}</td>
                                        <td className="p-4 text-gray-600">{getCashboxName(t.cashboxId)}</td>
                                        {LEGACY_EXTERNAL_REGISTRATION_ENABLED && (<td className="p-4 text-center">
                                            {t.isRegistered ? <span className="text-xs bg-blue-50 text-blue-700 px-2 py-1 rounded-md ring-1 ring-blue-700/10">مسجل</span> : <button onClick={() => db.updateTransaction(t.id, { isRegistered: true }).then(handleTransactionUpdate)} className="text-xs bg-gray-100 hover:bg-blue-600 hover:text-white px-2 py-1 rounded">تسجيل</button>}
                                        </td>)}
                                        {['admin', 'accountant'].includes(user?.role || '') && (
                                            <td className="p-4 text-center">
                                                <div className="flex items-center justify-center gap-2">
                                                    {['admin', 'accountant'].includes(user?.role || '') && (
                                                        <button onClick={() => handleEditTransaction(t)} className="p-2 text-blue-400 hover:text-blue-600 hover:bg-blue-50 rounded-lg transition-all" title="تعديل"><Edit2 size={16} /></button>
                                                    )}
                                                    {user?.role === 'admin' && (
                                                        <button onClick={() => { if (confirm('حذف؟')) db.deleteTransaction(t.id).then(handleTransactionUpdate); }} className="p-2 text-gray-400 hover:text-red-500 hover:bg-red-50 rounded-lg opacity-0 group-hover:opacity-100 transition-all" title="حذف" aria-label="حذف"><Trash2 size={16} /></button>
                                                    )}
                                                </div>
                                            </td>
                                        )}
                                    </tr>
                                ))}
                            </tbody>
                            <tfoot className="bg-gray-50 font-bold border-t border-gray-200">
                                <tr>
                                    <td colSpan={3} className="p-4 text-gray-700">الإجمالي</td>
                                    <td className="p-4 text-green-700">{calculateTotal(filteredDoctorPayments).toLocaleString()} ج.م</td>
                                    <td colSpan={1 + (LEGACY_EXTERNAL_REGISTRATION_ENABLED ? 1 : 0) + (['admin', 'accountant'].includes(user?.role || '') ? 1 : 0)}></td>
                                </tr>
                            </tfoot>
                        </table>
                    </div>
                </div>
            )}

            {/* SUPPLIERS TAB */}
            {activeTab === 'suppliers' && (
                <div className="space-y-6">
                    <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                        <div className="bg-white p-6 rounded-2xl shadow-sm border border-gray-100">
                            <h3 className="font-bold text-lg mb-6 flex items-center gap-2">
                                <span className="w-1 h-6 bg-teal-500 rounded-full"></span>
                                تسجيل سداد لمورد
                            </h3>
                            <form onSubmit={handleAddSupplierPayment} onChange={()=>setSupplierPreview(undefined)} className="space-y-5">
                                <div className="grid grid-cols-2 gap-4">
                                    <div className="col-span-2">
                                        <label className="block text-sm font-medium text-gray-700 mb-2">المورد</label>
                                        <select aria-label="اختر المورد" required value={selectedId} onChange={e=>{
                                            setSelectedId(e.target.value);
                                            setSupplierTarget(emptySupplierPaymentTarget());
                                        }} className="w-full p-2.5 bg-gray-50 border border-gray-200 rounded-xl focus:ring-2 focus:ring-teal-500 transition-all">
                                            <option value="">-- اختر المورد --</option>
                                            {suppliers.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
                                        </select>
                                    </div>
                                    <div>
                                        <label className="block text-sm font-medium text-gray-700 mb-2">التاريخ</label>
                                        <DateField ariaLabel="تاريخ المعاملة" required clearable={false} max={todayDate} value={transactionDate} onChange={setTransactionDate} />
                                    </div>
                                    <div>
                                        <label className="block text-sm font-medium text-gray-700 mb-2">المبلغ</label>
                                        <input aria-label="المبلغ المدفوع الآن" required={!directedLabId||supplierTarget.reuse<=0}
                                            type="number" min="0" step="0.01" value={amount || ''} onChange={e => setAmount(Number(e.target.value))}
                                            className="w-full p-2.5 bg-gray-50 border border-gray-200 rounded-xl focus:ring-2 focus:ring-teal-500 font-bold" />
                                    </div>
                                </div>
                                {directedLabId && (supplierOptions?.data ? (
                                    <SupplierPaymentTarget target={supplierTarget} options={supplierOptions.data}
                                        disabled={isSubmitting} onChange={setSupplierTarget} />
                                ) : (
                                    <p role="status" className="text-sm text-surface-700">
                                        {supplierOptions?.error ?? 'جاري تحميل خيارات السداد…'}
                                    </p>
                                ))}
                                {(!directedLabId||amount>0||supplierTarget.reuse<=0) && <CashboxFields includeFee tone="teal" />}
                                <div>
                                    <label className="block text-sm font-medium text-gray-700 mb-2">بيان</label>
                                    <input aria-label="الوصف" value={description} onChange={e => setDescription(e.target.value)} className="w-full p-2.5 bg-gray-50 border border-gray-200 rounded-xl focus:ring-2 focus:ring-teal-500" placeholder="مثال: فاتورة رقم..." />
                                </div>
                                {directedLabId && currentSupplierPreview ? (
                                    <SupplierPaymentConfirmation preview={currentSupplierPreview.plan} disabled={isSubmitting
                                        || (currentSupplierPreview.plan.applied===0&&(amount===0||supplierTarget.mode!=='general'))}
                                        onConfirm={()=>void confirmSupplierPayment()} />
                                ) : (
                                    <button disabled={isSubmitting||Boolean(directedLabId&&!supplierOptions?.data)} type="submit"
                                        className="w-full rounded-xl bg-teal-600 py-3 font-bold text-white hover:bg-teal-700 disabled:opacity-50">
                                        {isSubmitting?'جاري التحميل…':directedLabId?'معاينة السداد':editingTransaction?'تحديث السداد':'تسجيل السداد'}
                                    </button>
                                )}
                            </form>
                        </div>
                        <div className="h-full">
                            <AccountInfoPanel
                                entityId={selectedId}
                                entityName={suppliers.find(s => s.id === selectedId)?.name || ''}
                                entityType="supplier"
                                transactions={transactions}
                                orders={orders}
                                adjustments={adjustments}
                                designers={designers}
                                className="h-full min-h-[300px]"
                            />
                        </div>
                    </div>

                    <div className="bg-white rounded-2xl shadow-sm border border-gray-100 overflow-hidden">
                        <div className="p-4 border-b border-gray-100 bg-gray-50/50 flex flex-col md:flex-row justify-between items-center gap-4">
                            <h3 className="font-bold text-gray-800">سجل مدفوعات الموردين</h3>
                            <DateFilter activeFilter={supplierPaymentFilter} onFilterChange={setSupplierPaymentFilter} rollingPeriods />
                        </div>
                        <table className="w-full text-sm text-right">
                            <thead className="text-gray-500 bg-gray-50/50"><tr><th className="p-4 font-medium">التاريخ</th><th className="p-4 font-medium">المورد</th><th className="p-4 font-medium">البيان</th><th className="p-4 font-medium">المبلغ</th><th className="p-4 font-medium">الصندوق</th>{LEGACY_EXTERNAL_REGISTRATION_ENABLED && <th className="p-4 font-medium text-center">الحالة</th>}{['admin', 'accountant'].includes(user?.role || '') && <th className="p-4 font-medium text-center">إجراءات</th>}</tr></thead>
                            <tbody className="divide-y divide-gray-50">
                                {filteredSupplierPayments.map(t => (
                                    <tr key={t.id} className="hover:bg-gray-50 transition-colors group">
                                        <td className="p-4 text-gray-500">{new Date(t.date).toLocaleDateString()}</td>
                                        <td className="p-4 font-bold text-teal-700">{suppliers.find(s => s.id === t.entityId)?.name || 'غير معروف'}</td>
                                        <td className="p-4 text-gray-600">{t.description}</td>
                                        <td className="p-4 font-bold text-red-600">{t.amount.toLocaleString()}</td>
                                        <td className="p-4 text-gray-600">{getCashboxName(t.cashboxId)}</td>
                                        {LEGACY_EXTERNAL_REGISTRATION_ENABLED && (<td className="p-4 text-center">
                                            {t.isRegistered ? <span className="text-xs bg-blue-50 text-blue-700 px-2 py-1 rounded-md ring-1 ring-blue-700/10">مسجل</span> : <button onClick={() => db.updateTransaction(t.id, { isRegistered: true }).then(handleTransactionUpdate)} className="text-xs bg-gray-100 hover:bg-blue-600 hover:text-white px-2 py-1 rounded">تسجيل</button>}
                                        </td>)}
                                        {['admin', 'accountant'].includes(user?.role || '') && (
                                            <td className="p-4 text-center">
                                                <div className="flex items-center justify-center gap-2">
                                                    {['admin', 'accountant'].includes(user?.role || '') && (
                                                        <button onClick={() => handleEditTransaction(t)} className="p-2 text-blue-400 hover:text-blue-600 hover:bg-blue-50 rounded-lg transition-all" title="تعديل"><Edit2 size={16} /></button>
                                                    )}
                                                    {user?.role === 'admin' && (
                                                        <button onClick={() => { if (confirm('حذف؟')) db.deleteTransaction(t.id).then(handleTransactionUpdate); }} className="p-2 text-gray-400 hover:text-red-500 hover:bg-red-50 rounded-lg opacity-0 group-hover:opacity-100 transition-all" title="حذف" aria-label="حذف"><Trash2 size={16} /></button>
                                                    )}
                                                </div>
                                            </td>
                                        )}
                                    </tr>
                                ))}
                            </tbody>
                            <tfoot className="bg-gray-50 font-bold border-t border-gray-200">
                                <tr>
                                    <td colSpan={3} className="p-4 text-gray-700">الإجمالي</td>
                                    <td className="p-4 text-red-700">{calculateTotal(filteredSupplierPayments).toLocaleString()} ج.م</td>
                                    <td colSpan={1 + (LEGACY_EXTERNAL_REGISTRATION_ENABLED ? 1 : 0) + (['admin', 'accountant'].includes(user?.role || '') ? 1 : 0)}></td>
                                </tr>
                            </tfoot>
                        </table>
                    </div>
                </div>
            )}

            {/* DESIGNERS TAB */}
            {activeTab === 'designers' && (
                <div className="space-y-6">
                    <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                        <div className="bg-white p-6 rounded-2xl shadow-sm border border-gray-100">
                            <h3 className="font-bold text-lg mb-6 flex items-center gap-2">
                                <span className="w-1 h-6 bg-pink-500 rounded-full"></span>
                                تسجيل سداد لمصمم
                            </h3>
                            <form onSubmit={handleAddDesignerPayment} className="space-y-5">
                                <div className="grid grid-cols-2 gap-4">
                                    <div className="col-span-2">
                                        <label className="block text-sm font-medium text-gray-700 mb-2">المصمم</label>
                                        <select aria-label="اختر من القائمة" required value={selectedId} onChange={e => setSelectedId(e.target.value)} className="w-full p-2.5 bg-gray-50 border border-gray-200 rounded-xl focus:ring-2 focus:ring-pink-500 transition-all">
                                            <option value="">-- اختر المصمم --</option>
                                            {designers.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}
                                        </select>
                                    </div>
                                    <div>
                                        <label className="block text-sm font-medium text-gray-700 mb-2">التاريخ</label>
                                        <DateField ariaLabel="تاريخ المعاملة" required clearable={false} max={todayDate} value={transactionDate} onChange={setTransactionDate} />
                                    </div>
                                    <div>
                                        <label className="block text-sm font-medium text-gray-700 mb-2">المبلغ</label>
                                        <input aria-label="المبلغ" required type="number" min="0" value={amount || ''} onChange={e => setAmount(Number(e.target.value))} className="w-full p-2.5 bg-gray-50 border border-gray-200 rounded-xl focus:ring-2 focus:ring-pink-500 font-bold" />
                                    </div>
                                </div>
                                <CashboxFields includeFee tone="pink" />
                                <div>
                                    <label className="block text-sm font-medium text-gray-700 mb-2">بيان</label>
                                    <input aria-label="الوصف" value={description} onChange={e => setDescription(e.target.value)} className="w-full p-2.5 bg-gray-50 border border-gray-200 rounded-xl focus:ring-2 focus:ring-pink-500" placeholder="مثال: حساب الأسبوع..." />
                                </div>
                                <button disabled={isSubmitting} type="submit" className={clsx("w-full bg-pink-600 text-white py-3 rounded-xl font-bold hover:bg-pink-700 shadow-lg shadow-pink-200 transition-all active:scale-[0.98]", isSubmitting && "opacity-50 cursor-not-allowed")}>
                                    {isSubmitting ? 'جاري التسجيل...' : (editingTransaction ? 'تحديث السداد' : 'تسجيل السداد')}
                                </button>
                            </form>
                        </div>
                        <div className="h-full">
                            <AccountInfoPanel
                                entityId={selectedId}
                                entityName={designers.find(d => d.id === selectedId)?.name || ''}
                                entityType="designer"
                                transactions={transactions}
                                orders={orders}
                                adjustments={adjustments}
                                designers={designers}
                                className="h-full min-h-[300px]"
                            />
                        </div>
                    </div>

                    <div className="bg-white rounded-2xl shadow-sm border border-gray-100 overflow-hidden">
                        <div className="p-4 border-b border-gray-100 bg-gray-50/50 flex flex-col md:flex-row justify-between items-center gap-4">
                            <h3 className="font-bold text-gray-800">سجل مدفوعات المصممين</h3>
                            <DateFilter activeFilter={designerPaymentFilter} onFilterChange={setDesignerPaymentFilter} rollingPeriods />
                        </div>
                        <table className="w-full text-sm text-right">
                            <thead className="text-gray-500 bg-gray-50/50"><tr><th className="p-4 font-medium">التاريخ</th><th className="p-4 font-medium">المصمم</th><th className="p-4 font-medium">البيان</th><th className="p-4 font-medium">المبلغ</th><th className="p-4 font-medium">الصندوق</th>{LEGACY_EXTERNAL_REGISTRATION_ENABLED && <th className="p-4 font-medium text-center">الحالة</th>}{['admin', 'accountant'].includes(user?.role || '') && <th className="p-4 font-medium text-center">إجراءات</th>}</tr></thead>
                            <tbody className="divide-y divide-gray-50">
                                {filteredDesignerPayments.map(t => (
                                    <tr key={t.id} className="hover:bg-gray-50 transition-colors group">
                                        <td className="p-4 text-gray-500">{new Date(t.date).toLocaleDateString()}</td>
                                        <td className="p-4 font-bold text-pink-700">{designers.find(d => d.id === t.entityId)?.name || 'غير معروف'}</td>
                                        <td className="p-4 text-gray-600">{t.description}</td>
                                        <td className="p-4 font-bold text-red-600">{t.amount.toLocaleString()}</td>
                                        <td className="p-4 text-gray-600">{getCashboxName(t.cashboxId)}</td>
                                        {LEGACY_EXTERNAL_REGISTRATION_ENABLED && (<td className="p-4 text-center">
                                            {t.isRegistered ? <span className="text-xs bg-blue-50 text-blue-700 px-2 py-1 rounded-md ring-1 ring-blue-700/10">مسجل</span> : <button onClick={() => db.updateTransaction(t.id, { isRegistered: true }).then(handleTransactionUpdate)} className="text-xs bg-gray-100 hover:bg-blue-600 hover:text-white px-2 py-1 rounded">تسجيل</button>}
                                        </td>)}
                                        {['admin', 'accountant'].includes(user?.role || '') && (
                                            <td className="p-4 text-center">
                                                <div className="flex items-center justify-center gap-2">
                                                    {['admin', 'accountant'].includes(user?.role || '') && (
                                                        <button onClick={() => handleEditTransaction(t)} className="p-2 text-blue-400 hover:text-blue-600 hover:bg-blue-50 rounded-lg transition-all" title="تعديل"><Edit2 size={16} /></button>
                                                    )}
                                                    {user?.role === 'admin' && (
                                                        <button onClick={() => { if (confirm('حذف؟')) db.deleteTransaction(t.id).then(handleTransactionUpdate); }} className="p-2 text-gray-400 hover:text-red-500 hover:bg-red-50 rounded-lg opacity-0 group-hover:opacity-100 transition-all" title="حذف" aria-label="حذف"><Trash2 size={16} /></button>
                                                    )}
                                                </div>
                                            </td>
                                        )}
                                    </tr>
                                ))}
                            </tbody>
                            <tfoot className="bg-gray-50 font-bold border-t border-gray-200">
                                <tr>
                                    <td colSpan={3} className="p-4 text-gray-700">الإجمالي</td>
                                    <td className="p-4 text-red-700">{calculateTotal(filteredDesignerPayments).toLocaleString()} ج.م</td>
                                    <td colSpan={1 + (LEGACY_EXTERNAL_REGISTRATION_ENABLED ? 1 : 0) + (['admin', 'accountant'].includes(user?.role || '') ? 1 : 0)}></td>
                                </tr>
                            </tfoot>
                        </table>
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
            {activeTab === 'adjustments' && ['admin', 'accountant'].includes(user?.role || '') && (
                <AdjustmentsPanel />
            )}

            {activeTab === 'obligations' && ['admin', 'accountant'].includes(user?.role || '') && isDev && (
                <FinancialObligationsReview />
            )}

            {activeTab === 'allocationPreview' && ['admin', 'accountant'].includes(user?.role || '') && isDev && (
                <AllocationPreviewPanel doctors={doctors} suppliers={suppliers} />
            )}

            {activeTab === 'historicalObligationsPreview' && ['admin', 'accountant'].includes(user?.role || '') && isDev && (
                <HistoricalObligationsPreview />
            )}

            {activeTab === 'historicalBackfillDryRun' && ['admin', 'accountant'].includes(user?.role || '') && isDev && (
                <HistoricalObligationsBackfillDryRun />
            )}
        </div>
    );
}


