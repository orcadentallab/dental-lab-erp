import { ArrowDownLeft, ArrowUpRight, History, Wallet } from 'lucide-react';
import clsx from 'clsx';
import { formatAppDate } from '../../utils/dateFormat';
import type { Transaction, Order, Doctor, User } from '../../services/db';
import type { Adjustment } from '../../services/financeService';
import { getDoctorReceivableAmount, isDoctorStatementIncluded } from '../../constants/orderLifecycle';
import { hasCustomPermission, FIXED_SALARY_DESIGNER_PERMISSION } from '../../lib/userRoles';
import { calculatePayableAdjustmentTotals } from '../../utils/finance';
import {
    getDesignerStatementAmount,
    getSupplierStatementAmount,
} from '../../constants/orderStatementFinancials';

interface AccountInfoPanelProps {
    entityId: string;
    entityName: string;
    entityCode?: string;
    entityType: 'doctor' | 'supplier' | 'designer';
    transactions: Transaction[];
    orders: Order[]; // For doctors (revenue) and suppliers/designers (cost)
    adjustments?: Adjustment[];
    doctors?: Doctor[];
    designers?: User[];
    className?: string;
}

export function AccountInfoPanel({
    entityId,
    entityName,
    entityCode,
    entityType,
    transactions,
    orders,
    adjustments = [],
    doctors = [],
    designers = [],
    className,
}: AccountInfoPanelProps) {
    if (!entityId) {
        return (
            <div className={clsx("bg-white rounded-2xl border border-dashed border-[#dce1e6] flex flex-col items-center justify-center p-8 text-center h-full min-h-[280px]", className)}>
                <div className="bg-[#eef3f7] p-3.5 rounded-xl mb-3 border border-[#dce1e6]">
                    <Wallet className="w-7 h-7 text-[#2a70ab]" />
                </div>
                <h3 className="text-[#1f2e3c] font-bold text-sm mb-1">تفاصيل الحساب</h3>
                <p className="text-xs text-[#42565a] max-w-[220px]">
                    اختر {entityType === 'doctor' ? 'طبيباً' : entityType === 'supplier' ? 'مورداً' : 'مصمماً'} لعرض الرصيد الحالي وآخر الحركات
                </p>
            </div>
        );
    }

    // Calculate Metrics
    let totalWork = 0;
    let totalPaid = 0;
    let balance = 0;
    const currencyLabel = 'ج.م';

    const entityIds = entityType === 'doctor'
        ? [entityId, ...doctors.filter(d => d.parentId === entityId).map(d => d.id)]
        : [entityId];
    const entityIdSet = new Set(entityIds);

    // Filter Transactions for this entity
    const entityTransactions = transactions.filter(
        (t) => (t.entityType === entityType || !t.entityType) && !!t.entityId && entityIdSet.has(t.entityId)
    );

    // Filter Adjustments
    const entityAdjustments = adjustments.filter(
        (a) => a.entity_type === entityType && entityIdSet.has(a.entity_id)
    );

    const totalCharges = entityAdjustments.filter(a => a.type === 'charge').reduce((sum, a) => sum + a.amount, 0);
    const totalCredits = entityAdjustments.filter(a => a.type === 'credit').reduce((sum, a) => sum + a.amount, 0);
    const payableAdjustments = calculatePayableAdjustmentTotals(entityAdjustments);

    // Filter Orders/Work for this entity
    // Doctor: Orders where he is the doctor. Sum(totalPrice)
    // Supplier: Orders where he is the supplier. Sum(cost)
    // Designer: Orders where he is the designer. Sum(designPrice)

    if (entityType === 'doctor') {
        const entityOrders = orders.filter((o) => {
            if (!entityIdSet.has(o.doctorId)) return false;
            return isDoctorStatementIncluded(o);
        });
        totalWork = entityOrders.reduce((sum, o) => sum + getDoctorReceivableAmount(o), 0) + totalCharges;
        // Income from doctor
        totalPaid = entityTransactions
            .filter((t) => t.type === 'income')
            .reduce((sum, t) => sum + t.amount, 0) + totalCredits;
        // Balance = Work Done - Paid (Positive means he owes us)
        balance = totalWork - totalPaid;

    } else if (entityType === 'supplier') {
        const entityOrders = orders.filter((o) => o.supplierId === entityId);
        
        let calculatedWork = 0;
        entityOrders.forEach(o => {
            const designer = designers.find(d => d.id === o.designerId);
            const isSalaried = designer ? hasCustomPermission(designer, FIXED_SALARY_DESIGNER_PERMISSION) : false;
            const cost = getSupplierStatementAmount(o, isSalaried, false);
            if (cost !== null) calculatedWork += cost;
        });
        totalWork = calculatedWork + payableAdjustments.additionalWork;

        // Expenses to supplier
        totalPaid = entityTransactions
            .filter((t) => t.type === 'expense')
            .reduce((sum, t) => sum + t.amount, 0) + payableAdjustments.additionalPaid;
        // Balance = Work Done (Debt) - Paid (Negative means we overpaid, Positive means we owe)
        balance = totalWork - totalPaid;

    } else if (entityType === 'designer') {
        const entityOrders = orders.filter((o) => o.designerId === entityId);
        const designer = designers.find(d => d.id === entityId);
        const isSalaried = designer ? hasCustomPermission(designer, FIXED_SALARY_DESIGNER_PERMISSION) : false;
        
        let calculatedWork = 0;
        entityOrders.forEach(o => {
            if (isSalaried) return;
            const price = getDesignerStatementAmount(o, false);
            if (price !== null) calculatedWork += price;
        });
        totalWork = calculatedWork + payableAdjustments.additionalWork;

        // Expenses to designer
        totalPaid = entityTransactions
            .filter((t) => t.type === 'expense')
            .reduce((sum, t) => sum + t.amount, 0) + payableAdjustments.additionalPaid;
        balance = totalWork - totalPaid;
    }

    // Initial dummy or fetched history (using transactions mixed with orders would be complex, just showing transactions for now)
    const recentTransactions = [...entityTransactions]
        .sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime())
        .slice(0, 5);


    // Let's standardise: 
    // Doctor: Positive = He owes us. 
    // Supplier/Designer: Positive = We owe them.

    let balanceColor = 'text-gray-900';
    let balanceLabel = 'الرصيد الحالي';

    if (entityType === 'doctor') {
        if (balance > 0) {
            balanceColor = 'text-red-600'; // He owes us Money (Bad for him, Good for us? Usually Red in accounting means debt)
            // Actually for AR (Accounts Receivable), positive is an asset. But visually, 'Red' often implies 'Outstanding/Due'.
            balanceLabel = 'عليه (مدين)';
        } else if (balance < 0) {
            balanceColor = 'text-green-600'; // We owe him (Credit)
            balanceLabel = 'له (دائن)';
        } else {
            balanceLabel = 'خالص';
        }
    } else {
        // Supplier/Designer (Accounts Payable)
        if (balance > 0) {
            balanceColor = 'text-red-600'; // We owe them money (Liability)
            balanceLabel = 'له (دائن)';
        } else if (balance < 0) {
            balanceColor = 'text-green-600'; // We overpaid
            balanceLabel = 'عليه (مدين)';
        } else {
            balanceLabel = 'خالص';
        }
    }

    return (
        <div className={clsx("bg-white rounded-2xl border border-[#dce1e6] overflow-hidden flex flex-col h-full", className)}>
            {/* Header */}
            <div className="p-5 border-b border-[#dce1e6]">
                <div className="flex items-center justify-between gap-3 mb-4">
                    <div>
                        <span className="text-[11px] font-semibold text-[#42565a]">تفاصيل الحساب المختار</span>
                        <h3 className="font-bold text-base text-[#1f2e3c] mt-0.5">{entityName}</h3>
                    </div>
                    <div className="flex items-center gap-1.5">
                        {entityType === 'doctor' && entityCode && (
                            <span className="text-xs font-bold tabular-nums text-[#42565a] bg-[#eef3f7] px-2.5 py-1 rounded-full border border-[#dce1e6]">
                                {entityCode}
                            </span>
                        )}
                        <span className="text-xs font-semibold text-[#42565a] bg-[#eef3f7] px-2.5 py-1 rounded-full border border-[#dce1e6]">
                            {entityType === 'doctor' ? 'طبيب' : entityType === 'supplier' ? 'مورد' : 'مصمم'}
                        </span>
                    </div>
                </div>

                {/* Prominent Hero Balance */}
                <div className="rounded-xl border border-[#cddbe8] bg-gradient-to-br from-[#f5f9fc] to-[#eaf2f9] p-4 flex items-center justify-between gap-3">
                    <div>
                        <p className="text-xs text-[#42565a] font-semibold">الرصيد الحالي</p>
                        <div className="flex items-baseline gap-1.5 mt-1">
                            <span className={clsx("text-3xl font-extrabold tracking-tight tabular-nums", balanceColor)}>
                                {Math.abs(balance).toLocaleString()}
                            </span>
                            <span className="text-xs text-[#42565a] font-bold">{currencyLabel}</span>
                        </div>
                    </div>
                    <span className={clsx(
                        "px-3 py-1 rounded-full text-xs font-bold border",
                        balance === 0
                            ? "bg-emerald-50 text-emerald-700 border-emerald-200"
                            : entityType === 'doctor'
                                ? (balance > 0 ? "bg-[#f0f6fb] text-[#2a70ab] border-[#c9ddf0]" : "bg-emerald-50 text-emerald-700 border-emerald-200")
                                : (balance > 0 ? "bg-rose-50 text-rose-700 border-rose-200" : "bg-emerald-50 text-emerald-700 border-emerald-200")
                    )}>
                        {balanceLabel}
                    </span>
                </div>
            </div>

            {/* Quiet Secondary Stats */}
            <div className="grid grid-cols-2 divide-x divide-x-reverse divide-[#dce1e6] border-b border-[#dce1e6] bg-[#eef3f7]/35">
                <div className="p-3.5">
                    <p className="text-[11px] text-[#42565a] mb-0.5 flex items-center gap-1">
                        <ArrowUpRight size={13} className="text-[#2a70ab]" />
                        إجمالي الشغل
                    </p>
                    <p className="font-bold text-sm text-[#1f2e3c] tabular-nums">{totalWork.toLocaleString()} {currencyLabel}</p>
                </div>
                <div className="p-3.5">
                    <p className="text-[11px] text-[#42565a] mb-0.5 flex items-center gap-1">
                        <ArrowDownLeft size={13} className="text-emerald-600" />
                        إجمالي المسدد
                    </p>
                    <p className="font-bold text-sm text-[#1f2e3c] tabular-nums">{totalPaid.toLocaleString()} {currencyLabel}</p>
                </div>
            </div>

            {/* Recent Transactions */}
            <div className="p-4 flex-1 bg-white">
                <h4 className="text-xs font-bold text-[#42565a] mb-2.5 flex items-center gap-1.5">
                    <History size={14} className="text-[#42565a]" />
                    آخر المعاملات
                </h4>

                <div className="space-y-2">
                    {recentTransactions.length > 0 ? (
                        recentTransactions.map((tx) => (
                            <div key={tx.id} className="flex items-center justify-between text-xs p-2 hover:bg-[#eef3f7]/60 rounded-lg transition-colors">
                                <div className="flex flex-col min-w-0">
                                    <span className="font-semibold text-[#1f2e3c] truncate">{tx.description}</span>
                                    <span className="text-[11px] text-[#42565a] tabular-nums" dir="ltr">{formatAppDate(tx.date)}</span>
                                </div>
                                <span className={clsx("font-bold tabular-nums shrink-0 ms-2", tx.type === 'income' ? "text-emerald-700" : "text-rose-700")}>
                                    {tx.type === 'income' ? '+' : '-'}{tx.amount.toLocaleString()}
                                </span>
                            </div>
                        ))
                    ) : (
                        <div className="text-center py-6 text-[#42565a] text-xs">
                            لا توجد معاملات سابقة
                        </div>
                    )}
                </div>
            </div>
        </div>
    );
}

/* aria-label placeholder */
