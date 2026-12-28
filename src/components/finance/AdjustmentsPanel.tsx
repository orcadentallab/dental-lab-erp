/* eslint-disable @typescript-eslint/consistent-type-assertions */
import { useState, useEffect, useMemo } from 'react';
import DateField from '../../components/ui/DateField';
import { financeService, type Adjustment } from '../../services/financeService';
import { db, type Doctor, type Supplier, type User, type Order, type Transaction } from '../../services/db';
import { useAuth } from '../../context/AuthContext';
import { useToast } from '../../context/ToastContext';
import { Calculator, ArrowRightLeft, Save, Search, Pencil, Trash2, X, Plus } from 'lucide-react';
import clsx from 'clsx';
import { isDesignerUser } from '../../lib/userRoles';
import { EntitySearchSelect, type EntitySearchItem } from './EntitySearchSelect';
import { formatAppDate } from '../../utils/dateFormat';
import { AccountInfoPanel } from './AccountInfoPanel';
import { DateFilter, filterEntries, type FilterType } from './FinanceFilters';

interface AdjustmentsPanelProps {
    orders?: Order[];
    transactions?: Transaction[];
    onChanged?: () => void;
}

export default function AdjustmentsPanel({
    orders: propOrders,
    transactions: propTransactions,
    onChanged,
}: AdjustmentsPanelProps = {}) {
    const { user } = useAuth();
    const { success: toastSuccess, error: toastError } = useToast();
    const isAllowed = ['admin', 'accountant'].includes(user?.role || '');

    const [adjustments, setAdjustments] = useState<Adjustment[]>([]);
    const [doctors, setDoctors] = useState<Doctor[]>([]);
    const [suppliers, setSuppliers] = useState<Supplier[]>([]);
    const [designers, setDesigners] = useState<User[]>([]);
    const [localOrders, setLocalOrders] = useState<Order[]>([]);
    const [localTransactions, setLocalTransactions] = useState<Transaction[]>([]);
    const [searchQuery, setSearchQuery] = useState('');
    const [dateFilter, setDateFilter] = useState<FilterType>('month');
    const [formOpen, setFormOpen] = useState(true);
    const [pendingDeleteId, setPendingDeleteId] = useState<string | null>(null);

    const [editingId, setEditingId] = useState<string | null>(null);
    const [newAdj, setNewAdj] = useState({
        entityType: 'doctor' as 'doctor' | 'supplier' | 'designer',
        entityId: '',
        amount: '',
        type: 'charge' as 'charge' | 'credit',
        date: new Date().toISOString().split('T')[0],
        reason: '',
    });

    const orders = propOrders ?? localOrders;
    const transactions = propTransactions ?? localTransactions;

    async function loadData() {
        try {
            const [adjs, docs, sups, usrs] = await Promise.all([
                financeService.getAdjustments(),
                db.getDoctors(),
                db.getSuppliers(),
                db.getUsers(),
            ]);
            setAdjustments(adjs);
            setDoctors(docs);
            setSuppliers(sups);
            setDesigners((usrs || []).filter(isDesignerUser));
            if (!propOrders) {
                db.getAllOrdersUnpaginated().then(setLocalOrders).catch(console.error);
            }
            if (!propTransactions) {
                db.getTransactions().then(setLocalTransactions).catch(console.error);
            }
        } catch (e) {
            console.error(e);
        }
    }

    useEffect(() => {
        if (isAllowed) {
            Promise.resolve().then(() => {
                loadData().catch(console.error);
            });
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [isAllowed]);

    useEffect(() => {
        if (!pendingDeleteId) return;
        const onKeyDown = (e: KeyboardEvent) => {
            if (e.key === 'Escape') setPendingDeleteId(null);
        };
        window.addEventListener('keydown', onKeyDown);
        return () => window.removeEventListener('keydown', onKeyDown);
    }, [pendingDeleteId]);

    const entityItems: EntitySearchItem[] = useMemo(() => {
        if (newAdj.entityType === 'doctor') {
            return doctors
                .filter(d => !d.mergedInto)
                .map(d => ({ id: d.id, name: d.name, code: d.doctorCode }));
        }
        if (newAdj.entityType === 'supplier') {
            return suppliers.map(s => ({ id: s.id, name: s.name }));
        }
        return designers.map(d => ({ id: d.id, name: d.name }));
    }, [newAdj.entityType, doctors, suppliers, designers]);

    const getEntityName = (type: string, id: string) => {
        if (type === 'doctor') return doctors.find(d => d.id === id)?.name || 'طبيب غير معروف';
        if (type === 'supplier') return suppliers.find(s => s.id === id)?.name || 'مورد غير معروف';
        if (type === 'designer') return designers.find(d => d.id === id)?.name || 'مصمم غير معروف';
        return 'غير معروف';
    };

    const getEntityCode = (type: string, id: string) => {
        if (type === 'doctor') return doctors.find(d => d.id === id)?.doctorCode || '';
        return '';
    };

    const filteredAdjustments = useMemo(() => {
        const dated = filterEntries(adjustments, dateFilter);
        if (!searchQuery.trim()) return dated;
        const q = searchQuery.trim().toLowerCase();
        return dated.filter(adj => {
            const name = getEntityName(adj.entity_type, adj.entity_id).toLowerCase();
            const code = getEntityCode(adj.entity_type, adj.entity_id).toLowerCase();
            const reason = (adj.reason || '').toLowerCase();
            return name.includes(q) || code.includes(q) || reason.includes(q);
        });
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [adjustments, dateFilter, searchQuery, doctors, suppliers, designers]);

    if (!isAllowed) {
        return <div className="p-8 text-center text-rose-700 font-semibold">غير مصرح لك بدخول هذه الصفحة</div>;
    }

    async function handleAdd(e: React.FormEvent) {
        e.preventDefault();
        if (!newAdj.entityId) {
            toastError('يرجى اختيار الطبيب أو المورد أو المصمم');
            return;
        }
        try {
            if (editingId) {
                await financeService.updateAdjustment(editingId, {
                    entity_type: newAdj.entityType,
                    entity_id: newAdj.entityId,
                    amount: parseFloat(newAdj.amount),
                    type: newAdj.type,
                    date: newAdj.date,
                    reason: newAdj.reason,
                });
                setEditingId(null);
                toastSuccess('تم تعديل القيد بنجاح');
            } else {
                await financeService.addAdjustment({
                    entity_type: newAdj.entityType,
                    entity_id: newAdj.entityId,
                    amount: parseFloat(newAdj.amount),
                    type: newAdj.type,
                    date: newAdj.date,
                    reason: newAdj.reason,
                });
                toastSuccess('تم إضافة القيد بنجاح');
            }
            setNewAdj(prev => ({ ...prev, amount: '', reason: '', entityId: '' }));
            await loadData();
            onChanged?.();
        } catch (error) {
            console.error(error);
            const msg = (error as { message?: string })?.message;
            toastError(msg || 'حدث خطأ أثناء الحفظ');
        }
    }

    function handleEdit(adj: Adjustment) {
        setEditingId(adj.id);
        setFormOpen(true);
        setNewAdj({
            entityType: adj.entity_type as 'doctor' | 'supplier' | 'designer',
            entityId: adj.entity_id,
            amount: adj.amount.toString(),
            type: adj.type as 'charge' | 'credit',
            date: adj.date,
            reason: adj.reason || '',
        });
        window.scrollTo({ top: 0, behavior: 'smooth' });
    }

    function handleCancelEdit() {
        setEditingId(null);
        setNewAdj({
            entityType: 'doctor',
            entityId: '',
            amount: '',
            type: 'charge',
            date: new Date().toISOString().split('T')[0],
            reason: '',
        });
    }

    async function confirmDelete() {
        if (!pendingDeleteId) return;
        if (user?.role !== 'admin') {
            toastError('عفواً، صلاحية حذف القيود والتسويات المالية مقتصرة على المسؤول (Admin) فقط.');
            setPendingDeleteId(null);
            return;
        }
        try {
            await financeService.deleteAdjustment(pendingDeleteId);
            setPendingDeleteId(null);
            await loadData();
            onChanged?.();
            toastSuccess('تم حذف القيد بنجاح');
        } catch (error) {
            console.error(error);
            const msg = (error as { message?: string })?.message;
            toastError(msg || 'حدث خطأ أثناء الحذف');
        }
    }

    const selectedEntityName = newAdj.entityId ? getEntityName(newAdj.entityType, newAdj.entityId) : '';
    const selectedEntityCode = newAdj.entityId ? getEntityCode(newAdj.entityType, newAdj.entityId) : '';

    return (
        <div className="space-y-5">
            {/* Collapsible Toolbar */}
            <div className="flex items-center justify-between">
                <button
                    type="button"
                    onClick={() => setFormOpen(prev => !prev)}
                    className="inline-flex items-center gap-2 rounded-xl border border-[#dce1e6] bg-white px-3.5 py-2 text-xs font-bold text-[#1f2e3c] hover:border-[#2a70ab] hover:text-[#2a70ab] transition-colors"
                >
                    {formOpen ? <X size={15} /> : <Plus size={15} />}
                    <span>{formOpen ? 'إخفاء نموذج التسجيل' : 'إضافة قيد جديد'}</span>
                </button>
            </div>

            {formOpen && (
                <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-stretch">
                    {/* Form */}
                    <section className="lg:col-span-6 bg-white rounded-2xl border border-[#dce1e6] overflow-hidden">
                        <header className="px-5 py-4 border-b border-[#dce1e6] flex items-center justify-between gap-3">
                            <div className="flex items-center gap-3">
                                <span className="grid h-9 w-9 place-items-center rounded-xl bg-[#eef3f7] text-[#2a70ab] border border-[#dce1e6]">
                                    <Calculator size={18} aria-hidden="true" />
                                </span>
                                <div>
                                    <h2 className="text-sm font-bold text-[#1f2e3c]">
                                        {editingId ? 'تعديل القيد' : 'إضافة قيد / تسوية'}
                                    </h2>
                                    <p className="text-xs text-[#42565a]">قيد دفتري على الحساب فقط — لا يؤثر على رصيد الخزينة</p>
                                </div>
                            </div>
                            {editingId && (
                                <button
                                    type="button"
                                    onClick={handleCancelEdit}
                                    className="inline-flex items-center gap-1 rounded-lg border border-[#dce1e6] bg-[#eef3f7] px-2.5 py-1 text-xs font-bold text-[#42565a] hover:text-[#1f2e3c]"
                                >
                                    <X size={14} />
                                    إلغاء التعديل
                                </button>
                            )}
                        </header>

                        {editingId && (
                            <div className="px-5 py-2.5 bg-[#f0f6fb] border-b border-[#c9ddf0] text-xs font-bold text-[#2a70ab] flex items-center gap-2">
                                <Pencil size={14} aria-hidden="true" />
                                <span>أنت الآن في وضع تعديل قيد مسجل</span>
                            </div>
                        )}

                        <form onSubmit={handleAdd} className="p-5 space-y-4">
                            <div>
                                <label className="block text-xs font-semibold text-[#42565a] mb-1.5">نوع الحساب</label>
                                <div className="inline-flex p-1 rounded-xl bg-[#eef3f7] border border-[#dce1e6] gap-1">
                                    {([
                                        { id: 'doctor', label: 'طبيب' },
                                        { id: 'supplier', label: 'مورد' },
                                        { id: 'designer', label: 'مصمم' },
                                    ] as const).map(opt => (
                                        <button
                                            key={opt.id}
                                            type="button"
                                            onClick={() => setNewAdj(prev => ({ ...prev, entityType: opt.id, entityId: '' }))}
                                            className={clsx(
                                                'px-3.5 py-1.5 rounded-lg text-xs transition-colors',
                                                newAdj.entityType === opt.id
                                                    ? 'bg-[#1f2e3c] text-white font-bold'
                                                    : 'text-[#42565a] font-semibold hover:text-[#1f2e3c]'
                                            )}
                                        >
                                            {opt.label}
                                        </button>
                                    ))}
                                </div>
                            </div>

                            <div>
                                <label className="block text-xs font-semibold text-[#42565a] mb-1.5">
                                    {newAdj.entityType === 'doctor' ? 'الطبيب (بحث بالاسم أو الكود)' : newAdj.entityType === 'supplier' ? 'المورد' : 'المصمم'}
                                </label>
                                <EntitySearchSelect
                                    items={entityItems}
                                    value={newAdj.entityId}
                                    onChange={id => setNewAdj(prev => ({ ...prev, entityId: id }))}
                                    placeholder="اختر الحساب..."
                                    ariaLabel="اختر الحساب"
                                    required
                                />
                            </div>

                            <div className="space-y-2">
                                <label className="block text-xs font-semibold text-[#42565a]">نوع الحركة وتأثيرها على الحساب</label>
                                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                                    <button
                                        type="button"
                                        onClick={() => setNewAdj(prev => ({ ...prev, type: 'charge' }))}
                                        className={clsx(
                                            'text-right p-3 rounded-xl border transition-colors',
                                            newAdj.type === 'charge'
                                                ? 'border-[#2a70ab] bg-[#f0f6fb]'
                                                : 'border-[#dce1e6] bg-white hover:bg-[#eef3f7]/50'
                                        )}
                                    >
                                        <div className="text-xs font-bold text-rose-700">
                                            {newAdj.entityType === 'doctor'
                                                ? 'إضافة مديونية على الطبيب (مدين +)'
                                                : newAdj.entityType === 'supplier'
                                                    ? 'خصم من مستحقات المورد (مدين -)'
                                                    : 'خصم من مستحقات المصمم (مدين -)'}
                                        </div>
                                        <div className="text-[11px] text-[#42565a] mt-1 leading-relaxed">
                                            {newAdj.entityType === 'doctor'
                                                ? 'تزيد المبلغ المستحق عليه للمعمل'
                                                : 'تقلل المستحقات المطلوب دفعها له'}
                                        </div>
                                    </button>

                                    <button
                                        type="button"
                                        onClick={() => setNewAdj(prev => ({ ...prev, type: 'credit' }))}
                                        className={clsx(
                                            'text-right p-3 rounded-xl border transition-colors',
                                            newAdj.type === 'credit'
                                                ? 'border-[#2a70ab] bg-[#f0f6fb]'
                                                : 'border-[#dce1e6] bg-white hover:bg-[#eef3f7]/50'
                                        )}
                                    >
                                        <div className="text-xs font-bold text-emerald-700">
                                            {newAdj.entityType === 'doctor'
                                                ? 'خصم من حساب الطبيب (دائن -)'
                                                : newAdj.entityType === 'supplier'
                                                    ? 'إضافة لمستحقات المورد (دائن +)'
                                                    : 'إضافة لمستحقات المصمم (دائن +)'}
                                        </div>
                                        <div className="text-[11px] text-[#42565a] mt-1 leading-relaxed">
                                            {newAdj.entityType === 'doctor'
                                                ? 'تقلل المبلغ المستحق عليه للمعمل'
                                                : 'تزيد المستحقات المطلوب دفعها له'}
                                        </div>
                                    </button>
                                </div>
                            </div>

                            <div className="rounded-xl border border-[#dce1e6] bg-[#f6f9fc] px-4 py-3 focus-within:border-[#2a70ab] focus-within:bg-white focus-within:ring-2 focus-within:ring-[#2a70ab]/15 transition-colors">
                                <label htmlFor="adj-amount" className="block text-xs font-semibold text-[#42565a]">المبلغ</label>
                                <div className="mt-1 flex items-center gap-2">
                                    <input
                                        id="adj-amount"
                                        type="number"
                                        value={newAdj.amount}
                                        onChange={e => setNewAdj(prev => ({ ...prev, amount: e.target.value }))}
                                        required
                                        min="0"
                                        step="0.01"
                                        inputMode="decimal"
                                        placeholder="0.00"
                                        className="w-full bg-transparent py-0.5 text-2xl font-extrabold tabular-nums text-[#1f2e3c] placeholder:text-[#42565a]/40 focus:outline-none"
                                    />
                                    <span className="shrink-0 rounded-lg border border-[#dce1e6] bg-white px-2.5 py-1 text-xs font-bold text-[#42565a]">ج.م</span>
                                </div>
                            </div>

                            <div>
                                <label className="block text-xs font-semibold text-[#42565a] mb-1.5">التاريخ</label>
                                <DateField
                                    value={newAdj.date}
                                    onChange={date => setNewAdj(prev => ({ ...prev, date }))}
                                    ariaLabel="التاريخ"
                                    required
                                />
                            </div>

                            <div>
                                <label className="block text-xs font-semibold text-[#42565a] mb-1.5">السبب / البيان</label>
                                <input
                                    type="text"
                                    value={newAdj.reason}
                                    onChange={e => setNewAdj(prev => ({ ...prev, reason: e.target.value }))}
                                    required
                                    placeholder="سبب القيد..."
                                    className="h-10 w-full rounded-xl border border-[#dce1e6] bg-white px-3 text-sm text-[#1f2e3c] focus:border-[#2a70ab] focus:outline-none"
                                />
                            </div>

                            <button
                                type="submit"
                                className="w-full h-11 rounded-xl bg-[#2a70ab] hover:bg-[#255989] text-white text-sm font-bold flex items-center justify-center gap-2 transition-colors"
                            >
                                <Save size={16} aria-hidden="true" />
                                <span>{editingId ? 'حفظ التعديل' : 'حفظ القيد'}</span>
                            </button>
                        </form>
                    </section>

                    {/* Live Account Summary */}
                    <div className="lg:col-span-6">
                        <AccountInfoPanel
                            entityId={newAdj.entityId}
                            entityName={selectedEntityName}
                            entityCode={selectedEntityCode}
                            entityType={newAdj.entityType}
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
            <section className="bg-white rounded-2xl border border-[#dce1e6] overflow-hidden">
                <div className="p-4 border-b border-[#dce1e6] flex flex-col md:flex-row md:items-center justify-between gap-3">
                    <div className="flex items-center gap-2">
                        <ArrowRightLeft size={17} className="text-[#42565a]" aria-hidden="true" />
                        <h3 className="text-sm font-bold text-[#1f2e3c]">سجل القيود والتسويات</h3>
                        <span className="text-xs font-semibold tabular-nums text-[#42565a] bg-[#eef3f7] px-2 py-0.5 rounded-full border border-[#dce1e6]">
                            {filteredAdjustments.length} قيد
                        </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-2.5">
                        <div className="relative">
                            <Search className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-[#42565a]" size={14} aria-hidden="true" />
                            <input
                                type="search"
                                placeholder="بحث بالاسم أو الكود أو البيان..."
                                value={searchQuery}
                                onChange={e => setSearchQuery(e.target.value)}
                                className="h-9 w-52 sm:w-60 rounded-lg border border-[#dce1e6] bg-[#eef3f7]/55 pr-8 pl-2.5 text-xs text-[#1f2e3c] placeholder:text-[#42565a]/60 focus:bg-white focus:border-[#2a70ab] focus:outline-none"
                            />
                        </div>
                        <DateFilter activeFilter={dateFilter} onFilterChange={setDateFilter} rollingPeriods />
                    </div>
                </div>

                <div className="overflow-x-auto">
                    <table className="w-full text-right text-sm">
                        <thead className="bg-[#f6f9fc] text-xs text-[#42565a] font-bold border-b border-[#dce1e6]">
                            <tr>
                                <th className="p-3.5">التاريخ</th>
                                <th className="p-3.5">الجهة</th>
                                <th className="p-3.5">النوع</th>
                                <th className="p-3.5">البيان</th>
                                <th className="p-3.5">المبلغ</th>
                                <th className="p-3.5 w-24 text-center">إجراءات</th>
                            </tr>
                        </thead>
                        <tbody className="divide-y divide-[#eef3f7]">
                            {filteredAdjustments.map(adj => (
                                <tr key={adj.id} className="hover:bg-[#eef3f7]/55 transition-colors">
                                    <td className="p-3.5 text-xs text-[#42565a] tabular-nums whitespace-nowrap" dir="ltr">{formatAppDate(adj.date)}</td>
                                    <td className="p-3.5 font-bold text-[#1f2e3c]">
                                        {getEntityName(adj.entity_type, adj.entity_id)}
                                        <span className="block text-[11px] text-[#42565a] font-normal">
                                            {adj.entity_type === 'doctor' ? 'طبيب' : adj.entity_type === 'supplier' ? 'مورد' : 'مصمم'}
                                            {getEntityCode(adj.entity_type, adj.entity_id) && (
                                                <span className="ms-1 tabular-nums">({getEntityCode(adj.entity_type, adj.entity_id)})</span>
                                            )}
                                        </span>
                                    </td>
                                    <td className="p-3.5 whitespace-nowrap">
                                        {adj.type === 'charge' ? (
                                            <span className="bg-rose-50 text-rose-700 border border-rose-200 px-2 py-0.5 rounded-md text-xs font-bold">
                                                {adj.entity_type === 'doctor' ? 'مدين (+)' : 'مدين (-)'}
                                            </span>
                                        ) : (
                                            <span className="bg-emerald-50 text-emerald-700 border border-emerald-200 px-2 py-0.5 rounded-md text-xs font-bold">
                                                {adj.entity_type === 'doctor' ? 'دائن (-)' : 'دائن (+)'}
                                            </span>
                                        )}
                                    </td>
                                    <td className="p-3.5 text-sm text-[#42565a]">
                                        {adj.reason}
                                        {adj.lab_month_event_id && (
                                            <span className="ms-1.5 inline-block rounded bg-[#f0f6fb] px-2 py-0.5 text-[11px] font-semibold text-[#2a70ab] border border-[#c9ddf0]">
                                                تسوية مطالبة معمل
                                            </span>
                                        )}
                                    </td>
                                    <td className={clsx('p-3.5 font-bold tabular-nums whitespace-nowrap', adj.type === 'charge' ? 'text-rose-700' : 'text-emerald-700')}>
                                        {adj.amount.toLocaleString()}
                                    </td>
                                    <td className="p-3.5 text-center whitespace-nowrap">
                                        {adj.lab_month_event_id ? (
                                            <span className="text-xs text-[#42565a]" title="يتم الإلغاء من شاشة مطالبات المعامل">
                                                من مطالبات المعامل
                                            </span>
                                        ) : (
                                            <div className="inline-flex items-center gap-1">
                                                <button
                                                    type="button"
                                                    onClick={() => handleEdit(adj)}
                                                    className="p-1.5 rounded-lg text-[#2a70ab] hover:bg-[#f0f6fb] transition-colors"
                                                    title="تعديل"
                                                    aria-label="تعديل"
                                                >
                                                    <Pencil size={15} />
                                                </button>
                                                {user?.role === 'admin' && (
                                                    <button
                                                        type="button"
                                                        onClick={() => setPendingDeleteId(adj.id)}
                                                        className="p-1.5 rounded-lg text-[#42565a] hover:text-rose-700 hover:bg-rose-50 transition-colors"
                                                        title="حذف"
                                                        aria-label="حذف"
                                                    >
                                                        <Trash2 size={15} />
                                                    </button>
                                                )}
                                            </div>
                                        )}
                                    </td>
                                </tr>
                            ))}
                            {filteredAdjustments.length === 0 && (
                                <tr>
                                    <td colSpan={6} className="p-8 text-center text-xs text-[#42565a]">
                                        {searchQuery ? 'لا توجد نتائج مطابقة للبحث' : 'لا توجد قيود مسجلة'}
                                    </td>
                                </tr>
                            )}
                        </tbody>
                    </table>
                </div>
            </section>

            {/* ORCA Delete Confirmation Modal */}
            {pendingDeleteId && (
                <div
                    className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#1f2e3c]/40"
                    role="dialog"
                    aria-modal="true"
                    onClick={e => { if (e.target === e.currentTarget) setPendingDeleteId(null); }}
                >
                    <div className="bg-white border border-[#dce1e6] rounded-2xl w-full max-w-md overflow-hidden shadow-xl">
                        <div className="px-5 py-4 border-b border-[#dce1e6] flex items-center gap-3">
                            <span className="grid h-9 w-9 place-items-center rounded-xl bg-rose-50 text-rose-700 border border-rose-200">
                                <Trash2 size={16} aria-hidden="true" />
                            </span>
                            <div>
                                <h3 className="text-sm font-bold text-[#1f2e3c]">تأكيد حذف القيد</h3>
                                <p className="text-xs text-[#42565a]">سيتم تحديث رصيد الحساب تلقائياً</p>
                            </div>
                        </div>
                        <div className="p-5 text-sm text-[#1f2e3c]">
                            هل تريد حذف هذا القيد نهائياً؟ لا يمكن التراجع عن هذا الإجراء.
                        </div>
                        <div className="px-5 py-3 bg-[#eef3f7]/65 border-t border-[#dce1e6] flex justify-end gap-2">
                            <button
                                type="button"
                                onClick={() => setPendingDeleteId(null)}
                                className="px-4 py-2 rounded-xl border border-[#dce1e6] bg-white hover:bg-[#eef3f7] text-xs font-bold text-[#1f2e3c]"
                            >
                                إلغاء
                            </button>
                            <button
                                type="button"
                                onClick={() => void confirmDelete()}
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
