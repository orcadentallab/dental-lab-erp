import CourierStatements from '../components/finance/CourierStatements';
import { formatAppDate } from '../utils/dateFormat';
/* eslint-disable @typescript-eslint/consistent-type-assertions, @typescript-eslint/no-explicit-any */
import { useState, useEffect, useMemo, useCallback } from 'react';
import { useSearchParams, Link, Navigate } from 'react-router-dom';
import {getQcCompensations} from '../services/supabase/designQc';
import {designQcCompensationRows} from '../lib/designQcCompensations';
import { useAuth } from '../context/AuthContext';
import { usesPrivateProductionQuote } from '../services/supabase/production';
import { db, type Doctor, type Supplier, type Order, type Transaction, type User, type EntityBillingSettings } from '../services/db';
import { financeService, type Adjustment } from '../services/financeService';
import { addDoctorShippingCharge } from '../services/supabase/scanVisits';
import { useToast } from '../context/ToastContext';
import { getDoctorInvoiceIdentity } from '../services/supabase/doctorInvoiceIdentity';
import DateRangeField from '../components/ui/DateRangeField';
import { canViewSupplierAndDesignerStatements, hasCustomPermission, FIXED_SALARY_DESIGNER_PERMISSION, isDesignerUser } from '../lib/userRoles';
import { getDoctorOrderDisplayAmount, getDoctorReceivableAmount, getOfficialStatementDate, isDoctorStatementIncluded } from '../constants/orderLifecycle';
import {
    getDesignerStatementAmount,
    getOrderStatementDisplayStatus,
    getSupplierStatementAmount,
    isStatementVisibleOrder,
} from '../constants/orderStatementFinancials';
import { BILLING_ENTITY_TYPES } from '../constants/billingSettings';
import { generateDoctorStatementPDF, generateMonthlyInvoicePDF } from '../services/pdfService';
import { statementService } from '../services/statementService';
import { DEFAULT_LAB_INFO } from '../utils/finance';
import { matchArabic } from '../lib/searchUtils';
import { motion, AnimatePresence } from 'framer-motion';
import {
    Users, Factory, Palette, Search, FileDown, Printer,
    Calendar, X, Receipt, ChevronLeft, ChevronRight, FileText
} from 'lucide-react';
import clsx from 'clsx';
import { isDateInOpenRange } from '../utils/dateRange';
import { supabase } from '../lib/supabase';

// ── Types ────────────────────────────────────────────────────────────────────

type TabType = 'doctors' | 'suppliers' | 'designers';
type TimeFilter = 'all' | 'currentMonth' | 'previousMonth' | 'custom';
type ViewMode = 'statement' | 'invoice';

interface EntitySummary {
    id: string;
    name: string;
    code?: string;
    totalWork: number;
    totalPaid: number;
    balance: number;
    ordersCount: number;
    isSalaried?: boolean;
    billingMode?: EntityBillingSettings['billingMode'];
}

interface StatementLineItem {
    id: string;
    date: string;
    description: string;
    subName?: string;    // اسم الطبيب الفرعي أو الفرع
    type: 'debit' | 'credit';
    amount: number;
    runningBalance: number;
    services?: string;
    status?: string;
    redoGroup?: string;
    redoStep?: number;
    redoSortDate?: string;
}

// ── Helpers ──────────────────────────────────────────────────────────────────

const fmt = (n: number) =>
    n.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 2 });

const formatDateInput = (d: Date) => {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
};

const getDateRange = (filter: TimeFilter, custom: { start: string; end: string }) => {
    const today = new Date();
    switch (filter) {
        case 'currentMonth': {
            const start = new Date(today.getFullYear(), today.getMonth(), 1);
            return { start: formatDateInput(start), end: formatDateInput(today) };
        }
        case 'previousMonth': {
            const start = new Date(today.getFullYear(), today.getMonth() - 1, 1);
            const end = new Date(today.getFullYear(), today.getMonth(), 0);
            return { start: formatDateInput(start), end: formatDateInput(end) };
        }
        case 'custom':
            return custom;
        default:
            return { start: '', end: '' };
    }
};

const isVisible = (order: Partial<Order>, showAll: boolean = false) => {
    if (order.isDeleted) return false;
    return isStatementVisibleOrder(order) || showAll;
};

// Status badge config for "all" mode
const STATUS_BADGE: Record<string, { label: string; cls: string }> = {
    'redo':            { label: 'إعادة إنتاج', cls: 'bg-violet-100 text-violet-700' },
    'doctor rejected': { label: 'مرتجع طبيب', cls: 'bg-amber-100 text-amber-700' },
    'rejected':        { label: 'مرفوض',       cls: 'bg-amber-100 text-amber-700' },
    'lab rejected':    { label: 'رفض معمل',    cls: 'bg-red-100 text-red-600' },
    'cancelled':       { label: 'ملغي',         cls: 'bg-slate-100 text-slate-500' },
    'delivered':       { label: 'تم التسليم',   cls: 'bg-emerald-100 text-emerald-700' },
    'completed':       { label: 'مكتمل',        cls: 'bg-emerald-100 text-emerald-700' },
    'under production':{ label: 'تحت الإنتاج', cls: 'bg-blue-100 text-blue-700' },
    'in progress':     { label: 'قيد التنفيذ',  cls: 'bg-blue-100 text-blue-700' },
    'sent to lab':     { label: 'أُرسل للمعمل', cls: 'bg-indigo-100 text-indigo-700' },
    'sent to external lab': { label: 'معمل خارجي', cls: 'bg-indigo-100 text-indigo-700' },
    'ready':           { label: 'جاهز',         cls: 'bg-teal-100 text-teal-700' },
    'try in':          { label: 'تجربة',         cls: 'bg-purple-100 text-purple-700' },
    'try in approved': { label: 'تجربة مقبولة', cls: 'bg-purple-100 text-purple-700' },
    'new case':        { label: 'حالة جديدة',   cls: 'bg-slate-100 text-slate-600' },
    'pending':         { label: 'معلق',          cls: 'bg-slate-100 text-slate-600' },
    'under design':    { label: 'تحت التصميم',  cls: 'bg-violet-100 text-violet-700' },
    'returned for adjustments': { label: 'إعادة تعديل', cls: 'bg-orange-100 text-orange-700' },
};

