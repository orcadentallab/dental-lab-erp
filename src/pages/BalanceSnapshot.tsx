/**
 * BalanceSnapshotPage — صفحة لقطة ومقارنة الأرصدة
 * تسحب الأرصدة الحالية وتحفظها في localStorage
 * بنفس منطق AccountInfoPanel تماماً
 */

/* eslint-disable @typescript-eslint/consistent-type-assertions */
import { useState, useEffect, useMemo } from 'react';
import { Camera, Download, CheckCircle2, AlertTriangle, Trash2, Search, GitCompare } from 'lucide-react';
import clsx from 'clsx';
import { db } from '../services/db';
import { financeService } from '../services/financeService';
import {
    getDoctorReceivableAmount,
    isDoctorStatementIncluded,
} from '../constants/orderLifecycle';
import { hasCustomPermission, FIXED_SALARY_DESIGNER_PERMISSION, isDesignerUser } from '../lib/userRoles';
import { useAuth } from '../context/AuthContext';
import { formatAppDate, formatAppDateTime } from '../utils/dateFormat';
import {
    getDesignerStatementAmount,
    getSupplierStatementAmount,
    isDesignerStatementPayable,
    isStatementVisibleOrder,
} from '../constants/orderStatementFinancials';

interface EntityBalance {
    entityType: 'doctor' | 'supplier' | 'designer';
    entityId: string;
    entityName: string;
    totalWork: number;
    totalPaid: number;
    totalAdjCharges: number;
    totalAdjCredits: number;
    balance: number;
    ordersCount: number;
    transactionsCount: number;
}

interface BalanceSnapshot {
    generatedAt: string;
    label: string;
    summary: {
        totalDoctorReceivables: number;
        totalDoctorDebts: number;
        totalDoctorCredits: number;
        totalSupplierPayables: number;
        totalDesignerPayables: number;
    };
    entities: EntityBalance[];
}

