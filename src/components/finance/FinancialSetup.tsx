import { useState, useEffect, useMemo } from 'react';
import DateField from '../../components/ui/DateField';
import { Trash2, Save, Coins, Building2, Wallet, Search, PlusCircle } from 'lucide-react';
import clsx from 'clsx';
import { financeService, type CapitalEntry, type FixedAsset } from '../../services/financeService';
import { useAuth } from '../../context/AuthContext';
import { useToast } from '../../context/ToastContext';
import { formatAppDate } from '../../utils/dateFormat';

export default function FinancialSetup() {
    const { user } = useAuth();
    const { success: toastSuccess, error: toastError } = useToast();
    const isAdmin = user?.role === 'admin';
    const today = new Date().toISOString().split('T')[0];

    const [activeTab, setActiveTab] = useState<'capital' | 'assets'>('capital');
    const [searchQuery, setSearchQuery] = useState('');
    const [capitalEntries, setCapitalEntries] = useState<CapitalEntry[]>([]);
    const [fixedAssets, setFixedAssets] = useState<FixedAsset[]>([]);
    const [pendingDelete, setPendingDelete] = useState<{ kind: 'capital' | 'asset'; id: string; label: string; amount: number } | null>(null);

    const [newCapital, setNewCapital] = useState({ source: '', amount: '', date: today, notes: '' });
    const [newAsset, setNewAsset] = useState({ name: '', value: '', purchase_date: today, notes: '' });

    async function loadData() {
        try {
            const [params, assets] = await Promise.all([
                financeService.getCapitalEntries(),
                financeService.getFixedAssets()
            ]);
            setCapitalEntries(params);
            setFixedAssets(assets);
        } catch (e) {
            console.error(e);
            toastError('حدث خطأ أثناء تحميل بيانات رأس المال والأصول');
        }
    }

    useEffect(() => {
        if (isAdmin) {
            void loadData();
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [isAdmin]);

    useEffect(() => {
        if (!pendingDelete) return;
        const onKeyDown = (e: KeyboardEvent) => {
            if (e.key === 'Escape') setPendingDelete(null);
        };
        window.addEventListener('keydown', onKeyDown);
        return () => window.removeEventListener('keydown', onKeyDown);
    }, [pendingDelete]);

    const visibleCapital = useMemo(() => {
        const q = searchQuery.trim().toLowerCase();
        if (!q) return capitalEntries;
        return capitalEntries.filter(e =>
            e.source.toLowerCase().includes(q) || (e.notes || '').toLowerCase().includes(q)
        );
    }, [capitalEntries, searchQuery]);

    const visibleAssets = useMemo(() => {
        const q = searchQuery.trim().toLowerCase();
        if (!q) return fixedAssets;
        return fixedAssets.filter(a =>
            a.name.toLowerCase().includes(q) || (a.notes || '').toLowerCase().includes(q)
        );
    }, [fixedAssets, searchQuery]);

    if (!isAdmin) {
        return <div className="p-8 text-center text-rose-700 font-semibold">غير مصرح لك بدخول هذه الصفحة</div>;
    }

    async function handleAddCapital(e: React.FormEvent) {
        e.preventDefault();
        const amount = parseFloat(newCapital.amount);
        if (!Number.isFinite(amount) || amount <= 0) {
            toastError('يرجى إدخال مبلغ صحيح أكبر من صفر');
            return;
        }
        try {
            await financeService.addCapitalEntry({
                source: newCapital.source.trim(),
                amount,
                date: newCapital.date,
                notes: newCapital.notes.trim()
            });
            setNewCapital({ source: '', amount: '', date: today, notes: '' });
            toastSuccess('تم تسجيل حركة رأس المال بنجاح');
            await loadData();
        } catch (error) {
            console.error(error);
            toastError('حدث خطأ أثناء حفظ حركة رأس المال');
        }
    }

    async function handleAddAsset(e: React.FormEvent) {
        e.preventDefault();
        const value = parseFloat(newAsset.value);
        if (!Number.isFinite(value) || value <= 0) {
            toastError('يرجى إدخال قيمة صحيحة أكبر من صفر');
            return;
        }
        try {
            await financeService.addFixedAsset({
                name: newAsset.name.trim(),
                value,
                purchase_date: newAsset.purchase_date,
                notes: newAsset.notes.trim()
            });
            setNewAsset({ name: '', value: '', purchase_date: today, notes: '' });
            toastSuccess('تم إضافة الأصل الثابت بنجاح');
            await loadData();
        } catch (error) {
            console.error(error);
            toastError('حدث خطأ أثناء حفظ الأصل الثابت');
        }
    }

    async function confirmDelete() {
        if (!pendingDelete) return;
        try {
            if (pendingDelete.kind === 'capital') {
                await financeService.deleteCapitalEntry(pendingDelete.id);
                toastSuccess('تم حذف حركة رأس المال');
            } else {
                await financeService.deleteFixedAsset(pendingDelete.id);
                toastSuccess('تم حذف الأصل الثابت');
            }
            setPendingDelete(null);
            await loadData();
        } catch (error) {
            console.error(error);
            toastError('حدث خطأ أثناء الحذف');
        }
    }

    const totalCapital = capitalEntries.reduce((sum, item) => sum + item.amount, 0);
    const totalAssets = fixedAssets.reduce((sum, item) => sum + item.value, 0);
    const startCash = totalCapital - totalAssets;

    const visibleCapitalTotal = visibleCapital.reduce((sum, item) => sum + item.amount, 0);
    const visibleAssetsTotal = visibleAssets.reduce((sum, item) => sum + item.value, 0);

    return (
        <div className="space-y-5">
            {/* 3 ORCA KPI Cards */}
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3.5">
                <div className="rounded-2xl border border-[#16222d] bg-[#1f2e3c] p-5 text-white">
                    <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-white/75">إجمالي رأس المال</span>
                        <span className="grid h-8 w-8 place-items-center rounded-lg bg-white/10 text-white">
                            <Coins size={16} />
                        </span>
                    </div>
                    <p className="mt-2.5 text-2xl font-extrabold tabular-nums">
                        {totalCapital.toLocaleString()} <span className="text-xs font-semibold text-white/65">ج.م</span>
                    </p>
                    <p className="text-[11px] text-white/60 mt-1 tabular-nums">{capitalEntries.length} حركات مسجلة</p>
                </div>

                <div className="rounded-2xl border border-[#dce1e6] bg-white p-5">
                    <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-[#42565a]">إجمالي الأصول الثابتة</span>
                        <span className="grid h-8 w-8 place-items-center rounded-lg bg-amber-50 text-amber-700">
                            <Building2 size={16} />
                        </span>
                    </div>
                    <p className="mt-2.5 text-2xl font-extrabold tabular-nums text-[#1f2e3c]">
                        {totalAssets.toLocaleString()} <span className="text-xs font-semibold text-[#42565a]">ج.م</span>
                    </p>
                    <p className="text-[11px] text-[#42565a] mt-1 tabular-nums">{fixedAssets.length} أصول مسجلة</p>
                </div>

                <div className="rounded-2xl border border-[#dce1e6] bg-white p-5">
                    <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-[#42565a]">رصيد البداية (الكاش المتبقي)</span>
                        <span className="grid h-8 w-8 place-items-center rounded-lg bg-emerald-50 text-emerald-700">
                            <Wallet size={16} />
                        </span>
                    </div>
                    <p className={clsx(
                        'mt-2.5 text-2xl font-extrabold tabular-nums',
                        startCash >= 0 ? 'text-emerald-700' : 'text-rose-700'
                    )}>
                        {startCash.toLocaleString()} <span className="text-xs font-semibold text-[#42565a]">ج.م</span>
                    </p>
                    <p className="text-[11px] text-[#42565a] mt-1">المتبقي من رأس المال بعد شراء الأصول</p>
                </div>
            </div>

            {/* Segmented Tab Switcher */}
            <div className="inline-flex rounded-xl border border-[#dce1e6] bg-white p-1 gap-1">
                <button
                    type="button"
                    onClick={() => { setActiveTab('capital'); setSearchQuery(''); }}
                    className={clsx(
                        'rounded-lg px-4 py-1.5 text-xs transition-colors',
                        activeTab === 'capital'
                            ? 'bg-[#1f2e3c] text-white font-bold'
                            : 'text-[#42565a] font-semibold hover:text-[#1f2e3c]'
                    )}
                >
                    مصادر رأس المال
                </button>
                <button
                    type="button"
                    onClick={() => { setActiveTab('assets'); setSearchQuery(''); }}
                    className={clsx(
                        'rounded-lg px-4 py-1.5 text-xs transition-colors',
                        activeTab === 'assets'
                            ? 'bg-[#1f2e3c] text-white font-bold'
                            : 'text-[#42565a] font-semibold hover:text-[#1f2e3c]'
                    )}
                >
                    الأصول الثابتة
                </button>
            </div>

            {/* 2-Column Form + Table */}
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
                {/* Form Card */}
                <section className="lg:col-span-4 rounded-2xl border border-[#dce1e6] bg-white overflow-hidden">
                    <header className="px-5 py-4 border-b border-[#dce1e6] flex items-center gap-3">
                        <span className="grid h-9 w-9 place-items-center rounded-xl bg-[#eef3f7] text-[#2a70ab] border border-[#dce1e6]">
                            <PlusCircle size={18} />
                        </span>
                        <div>
                            <h2 className="text-sm font-bold text-[#1f2e3c]">
                                {activeTab === 'capital' ? 'إضافة حركة رأس مال' : 'إضافة أصل ثابت'}
                            </h2>
                            <p className="text-xs text-[#42565a]">
                                {activeTab === 'capital' ? 'تسجيل إيداع أو زيادة في رأس المال' : 'تسجيل جهاز أو تجهيز ضمن أصول المعمل'}
                            </p>
                        </div>
                    </header>

                    {activeTab === 'capital' ? (
                        <form onSubmit={handleAddCapital} className="p-5 space-y-4">
                            <div className="rounded-xl border border-[#dce1e6] bg-[#f6f9fc] px-4 py-3 focus-within:border-[#2a70ab] focus-within:bg-white focus-within:ring-2 focus-within:ring-[#2a70ab]/15 transition-colors">
                                <label htmlFor="cap-amount" className="block text-xs font-semibold text-[#42565a]">المبلغ</label>
                                <div className="mt-1 flex items-center gap-2">
                                    <input
                                        id="cap-amount"
                                        type="number"
                                        step="0.01"
                                        min="0.01"
                                        inputMode="decimal"
                                        required
                                        value={newCapital.amount}
                                        onChange={e => setNewCapital({ ...newCapital, amount: e.target.value })}
                                        placeholder="0.00"
                                        className="w-full bg-transparent py-0.5 text-2xl font-extrabold tabular-nums text-[#1f2e3c] placeholder:text-[#42565a]/40 focus:outline-none"
                                    />
                                    <span className="shrink-0 rounded-lg border border-[#dce1e6] bg-white px-2.5 py-1 text-xs font-bold text-[#42565a]">ج.م</span>
                                </div>
                            </div>

                            <div>
                                <label className="block text-xs font-semibold text-[#42565a] mb-1.5">المصدر / الشريك</label>
                                <input
                                    required
                                    value={newCapital.source}
                                    onChange={e => setNewCapital({ ...newCapital, source: e.target.value })}
                                    placeholder="مثال: إيداع شريك - زيادة سيولة"
                                    className="h-10 w-full rounded-xl border border-[#dce1e6] bg-white px-3 text-sm text-[#1f2e3c] focus:border-[#2a70ab] focus:outline-none"
                                />
                            </div>

                            <div>
                                <label className="block text-xs font-semibold text-[#42565a] mb-1.5">التاريخ</label>
                                <DateField
                                    value={newCapital.date}
                                    onChange={date => setNewCapital({ ...newCapital, date })}
                                    ariaLabel="تاريخ رأس المال"
                                    required
                                />
                            </div>

                            <div>
                                <label className="block text-xs font-semibold text-[#42565a] mb-1.5">ملاحظات (اختياري)</label>
                                <input
                                    value={newCapital.notes}
                                    onChange={e => setNewCapital({ ...newCapital, notes: e.target.value })}
                                    placeholder="تفاصيل إضافية..."
                                    className="h-10 w-full rounded-xl border border-[#dce1e6] bg-white px-3 text-sm text-[#1f2e3c] focus:border-[#2a70ab] focus:outline-none"
                                />
                            </div>

                            <button
                                type="submit"
                                className="w-full h-11 rounded-xl bg-[#2a70ab] hover:bg-[#255989] text-white text-sm font-bold flex items-center justify-center gap-2 transition-colors"
                            >
                                <Save size={16} />
                                حفظ حركة رأس المال
                            </button>
                        </form>
                    ) : (
                        <form onSubmit={handleAddAsset} className="p-5 space-y-4">
                            <div className="rounded-xl border border-[#dce1e6] bg-[#f6f9fc] px-4 py-3 focus-within:border-[#2a70ab] focus-within:bg-white focus-within:ring-2 focus-within:ring-[#2a70ab]/15 transition-colors">
                                <label htmlFor="asset-value" className="block text-xs font-semibold text-[#42565a]">قيمة الأصل</label>
                                <div className="mt-1 flex items-center gap-2">
                                    <input
                                        id="asset-value"
                                        type="number"
                                        step="0.01"
                                        min="0.01"
                                        inputMode="decimal"
                                        required
                                        value={newAsset.value}
                                        onChange={e => setNewAsset({ ...newAsset, value: e.target.value })}
                                        placeholder="0.00"
                                        className="w-full bg-transparent py-0.5 text-2xl font-extrabold tabular-nums text-[#1f2e3c] placeholder:text-[#42565a]/40 focus:outline-none"
                                    />
                                    <span className="shrink-0 rounded-lg border border-[#dce1e6] bg-white px-2.5 py-1 text-xs font-bold text-[#42565a]">ج.م</span>
                                </div>
                            </div>

                            <div>
                                <label className="block text-xs font-semibold text-[#42565a] mb-1.5">اسم الأصل</label>
                                <input
                                    required
                                    value={newAsset.name}
                                    onChange={e => setNewAsset({ ...newAsset, name: e.target.value })}
                                    placeholder="مثال: جهاز سكانر ثلاثي الأبعاد"
                                    className="h-10 w-full rounded-xl border border-[#dce1e6] bg-white px-3 text-sm text-[#1f2e3c] focus:border-[#2a70ab] focus:outline-none"
                                />
                            </div>

                            <div>
                                <label className="block text-xs font-semibold text-[#42565a] mb-1.5">تاريخ الشراء</label>
                                <DateField
                                    value={newAsset.purchase_date}
                                    onChange={purchase_date => setNewAsset({ ...newAsset, purchase_date })}
                                    ariaLabel="تاريخ الشراء"
                                    required
                                />
                            </div>

                            <div>
                                <label className="block text-xs font-semibold text-[#42565a] mb-1.5">ملاحظات (اختياري)</label>
                                <input
                                    value={newAsset.notes}
                                    onChange={e => setNewAsset({ ...newAsset, notes: e.target.value })}
                                    placeholder="الضمان أو المورد..."
                                    className="h-10 w-full rounded-xl border border-[#dce1e6] bg-white px-3 text-sm text-[#1f2e3c] focus:border-[#2a70ab] focus:outline-none"
                                />
                            </div>

                            <button
                                type="submit"
                                className="w-full h-11 rounded-xl bg-[#2a70ab] hover:bg-[#255989] text-white text-sm font-bold flex items-center justify-center gap-2 transition-colors"
                            >
                                <Save size={16} />
                                حفظ الأصل الثابت
                            </button>
                        </form>
                    )}
                </section>

                {/* Table Card */}
                <section className="lg:col-span-8 rounded-2xl border border-[#dce1e6] bg-white overflow-hidden">
                    <div className="p-4 border-b border-[#dce1e6] flex flex-wrap items-center justify-between gap-3">
                        <h3 className="text-sm font-bold text-[#1f2e3c]">
                            {activeTab === 'capital' ? 'سجل رأس المال' : 'سجل الأصول الثابتة'}
                        </h3>
                        <div className="relative">
                            <Search size={14} className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-[#42565a]" />
                            <input
                                type="search"
                                value={searchQuery}
                                onChange={e => setSearchQuery(e.target.value)}
                                placeholder="بحث في السجل..."
                                className="h-9 w-52 sm:w-60 rounded-lg border border-[#dce1e6] bg-[#eef3f7]/55 pr-8 pl-2.5 text-xs text-[#1f2e3c] placeholder:text-[#42565a]/60 focus:bg-white focus:border-[#2a70ab] focus:outline-none"
                            />
                        </div>
                    </div>

                    <div className="overflow-x-auto">
                        <table className="w-full text-sm text-right">
                            <thead className="bg-[#f6f9fc] text-xs font-bold text-[#42565a] border-b border-[#dce1e6]">
                                <tr>
                                    <th className="p-3.5 w-28">التاريخ</th>
                                    <th className="p-3.5">{activeTab === 'capital' ? 'المصدر / الشريك' : 'اسم الأصل'}</th>
                                    <th className="p-3.5 w-36">المبلغ</th>
                                    <th className="p-3.5 w-16 text-center">حذف</th>
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-[#eef3f7]">
                                {activeTab === 'capital' ? (
                                    visibleCapital.map(entry => (
                                        <tr key={entry.id} className="hover:bg-[#eef3f7]/50 transition-colors">
                                            <td className="p-3.5 text-xs text-[#42565a] tabular-nums whitespace-nowrap" dir="ltr">
                                                {formatAppDate(entry.date)}
                                            </td>
                                            <td className="p-3.5">
                                                <div className="font-bold text-[#1f2e3c]">{entry.source}</div>
                                                {entry.notes && <div className="text-xs text-[#42565a] mt-0.5">{entry.notes}</div>}
                                            </td>
                                            <td className="p-3.5 font-extrabold tabular-nums text-[#1f2e3c] whitespace-nowrap">
                                                {entry.amount.toLocaleString()} ج.م
                                            </td>
                                            <td className="p-3.5 text-center">
                                                <button
                                                    type="button"
                                                    aria-label="حذف"
                                                    onClick={() => setPendingDelete({ kind: 'capital', id: entry.id, label: entry.source, amount: entry.amount })}
                                                    className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-[#42565a] hover:bg-rose-50 hover:text-rose-700 transition-colors"
                                                >
                                                    <Trash2 size={15} />
                                                </button>
                                            </td>
                                        </tr>
                                    ))
                                ) : (
                                    visibleAssets.map(asset => (
                                        <tr key={asset.id} className="hover:bg-[#eef3f7]/50 transition-colors">
                                            <td className="p-3.5 text-xs text-[#42565a] tabular-nums whitespace-nowrap" dir="ltr">
                                                {formatAppDate(asset.purchase_date)}
                                            </td>
                                            <td className="p-3.5">
                                                <div className="font-bold text-[#1f2e3c]">{asset.name}</div>
                                                {asset.notes && <div className="text-xs text-[#42565a] mt-0.5">{asset.notes}</div>}
                                            </td>
                                            <td className="p-3.5 font-extrabold tabular-nums text-[#1f2e3c] whitespace-nowrap">
                                                {asset.value.toLocaleString()} ج.م
                                            </td>
                                            <td className="p-3.5 text-center">
                                                <button
                                                    type="button"
                                                    aria-label="حذف"
                                                    onClick={() => setPendingDelete({ kind: 'asset', id: asset.id, label: asset.name, amount: asset.value })}
                                                    className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-[#42565a] hover:bg-rose-50 hover:text-rose-700 transition-colors"
                                                >
                                                    <Trash2 size={15} />
                                                </button>
                                            </td>
                                        </tr>
                                    ))
                                )}
                                {(activeTab === 'capital' ? visibleCapital.length : visibleAssets.length) === 0 && (
                                    <tr>
                                        <td colSpan={4} className="p-8 text-center text-xs text-[#42565a]">
                                            {searchQuery ? 'لا توجد نتائج مطابقة للبحث' : 'لا توجد سجلات بعد'}
                                        </td>
                                    </tr>
                                )}
                            </tbody>
                            {(activeTab === 'capital' ? visibleCapital.length : visibleAssets.length) > 0 && (
                                <tfoot className="bg-[#f6f9fc] border-t border-[#dce1e6] text-xs font-extrabold text-[#1f2e3c]">
                                    <tr>
                                        <td colSpan={2} className="p-3.5">
                                            إجمالي المعروض ({activeTab === 'capital' ? visibleCapital.length : visibleAssets.length})
                                        </td>
                                        <td colSpan={2} className="p-3.5 tabular-nums whitespace-nowrap">
                                            {(activeTab === 'capital' ? visibleCapitalTotal : visibleAssetsTotal).toLocaleString()} ج.م
                                        </td>
                                    </tr>
                                </tfoot>
                            )}
                        </table>
                    </div>
                </section>
            </div>

            {/* ORCA Delete Confirmation Modal */}
            {pendingDelete && (
                <div
                    className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#1f2e3c]/45 backdrop-blur-sm"
                    onClick={e => { if (e.target === e.currentTarget) setPendingDelete(null); }}
                >
                    <div className="bg-white border border-[#dce1e6] rounded-2xl w-full max-w-md overflow-hidden shadow-xl">
                        <div className="px-5 py-4 border-b border-[#dce1e6] flex items-center gap-3">
                            <span className="grid h-9 w-9 place-items-center rounded-xl bg-rose-50 text-rose-700 border border-rose-200">
                                <Trash2 size={16} />
                            </span>
                            <div>
                                <h3 className="text-sm font-bold text-[#1f2e3c]">تأكيد الحذف</h3>
                                <p className="text-xs text-[#42565a] tabular-nums">{pendingDelete.label} — {pendingDelete.amount.toLocaleString()} ج.م</p>
                            </div>
                        </div>
                        <div className="p-5 text-sm text-[#1f2e3c]">
                            هل تريد حذف هذا السجل نهائياً؟ لا يمكن التراجع عن هذا الإجراء.
                        </div>
                        <div className="px-5 py-3 bg-[#f6f9fc] border-t border-[#dce1e6] flex justify-end gap-2">
                            <button
                                type="button"
                                onClick={() => setPendingDelete(null)}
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