// Month navigation helpers
const monthToRange = (monthStr: string) => {
    const [y, m] = monthStr.split('-').map(Number);
    const start = `${y}-${String(m).padStart(2, '0')}-01`;
    const lastDay = new Date(y, m, 0).getDate();
    const end = `${y}-${String(m).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;
    return { start, end };
};

const prevMonth = (monthStr: string) => {
    const [y, m] = monthStr.split('-').map(Number);
    const d = new Date(y, m - 2, 1);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
};

const nextMonth = (monthStr: string) => {
    const [y, m] = monthStr.split('-').map(Number);
    const d = new Date(y, m, 1);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
};

const canViewCourierStatements = (role?: string) => ['admin', 'accountant', 'coordinator'].includes(role ?? '');

const monthLabel = (monthStr: string) => {
    const [y, m] = monthStr.split('-').map(Number);
    return new Date(y, m - 1, 1).toLocaleDateString('ar-EG', { month: 'long', year: 'numeric' });
};

// ── Main Component ────────────────────────────────────────────────────────────

export default function StatementsPage() {
    const { user } = useAuth();
    const [searchParams] = useSearchParams();
    const showPayableStatements = canViewSupplierAndDesignerStatements(user?.role);
    const tab = searchParams.get('tab');
    if (tab === 'couriers') {
        return canViewCourierStatements(user?.role) ? <CourierStatements showPayableStatements={showPayableStatements} />
            : <Navigate to="/statements?tab=doctors" replace />;
    }
    if (!showPayableStatements && tab && tab !== 'doctors') {
        return <Navigate to="/statements?tab=doctors" replace />;
    }
    return <Statements showPayableStatements={showPayableStatements} />;
}

function Statements({ showPayableStatements }: { showPayableStatements: boolean }) {
    const { user } = useAuth();
    // ─ Global data
    const [orders, setOrders] = useState<Order[]>([]);
    const [transactions, setTransactions] = useState<Transaction[]>([]);
    const [adjustments, setAdjustments] = useState<Adjustment[]>([]);
    const [savingShippingCharge, setSavingShippingCharge] = useState(false);
    const toast = useToast();
    const [allDoctors, setAllDoctors] = useState<Doctor[]>([]);     // ALL including children
    const [suppliers, setSuppliers] = useState<Supplier[]>([]);
    const [designers, setDesigners] = useState<User[]>([]);
    const [loading, setLoading] = useState(true);

    const [searchParams, setSearchParams] = useSearchParams();

    // ─ UI state
    const activeTab = (searchParams.get('tab') as TabType) || 'doctors';
    const [timeFilter, setTimeFilter] = useState<TimeFilter>('all');
    const [customRange, setCustomRange] = useState({ start: '', end: '' });
    const [showAllOrders, setShowAllOrders] = useState(false);
    const [search, setSearch] = useState('');
    const selectedId = searchParams.get('id');

    const setSelectedId = useCallback((id: string | null) => {
        setSearchParams(prev => {
            const next = new URLSearchParams(prev);
            if (id) {
                next.set('id', id);
            } else {
                next.delete('id');
            }
            return next;
        });
    }, [setSearchParams]);
    const [viewMode, setViewMode] = useState<ViewMode>('statement');
    const [invoiceMonth, setInvoiceMonth] = useState(() => {
        const d = new Date();
        return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
    });
    const [selectedBillingSettings, setSelectedBillingSettings] = useState<EntityBillingSettings | null>(null);
    const [externalSteps, setExternalSteps] = useState<Array<{
        id: string;
        supplierId: string;
        agreedCost: number;
        date: string;
        units: number;
        stageName: string;
        caseId: string;
        patientName: string;
        orderId: string;
    }>>([]);

    // ─ Load data
    useEffect(() => {
        const load = async () => {
            setLoading(true);
            try {
                const [o, t, doc, sup, usr, adj, ewoRes] = await Promise.all([
                    db.getOrdersForFinanceSummary(),
                    db.getTransactionsForFinanceSummary(),
                    db.getDoctors(),          // ALL doctors including children (parentId set)
                    showPayableStatements ? db.getSuppliers() : [],
                    showPayableStatements ? db.getUsers() : [],
                    financeService.getAdjustments(),
                    showPayableStatements ? supabase
                        .from('external_work_orders')
                        .select(`
                            id, stage_run_id, supplier_id, agreed_cost, sent_at, returned_at, status, units,
                            production_stage_runs:stage_run_id (
                                id, name_override,
                                production_stages:stage_id ( name_ar ),
                                production_jobs:job_id (
                                    order_id, route_id,
                                    orders:order_id ( id, case_id, patient_name, is_deleted )
                                )
                            )
                        `)
                        .in('status', ['returned']) : null
                ]);
                const statementOrders = Array.isArray(o) ? o as Order[] : [];
                setOrders(showPayableStatements
                    ? [...statementOrders, ...designQcCompensationRows(await getQcCompensations())]
                    : statementOrders);
                setTransactions(Array.isArray(t) ? t as Transaction[] : []);
                setAllDoctors(Array.isArray(doc) ? doc : []);
                setSuppliers(Array.isArray(sup) ? sup.filter(supplier => supplier.supplierType !== 'courier') : []);
                setDesigners((Array.isArray(usr) ? usr : []).filter(isDesignerUser));
                setAdjustments(Array.isArray(adj) ? adj : []);

                const rawEwo = ewoRes?.data || [];
                const parsedSteps: Array<{
                    id: string;
                    supplierId: string;
                    agreedCost: number;
                    date: string;
                    units: number;
                    stageName: string;
                    caseId: string;
                    patientName: string;
                    orderId: string;
                }> = [];
                for (const row of rawEwo) {
                    const run = row.production_stage_runs as any;
                    const job = run?.production_jobs as any;
                    const order = job?.orders as any;
                    if (order?.is_deleted || usesPrivateProductionQuote(job?.route_id)) continue;
                    parsedSteps.push({
                        id: row.id,
                        supplierId: row.supplier_id,
                        agreedCost: Number(row.agreed_cost) || 0,
                        date: (row.returned_at || row.sent_at || '').split('T')[0],
                        units: row.units || 1,
                        stageName: run?.name_override || run?.production_stages?.name_ar || 'مرحلة خارجية',
                        caseId: order?.case_id || '—',
                        patientName: order?.patient_name || '—',
                        orderId: order?.id || run?.job_id || row.id
                    });
                }
                setExternalSteps(parsedSteps);
            } catch (e) {
                console.error('Statements load error:', e);
            } finally {
                setLoading(false);
            }
        };
        load();
    }, [showPayableStatements]);

    // ─ Load billing settings when selected entity changes
    useEffect(() => {
        if (!selectedId) {
            setSelectedBillingSettings(null);
            return;
        }
        const entityType = activeTab === 'doctors' ? BILLING_ENTITY_TYPES.doctor : activeTab === 'suppliers' ? BILLING_ENTITY_TYPES.externalLab : BILLING_ENTITY_TYPES.designer;
        db.getEntityBillingSettings(entityType, selectedId)
            .then(s => {
                setSelectedBillingSettings(s);
                // Auto-switch view mode based on billing settings
                setViewMode(s.billingMode === 'monthly_cycle' ? 'invoice' : 'statement');
            })
            .catch(() => setSelectedBillingSettings(null));
    }, [selectedId, activeTab]);

    // ─ Derived maps ──────────────────────────────────────────────────────────

    // parentId map: childDoctorId → parentDoctorId (or self if no parent)
    const doctorParentById = useMemo(() => {
        const map = new Map<string, string>();
        for (const d of allDoctors) {
            map.set(d.id, d.mergedInto || d.parentId || d.id);
        }
        return map;
    }, [allDoctors]);

    // Quick lookup: id → Doctor
    const doctorById = useMemo(() => new Map(allDoctors.map(d => [d.id, d])), [allDoctors]);

    const redoChainByOrderId = useMemo(() => {
        const byId = new Map(orders.map(order => [order.id, order]));
        const childByOriginalId = new Map<string, Order>();
        for (const order of orders) {
            if (order.originalOrderId) childByOriginalId.set(order.originalOrderId, order);
        }

        const metadata = new Map<string, { rootId: string; rootCaseId: string; rootDate: string; step: number; childCaseId?: string }>();
        for (const order of orders) {
            const visited = new Set<string>();
            let current = order;
            let step = 0;
            while (current.originalOrderId && !visited.has(current.originalOrderId)) {
                visited.add(current.id);
                const parent = byId.get(current.originalOrderId);
                if (!parent) break;
                current = parent;
                step += 1;
            }
            const child = childByOriginalId.get(order.id);
            if (step > 0 || child || order.issueState === 'redo') {
                metadata.set(order.id, { rootId: current.id, rootCaseId: current.caseId || '—', rootDate: getOfficialStatementDate(current), step, childCaseId: child?.caseId });
            }
        }
        return metadata;
    }, [orders]);

    const getDoctorStatementRedoDisplay = useCallback((order: Order) => {
        const chain = redoChainByOrderId.get(order.id);
        const base = `حالة #${order.caseId || '—'} — ${order.patientName || '—'}`;
        if (!chain) return { description: base, status: getOrderStatementDisplayStatus(order) };
        if (chain.step === 0) {
            return { description: `${base} — إعادة إنتاج → #${chain.childCaseId || '—'}`, status: 'redo', redoGroup: chain.rootId, redoStep: 0, redoSortDate: chain.rootDate };
        }
        return {
            description: `${base} — إعادة إنتاج رقم ${chain.step} من #${chain.rootCaseId}${chain.childCaseId ? ` → #${chain.childCaseId}` : ''}`,
            status: chain.childCaseId ? 'redo' : getOrderStatementDisplayStatus(order),
            redoGroup: chain.rootId,
            redoStep: chain.step,
            redoSortDate: chain.rootDate,
        };
    }, [redoChainByOrderId]);

    // Primary doctors (no parent) sorted by name
    const primaryDoctors = useMemo(
        () => allDoctors.filter(d => !d.parentId).sort((a, b) => a.name.localeCompare(b.name, 'ar')),
        [allDoctors]
    );

    const dateRange = useMemo(() => getDateRange(timeFilter, customRange), [timeFilter, customRange]);

    // ─ Summary per entity ────────────────────────────────────────────────────

    const summaries = useMemo((): EntitySummary[] => {
        if (loading) return [];
        const { start, end } = dateRange;
        const inRange = (d: string) => isDateInOpenRange(d, { start, end });

        if (activeTab === 'doctors') {
            const workMap = new Map<string, number>();
            const paidMap = new Map<string, number>();
            const countMap = new Map<string, number>();

            for (const o of orders) {
                if (!isVisible(o, showAllOrders) || !o.doctorId) continue;
                const statDate = getOfficialStatementDate(o);
                if (!inRange(statDate)) continue;
                // "all" filter -> showAllOrders: show every order regardless of status (rejected/cancelled = 0)
                // Otherwise: only statement-included statuses (delivered/completed)
                if (!showAllOrders && !isDoctorStatementIncluded(o)) continue;
                const pid = doctorParentById.get(o.doctorId) || o.doctorId;
                const amount = showAllOrders ? getDoctorOrderDisplayAmount(o) : getDoctorReceivableAmount(o);
                workMap.set(pid, (workMap.get(pid) ?? 0) + amount);
                countMap.set(pid, (countMap.get(pid) ?? 0) + 1);
            }
            for (const t of transactions) {
                if ((t.entityType !== 'doctor' && t.entityType) || t.type !== 'income' || !t.entityId) continue;
                if (!inRange(t.date)) continue;
                const pid = doctorParentById.get(t.entityId) || t.entityId;
                paidMap.set(pid, (paidMap.get(pid) ?? 0) + (t.amount || 0));
            }
            for (const adj of adjustments) {
                if (adj.entity_type !== 'doctor' || !inRange(adj.date)) continue;
                const pid = doctorParentById.get(adj.entity_id) || adj.entity_id;
                if (adj.type === 'charge') workMap.set(pid, (workMap.get(pid) ?? 0) + adj.amount);
                else paidMap.set(pid, (paidMap.get(pid) ?? 0) + adj.amount);
            }

            return primaryDoctors.map(d => {
                const work = workMap.get(d.id) ?? 0;
                const paid = paidMap.get(d.id) ?? 0;
                return { id: d.id, name: d.name, code: d.doctorCode, totalWork: work, totalPaid: paid, balance: work - paid, ordersCount: countMap.get(d.id) ?? 0 };
            }).filter(s => s.totalWork > 0 || s.totalPaid > 0 || s.balance !== 0);
        }

        if (activeTab === 'suppliers') {
            const workMap = new Map<string, number>();
            const paidMap = new Map<string, number>();
            const countMap = new Map<string, number>();
            for (const o of orders) {
                if (!o.supplierId) continue;
                const opDate = getOfficialStatementDate(o);
                if (!inRange(opDate)) continue;
                const designer = designers.find(d => d.id === o.designerId);
                const isSalaried = designer ? hasCustomPermission(designer, FIXED_SALARY_DESIGNER_PERMISSION) : false;
                const cost = getSupplierStatementAmount(o, isSalaried, showAllOrders);
                if (cost === null) continue;
                workMap.set(o.supplierId, (workMap.get(o.supplierId) ?? 0) + cost);
                countMap.set(o.supplierId, (countMap.get(o.supplierId) ?? 0) + 1);
            }
            for (const step of externalSteps) {
                if (!step.supplierId) continue;
                if (!inRange(step.date)) continue;
                workMap.set(step.supplierId, (workMap.get(step.supplierId) ?? 0) + step.agreedCost);
                countMap.set(step.supplierId, (countMap.get(step.supplierId) ?? 0) + 1);
            }
            for (const t of transactions) {
                if ((t.entityType !== 'supplier' && t.entityType) || t.type !== 'expense' || !t.entityId) continue;
                if (!inRange(t.date)) continue;
                paidMap.set(t.entityId, (paidMap.get(t.entityId) ?? 0) + (t.amount || 0));
            }
            for (const adj of adjustments) {
                if (adj.entity_type !== 'supplier' || !inRange(adj.date)) continue;
                if (adj.type === 'charge') paidMap.set(adj.entity_id, (paidMap.get(adj.entity_id) ?? 0) + adj.amount);
                else workMap.set(adj.entity_id, (workMap.get(adj.entity_id) ?? 0) + adj.amount);
            }
            return suppliers.map(s => {
                const work = workMap.get(s.id) ?? 0;
                const paid = paidMap.get(s.id) ?? 0;
                return { id: s.id, name: s.name, totalWork: work, totalPaid: paid, balance: work - paid, ordersCount: countMap.get(s.id) ?? 0 };
            }).filter(s => s.totalWork > 0 || s.totalPaid > 0 || s.balance !== 0);
        }

        if (activeTab === 'designers') {
            const workMap = new Map<string, number>();
            const paidMap = new Map<string, number>();
            const countMap = new Map<string, number>();
            for (const o of orders) {
                if (!o.designerId || o.workflowType !== 'split') continue;
                const opDate = (o.accountingDeliveryDate || o.deliveryDate || o.createdAt || '').split('T')[0];
                if (!inRange(opDate)) continue;
                const designer = designers.find(d => d.id === o.designerId);
                const isSalaried = designer ? hasCustomPermission(designer, FIXED_SALARY_DESIGNER_PERMISSION) : false;
                if (isSalaried) continue;
                const price = getDesignerStatementAmount(o, showAllOrders);
                if (price === null) continue;
                workMap.set(o.designerId, (workMap.get(o.designerId) ?? 0) + price);
                countMap.set(o.designerId, (countMap.get(o.designerId) ?? 0) + 1);
            }
            for (const t of transactions) {
                if ((t.entityType !== 'designer' && t.entityType) || t.type !== 'expense' || !t.entityId) continue;
                if (!inRange(t.date)) continue;
                paidMap.set(t.entityId, (paidMap.get(t.entityId) ?? 0) + (t.amount || 0));
            }
            for (const adj of adjustments) {
                if (adj.entity_type !== 'designer' || !inRange(adj.date)) continue;
                if (adj.type === 'charge') paidMap.set(adj.entity_id, (paidMap.get(adj.entity_id) ?? 0) + adj.amount);
                else workMap.set(adj.entity_id, (workMap.get(adj.entity_id) ?? 0) + adj.amount);
            }
            return designers.map(d => {
                const isSalaried = hasCustomPermission(d, FIXED_SALARY_DESIGNER_PERMISSION);
                const work = isSalaried ? 0 : (workMap.get(d.id) ?? 0);
                const paid = paidMap.get(d.id) ?? 0;
                return { id: d.id, name: d.name, totalWork: work, totalPaid: paid, balance: work - paid, ordersCount: countMap.get(d.id) ?? 0, isSalaried };
            }).filter(s => s.totalWork > 0 || s.totalPaid > 0 || s.balance !== 0);
        }

        return [];
    }, [loading, activeTab, orders, externalSteps, transactions, adjustments, primaryDoctors, suppliers, designers, dateRange, doctorParentById, showAllOrders]);

    const totalBalance = useMemo(() => summaries.reduce((s, e) => s + e.balance, 0), [summaries]);
    const filtered = useMemo(() => {
        if (!search.trim()) return summaries;
        return summaries.filter(e => matchArabic(e.name, search) || (e.code && matchArabic(e.code, search)));
    }, [summaries, search]);

    // ─ Statement lines (regular كشف حساب) ───────────────────────────────────

    const statementLines = useMemo((): StatementLineItem[] => {
        if (!selectedId || viewMode !== 'statement') return [];
        const { start, end } = dateRange;
        const inRange = (d: string) => isDateInOpenRange(d, { start, end });
        const lines: Omit<StatementLineItem, 'runningBalance'>[] = [];

        if (activeTab === 'doctors') {
            for (const o of orders) {
                if (!isVisible(o, showAllOrders) || !o.doctorId) continue;
                const pid = doctorParentById.get(o.doctorId) || o.doctorId;
                if (pid !== selectedId) continue;
                const statDate = getOfficialStatementDate(o);
                if (!inRange(statDate)) continue;
                // "all" filter -> showAllOrders: include every order (rejected/cancelled shown with 0)
                // Other filters: only statement-included statuses
                if (!showAllOrders && !isDoctorStatementIncluded(o)) continue;
                const amount = showAllOrders ? getDoctorOrderDisplayAmount(o) : getDoctorReceivableAmount(o);
                // Sub-doctor name (if order is from a child clinic)
                const subDoc = o.doctorId !== selectedId ? doctorById.get(o.doctorId || '') : null;
                const redoDisplay = getDoctorStatementRedoDisplay(o);
                lines.push({
                    id: o.id, date: statDate,
                    description: redoDisplay.description,
                    subName: subDoc?.name,
                    type: 'debit', amount,
                    services: ((o.items || []) as any[]).map(i => {
                        const count = Array.isArray(i.teethNumbers) && i.teethNumbers.length > 0 ? i.teethNumbers.length : 1;
                        return `${i.serviceType || '-'}(${count})`;
                    }).filter(Boolean).join(' + '),
                    status: redoDisplay.status,
                    redoGroup: redoDisplay.redoGroup,
                    redoStep: redoDisplay.redoStep,
                    redoSortDate: redoDisplay.redoSortDate,
                });
            }
            for (const t of transactions) {
                if ((t.entityType !== 'doctor' && t.entityType) || t.type !== 'income') continue;
                const pid = doctorParentById.get(t.entityId || '') || t.entityId;
                if (pid !== selectedId) continue;
                if (!inRange(t.date)) continue;
                lines.push({ id: t.id, date: t.date.split('T')[0], description: `دفعة — ${t.description || t.category || ''}`, type: 'credit', amount: t.amount });
            }
            for (const adj of adjustments) {
                if (adj.entity_type !== 'doctor') continue;
                const pid = doctorParentById.get(adj.entity_id) || adj.entity_id;
                if (pid !== selectedId) continue;
                if (!inRange(adj.date)) continue;
                lines.push({ id: adj.id, date: adj.date, description: `تسوية — ${adj.reason || 'قيد محاسبي'}`, type: adj.type === 'charge' ? 'debit' : 'credit', amount: adj.amount });
            }
        }

        if (activeTab === 'suppliers') {
            for (const o of orders) {
                if (o.supplierId !== selectedId) continue;
                const opDate = getOfficialStatementDate(o);
                if (!inRange(opDate)) continue;
                const designer = designers.find(d => d.id === o.designerId);
                const isSalaried = designer ? hasCustomPermission(designer, FIXED_SALARY_DESIGNER_PERMISSION) : false;
                const cost = getSupplierStatementAmount(o, isSalaried, showAllOrders);
                if (cost === null) continue;
                lines.push({
                    id: o.id, date: getOfficialStatementDate(o),
                    description: `حالة #${o.caseId || '—'} — ${o.patientName || '—'}`,
                    type: 'debit', amount: cost,
                    services: ((o.items || []) as any[]).map(i => {
                        const count = Array.isArray(i.teethNumbers) && i.teethNumbers.length > 0 ? i.teethNumbers.length : 1;
                        return `${i.serviceType || '-'}(${count})`;
                    }).filter(Boolean).join(' + '),
                    status: getOrderStatementDisplayStatus(o)
                });
            }
            for (const step of externalSteps) {
                if (step.supplierId !== selectedId) continue;
                if (!inRange(step.date)) continue;
                lines.push({
                    id: step.id,
                    date: step.date,
                    description: `حالة #${step.caseId} — ${step.patientName} (خطوة خارجية: ${step.stageName})`,
                    type: 'debit',
                    amount: step.agreedCost,
                    services: `خطوة خارجية (${step.units} وحدة)`,
                    status: 'مكتملة'
                });
            }
            for (const t of transactions) {
                if ((t.entityType !== 'supplier' && t.entityType) || t.type !== 'expense' || t.entityId !== selectedId) continue;
                if (!inRange(t.date)) continue;
                lines.push({ id: t.id, date: t.date.split('T')[0], description: `سداد — ${t.description || t.category || ''}`, type: 'credit', amount: t.amount });
            }
            for (const adj of adjustments) {
                if (adj.entity_type !== 'supplier' || adj.entity_id !== selectedId) continue;
                if (!inRange(adj.date)) continue;
                lines.push({ id: adj.id, date: adj.date, description: `تسوية — ${adj.reason || 'قيد محاسبي'}`, type: adj.type === 'charge' ? 'credit' : 'debit', amount: adj.amount });
            }
        }

        if (activeTab === 'designers') {
            for (const o of orders) {
                if (o.designerId !== selectedId || o.workflowType !== 'split') continue;
                const opDate = (o.accountingDeliveryDate || o.deliveryDate || o.createdAt || '').split('T')[0];
                if (!inRange(opDate)) continue;
                const designer = designers.find(d => d.id === o.designerId);
                const isSalaried = designer ? hasCustomPermission(designer, FIXED_SALARY_DESIGNER_PERMISSION) : false;
                if (isSalaried) continue;
                const price = getDesignerStatementAmount(o, showAllOrders);
                if (price === null) continue;
                lines.push({
                    id: o.id, date: opDate,
                    description: `حالة #${o.caseId || '—'} — ${o.patientName || '—'}`,
                    type: 'debit', amount: price,
                    services: ((o.items || []) as any[]).map(i => {
                        const count = Array.isArray(i.teethNumbers) && i.teethNumbers.length > 0 ? i.teethNumbers.length : 1;
                        return `${i.serviceType || '-'}(${count})`;
                    }).filter(Boolean).join(' + '),
                    status: getOrderStatementDisplayStatus(o)
                });
            }
            for (const t of transactions) {
                if ((t.entityType !== 'designer' && t.entityType) || t.type !== 'expense' || t.entityId !== selectedId) continue;
                if (!inRange(t.date)) continue;
                lines.push({ id: t.id, date: t.date.split('T')[0], description: `مدفوعات — ${t.description || t.category || ''}`, type: 'credit', amount: t.amount });
            }
            for (const adj of adjustments) {
                if (adj.entity_type !== 'designer' || adj.entity_id !== selectedId) continue;
                if (!inRange(adj.date)) continue;
                lines.push({ id: adj.id, date: adj.date, description: `تسوية — ${adj.reason || 'قيد محاسبي'}`, type: adj.type === 'charge' ? 'credit' : 'debit', amount: adj.amount });
            }
        }

        lines.sort((a, b) => {
            const byGroupDate = (a.redoSortDate || a.date).localeCompare(b.redoSortDate || b.date);
            return byGroupDate !== 0 ? byGroupDate : (a.redoGroup && a.redoGroup === b.redoGroup
                ? (a.redoStep ?? 0) - (b.redoStep ?? 0)
                : a.date.localeCompare(b.date));
        });
        let running = 0;
        return lines.map(l => {
            running += l.type === 'debit' ? l.amount : -l.amount;
            return { ...l, runningBalance: running };
        });
    }, [selectedId, activeTab, viewMode, orders, externalSteps, transactions, adjustments, doctorParentById, doctorById, designers, dateRange, showAllOrders, getDoctorStatementRedoDisplay]);

    // ─ Invoice lines (فاتورة شهرية) ─────────────────────────────────────────

    const invoiceData = useMemo(() => {
        if (!selectedId || viewMode !== 'invoice') return null;

        const { start: monthStart, end: monthEnd } = monthToRange(invoiceMonth);

        // Smart cutoff for payments:
        // We count payments that happened up to the END of the invoice month (or today if still in that month).
        // This way: if April was paid on May 5 and we're generating May's invoice,
        // the April payment IS counted → opening balance = 0 ✅ (not a "stale debt")
        const today = new Date().toISOString().split('T')[0];
        const paymentCutoff = monthEnd < today ? monthEnd : today; // min(monthEnd, today)

        // Opening balance = all orders BEFORE this month  -  all payments up to paymentCutoff
        let openingDebit = 0, openingCredit = 0;
        const monthOrders: Omit<StatementLineItem, 'runningBalance'>[] = [];

        if (activeTab === 'doctors') {
            for (const o of orders) {
                if (!isVisible(o, showAllOrders) || !o.doctorId) continue;
                const pid = doctorParentById.get(o.doctorId) || o.doctorId;
                if (pid !== selectedId) continue;
                const statDate = getOfficialStatementDate(o);
                if (statDate >= monthStart) continue;
                if (!showAllOrders && !isDoctorStatementIncluded(o)) continue;
                openingDebit += showAllOrders ? getDoctorOrderDisplayAmount(o) : getDoctorReceivableAmount(o);
            }
            for (const t of transactions) {
                if ((t.entityType !== 'doctor' && t.entityType) || t.type !== 'income') continue;
                const pid = doctorParentById.get(t.entityId || '') || t.entityId;
                if (pid !== selectedId) continue;
                const tDate = t.date.split('T')[0];
                if (tDate > paymentCutoff) continue;
                openingCredit += t.amount || 0;
            }
            for (const adj of adjustments) {
                if (adj.entity_type !== 'doctor') continue;
                const pid = doctorParentById.get(adj.entity_id) || adj.entity_id;
                if (pid !== selectedId) continue;
                if (adj.date >= monthStart) {
                    if (adj.date <= monthEnd) {
                        const isCharge = adj.type === 'charge';
                        monthOrders.push({ id: adj.id, date: adj.date,
                            description: adj.reason || (isCharge ? 'تسوية مدين' : 'تسوية دائن'),
                            type: isCharge ? 'debit' : 'credit', amount: isCharge ? adj.amount : -adj.amount });
                    }
                    continue;
                }
                if (adj.type === 'charge') openingDebit += adj.amount;
                else openingCredit += adj.amount;
            }

            for (const o of orders) {
                if (!isVisible(o, showAllOrders) || !o.doctorId) continue;
                const pid = doctorParentById.get(o.doctorId) || o.doctorId;
                if (pid !== selectedId) continue;
                const statDate = getOfficialStatementDate(o);
                if (statDate < monthStart || statDate > monthEnd) continue;
                if (!showAllOrders && !isDoctorStatementIncluded(o)) continue;
                const amount = showAllOrders ? getDoctorOrderDisplayAmount(o) : getDoctorReceivableAmount(o);
                const subDoc = o.doctorId !== selectedId ? doctorById.get(o.doctorId || '') : null;
                const redoDisplay = getDoctorStatementRedoDisplay(o);
                monthOrders.push({
                    id: o.id, date: statDate,
                    description: redoDisplay.description,
                    subName: subDoc?.name,
                    type: 'debit', amount,
                    services: ((o.items || []) as any[]).map(i => {
                        const count = Array.isArray(i.teethNumbers) && i.teethNumbers.length > 0 ? i.teethNumbers.length : 1;
                        return `${i.serviceType || '-'}(${count})`;
                    }).filter(Boolean).join(' + '),
                    status: redoDisplay.status,
                    redoGroup: redoDisplay.redoGroup,
                    redoStep: redoDisplay.redoStep,
                    redoSortDate: redoDisplay.redoSortDate,
                });
            }
        } else if (activeTab === 'suppliers') {
            for (const o of orders) {
                if (o.supplierId !== selectedId) continue;
                const opDate = getOfficialStatementDate(o);
                const designer = designers.find(d => d.id === o.designerId);
                const isSalaried = designer ? hasCustomPermission(designer, FIXED_SALARY_DESIGNER_PERMISSION) : false;
                const cost = getSupplierStatementAmount(o, isSalaried, showAllOrders);
                if (cost === null) continue;

                if (opDate < monthStart) {
                    openingDebit += cost;
                } else if (opDate <= monthEnd) {
                    monthOrders.push({
                        id: o.id, date: opDate,
                        description: `حالة #${o.caseId || '—'} — ${o.patientName || '—'}`,
                        type: 'debit', amount: cost,
                        services: ((o.items || []) as any[]).map(i => {
                            const count = Array.isArray(i.teethNumbers) && i.teethNumbers.length > 0 ? i.teethNumbers.length : 1;
                            return `${i.serviceType || '-'}(${count})`;
                        }).filter(Boolean).join(' + '),
                        status: getOrderStatementDisplayStatus(o),
                    });
                }
            }
            for (const step of externalSteps) {
                if (step.supplierId !== selectedId) continue;
                if (step.date < monthStart) {
                    openingDebit += step.agreedCost;
                } else if (step.date <= monthEnd) {
                    monthOrders.push({
                        id: step.id,
                        date: step.date,
                        description: `حالة #${step.caseId} — ${step.patientName} (خطوة خارجية: ${step.stageName})`,
                        type: 'debit',
                        amount: step.agreedCost,
                        services: `خطوة خارجية (${step.units} وحدة)`,
                        status: 'مكتملة'
                    });
                }
            }
            for (const t of transactions) {
                if ((t.entityType !== 'supplier' && t.entityType) || t.type !== 'expense' || t.entityId !== selectedId) continue;
                const tDate = t.date.split('T')[0];
                if (tDate > paymentCutoff) continue;
                openingCredit += t.amount || 0;
            }
            for (const adj of adjustments) {
                if (adj.entity_type !== 'supplier' || adj.entity_id !== selectedId) continue;
                if (adj.date < monthStart) {
                    if (adj.type === 'charge') openingCredit += adj.amount;
                    else openingDebit += adj.amount;
                }
            }
        } else if (activeTab === 'designers') {
            for (const o of orders) {
                if (o.designerId !== selectedId || o.workflowType !== 'split') continue;
                const opDate = (o.accountingDeliveryDate || o.deliveryDate || o.createdAt || '').split('T')[0];
                const designer = designers.find(d => d.id === o.designerId);
                const isSalaried = designer ? hasCustomPermission(designer, FIXED_SALARY_DESIGNER_PERMISSION) : false;
                if (isSalaried) continue;
                const price = getDesignerStatementAmount(o, showAllOrders);
                if (price === null) continue;

                if (opDate < monthStart) {
                    openingDebit += price;
                } else if (opDate <= monthEnd) {
                    monthOrders.push({
                        id: o.id, date: opDate,
                        description: `حالة #${o.caseId || '—'} — ${o.patientName || '—'}`,
                        type: 'debit', amount: price,
                        services: ((o.items || []) as any[]).map(i => {
                            const count = Array.isArray(i.teethNumbers) && i.teethNumbers.length > 0 ? i.teethNumbers.length : 1;
                            return `${i.serviceType || '-'}(${count})`;
                        }).filter(Boolean).join(' + '),
                        status: getOrderStatementDisplayStatus(o),
                    });
                }
            }
            for (const t of transactions) {
                if ((t.entityType !== 'designer' && t.entityType) || t.type !== 'expense' || t.entityId !== selectedId) continue;
                const tDate = t.date.split('T')[0];
                if (tDate > paymentCutoff) continue;
                openingCredit += t.amount || 0;
            }
            for (const adj of adjustments) {
                if (adj.entity_type !== 'designer' || adj.entity_id !== selectedId) continue;
                if (adj.date < monthStart) {
                    if (adj.type === 'charge') openingCredit += adj.amount;
                    else openingDebit += adj.amount;
                }
            }
        }

        monthOrders.sort((a, b) => {
            const byGroupDate = (a.redoSortDate || a.date).localeCompare(b.redoSortDate || b.date);
            return byGroupDate !== 0 ? byGroupDate : (a.redoGroup && a.redoGroup === b.redoGroup
                ? (a.redoStep ?? 0) - (b.redoStep ?? 0)
                : a.date.localeCompare(b.date));
        });

        const monthTotal = monthOrders.reduce((s, l) => s + l.amount, 0);
        const openingBalance = openingDebit - openingCredit;
        const totalDue = openingBalance + monthTotal;

        return { openingBalance, monthOrders, monthTotal, totalDue, monthStart, monthEnd };
    }, [selectedId, viewMode, activeTab, invoiceMonth, orders, externalSteps, transactions, adjustments, doctorParentById, doctorById, designers, showAllOrders, getDoctorStatementRedoDisplay]);

    // ─ Selected entity info ───────────────────────────────────────────────────

    const selectedEntity = useMemo(() => {
        if (!selectedId) return null;
        if (activeTab === 'doctors') return primaryDoctors.find(d => d.id === selectedId);
        if (activeTab === 'suppliers') return suppliers.find(s => s.id === selectedId);
        return designers.find(d => d.id === selectedId);
    }, [selectedId, activeTab, primaryDoctors, suppliers, designers]);

    const selectedSummary = useMemo(() => summaries.find(s => s.id === selectedId), [summaries, selectedId]);

    // ─ PDF / Print ────────────────────────────────────────────────────────────

    const handlePDF = useCallback(async () => {
        if (!selectedId || activeTab !== 'doctors') return;
        const doctor = primaryDoctors.find(d => d.id === selectedId);
        const result = statementService.calculateDoctorStatement(
            selectedId, orders as any[], transactions as any[], dateRange.start, dateRange.end, adjustments as any[], showAllOrders,
            allDoctors.filter(item => item.mergedInto === selectedId).map(item => item.id)
        );
        result.doctorName = doctor?.name;
        await generateDoctorStatementPDF(result, dateRange, DEFAULT_LAB_INFO);
    }, [selectedId, activeTab, primaryDoctors, orders, transactions, adjustments, dateRange, showAllOrders, allDoctors]);

    const handlePrint = useCallback(async () => {
        if (!selectedId || activeTab !== 'doctors') return;
        const doctor = primaryDoctors.find(d => d.id === selectedId);
        const result = statementService.calculateDoctorStatement(
            selectedId, orders as any[], transactions as any[], dateRange.start, dateRange.end, adjustments as any[], showAllOrders,
            allDoctors.filter(item => item.mergedInto === selectedId).map(item => item.id)
        );
        result.doctorName = doctor?.name;
        await generateDoctorStatementPDF(result, dateRange, DEFAULT_LAB_INFO, { print: true });
    }, [selectedId, activeTab, primaryDoctors, orders, transactions, adjustments, dateRange, showAllOrders, allDoctors]);

    const handleInvoicePDF = useCallback(async (print = false) => {
        if (!selectedId || !selectedEntity || !invoiceData) return;
        
        let type: 'doctor' | 'supplier' | 'designer';
        if (activeTab === 'doctors') type = 'doctor';
        else if (activeTab === 'suppliers') type = 'supplier';
        else type = 'designer';

        try {
            const identity = type === 'doctor' ? await getDoctorInvoiceIdentity({
                doctorId: selectedId, start: invoiceData.monthStart, end: invoiceData.monthEnd, monthly: true,
            }) : undefined;
            await generateMonthlyInvoicePDF(
                selectedEntity.name,
                type,
                invoiceMonth,
                invoiceData,
                DEFAULT_LAB_INFO,
                { print, identity }
            );
        } catch (error) {
            toast.error(error instanceof Error ? error.message : 'تعذر تصدير الفاتورة');
        }
    }, [selectedId, selectedEntity, activeTab, invoiceMonth, invoiceData, toast]);

    // ─ Tab config ─────────────────────────────────────────────────────────────

    const tabs = [
        { id: 'doctors' as TabType, label: 'الأطباء', icon: Users },
        { id: 'suppliers' as TabType, label: 'الموردين', icon: Factory },
        { id: 'designers' as TabType, label: 'المصممين', icon: Palette },
    ].filter(tab => tab.id === 'doctors' || showPayableStatements);

    const tabActiveClass = { doctors: 'bg-teal-600 text-white', suppliers: 'bg-indigo-600 text-white', designers: 'bg-amber-500 text-white' }[activeTab];
    const tabBadgeClass = { doctors: 'bg-teal-100 text-teal-700', suppliers: 'bg-indigo-100 text-indigo-700', designers: 'bg-amber-100 text-amber-700' }[activeTab];

    // ── Render ────────────────────────────────────────────────────────────────

    return (
        <div className="min-h-screen bg-slate-50 p-4 md:p-6" dir="rtl">
            {/* Header */}
            <div className="mb-6 flex items-center gap-3">
                <div className="p-2 bg-teal-600 rounded-xl shadow-lg shadow-teal-600/20">
                    <Receipt size={22} className="text-white" />
                </div>
                <div>
                    <h1 className="text-xl font-bold text-slate-900">كشوف الحسابات والفواتير</h1>
                    <p className="text-sm text-slate-500">{showPayableStatements ? 'أطباء · موردين · مصممين' : 'الأطباء'}</p>
                </div>
            </div>

            {/* Tabs */}
            <div className="flex flex-wrap gap-2 mb-5 bg-white border border-slate-200 p-1 rounded-2xl shadow-sm w-fit">
                {tabs.map(tab => {
                    const Icon = tab.icon;
                    const isActive = activeTab === tab.id;
                    const activeClass = { doctors: 'bg-teal-600', suppliers: 'bg-indigo-600', designers: 'bg-amber-500' }[tab.id];
                    return (
                        <button key={tab.id}
                            onClick={() => {
                                setSearchParams(prev => {
                                    const next = new URLSearchParams(prev);
                                    next.set('tab', tab.id);
                                    next.delete('id');
                                    return next;
                                });
                                setSearch('');
                            }}
                            className={clsx('flex items-center gap-2 px-4 py-2 rounded-xl text-sm font-semibold transition-all duration-200', isActive ? `${activeClass} text-white shadow-md` : 'text-slate-500 hover:text-slate-800 hover:bg-slate-50')}
                        >
                            <Icon size={16} /> {tab.label}
                        </button>
                    );
                })}
                {canViewCourierStatements(user?.role) && <Link to="/statements?tab=couriers"
                    className="rounded-xl px-4 py-2 text-sm font-semibold text-slate-600 hover:bg-slate-50">شركات الشحن</Link>}
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-5 gap-5">

                {/* ── Left: List ── */}
                <div className="lg:col-span-2 space-y-4">
                    {/* Filters */}
                    <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-4 space-y-3">
                        <div className="flex flex-wrap gap-1.5">
                            {[{ id: 'all', label: 'الكل' }, { id: 'currentMonth', label: 'هذا الشهر' }, { id: 'previousMonth', label: 'الشهر الماضي' }, { id: 'custom', label: 'مخصص' }].map(f => (
                                <button key={f.id} onClick={() => setTimeFilter(f.id as TimeFilter)}
                                    className={clsx('px-3 py-1 rounded-lg text-xs font-semibold transition-all', timeFilter === f.id ? `${tabActiveClass} shadow-sm` : 'bg-slate-100 text-slate-600 hover:bg-slate-200')}
                                >
                                    {f.label}
                                </button>
                            ))}
                        </div>
                        <AnimatePresence>
                            {timeFilter === 'custom' && (
                                <motion.div initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }} className="overflow-hidden">
                                    <div className="pt-1">
                                        <DateRangeField
                                            start={customRange.start}
                                            end={customRange.end}
                                            onChange={({ start, end }) => setCustomRange(p => ({ ...p, start, end }))}
                                            size="sm"
                                            // The preset pills above already cover these.
                                            presets={false}
                                        />
                                    </div>
                                </motion.div>
                            )}
                        </AnimatePresence>
                        <div className="relative">
                            <Search size={14} className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400" />
                            <input type="text" placeholder="بحث..." value={search} onChange={e => setSearch(e.target.value)}
                                className="w-full pr-9 pl-3 py-2 border border-slate-200 rounded-xl text-sm focus:outline-none focus:border-teal-400 focus:ring-1 focus:ring-teal-100"
                            />
                        </div>
                        <div className="flex items-center justify-between border-t border-slate-100 pt-3">
                            <span className="text-xs text-slate-500 font-semibold">حساب جميع الحالات (بما فيها غير المنتهية)</span>
                            <button
                                type="button"
                                onClick={() => setShowAllOrders(!showAllOrders)}
                                className={clsx(
                                    "relative inline-flex h-5 w-9 flex-shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none",
                                    showAllOrders ? "bg-teal-600" : "bg-slate-200"
                                )}
                            >
                                <span
                                    className={clsx(
                                        "pointer-events-none inline-block h-4 w-4 transform rounded-full bg-white shadow ring-0 transition duration-200 ease-in-out",
                                        showAllOrders ? "-translate-x-4" : "translate-x-0"
                                    )}
                                />
                            </button>
                        </div>
                    </div>

                    {/* Total card */}
                    <div className="bg-gradient-to-br from-slate-800 to-slate-900 rounded-2xl p-4 text-white shadow-lg">
                        <p className="text-xs text-slate-400 mb-1">إجمالي الرصيد المستحق</p>
                        <p className="text-2xl font-bold font-mono">{fmt(totalBalance)} <span className="text-sm text-slate-400">ج.م</span></p>
                        <p className="text-xs text-slate-500 mt-1">{filtered.length} {activeTab === 'doctors' ? 'طبيب' : activeTab === 'suppliers' ? 'مورد' : 'مصمم'}</p>
                    </div>

                    {/* Entity list */}
                    <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
                        {loading ? (
                            <div className="p-8 text-center text-slate-400 text-sm">جاري التحميل...</div>
                        ) : filtered.length === 0 ? (
                            <div className="p-8 text-center text-slate-400 text-sm">لا توجد نتائج</div>
                        ) : (
                            <div className="divide-y divide-slate-100 max-h-[calc(100vh-380px)] overflow-y-auto">
                                {[...filtered].sort((a, b) => b.balance - a.balance).map(entity => (
                                    <Link key={entity.id}
                                        to={`/statements?tab=${activeTab}${selectedId === entity.id ? '' : `&id=${entity.id}`}`}
                                        className={clsx('w-full text-right px-4 py-3 transition-all duration-150 hover:bg-slate-50 flex items-center justify-between gap-3 block', selectedId === entity.id && 'bg-teal-50 border-r-4 border-teal-500')}
                                    >
                                        <div className="flex-1 min-w-0">
                                            <div className="flex items-center gap-2">
                                                <span className="text-sm font-semibold text-slate-800 truncate">{entity.name}</span>
                                                {entity.code && <span className="text-[10px] text-slate-400 font-mono">{entity.code}</span>}
                                                {entity.isSalaried && <span className="text-[9px] bg-amber-100 text-amber-700 px-1.5 py-0.5 rounded-full font-semibold">مرتب ثابت</span>}
                                            </div>
                                            <div className="flex items-center gap-3 mt-0.5">
                                                <span className="text-[11px] text-slate-500">{entity.ordersCount} حالة</span>
                                                <span className="text-[11px] text-emerald-600 font-mono">دُفع {fmt(entity.totalPaid)}</span>
                                            </div>
                                        </div>
                                        <div className="text-left flex-shrink-0">
                                            <span className={clsx('text-sm font-bold font-mono', entity.balance > 0 ? 'text-red-600' : entity.balance < 0 ? 'text-emerald-600' : 'text-slate-400')}>
                                                {entity.balance > 0 ? '+' : ''}{fmt(entity.balance)}
                                            </span>
                                        </div>
                                    </Link>
                                ))}
                            </div>
                        )}
                    </div>
                </div>

                {/* ── Right: Detail ── */}
                <div className="lg:col-span-3">
                    <AnimatePresence mode="wait">
                        {selectedId && selectedEntity ? (
                            <motion.div key={selectedId} initial={{ opacity: 0, x: 20 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0 }} transition={{ duration: 0.2 }}
                                className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden"
                            >
                                {/* Detail header */}
                                <div className="flex items-start justify-between p-5 border-b border-slate-100">
                                    <div>
                                        <h2 className="text-lg font-bold text-slate-900">{selectedEntity.name}</h2>
                                        <span className={clsx('text-xs px-2 py-0.5 rounded-full font-semibold mt-1 inline-block', tabBadgeClass)}>
                                            {activeTab === 'doctors' ? 'طبيب' : activeTab === 'suppliers' ? 'مورد' : 'مصمم'}
                                        </span>
                                    </div>
                                    <div className="flex flex-wrap items-center gap-2">
                                        {activeTab === 'doctors' && viewMode === 'invoice'
                                            && invoiceMonth === new Intl.DateTimeFormat('sv-SE', { timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit' }).format(new Date()) && (
                                            <details className="rounded-xl border border-slate-200 p-2 text-xs">
                                                <summary className="cursor-pointer font-semibold">إضافة رسوم شحن</summary>
                                                <form className="mt-2 grid gap-2" onSubmit={async event => {
                                                    event.preventDefault();
                                                    if (savingShippingCharge) return;
                                                    const form = event.currentTarget;
                                                    const data = new FormData(form);
                                                    setSavingShippingCharge(true);
                                                    try {
                                                        await addDoctorShippingCharge(String(data.get('order')), Number(data.get('amount')));
                                                        setAdjustments(await financeService.getAdjustments());
                                                        form.reset();
                                                        toast.success('تم تسجيل رسوم الشحن على حساب الطبيب');
                                                    } catch (error) {
                                                        toast.error((error as { message?: string })?.message || 'تعذر تسجيل رسوم الشحن');
                                                    } finally { setSavingShippingCharge(false); }
                                                }}>
                                                    <label>الأوردر<select name="order" required className="block w-full rounded border p-1.5">
                                                        <option value="">اختر الأوردر</option>
                                                        {orders.filter(order => order.doctorId && (doctorParentById.get(order.doctorId) || order.doctorId) === selectedId
                                                            && getOfficialStatementDate(order).slice(0, 7) === invoiceMonth
                                                            && isDoctorStatementIncluded(order) && !adjustments.some(adj => adj.shipping_order_id === order.id))
                                                            .map(order => <option key={order.id} value={order.id}>{order.caseId} · {order.patientName}</option>)}
                                                    </select></label>
                                                    <label>المبلغ (ج.م)<input name="amount" required type="number" min="0.01" step="0.01" className="block w-full rounded border p-1.5" /></label>
                                                    <button disabled={savingShippingCharge} className="rounded bg-teal-700 px-2 py-1 text-white disabled:opacity-50">حفظ الرسوم</button>
                                                </form>
                                            </details>
                                        )}
                                        {user?.role === 'admin' && activeTab === 'suppliers' && suppliers.some(supplier => supplier.id === selectedId && supplier.supplierType === 'external_lab') && (
                                            <Link to={`/production/external?supplier=${encodeURIComponent(selectedId)}`} className="rounded-xl border border-indigo-200 px-3 py-2 text-xs font-semibold text-indigo-800">
                                                مراجعة أسعار الخراطة والفينش
                                            </Link>
                                        )}
                                        {/* View mode toggle (all tabs) */}
                                        <div className="flex bg-slate-100 rounded-xl p-1">
                                            <button onClick={() => setViewMode('statement')}
                                                className={clsx('px-3 py-1.5 rounded-lg text-xs font-semibold transition-all flex items-center gap-1.5', viewMode === 'statement' ? 'bg-white shadow-sm text-slate-800' : 'text-slate-500 hover:text-slate-700')}
                                            >
                                                <FileText size={12} /> كشف حساب
                                            </button>
                                            <button onClick={() => setViewMode('invoice')}
                                                className={clsx(
                                                    'px-3 py-1.5 rounded-lg text-xs font-semibold transition-all flex items-center gap-1.5',
                                                    viewMode === 'invoice' 
                                                        ? (activeTab === 'doctors' ? 'bg-teal-600 text-white shadow-sm' : activeTab === 'suppliers' ? 'bg-indigo-600 text-white shadow-sm' : 'bg-amber-500 text-white shadow-sm')
                                                        : 'text-slate-500 hover:text-slate-700'
                                                )}
                                            >
                                                <Receipt size={12} /> فاتورة شهرية
                                            </button>
                                        </div>

                                        {/* PDF/Print buttons depending on viewMode */}
                                        {viewMode === 'invoice' ? (
                                            <>
                                                <button onClick={() => handleInvoicePDF(true)} className="flex items-center gap-1.5 px-3 py-1.5 border border-slate-200 rounded-xl text-xs font-semibold text-slate-600 hover:bg-slate-50 transition-colors">
                                                    <Printer size={13} /> طباعة
                                                </button>
                                                <button onClick={() => handleInvoicePDF(false)} className={clsx('flex items-center gap-1.5 px-3 py-1.5 text-white rounded-xl text-xs font-semibold hover:opacity-90 transition-colors shadow-sm', activeTab === 'doctors' ? 'bg-teal-600' : activeTab === 'suppliers' ? 'bg-indigo-600' : 'bg-amber-500')}>
                                                    <FileDown size={13} /> PDF
                                                </button>
                                            </>
                                        ) : (
                                            activeTab === 'doctors' && (
                                                <>
                                                    <button onClick={handlePrint} className="flex items-center gap-1.5 px-3 py-1.5 border border-slate-200 rounded-xl text-xs font-semibold text-slate-600 hover:bg-slate-50 transition-colors">
                                                        <Printer size={13} /> طباعة
                                                    </button>
                                                    <button onClick={handlePDF} className="flex items-center gap-1.5 px-3 py-1.5 bg-teal-600 text-white rounded-xl text-xs font-semibold hover:bg-teal-700 transition-colors shadow-sm">
                                                        <FileDown size={13} /> PDF
                                                    </button>
                                                </>
                                            )
                                        )}
                                        <button onClick={() => setSelectedId(null)} className="p-1.5 hover:bg-slate-100 rounded-lg transition-colors">
                                            <X size={16} className="text-slate-400" />
                                        </button>
                                    </div>
                                </div>

                                {/* ── INVOICE MODE ── */}
                                {viewMode === 'invoice' && invoiceData && (
                                    <>
                                        {/* Month navigator */}
                                        <div className={clsx('flex items-center justify-between px-5 py-3 border-b', activeTab === 'doctors' ? 'bg-teal-50 border-teal-100' : activeTab === 'suppliers' ? 'bg-indigo-50 border-indigo-100' : 'bg-amber-50 border-amber-100')}>
                                            <button onClick={() => setInvoiceMonth(prevMonth(invoiceMonth))} className={clsx('p-1.5 rounded-lg transition-colors', activeTab === 'doctors' ? 'hover:bg-teal-100 text-teal-600' : activeTab === 'suppliers' ? 'hover:bg-indigo-100 text-indigo-600' : 'hover:bg-amber-100 text-amber-600')}>
                                                <ChevronRight size={18} />
                                            </button>
                                            <div className="text-center">
                                                <p className={clsx('text-sm font-bold', activeTab === 'doctors' ? 'text-teal-800' : activeTab === 'suppliers' ? 'text-indigo-800' : 'text-amber-800')}>{monthLabel(invoiceMonth)}</p>
                                                <p className={clsx('text-[10px]', activeTab === 'doctors' ? 'text-teal-500' : activeTab === 'suppliers' ? 'text-indigo-500' : 'text-amber-500')}>{invoiceData.monthStart} → {invoiceData.monthEnd}</p>
                                            </div>
                                            <button onClick={() => setInvoiceMonth(nextMonth(invoiceMonth))} className={clsx('p-1.5 rounded-lg transition-colors', activeTab === 'doctors' ? 'hover:bg-teal-100 text-teal-600' : activeTab === 'suppliers' ? 'hover:bg-indigo-100 text-indigo-600' : 'hover:bg-amber-100 text-amber-600')}>
                                                <ChevronLeft size={18} />
                                            </button>
                                        </div>

                                        {/* Total Due Summary Card */}
                                        <div className={clsx('mx-4 mt-4 p-4 rounded-2xl flex items-center justify-between text-white shadow-md', activeTab === 'doctors' ? 'bg-teal-700 shadow-teal-700/10' : activeTab === 'suppliers' ? 'bg-indigo-700 shadow-indigo-700/10' : 'bg-amber-600 shadow-amber-600/10')}>
                                            <div>
                                                <p className="text-xs text-white/85 font-semibold">إجمالي المبلغ المطلوب للمطالبة</p>
                                                <p className="text-[10px] text-white/70 mt-0.5">{invoiceData.monthStart} ⟵ {invoiceData.monthEnd}</p>
                                            </div>
                                            <div className="text-left font-mono">
                                                <p className="text-2xl font-black">{fmt(invoiceData.totalDue)} <span className="text-xs font-bold">ج.م</span></p>
                                            </div>
                                        </div>

                                        {/* Opening balance */}
                                        {invoiceData.openingBalance !== 0 && (
                                            <div className={clsx('mx-4 mt-4 px-4 py-3 rounded-xl flex items-center justify-between text-sm', invoiceData.openingBalance > 0 ? 'bg-red-50 border border-red-100' : 'bg-emerald-50 border border-emerald-100')}>
                                                <span className={clsx('font-semibold', invoiceData.openingBalance > 0 ? 'text-red-700' : 'text-emerald-700')}>
                                                    {invoiceData.openingBalance > 0 
                                                        ? (activeTab === 'doctors' ? 'رصيد مدين من الفترة السابقة' : 'رصيد مستحق لهم من الفترة السابقة') 
                                                        : (activeTab === 'doctors' ? 'رصيد دائن من الفترة السابقة' : 'رصيد مدفوع مقدماً من الفترة السابقة')}
                                                </span>
                                                <span className={clsx('font-bold font-mono text-base', invoiceData.openingBalance > 0 ? 'text-red-600' : 'text-emerald-600')}>
                                                    {invoiceData.openingBalance > 0 ? '+' : ''}{fmt(invoiceData.openingBalance)} ج.م
                                                </span>
                                            </div>
                                        )}

                                        {/* Invoice cases table */}
                                        <div className="overflow-auto max-h-[calc(100vh-500px)] mt-4">
                                            {invoiceData.monthOrders.length === 0 ? (
                                                <div className="p-10 text-center text-slate-400 text-sm">لا توجد حالات في {monthLabel(invoiceMonth)}</div>
                                            ) : (
                                                <table className="w-full text-sm">
                                                    <thead className="sticky top-0 bg-slate-800 text-white z-10">
                                                        <tr>
                                                            <th className="text-right px-4 py-2.5 text-xs font-semibold">الحالة / المريض</th>
                                                            <th className="px-3 py-2.5 text-xs font-semibold text-center">التاريخ</th>
                                                            <th className="px-3 py-2.5 text-xs font-semibold text-center">المبلغ</th>
                                                        </tr>
                                                    </thead>
                                                    <tbody className="divide-y divide-slate-100">
                                                        {invoiceData.monthOrders.map((line, i) => (
                                                            <tr key={line.id + i} className={clsx('hover:bg-slate-50', i % 2 !== 0 && 'bg-slate-50/50')}>
                                                                <td className="px-4 py-2.5">
                                                                    <div className="font-medium text-slate-800 text-xs">{line.description}</div>
                                                                    {line.subName && <div className="text-[10px] text-indigo-500 font-semibold mt-0.5">📍 {line.subName}</div>}
                                                                    {line.services && <div className="text-[10px] text-slate-400 mt-0.5">{line.services}</div>}
                                                                </td>
                                                                <td className="px-3 py-2.5 text-center text-[11px] text-slate-500 font-mono" dir="ltr">{formatAppDate(line.date)}</td>
                                                                <td className="px-3 py-2.5 text-center font-mono text-xs font-semibold text-slate-800">{fmt(line.amount)}</td>
                                                            </tr>
                                                        ))}
                                                    </tbody>
                                                    <tfoot>
                                                        <tr className="bg-slate-100">
                                                            <td className="px-4 py-2.5 text-xs font-bold text-slate-700">إجمالي الشهر</td>
                                                            <td />
                                                            <td className="px-3 py-2.5 text-center font-mono text-sm font-bold text-slate-800">{fmt(invoiceData.monthTotal)}</td>
                                                        </tr>
                                                        {invoiceData.openingBalance !== 0 && (
                                                            <tr className="bg-slate-200">
                                                                <td className="px-4 py-2 text-xs font-bold text-slate-600">رصيد سابق</td>
                                                                <td />
                                                                <td className={clsx('px-3 py-2 text-center font-mono text-xs font-bold', invoiceData.openingBalance > 0 ? 'text-red-600' : 'text-emerald-600')}>
                                                                    {invoiceData.openingBalance > 0 ? '+' : ''}{fmt(invoiceData.openingBalance)}
                                                                </td>
                                                            </tr>
                                                        )}
                                                        <tr className={clsx('text-white', activeTab === 'doctors' ? 'bg-teal-700' : activeTab === 'suppliers' ? 'bg-indigo-700' : 'bg-amber-600')}>
                                                            <td className="px-4 py-3 text-sm font-bold">الإجمالي المستحق</td>
                                                            <td />
                                                            <td className="px-3 py-3 text-center font-mono text-base font-bold">{fmt(invoiceData.totalDue)} ج.م</td>
                                                        </tr>
                                                    </tfoot>
                                                </table>
                                            )}
                                        </div>
                                        {selectedBillingSettings && (
                                            <div className="px-5 py-2 border-t border-slate-100 text-[10px] text-slate-400 flex items-center gap-2">
                                                <Calendar size={10} />
                                                نظام السداد: {selectedBillingSettings.billingMode === 'monthly_cycle' ? 'شهري' : 'بالفاتورة'}
                                                {selectedBillingSettings.billingDay && ` · يوم الاستحقاق: ${selectedBillingSettings.billingDay}`}
                                            </div>
                                        )}
                                    </>
                                )}

                                {/* ── STATEMENT MODE ── */}
                                {viewMode === 'statement' && (
                                    <>
                                        {/* Summary cards */}
                                        {selectedSummary && (
                                            <div className="grid grid-cols-3 gap-3 p-4 bg-slate-50 border-b border-slate-100">
                                                <div className="bg-white rounded-xl border border-slate-200 p-3 text-center">
                                                    <p className="text-[10px] text-slate-400 font-semibold mb-1">{activeTab === 'doctors' ? 'إجمالي الحالات' : 'إجمالي العمل'}</p>
                                                    <p className="text-base font-bold text-slate-800 font-mono">{fmt(selectedSummary.totalWork)}</p>
                                                </div>
                                                <div className="bg-white rounded-xl border border-slate-200 p-3 text-center">
                                                    <p className="text-[10px] text-slate-400 font-semibold mb-1">{activeTab === 'doctors' ? 'المدفوع' : 'المسدَّد'}</p>
                                                    <p className="text-base font-bold text-emerald-600 font-mono">{fmt(selectedSummary.totalPaid)}</p>
                                                </div>
                                                <div className={clsx('rounded-xl border p-3 text-center', selectedSummary.balance > 0 ? 'bg-red-50 border-red-200' : selectedSummary.balance < 0 ? 'bg-emerald-50 border-emerald-200' : 'bg-white border-slate-200')}>
                                                    <p className="text-[10px] text-slate-400 font-semibold mb-1">الرصيد</p>
                                                    <p className={clsx('text-base font-bold font-mono', selectedSummary.balance > 0 ? 'text-red-600' : selectedSummary.balance < 0 ? 'text-emerald-600' : 'text-slate-400')}>
                                                        {selectedSummary.balance > 0 ? '+' : ''}{fmt(selectedSummary.balance)}
                                                    </p>
                                                </div>
                                            </div>
                                        )}

                                        {/* Statement table */}
                                        <div className="overflow-auto max-h-[calc(100vh-380px)]">
                                            {statementLines.length === 0 ? (
                                                <div className="p-10 text-center text-slate-400 text-sm">لا توجد حركات في هذه الفترة</div>
                                            ) : (
                                                <table className="w-full text-sm">
                                                    <thead className="sticky top-0 bg-slate-800 text-white z-10">
                                                        <tr>
                                                            <th className="text-right px-4 py-2.5 text-xs font-semibold">البيان</th>
                                                            <th className="px-3 py-2.5 text-xs font-semibold text-center">التاريخ</th>
                                                            <th className="px-3 py-2.5 text-xs font-semibold text-center">{activeTab === 'doctors' ? 'مدين' : 'عمل'}</th>
                                                            <th className="px-3 py-2.5 text-xs font-semibold text-center">{activeTab === 'doctors' ? 'دائن' : 'سداد'}</th>
                                                            <th className="px-3 py-2.5 text-xs font-semibold text-center">الرصيد</th>
                                                        </tr>
                                                    </thead>
                                                    <tbody className="divide-y divide-slate-100">
                                                        {statementLines.map((line, i) => (
                                                            <tr key={line.id + i} className={clsx('hover:bg-slate-50 transition-colors', i % 2 !== 0 && 'bg-slate-50/50')}>
                                                                <td className="px-4 py-2.5">
                                                                    <div className="font-medium text-slate-800 text-xs">{line.description}</div>
                                                                    {line.subName && <div className="text-[10px] text-indigo-500 font-semibold mt-0.5">📍 {line.subName}</div>}
                                                                    {line.services && <div className="text-[10px] text-slate-400 mt-0.5">{line.services}</div>}
                                                                    {/* Status badge — shown for all orders that have a status */}
                                                                    {line.status && (() => {
                                                                        const key = (line.status || '').trim().toLowerCase();
                                                                        const badge = STATUS_BADGE[key];
                                                                        return badge
                                                                            ? <span className={`mt-1 inline-block text-[9px] px-1.5 py-0.5 rounded-full font-bold ${badge.cls}`}>{badge.label}</span>
                                                                            : <span className="mt-1 inline-block text-[9px] px-1.5 py-0.5 rounded-full font-bold bg-slate-100 text-slate-500">{line.status}</span>;
                                                                    })()}
                                                                </td>
                                                                <td className="px-3 py-2.5 text-center text-[11px] text-slate-500 font-mono" dir="ltr">{formatAppDate(line.date)}</td>
                                                                <td className="px-3 py-2.5 text-center font-mono text-xs">
                                                                    {line.type === 'debit' ? <span className="text-red-600 font-semibold">{fmt(line.amount)}</span> : <span className="text-slate-300">—</span>}
                                                                </td>
                                                                <td className="px-3 py-2.5 text-center font-mono text-xs">
                                                                    {line.type === 'credit' ? <span className="text-emerald-600 font-semibold">{fmt(line.amount)}</span> : <span className="text-slate-300">—</span>}
                                                                </td>
                                                                <td className={clsx('px-3 py-2.5 text-center font-mono text-xs font-bold', line.runningBalance > 0 ? 'text-red-600' : line.runningBalance < 0 ? 'text-emerald-600' : 'text-slate-400')}>
                                                                    {fmt(line.runningBalance)}
                                                                </td>
                                                            </tr>
                                                        ))}
                                                    </tbody>
                                                    <tfoot>
                                                        <tr className="bg-slate-800 text-white">
                                                            <td className="px-4 py-3 text-xs font-bold">الإجمالي</td>
                                                            <td />
                                                            <td className="px-3 py-3 text-center font-mono text-xs font-bold text-red-300">{fmt(statementLines.filter(l => l.type === 'debit').reduce((s, l) => s + l.amount, 0))}</td>
                                                            <td className="px-3 py-3 text-center font-mono text-xs font-bold text-emerald-300">{fmt(statementLines.filter(l => l.type === 'credit').reduce((s, l) => s + l.amount, 0))}</td>
                                                            <td className={clsx('px-3 py-3 text-center font-mono text-sm font-bold', (selectedSummary?.balance ?? 0) > 0 ? 'text-red-300' : 'text-emerald-300')}>{fmt(selectedSummary?.balance ?? 0)}</td>
                                                        </tr>
                                                    </tfoot>
                                                </table>
                                            )}
                                        </div>
                                    </>
                                )}
                            </motion.div>
                        ) : (
                            <motion.div key="empty" initial={{ opacity: 0 }} animate={{ opacity: 1 }}
                                className="bg-white rounded-2xl border border-dashed border-slate-200 h-64 flex flex-col items-center justify-center gap-3 text-slate-400"
                            >
                                <Receipt size={40} className="text-slate-200" />
                                <p className="text-sm">اختر {activeTab === 'doctors' ? 'طبيباً' : activeTab === 'suppliers' ? 'مورداً' : 'مصمماً'} لعرض كشف حسابه</p>
                            </motion.div>
                        )}
                    </AnimatePresence>
                </div>
            </div>
        </div>
    );
}