export default function BalanceSnapshotPage({ embedded = false }: { embedded?: boolean } = {}) {
    const { user } = useAuth();
    const todayStr = formatAppDate(new Date().toISOString().split('T')[0]);
    const [status, setStatus] = useState<'idle' | 'loading' | 'done' | 'comparing' | 'error'>('idle');
    const [snapshotLabel, setSnapshotLabel] = useState(`لقطة أرصدة ${todayStr}`);
    const [snapshot, setSnapshot] = useState<BalanceSnapshot | null>(null);
    const [savedSnapshots, setSavedSnapshots] = useState<{ key: string; label: string; generatedAt: string }[]>([]);
    const [compareResult, setCompareResult] = useState<{
        diffs: { name: string; field: string; before: number; after: number; diff: number }[];
        totalDiff: number;
    } | null>(null);
    const [selectedCompareKey, setSelectedCompareKey] = useState<string>('');
    const [entityTab, setEntityTab] = useState<'doctor' | 'supplier' | 'designer'>('doctor');
    const [entitySearch, setEntitySearch] = useState('');

    useEffect(() => {
        const keys = Object.keys(localStorage).filter(k => k.startsWith('balance_snapshot_'));
        const list = keys.map(k => {
            try {
                const s = JSON.parse(localStorage.getItem(k) || '{}') as BalanceSnapshot;
                return { key: k, label: s.label, generatedAt: s.generatedAt };
            } catch {
                return null;
            }
        }).filter(Boolean) as { key: string; label: string; generatedAt: string }[];
        list.sort((a, b) => b.generatedAt.localeCompare(a.generatedAt));
        // eslint-disable-next-line react-hooks/set-state-in-effect
        setSavedSnapshots(list);
    }, [snapshot]);

    const currentEntities = useMemo(() => {
        if (!snapshot) return [];
        const q = entitySearch.trim().toLowerCase();
        return snapshot.entities
            .filter(e => e.entityType === entityTab && Math.abs(e.balance) > 0.005)
            .filter(e => !q || e.entityName.toLowerCase().includes(q))
            .sort((a, b) => Math.abs(b.balance) - Math.abs(a.balance));
    }, [snapshot, entityTab, entitySearch]);

    if (!user || !['admin', 'accountant'].includes(user.role || '')) {
        return <div className="p-8 text-center text-rose-700 font-bold">غير مسموح</div>;
    }

    async function captureSnapshot(label: string) {
        const finalLabel = label.trim() || `لقطة أرصدة ${todayStr}`;
        setStatus('loading');
        setCompareResult(null);
        try {
            const [allOrdersRaw, doctors, suppliers, users, adjustments, transactions] = await Promise.all([
                db.getOrdersForFinanceSummary(),
                db.getDoctors(),
                db.getSuppliers(),
                db.getUsers(),
                financeService.getAdjustments(),
                db.getTransactionsForFinanceSummary(),
            ]);

            const allOrders = allOrdersRaw.filter(o =>
                isStatementVisibleOrder(o) || isDesignerStatementPayable(o)
            );

            const designers = users.filter(isDesignerUser);
            const primaryDoctors = doctors.filter(d => !d.parentId);
            const entities: EntityBalance[] = [];

            for (const doctor of primaryDoctors) {
                const entityIds = new Set([
                    doctor.id,
                    ...doctors.filter(d => d.parentId === doctor.id).map(d => d.id),
                ]);

                const entityOrders = allOrders.filter(o =>
                    !!o.doctorId && entityIds.has(o.doctorId) && isDoctorStatementIncluded(o)
                );
                const entityTransactions = transactions.filter(t =>
                    (t.entityType === 'doctor' || !t.entityType) && t.entityId && entityIds.has(t.entityId)
                );
                const entityAdj = adjustments.filter(a =>
                    a.entity_type === 'doctor' && entityIds.has(a.entity_id)
                );

                const totalAdjCharges = entityAdj.filter(a => a.type === 'charge').reduce((s, a) => s + a.amount, 0);
                const totalAdjCredits = entityAdj.filter(a => a.type === 'credit').reduce((s, a) => s + a.amount, 0);

                const totalWork = entityOrders.reduce((s, o) => s + getDoctorReceivableAmount(o), 0) + totalAdjCharges;
                const totalPaid = entityTransactions.filter(t => t.type === 'income').reduce((s, t) => s + (t.amount ?? 0), 0) + totalAdjCredits;

                entities.push({
                    entityType: 'doctor',
                    entityId: doctor.id,
                    entityName: doctor.name,
                    totalWork: round2(totalWork),
                    totalPaid: round2(totalPaid),
                    totalAdjCharges: round2(totalAdjCharges),
                    totalAdjCredits: round2(totalAdjCredits),
                    balance: round2(totalWork - totalPaid),
                    ordersCount: entityOrders.length,
                    transactionsCount: entityTransactions.length,
                });
            }

            for (const supplier of suppliers) {
                const entityOrders = allOrders.filter(o => o.supplierId === supplier.id);
                const entityTransactions = transactions.filter(t =>
                    (t.entityType === 'supplier' || !t.entityType) && t.entityId === supplier.id
                );
                const entityAdj = adjustments.filter(a =>
                    a.entity_type === 'supplier' && a.entity_id === supplier.id
                );

                const totalAdjCharges = entityAdj.filter(a => a.type === 'charge').reduce((s, a) => s + a.amount, 0);
                const totalAdjCredits = entityAdj.filter(a => a.type === 'credit').reduce((s, a) => s + a.amount, 0);

                let totalWork = 0;
                entityOrders.forEach(o => {
                    const designer = designers.find(d => d.id === o.designerId);
                    const isSalaried = designer ? hasCustomPermission(designer, FIXED_SALARY_DESIGNER_PERMISSION) : false;
                    const cost = getSupplierStatementAmount(o, isSalaried, false);
                    if (cost === null) return;
                    totalWork += cost;
                });
                totalWork += totalAdjCredits;

                const totalPaid = entityTransactions.filter(t => t.type === 'expense').reduce((s, t) => s + (t.amount ?? 0), 0) + totalAdjCharges;

                entities.push({
                    entityType: 'supplier',
                    entityId: supplier.id,
                    entityName: supplier.name,
                    totalWork: round2(totalWork),
                    totalPaid: round2(totalPaid),
                    totalAdjCharges: round2(totalAdjCharges),
                    totalAdjCredits: round2(totalAdjCredits),
                    balance: round2(totalWork - totalPaid),
                    ordersCount: entityOrders.length,
                    transactionsCount: entityTransactions.length,
                });
            }

            for (const designer of designers) {
                const entityOrders = allOrders.filter(o => o.designerId === designer.id);
                const entityTransactions = transactions.filter(t =>
                    (t.entityType === 'designer' || !t.entityType) && t.entityId === designer.id
                );
                const entityAdj = adjustments.filter(a =>
                    a.entity_type === 'designer' && a.entity_id === designer.id
                );

                const totalAdjCharges = entityAdj.filter(a => a.type === 'charge').reduce((s, a) => s + a.amount, 0);
                const totalAdjCredits = entityAdj.filter(a => a.type === 'credit').reduce((s, a) => s + a.amount, 0);

                const isSalaried = hasCustomPermission(designer, FIXED_SALARY_DESIGNER_PERMISSION);

                let totalWork = 0;
                if (!isSalaried) {
                    entityOrders.forEach(o => {
                        const price = getDesignerStatementAmount(o, false);
                        if (price === null) return;
                        totalWork += price;
                    });
                }
                totalWork += totalAdjCredits;

                const totalPaid = entityTransactions.filter(t => t.type === 'expense').reduce((s, t) => s + (t.amount ?? 0), 0) + totalAdjCharges;

                entities.push({
                    entityType: 'designer',
                    entityId: designer.id,
                    entityName: designer.name,
                    totalWork: round2(totalWork),
                    totalPaid: round2(totalPaid),
                    totalAdjCharges: round2(totalAdjCharges),
                    totalAdjCredits: round2(totalAdjCredits),
                    balance: round2(totalWork - totalPaid),
                    ordersCount: entityOrders.length,
                    transactionsCount: entityTransactions.length,
                });
            }

            const doctors_ = entities.filter(e => e.entityType === 'doctor');
            const suppliers_ = entities.filter(e => e.entityType === 'supplier');
            const designers_ = entities.filter(e => e.entityType === 'designer');

            const snap: BalanceSnapshot = {
                generatedAt: new Date().toISOString(),
                label: finalLabel,
                summary: {
                    totalDoctorReceivables: round2(doctors_.reduce((s, e) => s + e.balance, 0)),
                    totalDoctorDebts: round2(doctors_.reduce((s, e) => s + Math.max(0, e.balance), 0)),
                    totalDoctorCredits: round2(doctors_.reduce((s, e) => s + Math.max(0, -e.balance), 0)),
                    totalSupplierPayables: round2(suppliers_.reduce((s, e) => s + e.balance, 0)),
                    totalDesignerPayables: round2(designers_.reduce((s, e) => s + e.balance, 0)),
                },
                entities,
            };

            const key = `balance_snapshot_${Date.now()}`;
            localStorage.setItem(key, JSON.stringify(snap));
            setSnapshot(snap);
            setStatus('done');
        } catch (err) {
            console.error(err);
            setStatus('error');
        }
    }

    function compareWithSaved() {
        if (!snapshot || !selectedCompareKey) return;
        const savedRaw = localStorage.getItem(selectedCompareKey);
        if (!savedRaw) return;

        const before = JSON.parse(savedRaw) as BalanceSnapshot;
        const after = snapshot;
        const beforeMap = new Map(before.entities.map(e => [`${e.entityType}:${e.entityId}`, e]));

        const diffs: { name: string; field: string; before: number; after: number; diff: number }[] = [];
        let totalDiff = 0;

        for (const aft of after.entities) {
            const bef = beforeMap.get(`${aft.entityType}:${aft.entityId}`);
            if (!bef) continue;
            const fields: Array<keyof EntityBalance> = ['totalWork', 'totalPaid', 'balance'];
            for (const field of fields) {
                const bVal = bef[field] as number;
                const aVal = aft[field] as number;
                const diff = round2(aVal - bVal);
                if (Math.abs(diff) > 0.005) {
                    diffs.push({ name: aft.entityName, field, before: bVal, after: aVal, diff });
                    totalDiff += Math.abs(diff);
                }
            }
        }

        setCompareResult({ diffs, totalDiff: round2(totalDiff) });
        setStatus('comparing');
    }

    function deleteSnapshot(key: string) {
        localStorage.removeItem(key);
        setSavedSnapshots(prev => prev.filter(s => s.key !== key));
        if (selectedCompareKey === key) setSelectedCompareKey('');
    }

    function downloadSnapshot(snap: BalanceSnapshot) {
        const blob = new Blob([JSON.stringify(snap, null, 2)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `balance_snapshot_${snap.label}_${snap.generatedAt.slice(0, 10)}.json`;
        a.click();
        URL.revokeObjectURL(url);
    }

    const fieldLabel = (field: string) =>
        field === 'totalWork' ? 'إجمالي الشغل' : field === 'totalPaid' ? 'إجمالي المسدد' : 'الرصيد';

    return (
        <div className={clsx('space-y-4', !embedded && 'min-h-screen bg-[#eef3f7] p-4 md:p-6')} dir="rtl">
            {!embedded && (
                <section className="rounded-2xl border border-[#dce1e6] bg-white p-5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                        <h1 className="text-lg font-extrabold text-[#1f2e3c]">لقطة الأرصدة</h1>
                        <span className="rounded-full border border-[#c9ddf0] bg-[#f0f6fb] px-3 py-0.5 text-xs font-bold text-[#2a70ab]">
                            للمحاسب والأدمن فقط
                        </span>
                    </div>
                    <p className="mt-1 text-xs text-[#42565a]">
                        تحفظ صورة من أرصدة جميع الأطراف لمقارنتها لاحقاً والتأكد من عدم حدوث أي فرق غير متوقع.
                    </p>
                </section>
            )}

            {/* Capture Controls */}
            <section className="rounded-2xl border border-[#dce1e6] bg-white p-4">
                <div className="flex flex-wrap items-end justify-between gap-3">
                    <div className="flex-1 min-w-[220px] max-w-sm">
                        <label className="block text-xs font-semibold text-[#42565a] mb-1.5">وصف اللقطة</label>
                        <input
                            type="text"
                            value={snapshotLabel}
                            onChange={e => setSnapshotLabel(e.target.value)}
                            placeholder={`لقطة أرصدة ${todayStr}`}
                            className="h-10 w-full rounded-xl border border-[#dce1e6] bg-white px-3 text-sm text-[#1f2e3c] focus:border-[#2a70ab] focus:outline-none"
                        />
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                        <button
                            type="button"
                            onClick={() => void captureSnapshot(snapshotLabel)}
                            disabled={status === 'loading'}
                            className="inline-flex h-10 items-center gap-2 rounded-xl bg-[#2a70ab] px-4 text-xs font-bold text-white hover:bg-[#255989] disabled:opacity-50 transition-colors"
                            id="btn-capture-snapshot"
                        >
                            <Camera size={15} />
                            {status === 'loading' ? 'جاري الحساب...' : 'حفظ لقطة جديدة'}
                        </button>
                        {snapshot && (
                            <button
                                type="button"
                                onClick={() => downloadSnapshot(snapshot)}
                                className="inline-flex h-10 items-center gap-2 rounded-xl border border-[#dce1e6] bg-white px-4 text-xs font-bold text-[#1f2e3c] hover:bg-[#f6f9fc] transition-colors"
                            >
                                <Download size={15} />
                                تحميل JSON
                            </button>
                        )}
                    </div>
                </div>
                {status === 'error' && (
                    <p className="mt-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-bold text-rose-700">
                        تعذر حساب لقطة الأرصدة. يرجى المحاولة مرة أخرى.
                    </p>
                )}
            </section>

            {/* Saved Snapshots + Compare */}
            {savedSnapshots.length > 0 && (
                <section className="rounded-2xl border border-[#dce1e6] bg-white p-4 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                            <h2 className="text-sm font-bold text-[#1f2e3c]">اللقطات المحفوظة</h2>
                            <p className="text-xs text-[#42565a]">اختر لقطة سابقة للمقارنة مع اللقطة الحالية</p>
                        </div>
                        {snapshot && selectedCompareKey && (
                            <button
                                type="button"
                                onClick={compareWithSaved}
                                className="inline-flex items-center gap-1.5 rounded-xl border border-[#c9ddf0] bg-[#f0f6fb] px-3.5 py-2 text-xs font-bold text-[#2a70ab] hover:bg-[#e3eff9] transition-colors"
                                id="btn-compare"
                            >
                                <GitCompare size={14} />
                                مقارنة مع المختار
                            </button>
                        )}
                    </div>
                    <div className="space-y-2">
                        {savedSnapshots.map(s => (
                            <div key={s.key} className="flex items-center justify-between gap-3 rounded-xl border border-[#dce1e6] bg-[#f6f9fc] px-3.5 py-2.5">
                                <label className="flex items-center gap-2.5 text-xs text-[#1f2e3c] cursor-pointer">
                                    <input
                                        type="radio"
                                        name="compare-select"
                                        id={`snap-${s.key}`}
                                        value={s.key}
                                        checked={selectedCompareKey === s.key}
                                        onChange={() => setSelectedCompareKey(s.key)}
                                        className="accent-[#2a70ab]"
                                    />
                                    <span className="font-bold">{s.label}</span>
                                    <span className="text-[#42565a] tabular-nums" dir="ltr">{formatAppDateTime(s.generatedAt)}</span>
                                </label>
                                <button
                                    type="button"
                                    onClick={() => deleteSnapshot(s.key)}
                                    aria-label="حذف اللقطة"
                                    className="grid h-7 w-7 place-items-center rounded-lg text-[#42565a] hover:bg-rose-50 hover:text-rose-700 transition-colors"
                                >
                                    <Trash2 size={14} />
                                </button>
                            </div>
                        ))}
                    </div>
                </section>
            )}

            {/* Compare Result */}
            {compareResult && (
                <section className={clsx(
                    'rounded-2xl border p-4 space-y-3',
                    compareResult.diffs.length === 0
                        ? 'border-emerald-200 bg-emerald-50'
                        : 'border-rose-200 bg-rose-50'
                )}>
                    <div className={clsx(
                        'flex items-center gap-2 text-sm font-bold',
                        compareResult.diffs.length === 0 ? 'text-emerald-800' : 'text-rose-800'
                    )}>
                        {compareResult.diffs.length === 0 ? (
                            <>
                                <CheckCircle2 size={18} />
                                <span>الأرصدة متطابقة تماماً — لا يوجد أي فرق</span>
                            </>
                        ) : (
                            <>
                                <AlertTriangle size={18} />
                                <span className="tabular-nums">
                                    تم اكتشاف {compareResult.diffs.length} فرق — إجمالي: {compareResult.totalDiff.toLocaleString()} ج.م
                                </span>
                            </>
                        )}
                    </div>
                    {compareResult.diffs.length > 0 && (
                        <div className="space-y-2">
                            {compareResult.diffs.map((d, i) => (
                                <div key={i} className="rounded-xl border border-rose-200 bg-white px-4 py-3 text-xs">
                                    <div className="font-bold text-[#1f2e3c] mb-1">{d.name} — {fieldLabel(d.field)}</div>
                                    <div className="flex flex-wrap gap-4 text-[#42565a] tabular-nums">
                                        <span>قبل: <strong className="text-[#1f2e3c]">{d.before.toLocaleString()} ج.م</strong></span>
                                        <span>بعد: <strong className="text-[#1f2e3c]">{d.after.toLocaleString()} ج.م</strong></span>
                                        <span className={clsx('font-bold', d.diff > 0 ? 'text-rose-700' : 'text-emerald-700')}>
                                            فرق: {d.diff > 0 ? '+' : ''}{d.diff.toLocaleString()} ج.م
                                        </span>
                                    </div>
                                </div>
                            ))}
                        </div>
                    )}
                </section>
            )}

            {/* Current Snapshot Display */}
            {snapshot && (
                <>
                    <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                        <div className="rounded-2xl border border-[#16222d] bg-[#1f2e3c] p-4 text-white">
                            <p className="text-xs font-semibold text-white/75">صافي أرصدة الأطباء</p>
                            <p className="mt-2 text-xl font-extrabold tabular-nums">
                                {Math.abs(snapshot.summary.totalDoctorReceivables).toLocaleString()}
                                <span className="text-xs font-semibold text-white/65 ms-1">ج.م</span>
                            </p>
                            <p className="text-[11px] text-white/65 mt-1">
                                {snapshot.summary.totalDoctorReceivables >= 0 ? 'مستحقات على الأطباء' : 'أرصدة دائنة للأطباء'}
                            </p>
                        </div>
                        <SummaryCard title="ديون على الأطباء" value={snapshot.summary.totalDoctorDebts} subtitle="أرصدة مدينة فقط" />
                        <SummaryCard title="أرصدة دائنة للأطباء" value={snapshot.summary.totalDoctorCredits} subtitle="دفعات مقدمة / زيادة" accent="emerald" />
                        <SummaryCard title="مستحقات الموردين" value={snapshot.summary.totalSupplierPayables} subtitle="المعامل الخارجية" />
                    </div>

                    <div className="flex items-center justify-between text-xs text-[#42565a] tabular-nums px-1">
                        <span>تاريخ الحساب: <span dir="ltr">{formatAppDateTime(snapshot.generatedAt)}</span></span>
                        <span>{snapshot.label}</span>
                    </div>

                    {/* Tabbed Entity Balance Table */}
                    <section className="rounded-2xl border border-[#dce1e6] bg-white overflow-hidden">
                        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#dce1e6] px-4">
                            <div className="flex items-center gap-1">
                                {([
                                    { id: 'doctor', label: 'الأطباء' },
                                    { id: 'supplier', label: 'الموردون' },
                                    { id: 'designer', label: 'المصممون' },
                                ] as const).map(t => (
                                    <button
                                        key={t.id}
                                        type="button"
                                        onClick={() => setEntityTab(t.id)}
                                        className={clsx(
                                            'py-3 px-3 text-xs font-bold border-b-2 transition-colors',
                                            entityTab === t.id
                                                ? 'border-[#2a70ab] text-[#2a70ab]'
                                                : 'border-transparent text-[#42565a] hover:text-[#1f2e3c]'
                                        )}
                                    >
                                        {t.label}
                                    </button>
                                ))}
                            </div>
                            <div className="relative py-2">
                                <Search size={14} className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-[#42565a]" />
                                <input
                                    type="search"
                                    value={entitySearch}
                                    onChange={e => setEntitySearch(e.target.value)}
                                    placeholder="بحث بالاسم..."
                                    className="h-8 w-48 rounded-lg border border-[#dce1e6] bg-[#eef3f7]/55 pr-8 pl-2.5 text-xs text-[#1f2e3c] focus:bg-white focus:border-[#2a70ab] focus:outline-none"
                                />
                            </div>
                        </div>

                        <div className="overflow-x-auto">
                            <table className="w-full text-sm text-right">
                                <thead className="bg-[#f6f9fc] text-xs font-bold text-[#42565a] border-b border-[#dce1e6]">
                                    <tr>
                                        <th className="p-3.5">الاسم</th>
                                        <th className="p-3.5">إجمالي الشغل</th>
                                        <th className="p-3.5">إجمالي المسدد</th>
                                        <th className="p-3.5">الرصيد</th>
                                        <th className="p-3.5">الحالة</th>
                                    </tr>
                                </thead>
                                <tbody className="divide-y divide-[#eef3f7]">
                                    {currentEntities.map(e => (
                                        <tr key={e.entityId} className="hover:bg-[#eef3f7]/50 transition-colors">
                                            <td className="p-3.5 font-bold text-[#1f2e3c]">{e.entityName}</td>
                                            <td className="p-3.5 tabular-nums text-[#42565a]">{e.totalWork.toLocaleString()} ج.م</td>
                                            <td className="p-3.5 tabular-nums text-[#42565a]">{e.totalPaid.toLocaleString()} ج.م</td>
                                            <td className={clsx('p-3.5 tabular-nums font-extrabold', e.balance > 0 ? 'text-rose-700' : 'text-emerald-700')}>
                                                {Math.abs(e.balance).toLocaleString()} ج.م
                                            </td>
                                            <td className="p-3.5">
                                                <span className={clsx(
                                                    'inline-flex rounded-full border px-2.5 py-0.5 text-[11px] font-bold',
                                                    e.balance > 0
                                                        ? 'border-rose-200 bg-rose-50 text-rose-700'
                                                        : 'border-emerald-200 bg-emerald-50 text-emerald-700'
                                                )}>
                                                    {e.balance > 0 ? 'عليه / مستحق' : 'له / دائن'}
                                                </span>
                                            </td>
                                        </tr>
                                    ))}
                                    {currentEntities.length === 0 && (
                                        <tr>
                                            <td colSpan={5} className="p-8 text-center text-xs text-[#42565a]">
                                                لا توجد حسابات بأرصدة غير صفرية في هذا الفلتر
                                            </td>
                                        </tr>
                                    )}
                                </tbody>
                                {currentEntities.length > 0 && (
                                    <tfoot className="bg-[#f6f9fc] border-t border-[#dce1e6] text-xs font-extrabold text-[#1f2e3c] tabular-nums">
                                        <tr>
                                            <td className="p-3.5">إجمالي المعروض ({currentEntities.length})</td>
                                            <td className="p-3.5">{currentEntities.reduce((s, e) => s + e.totalWork, 0).toLocaleString()} ج.م</td>
                                            <td className="p-3.5">{currentEntities.reduce((s, e) => s + e.totalPaid, 0).toLocaleString()} ج.م</td>
                                            <td colSpan={2} className="p-3.5">
                                                {currentEntities.reduce((s, e) => s + Math.max(0, e.balance), 0).toLocaleString()} ج.م
                                            </td>
                                        </tr>
                                    </tfoot>
                                )}
                            </table>
                        </div>
                    </section>
                </>
            )}
        </div>
    );
}

function SummaryCard({
    title,
    value,
    subtitle,
    accent,
}: {
    title: string;
    value: number;
    subtitle: string;
    accent?: 'emerald';
}) {
    return (
        <div className="rounded-2xl border border-[#dce1e6] bg-white p-4">
            <p className="text-xs font-semibold text-[#42565a]">{title}</p>
            <p className={clsx('mt-2 text-xl font-extrabold tabular-nums', accent === 'emerald' ? 'text-emerald-700' : 'text-[#1f2e3c]')}>
                {value.toLocaleString()} <span className="text-xs font-semibold text-[#42565a]">ج.م</span>
            </p>
            <p className="text-[11px] text-[#42565a] mt-1">{subtitle}</p>
        </div>
    );
}

function round2(n: number): number {
    return Math.round(n * 100) / 100;
}
