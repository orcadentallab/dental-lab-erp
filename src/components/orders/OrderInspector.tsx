import { useEffect, useState } from 'react';
import {
    AlertTriangle, Archive, ArrowRight, AtSign, Bookmark, CalendarClock, CheckCircle2, ChevronDown, ChevronUp, Copy,
    Edit3, ExternalLink, Eye, EyeOff, FileText, History, Image as ImageIcon, Link2, Lock,
    MessageCircle, MoreHorizontal, Package, PenTool, PlusCircle, Send, Stethoscope, Trash2, Upload, Wrench, X,
} from 'lucide-react';
import { db, type Doctor, type Order, type OrderEvent, type OrderHistoryEntry, type OrderIssue, type Supplier, type User } from '../../services/db';
import { ensureAbsoluteUrl } from '../../lib/urlUtils';
import { getEffectiveIssueState, getEffectiveOrderDisplayStatus, getEffectiveProductionStatus } from '../../constants/orderLifecycle';
import { ISSUE_STATE_LABELS_AR, PRODUCTION_STATUSES, PRODUCTION_STATUS_LABELS_AR } from '../../constants/workflow';
import { ORDER_EDIT_REASON_LABELS_AR } from '../../constants/orderEditReasons';
import { adminOverrideProductionStatus } from '../../services/supabase/orderWorkflow';
import { checkIsLate, getStatusText } from '../../utils/orderUtils';
import { filterVisibleOrderComments } from '../../utils/orderDisplay';
import { buildExternalLabMessage } from '../../utils/externalLabWhatsApp';
import WorkflowActionBar from './WorkflowActionBar';
import { MiniFdiChart } from './MiniFdiChart';
import { OrderStageStepper } from './OrderStageStepper';
import { DoctorCaseChat } from '../doctors/CaseDoctorChat';
import { doctorPortalService } from '../../services/doctorPortalService';
import { doctorPasswordService } from '../../services/auth/doctorPasswordService';
import { ConfirmDialog } from '../ui/ConfirmDialog';
import { useToast } from '../../context/ToastContext';

export interface OrderInspectorProps {
    order: Order | null;
    filteredOrders: Order[];
    doctors: Doctor[];
    suppliers: Supplier[];
    users: User[];
    userRole?: string;
    unreadChatCount?: number;
    relatedOrders?: Order[];
    onSelectOrder: (orderId: string) => void;
    onMobileBack?: () => void;
    onEdit: (order: Order) => void;
    onDelete?: (order: Order, reason?: string) => Promise<void>;
    onExportInvoice?: (order: Order) => void;
    onStatusChange: (id: string, status: Order['status'] | 'same', context?: Record<string, unknown>) => void;
    onRedo?: (order: Order) => void;
    onOpenDesignLink?: (order: Order) => void;
    onOpenAccept?: (order: Order) => void;
    onAddComment?: (orderId: string, text: string, mentionedUserIds?: string[]) => Promise<void>;
    onArchiveToggle?: (order: Order) => Promise<void>;
    onAdminJump?: (order: Order) => void;
    hideFinancials?: boolean;
    onToggleHideFinancials?: () => void;
    initialTab?: DesktopTab;
}

const EVENT_LABELS: Record<string, string> = {
    mistaken_order_voided: 'تم إبطال أوردر أُنشئ بالغلط',
    order_created: 'تم إنشاء الأوردر',
    production_status_changed: 'تم تغيير حالة الأوردر',
    try_in_started: 'بدأت مرحلة Try-In',
    try_in_approved: 'تمت الموافقة على Try-In',
    try_in_adjustment_requested: 'تم طلب تعديل Try-In',
    order_ready: 'الأوردر جاهز',
    order_delivered: 'تم تسليم الأوردر',
    delivery_route_changed: 'تم تغيير مسار التسليم',
    converted_to_external_lab: 'تم التحويل إلى معمل خارجي',
    issue_reported: 'تم تسجيل مشكلة',
    remake_requested: 'تم طلب إعادة',
    rejection_requested: 'تم تسجيل رفض',
    financial_adjustment_requested: 'تم طلب تسوية مالية',
    financial_adjustment_approved: 'تم اعتماد تسوية مالية',
    payment_allocated: 'تم توزيع دفعة',
    manual_allocation_override: 'تعديل يدوي في توزيع الدفع',
    order_closed: 'تم إغلاق الأوردر',
    order_reopened: 'تم إعادة فتح الأوردر',
    issue_state_corrected: 'تم تصحيح حالة المشكلة',
    delivery_date_repaired: 'تم تصحيح تاريخ التسليم',
    stage_started: 'بدء مرحلة إنتاج',
    stage_completed: 'اكتمال مرحلة إنتاج',
    stage_failed: 'رسوب في مرحلة إنتاج',
    stage_blocked: 'تعطّل مرحلة إنتاج',
    delivery_type_changed: 'تم تغيير نوع التسليم',
    delivery_date_changed: 'تم تغيير تاريخ التسليم',
    delivery_reverted: 'تم التراجع عن التسليم',
    order_edit_applied: 'تم تطبيق تعديل على الأوردر',
    order_edit_proposed: 'تم اقتراح تعديل على الأوردر',
    order_edit_approved: 'تمت الموافقة على التعديل',
    order_edit_rejected: 'تم رفض التعديل المقترح',
    waiting_on_doctor_started: 'بانتظار رد الطبيب',
    waiting_on_doctor_ended: 'تم استلام رد الطبيب',
    new_scan_requested: 'تم طلب سكان جديد',
    new_scan_received: 'تم استلام السكان الجديد',
    try_in_sent: 'تم إرسال البروفة (Try-In)',
    try_in_ready: 'البروفة جاهزة (Try-In)',
    final_ready: 'الحالة جاهزة نهائياً',
    final_delivered: 'تم التسليم النهائي',
    finalization_started: 'بدأت مرحلة التجهيز النهائي',
    patient_name_changed: 'تم تعديل اسم المريض',
    stl_url_changed: 'تم تحديث رابط STL',
    images_url_changed: 'تم تحديث رابط الصور',
    urgency_changed: 'تم تغيير حالة الاستعجال',
    priority_changed: 'تم تغيير الأولوية',
    supplier_changed: 'تم تغيير المعمل الخارجي',
    designer_changed: 'تم تغيير المصمم',
    issue_state_changed: 'تم تغيير حالة المشكلة',
    case_returned: 'تم إرجاع الحالة',
    case_rejected: 'تم رفض الحالة',
    case_cancelled: 'تم إلغاء الحالة',
    case_held: 'تم تعليق الحالة',
    case_resumed: 'تم استئناف الحالة',
    order_field_changed: 'تم تعديل بيانات الأوردر',
};

const ROLE_LABELS: Record<string, string> = {
    admin: 'مدير',
    accountant: 'محاسب',
    representative: 'مندوب',
    designer: 'مصمم',
    lab: 'معمل خارجي',
    doctor: 'طبيب',
    technician: 'فني معمل',
    production_manager: 'مدير إنتاج',
    coordinator: 'منسق عام',
};

const FIELD_LABELS: Record<string, string> = {
    status: 'الحالة العامة',
    technician_status: 'حالة الفني',
    design_status: 'حالة التصميم',
    design_url: 'رابط التصميم',
    patient_name: 'اسم المريض',
    cost: 'تكلفة المعمل',
    total_price: 'إجمالي السعر',
    design_price: 'تكلفة التصميم',
    discount: 'الخصم',
    delivery_date: 'تاريخ التسليم',
    priority: 'الأولوية',
    delivery_type: 'نوع التسليم',
    doctor_id: 'الطبيب المعالج',
    supplier_id: 'المورد / المعمل الخارجي',
    designer_id: 'المصمم',
    is_redo: 'طلب إعادة العمل',
    instructions: 'التعليمات',
    shade: 'اللون (Shade)',
    stl_url: 'رابط STL',
    images_url: 'الصور السريرية',
    branch_name: 'الفرع',
    representative_id: 'المندوب',
    production_status: 'مرحلة الإنتاج',
    issue_state: 'حالة المشكلة',
    lab_cost: 'تكلفة المعمل',
    designer_cost: 'تكلفة المصمم',
};

const HISTORY_ACTION_LABELS: Record<string, string> = {
    CREATE: 'تم إنشاء الأوردر',
    UPDATE: 'تعديل بيانات الأوردر',
    DELETE: 'حذف الأوردر',
    STATUS_CHANGE: 'تغيير حالة الأوردر',
};

const REASON_LABEL_ENTRIES: Record<string, string> = ORDER_EDIT_REASON_LABELS_AR;

function formatLogValue(val?: string | null): string {
    if (!val) return '';
    if (Object.prototype.hasOwnProperty.call(REASON_LABEL_ENTRIES, val)) {
        return REASON_LABEL_ENTRIES[val];
    }
    if (val === 'Final') return 'نهائي';
    if (val === 'TryIn') return 'بروفة (Try-In)';
    if (val === 'Urgent') return 'طارئ';
    if (val === 'Normal') return 'عادي';
    const mapped = getStatusText(val);
    return mapped && mapped !== val ? mapped : val;
}

function formatDateTime(iso?: string | null): string {
    if (!iso) return '—';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso.slice(0, 16);
    const datePart = `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()}`;
    const timePart = d.toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' });
    return `${datePart} · ${timePart}`;
}

type DesktopTab = 'details' | 'comments' | 'chat' | 'history';
type MobileTab = 'summary' | 'comms' | 'history';

function formatShortDate(iso?: string | null): string {
    if (!iso) return '—';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso.slice(0, 10);
    return `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}`;
}

export function OrderInspector({
    order,
    filteredOrders,
    doctors,
    suppliers,
    users,
    userRole,
    unreadChatCount = 0,
    relatedOrders = [],
    onSelectOrder,
    onMobileBack,
    onEdit,
    onDelete,
    onExportInvoice,
    onStatusChange,
    onRedo,
    onOpenDesignLink,
    onOpenAccept,
    onAddComment,
    onArchiveToggle,
    hideFinancials: controlledHideFinancials,
    onToggleHideFinancials,
    initialTab,
}: OrderInspectorProps) {
    const { showToast } = useToast();
    const [desktopTab, setDesktopTab] = useState<DesktopTab>(initialTab || 'details');
    const [mobileTab, setMobileTab] = useState<MobileTab>(initialTab === 'comments' ? 'comms' : 'summary');
    const [internalHideFinancials, setInternalHideFinancials] = useState(false);
    const hideFinancials = controlledHideFinancials ?? internalHideFinancials;
    const toggleHideFinancials = onToggleHideFinancials ?? (() => setInternalHideFinancials(v => !v));
    const [whatsAppPreview, setWhatsAppPreview] = useState<string | null>(null);
    const [commentText, setCommentText] = useState('');
    const [mentionedUserIds, setMentionedUserIds] = useState<string[]>([]);
    const [mentionQuery, setMentionQuery] = useState<string | null>(null);
    const [submittingComment, setSubmittingComment] = useState(false);
    const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
    const [deleteReason, setDeleteReason] = useState('');
    const [deleting, setDeleting] = useState(false);
    const [showAdminMenu, setShowAdminMenu] = useState(false);
    const [hasPortalAccount, setHasPortalAccount] = useState<boolean | null>(null);
    const [inviteUrl, setInviteUrl] = useState<string | null>(null);
    const [creatingInvite, setCreatingInvite] = useState(false);
    const [timelineEvents, setTimelineEvents] = useState<OrderEvent[]>([]);
    const [historyEntries, setHistoryEntries] = useState<OrderHistoryEntry[]>([]);
    const [orderIssues, setOrderIssues] = useState<OrderIssue[]>([]);
    const [designRevisions, setDesignRevisions] = useState<{
        id: string;
        orderId: string;
        revisionNo: number;
        submittedBy: string | null;
        submittedAt: string | null;
        createdAt: string;
    }[]>([]);
    const [historyLoading, setHistoryLoading] = useState(false);

    const isAdmin = userRole === 'admin';
    const isDesigner = userRole === 'designer';

    useEffect(() => {
        if (initialTab) {
            setDesktopTab(initialTab);
            if (initialTab === 'comments') setMobileTab('comms');
        }
    }, [initialTab]);

    useEffect(() => {
        setWhatsAppPreview(null);
        setShowAdminMenu(false);
        setInviteUrl(null);
        setHasPortalAccount(null);
        setMentionQuery(null);
        setMentionedUserIds([]);
    }, [order?.id]);

    useEffect(() => {
        if (!order?.id) return;
        let active = true;
        setHistoryLoading(true);
        Promise.all([
            db.getOrderTimeline(order.id).catch(() => []),
            db.getOrderHistory(order.id).catch(() => []),
            db.getOrderIssuesByOrder(order.id).catch(() => []),
            db.getOrderDesignRevisions(order.id).catch(() => []),
        ]).then(([events, hist, issues, revs]) => {
            if (!active) return;
            setTimelineEvents(events);
            setHistoryEntries(hist);
            setOrderIssues(issues);
            setDesignRevisions(revs);
        }).finally(() => {
            if (active) setHistoryLoading(false);
        });
        return () => { active = false; };
    }, [order?.id]);

    useEffect(() => {
        if (!order?.id) return;
        let active = true;
        doctorPortalService.caseChatRecipients(order.id)
            .then(accounts => {
                if (active) setHasPortalAccount(accounts.length > 0);
            })
            .catch(() => {
                if (active) setHasPortalAccount(false);
            });
        return () => { active = false; };
    }, [order?.id]);

    const curIdx = order ? filteredOrders.findIndex(o => o.id === order.id) : -1;

    const stepOrder = (delta: number) => {
        if (!filteredOrders.length) return;
        const nextIdx = Math.max(0, Math.min(filteredOrders.length - 1, (curIdx === -1 ? 0 : curIdx) + delta));
        if (filteredOrders[nextIdx]) {
            onSelectOrder(filteredOrders[nextIdx].id);
        }
    };

    useEffect(() => {
        const onKeyDown = (e: KeyboardEvent) => {
            const tag = (document.activeElement?.tagName || '').toUpperCase();
            if (['INPUT', 'TEXTAREA', 'SELECT'].includes(tag)) return;
            if (document.querySelector('dialog[open]')) return;
            if (e.key === 'ArrowDown') {
                e.preventDefault();
                stepOrder(1);
            } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                stepOrder(-1);
            }
        };
        window.addEventListener('keydown', onKeyDown);
        return () => window.removeEventListener('keydown', onKeyDown);
    });

    if (!order) {
        return (
            <div className="flex-1 flex flex-col items-center justify-center text-sm text-[#78a0a5] bg-white rounded-2xl border border-[#dce1e6] p-8 text-center">
                <Package size={32} className="mb-2 text-[#6ba9dc]" />
                <p className="font-bold text-[#1f2e3c]">اختر أوردر من القائمة لعرض التفاصيل</p>
                <p className="text-xs mt-1">يمكنك التنقل بالأسهم ↑ و ↓</p>
            </div>
        );
    }

    const resolvedDoctor = doctors.find(d => d.id === order.doctorId);
    const parentDoctor = resolvedDoctor?.parentId ? doctors.find(d => d.id === resolvedDoctor.parentId) : undefined;
    const doctorDisplayName = parentDoctor ? parentDoctor.name : (resolvedDoctor?.name || 'طبيب غير محدد');
    const performingDoctorName = parentDoctor ? resolvedDoctor?.name : undefined;
    const doctorPhone = resolvedDoctor?.phone || parentDoctor?.phone || '';

    const supplier = suppliers.find(s => s.id === order.supplierId);
    const labName = supplier?.name || 'بانتظار التعيين';
    const designer = users.find(u => u.id === order.designerId);
    const rep = users.find(u => u.id === order.representativeId);

    const prodStatus = getEffectiveProductionStatus(order);
    const issueState = getEffectiveIssueState(order);
    const isLate = checkIsLate(order);
    const isVoidDelivered = prodStatus === 'final_delivered';

    const statusLabel =
        issueState !== 'none'
            ? ISSUE_STATE_LABELS_AR[issueState]
            : getStatusText(getEffectiveOrderDisplayStatus(order) || order.status);

    const headerTint =
        issueState === 'doctor_rejected' || issueState === 'lab_rejected' || issueState === 'cancelled' || issueState === 'redo'
            ? 'bg-red-50/80 border-b border-red-200/80'
            : issueState === 'returned'
                ? 'bg-amber-50/70 border-b border-amber-200/80'
                : prodStatus === 'final_delivered'
                    ? 'bg-emerald-50/70 border-b border-emerald-200/80'
                    : order.intakeState === 'pending_review'
                        ? 'bg-teal-50/60 border-b border-teal-200/80'
                        : 'bg-[#f8fafc] border-b border-[#dce1e6]';

    const badgeCls =
        issueState === 'doctor_rejected' || issueState === 'lab_rejected' || issueState === 'cancelled' || issueState === 'redo'
            ? 'bg-red-100 text-red-700 border border-red-200'
            : issueState === 'returned'
                ? 'bg-amber-100 text-amber-800 border border-amber-200'
                : prodStatus === 'final_delivered'
                    ? 'bg-emerald-100 text-emerald-800 border border-emerald-200'
                    : order.intakeState === 'pending_review'
                        ? 'bg-teal-100 text-teal-800 border border-teal-200'
                        : 'bg-[#eef3f7] text-[#2a70ab] border border-[#dce1e6]';

    const visibleComments = filterVisibleOrderComments(order.comments || []);

    const copyText = (text: string, label: string) => {
        navigator.clipboard?.writeText(text).catch(() => {});
        showToast(`تم نسخ ${label}`, 'success');
    };

    const handleCopyForLab = () => {
        const msg = buildExternalLabMessage(order);
        navigator.clipboard?.writeText(msg).catch(() => {});
        setWhatsAppPreview(msg);
        showToast('تم نسخ رسالة المعمل الخارجي', 'success');
    };

    const handleCreateInvite = async () => {
        const targetDoctorId = parentDoctor?.id || resolvedDoctor?.id;
        if (!targetDoctorId) return;
        setCreatingInvite(true);
        try {
            const res = await doctorPasswordService.createInvitation(targetDoctorId);
            setInviteUrl(res.url);
            navigator.clipboard?.writeText(res.url).catch(() => {});
            showToast('تم إنشاء ونسخ رابط دعوة البورتال', 'success');
        } catch {
            showToast('تعذّر إنشاء رابط الدعوة', 'error');
        } finally {
            setCreatingInvite(false);
        }
    };

    const handleSendComment = async () => {
        if (!commentText.trim() || !onAddComment) return;
        setSubmittingComment(true);
        try {
            await onAddComment(order.id, commentText.trim(), mentionedUserIds);
            setCommentText('');
            setMentionedUserIds([]);
            setMentionQuery(null);
        } finally {
            setSubmittingComment(false);
        }
    };

    const handleCommentInputChange = (val: string) => {
        setCommentText(val);
        const match = val.match(/(?:^|\s)@([^\s@]*)$/);
        if (match) {
            setMentionQuery(match[1].toLowerCase());
        } else {
            setMentionQuery(null);
        }
    };

    const insertMention = (u: User) => {
        const replaced = commentText.replace(/(?:^|\s)@([^\s@]*)$/, (full) => {
            const prefix = full.startsWith(' ') ? ' ' : '';
            return `${prefix}@${u.name} `;
        });
        setCommentText(replaced);
        setMentionedUserIds(prev => (prev.includes(u.id) ? prev : [...prev, u.id]));
        setMentionQuery(null);
    };

    const standingDoctorInstructions =
        parentDoctor?.labInstructions?.trim() || resolvedDoctor?.labInstructions?.trim() || '';

    const totalUnits = (order.items || []).reduce((sum, it) => {
        const count = Array.isArray(it.teethNumbers) && it.teethNumbers.length > 0 ? it.teethNumbers.length : 1;
        return sum + count;
    }, 0);

    const formatMoney = (val?: number | null) =>
        hideFinancials ? '•••• ج' : `${Number(val || 0).toLocaleString()} ج`;

    const renderDetailsSection = () => (
        <div className="space-y-4">
            {/* Key-Facts Strip */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                <div className="p-2.5 rounded-xl border border-[#dce1e6] bg-[#f8fafc]">
                    <div className="text-[10.5px] text-[#42565a]">المرحلة الحالية</div>
                    <div className="text-xs font-extrabold text-[#1f2e3c] mt-0.5 truncate">{statusLabel}</div>
                    <div className="text-[10px] text-[#42565a] truncate mt-0.5">{labName}</div>
                </div>
                <div className={`p-2.5 rounded-xl border ${isLate ? 'border-red-200 bg-red-50/70' : 'border-[#dce1e6] bg-[#f8fafc]'}`}>
                    <div className="text-[10.5px] text-[#42565a]">موعد التسليم</div>
                    <div className={`text-xs font-extrabold font-mono mt-0.5 ${isLate ? 'text-red-700' : 'text-[#1f2e3c]'}`}>
                        {formatShortDate(order.deliveryDate)}
                    </div>
                    <div className="text-[10px] text-[#42565a] mt-0.5">{isLate ? 'متأخر عن الموعد' : 'في الموعد'}</div>
                </div>
                <div className="p-2.5 rounded-xl border border-[#dce1e6] bg-[#f8fafc]">
                    <div className="text-[10.5px] text-[#42565a]">الأصناف والوحدات</div>
                    <div className="text-xs font-extrabold font-mono text-[#1f2e3c] mt-0.5">
                        {totalUnits} وحدة
                    </div>
                    <div className="text-[10px] text-[#42565a] mt-0.5">{(order.items || []).length} أصناف</div>
                </div>
                <div className="p-2.5 rounded-xl border border-[#dce1e6] bg-[#f8fafc]">
                    <div className="text-[10.5px] text-[#42565a]">{isAdmin ? 'المبلغ المستحق' : 'رقم الحالة'}</div>
                    <div className="text-xs font-extrabold font-mono text-[#2a70ab] mt-0.5">
                        {isAdmin ? formatMoney(order.totalPrice) : `#${order.caseId}`}
                    </div>
                    <div className="text-[10px] text-[#42565a] mt-0.5">{order.shade ? `Shade ${order.shade}` : 'بدون لون'}</div>
                </div>
            </div>

            {/* Direct Clickable Files Ribbon (STL, Design, Clinical Images) */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                <div className="p-2.5 rounded-xl border border-[#dce1e6] bg-[#f8fafc] flex items-center justify-between gap-2">
                    <span className="flex items-center gap-1.5 font-bold text-[#1f2e3c]">
                        <Package size={14} className="text-[#2a70ab]" />
                        <span>ملف STL</span>
                    </span>
                    {order.stlUrl ? (
                        <div className="flex items-center gap-1 shrink-0">
                            <a
                                href={ensureAbsoluteUrl(order.stlUrl)}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="px-2.5 py-1 rounded-lg bg-[#2a70ab] hover:bg-[#255989] text-white font-bold text-[10.5px] inline-flex items-center gap-1"
                            >
                                <span>فتح الملف</span>
                                <ExternalLink size={11} />
                            </a>
                            <button
                                type="button"
                                onClick={() => copyText(order.stlUrl!, 'رابط STL')}
                                className="p-1 rounded-lg bg-white border border-[#dce1e6] hover:bg-slate-100 text-[#42565a] cursor-pointer"
                                title="نسخ الرابط"
                            >
                                <Copy size={12} />
                            </button>
                        </div>
                    ) : (
                        <span className="text-slate-400 text-[10.5px]">غير مرفق</span>
                    )}
                </div>

                <div className="p-2.5 rounded-xl border border-[#dce1e6] bg-[#f8fafc] flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 min-w-0">
                        <Link2 size={14} className="text-[#2a70ab] shrink-0" />
                        <span className="font-bold truncate">رابط التصميم</span>
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                        {order.designUrl ? (
                            <>
                                <a
                                    href={ensureAbsoluteUrl(order.designUrl)}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="px-2 py-1 rounded-lg bg-[#2a70ab] hover:bg-[#255989] text-white font-bold text-[10.5px] inline-flex items-center gap-1"
                                >
                                    <span>فتح</span>
                                    <ExternalLink size={11} />
                                </a>
                                <button
                                    type="button"
                                    onClick={() => copyText(order.designUrl!, 'رابط التصميم')}
                                    className="p-1 rounded-lg bg-white border border-[#dce1e6] hover:bg-slate-100 text-[#42565a] cursor-pointer"
                                    title="نسخ الرابط"
                                >
                                    <Copy size={12} />
                                </button>
                            </>
                        ) : (
                            <span className="text-slate-400 text-[10.5px]">لم يُرفع</span>
                        )}
                        {(isAdmin || isDesigner) && onOpenDesignLink && (
                            <button
                                type="button"
                                onClick={() => onOpenDesignLink(order)}
                                className="p-1 rounded-lg bg-white border border-[#dce1e6] hover:bg-slate-100 cursor-pointer"
                                title="تحديث رابط التصميم"
                            >
                                <Upload size={13} />
                            </button>
                        )}
                    </div>
                </div>

                <div className="p-2.5 rounded-xl border border-[#dce1e6] bg-[#f8fafc] flex items-center justify-between gap-2">
                    <span className="flex items-center gap-1.5 font-bold">
                        <ImageIcon size={14} className="text-[#2a70ab]" />
                        <span>الصور السريرية</span>
                    </span>
                    {order.imagesUrl ? (
                        <div className="flex items-center gap-1 shrink-0">
                            <a
                                href={ensureAbsoluteUrl(order.imagesUrl)}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="px-2 py-1 rounded-lg bg-[#2a70ab] hover:bg-[#255989] text-white font-bold text-[10.5px] inline-flex items-center gap-1"
                            >
                                <span>فتح</span>
                                <ExternalLink size={11} />
                            </a>
                            <button
                                type="button"
                                onClick={() => copyText(order.imagesUrl!, 'رابط الصور')}
                                className="p-1 rounded-lg bg-white border border-[#dce1e6] hover:bg-slate-100 text-[#42565a] cursor-pointer"
                                title="نسخ الرابط"
                            >
                                <Copy size={12} />
                            </button>
                        </div>
                    ) : (
                        <span className="text-slate-400 text-[10.5px]">غير مرفقة</span>
                    )}
                </div>
            </div>

            {/* Stage Progress Stepper */}
            <OrderStageStepper
                order={order}
                labName={labName}
                designerName={designer?.name}
                isLate={isLate}
                hasIssue={issueState !== 'none'}
            />

            {/* Services, Teeth & Mini FDI Chart */}
            <div className="rounded-2xl border border-[#dce1e6] p-4 space-y-3">
                <div className="flex items-center justify-between">
                    <span className="font-extrabold text-[#1f2e3c]">الأصناف والخدمات المطلوبة</span>
                    {order.shade && (
                        <span className="px-2.5 py-0.5 rounded-full bg-[#eef3f7] text-[#1f2e3c] font-bold font-mono">
                            Shade {order.shade}
                        </span>
                    )}
                </div>
                <MiniFdiChart items={order.items || []} />
                <div className="space-y-1.5">
                    {(order.items || []).map((it, idx) => {
                        const teeth = Array.isArray(it.teethNumbers) ? it.teethNumbers : [];
                        const count = teeth.length > 0 ? teeth.length : 1;
                        const teethLabel = teeth.length > 0 ? teeth.join(', ') : '—';
                        return (
                            <div key={idx} className="flex items-center justify-between gap-3 px-3 py-2 rounded-xl bg-[#f8fafc] border border-[#dce1e6] text-xs">
                                <div className="flex items-center gap-2.5 min-w-0 flex-1 overflow-hidden">
                                    <span className="font-bold text-[#1f2e3c] truncate">{it.serviceType}</span>
                                    <span className="text-[#dce1e6]">|</span>
                                    <span className="font-mono text-[11px] text-[#42565a] truncate" title={teethLabel}>
                                        الأسنان: {teethLabel}
                                    </span>
                                    {order.shade && (
                                        <>
                                            <span className="text-[#dce1e6]">|</span>
                                            <span className="font-mono text-[11px] font-bold text-[#2a70ab] shrink-0">
                                                {order.shade}
                                            </span>
                                        </>
                                    )}
                                    <span className="px-2 py-0.5 rounded-md bg-[#2a70ab]/10 text-[#2a70ab] font-mono font-bold shrink-0">
                                        ×{count}
                                    </span>
                                </div>
                                {isAdmin && (
                                    <span className="font-mono font-bold text-[#1f2e3c] shrink-0">
                                        {formatMoney((it.price || 0) * count)}
                                    </span>
                                )}
                            </div>
                        );
                    })}
                </div>
            </div>

            {/* Instructions */}
            {order.instructions && (
                <div className="rounded-2xl border border-[#dce1e6] bg-[#f8fafc] p-3.5">
                    <div className="font-bold text-[#1f2e3c] mb-1">التعليمات والملاحظات</div>
                    <p className="text-[#42565a] leading-relaxed whitespace-pre-wrap">{order.instructions}</p>
                </div>
            )}

            {/* Admin Financials & Privacy Toggle */}
            {isAdmin && (
                <div className="rounded-2xl border border-[#dce1e6] p-4 space-y-3">
                    <div className="flex items-center justify-between">
                        <span className="font-extrabold text-[#1f2e3c]">التفاصيل المالية (الأدمن)</span>
                        <button
                            type="button"
                            onClick={toggleHideFinancials}
                            className="px-2.5 py-1 rounded-lg border border-[#dce1e6] bg-[#f8fafc] hover:bg-slate-100 text-[11px] font-bold flex items-center gap-1.5 cursor-pointer"
                        >
                            {hideFinancials ? <Eye size={14} /> : <EyeOff size={14} />}
                            <span>{hideFinancials ? 'إظهار الأرقام' : 'إخفاء الأرقام'}</span>
                        </button>
                    </div>
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                        <div className="p-2.5 rounded-xl bg-[#f8fafc] border border-[#dce1e6]">
                            <div className="text-[10.5px] text-[#42565a]">سعر الطبيب</div>
                            <div className="text-sm font-extrabold font-mono mt-0.5">{formatMoney(order.totalPrice)}</div>
                        </div>
                        <div className="p-2.5 rounded-xl bg-[#f8fafc] border border-[#dce1e6]">
                            <div className="text-[10.5px] text-[#42565a] flex items-center gap-1">
                                <span>تكلفة المعمل</span>
                                {order.manualCost && (
                                    <span className="px-1 rounded bg-amber-100 text-amber-800 text-[9px] font-bold">يدوي</span>
                                )}
                            </div>
                            <div className="text-sm font-extrabold font-mono mt-0.5">{formatMoney(order.labCost ?? order.cost)}</div>
                        </div>
                        <div className="p-2.5 rounded-xl bg-[#f8fafc] border border-[#dce1e6]">
                            <div className="text-[10.5px] text-[#42565a] flex items-center gap-1">
                                <span>تكلفة المصمم</span>
                                {order.manualDesignPrice && (
                                    <span className="px-1 rounded bg-amber-100 text-amber-800 text-[9px] font-bold">يدوي</span>
                                )}
                            </div>
                            <div className="text-sm font-extrabold font-mono mt-0.5">{formatMoney(order.designerCost ?? order.designPrice)}</div>
                        </div>
                        <div className="p-2.5 rounded-xl bg-emerald-50 border border-emerald-200">
                            <div className="text-[10.5px] text-emerald-700">صافي الربح</div>
                            <div className="text-sm font-extrabold font-mono text-emerald-800 mt-0.5">
                                {formatMoney((order.totalPrice || 0) - (order.labCost ?? order.cost ?? 0) - (order.designerCost ?? order.designPrice ?? 0))}
                            </div>
                        </div>
                    </div>
                </div>
            )}
        </div>
    );

    const renderCommentsSection = () => {
        const mentionCandidates = mentionQuery !== null
            ? users
                .filter(u => u.isActive !== false && u.role !== 'doctor' && u.name.toLowerCase().includes(mentionQuery))
                .slice(0, 6)
            : [];

        return (
            <div className={`space-y-3 ${mentionCandidates.length > 0 ? 'pb-40' : ''}`}>
                {/* Pinned Standing Doctor Instructions & Order Instructions */}
                {standingDoctorInstructions && (
                    <div className="p-3.5 rounded-xl bg-amber-50/90 border border-amber-200 space-y-1">
                        <div className="flex items-center gap-1.5 text-[11.5px] font-extrabold text-amber-900">
                            <Bookmark size={14} className="text-amber-700 shrink-0" />
                            <span>تعليمات دائمة للطبيب (د. {doctorDisplayName})</span>
                        </div>
                        <p className="text-xs text-amber-950 leading-relaxed whitespace-pre-wrap">{standingDoctorInstructions}</p>
                    </div>
                )}

                {order.instructions && (
                    <div className="p-3.5 rounded-xl bg-[#eef3f7] border border-[#2a70ab]/25 space-y-1">
                        <div className="flex items-center gap-1.5 text-[11.5px] font-extrabold text-[#1f2e3c]">
                            <FileText size={14} className="text-[#2a70ab] shrink-0" />
                            <span>تعليمات الأوردر</span>
                        </div>
                        <p className="text-xs text-[#42565a] leading-relaxed whitespace-pre-wrap">{order.instructions}</p>
                    </div>
                )}

                {visibleComments.length > 0 ? (
                    visibleComments.map(c => (
                        <div key={c.id} className="p-3 rounded-xl bg-[#f8fafc] border border-[#dce1e6]">
                            <div className="flex items-center justify-between text-[11px] mb-1">
                                <span className="font-bold text-[#1f2e3c]">{c.userName}</span>
                                <span className="text-slate-400 font-mono">{formatDateTime(c.createdAt)}</span>
                            </div>
                            <p className="text-[#42565a] whitespace-pre-wrap leading-relaxed">{renderCommentText(c.text)}</p>
                        </div>
                    ))
                ) : (
                    <div className="text-center py-6 text-slate-400">لا توجد تعليقات داخلية بعد.</div>
                )}

                {onAddComment && (
                    <div className="relative pt-2">
                        {mentionCandidates.length > 0 && (
                            <div className="absolute top-full right-0 left-0 mt-1.5 z-30 rounded-xl border border-[#dce1e6] bg-white shadow-xl p-1.5 space-y-0.5 max-h-48 overflow-y-auto">
                                {mentionCandidates.map(u => (
                                    <button
                                        key={u.id}
                                        type="button"
                                        onClick={() => insertMention(u)}
                                        className="w-full text-right px-2.5 py-1.5 rounded-lg hover:bg-[#eef3f7] flex items-center justify-between gap-2 text-xs cursor-pointer"
                                    >
                                        <span className="font-bold text-[#1f2e3c] flex items-center gap-1.5">
                                            <AtSign size={12} className="text-[#2a70ab]" />
                                            <span>{u.name}</span>
                                        </span>
                                        <span className="text-[10.5px] text-[#42565a]">{ROLE_LABELS[u.role] || u.role}</span>
                                    </button>
                                ))}
                            </div>
                        )}
                        <div className="flex gap-2">
                            <input
                                value={commentText}
                                onChange={e => handleCommentInputChange(e.target.value)}
                                onKeyDown={e => { if (e.key === 'Enter') void handleSendComment(); }}
                                placeholder="أضف تعليقاً داخلياً... اكتب @ للإشارة إلى زميل"
                                className="flex-1 rounded-xl border border-[#dce1e6] px-3 py-2 text-xs focus:outline-none focus:border-[#2a70ab]"
                            />
                            <button
                                type="button"
                                disabled={submittingComment || !commentText.trim()}
                                onClick={() => void handleSendComment()}
                                className="px-4 py-2 rounded-xl bg-[#2a70ab] text-white font-bold cursor-pointer disabled:opacity-50 flex items-center gap-1"
                            >
                                <Send size={13} />
                                <span>إرسال</span>
                            </button>
                        </div>
                    </div>
                )}
            </div>
        );
    };

    const renderChatSection = () => {
        if (hasPortalAccount === false) {
            const cleanPhone = doctorPhone.replace(/[^0-9]/g, '');
            const waInviteText = inviteUrl
                ? encodeURIComponent(`أهلاً د. ${doctorDisplayName}، يمكنك تسجيل عيادتك على بوابة أطباء ORCA لمتابعة الحالات والشات مباشرة عبر الرابط التالي:\n${inviteUrl}`)
                : '';
            return (
                <div className="space-y-3">
                    <div className="p-5 rounded-2xl bg-[#f8fafc] border border-[#dce1e6] text-center space-y-3">
                        <div className="w-10 h-10 rounded-full bg-emerald-100 text-emerald-700 mx-auto flex items-center justify-center">
                            <MessageCircle size={18} />
                        </div>
                        <div>
                            <div className="font-extrabold text-sm text-[#1f2e3c]">شات بوابة الطبيب غير متاح</div>
                            <p className="text-xs text-[#42565a] mt-1">
                                {doctorDisplayName} غير مربوط بحساب على بوابة الطبيب حالياً. يمكنك التواصل مباشرة عبر واتساب.
                            </p>
                        </div>
                        {cleanPhone && (
                            <div className="flex items-center justify-center gap-2 flex-wrap pt-1">
                                <a
                                    href={`https://wa.me/2${cleanPhone}`}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs inline-flex items-center gap-1.5"
                                >
                                    <MessageCircle size={14} />
                                    <span>تواصل عبر واتساب ({doctorPhone})</span>
                                </a>
                                <button
                                    type="button"
                                    onClick={() => copyText(doctorPhone, 'رقم الطبيب')}
                                    className="px-3 py-2 rounded-xl border border-[#dce1e6] bg-white hover:bg-slate-50 font-bold text-xs cursor-pointer"
                                >
                                    نسخ الرقم
                                </button>
                            </div>
                        )}
                    </div>

                    <div className="p-4 rounded-2xl bg-[#eef3f7] border border-[#2a70ab]/25 space-y-2.5">
                        <div className="flex items-center justify-between gap-2">
                            <span className="font-extrabold text-xs text-[#1f2e3c]">دعوة العيادة للتسجيل في بوابة الطبيب</span>
                            <span className="px-2 py-0.5 rounded bg-white text-[#2a70ab] text-[10px] font-bold">ربط مباشر بالعيادة</span>
                        </div>
                        <p className="text-[11px] text-[#42565a]">
                            أنشئ رابط دعوة للعيادة عشان يسجل حسابه ويتربط مباشرة في البورتال:
                        </p>
                        <div className="flex items-center gap-2 flex-wrap">
                            <button
                                type="button"
                                disabled={creatingInvite}
                                onClick={() => void handleCreateInvite()}
                                className="px-3 py-1.5 rounded-xl bg-[#2a70ab] hover:bg-[#255989] text-white font-bold text-xs flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                            >
                                <Copy size={13} />
                                <span>{creatingInvite ? 'جاري الإنشاء...' : inviteUrl ? 'نسخ رابط الدعوة' : 'إنشاء ونسخ رابط الدعوة'}</span>
                            </button>
                            {inviteUrl && cleanPhone && (
                                <a
                                    href={`https://wa.me/2${cleanPhone}?text=${waInviteText}`}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="px-3 py-1.5 rounded-xl border border-emerald-300 bg-white hover:bg-emerald-50 text-emerald-700 font-bold text-xs inline-flex items-center gap-1.5"
                                >
                                    <MessageCircle size={13} />
                                    <span>إرسال الدعوة واتساب</span>
                                </a>
                            )}
                        </div>
                    </div>
                </div>
            );
        }

        return (
            <div className={`space-y-3 ${mentionCandidates.length > 0 ? 'pb-40' : ''}`}>
                <DoctorCaseChat orderId={order.id} lab doctorName={doctorDisplayName} inboxLink />
            </div>
        );
    };

    const renderHistorySection = () => {
        const resolveUserName = (uid?: string | null, fallbackRole?: string | null) => {
            if (uid) {
                const found = users.find(u => u.id === uid);
                if (found?.name) return found.name;
            }
            if (fallbackRole) return ROLE_LABELS[fallbackRole] || fallbackRole;
            return 'النظام';
        };

        const isRecord = (v: unknown): v is Record<string, unknown> =>
            typeof v === 'object' && v !== null && !Array.isArray(v);

        const formatFieldValue = (field: string, raw: unknown): string => {
            if (raw === null || raw === undefined || raw === '') return '—';
            const str = String(raw);
            if (field === 'delivery_date') return formatShortDate(str);
            if (field === 'supplier_id') return suppliers.find(s => s.id === str)?.name || str;
            if (field === 'designer_id') return users.find(u => u.id === str)?.name || str;
            if (field === 'representative_id') return users.find(u => u.id === str)?.name || str;
            return formatLogValue(str);
        };

        type LogCategory = 'creation' | 'design' | 'production' | 'delivery' | 'edit' | 'issue';
        type UnifiedLogItem = {
            id: string;
            category: LogCategory;
            title: string;
            detail?: string;
            diffChips?: string[];
            actor: string;
            role?: string;
            timestamp: string;
        };

        const CATEGORY_STYLE: Record<LogCategory, {
            label: string;
            nodeCls: string;
            cardCls: string;
            badgeCls: string;
            Icon: typeof History;
        }> = {
            creation: {
                label: 'إنشاء',
                nodeCls: 'bg-slate-700 text-white border-slate-200',
                cardCls: 'border-[#dce1e6] bg-[#f8fafc]',
                badgeCls: 'bg-slate-200/80 text-slate-800',
                Icon: PlusCircle,
            },
            design: {
                label: 'تصميم',
                nodeCls: 'bg-indigo-600 text-white border-indigo-200',
                cardCls: 'border-indigo-200/80 bg-indigo-50/40',
                badgeCls: 'bg-indigo-100 text-indigo-800',
                Icon: PenTool,
            },
            production: {
                label: 'إنتاج وبروفة',
                nodeCls: 'bg-[#2a70ab] text-white border-sky-200',
                cardCls: 'border-sky-200/80 bg-sky-50/40',
                badgeCls: 'bg-sky-100 text-[#255989]',
                Icon: Wrench,
            },
            delivery: {
                label: 'تسليم',
                nodeCls: 'bg-emerald-600 text-white border-emerald-200',
                cardCls: 'border-emerald-200/80 bg-emerald-50/40',
                badgeCls: 'bg-emerald-100 text-emerald-800',
                Icon: CheckCircle2,
            },
            edit: {
                label: 'تعديل / جدولة',
                nodeCls: 'bg-amber-500 text-white border-amber-200',
                cardCls: 'border-amber-200/80 bg-amber-50/40',
                badgeCls: 'bg-amber-100 text-amber-800',
                Icon: CalendarClock,
            },
            issue: {
                label: 'مشكلة',
                nodeCls: 'bg-red-600 text-white border-red-200',
                cardCls: 'border-red-200/80 bg-red-50/50',
                badgeCls: 'bg-red-100 text-red-800',
                Icon: AlertTriangle,
            },
        };

        const resolveEventCategory = (ev: OrderEvent): LogCategory => {
            if (ev.eventType === 'order_created') return 'creation';
            if (
                ev.eventType.includes('issue') ||
                ev.eventType.includes('reject') ||
                ev.eventType.includes('remake') ||
                ev.eventType.includes('return') ||
                ev.eventType.includes('cancel') ||
                ev.eventType === 'stage_failed' ||
                ev.eventType === 'stage_blocked'
            ) return 'issue';
            if (
                ev.eventType === 'order_delivered' ||
                ev.eventType === 'final_delivered' ||
                ev.eventType === 'order_ready' ||
                ev.eventType === 'final_ready'
            ) return 'delivery';
            if (
                ev.eventType === 'designer_changed' ||
                ev.eventType === 'stl_url_changed' ||
                ev.eventType === 'waiting_on_doctor_started' ||
                ev.eventType === 'waiting_on_doctor_ended' ||
                (ev.eventType === 'production_status_changed' &&
                    ['Under Design', 'designing', 'Waiting Dr Approval', 'waiting_doctor'].includes(ev.newValue || ''))
            ) return 'design';
            if (
                ev.eventType.includes('edit') ||
                ev.eventType.includes('delivery_date') ||
                ev.eventType.includes('delivery_type') ||
                ev.eventType.includes('field_changed')
            ) return 'edit';
            return 'production';
        };

        const resolveStatusChangeTitle = (newValue?: string | null): string => {
            switch (newValue) {
                case 'Under Design':
                case 'designing':
                    return 'بدأ التصميم';
                case 'Waiting Dr Approval':
                case 'waiting_doctor':
                    return 'تم رفع التصميم (بانتظار موافقة الطبيب)';
                case 'Under Production':
                case 'in_production':
                    return 'تم الإرسال للإنتاج / المعمل';
                case 'Try In':
                case 'try_in_ready':
                    return 'بدأت مرحلة البروفة (Try-In)';
                case 'Ready':
                case 'final_ready':
                    return 'الحالة جاهزة للتسليم';
                case 'Delivered':
                case 'final_delivered':
                    return 'تم التسليم النهائي';
                default:
                    return 'تم تغيير حالة الأوردر';
            }
        };

        const editAppliedTimestamps = timelineEvents
            .filter(ev => ev.eventType === 'order_edit_applied')
            .map(ev => new Date(ev.changedAt).getTime())
            .filter(t => Number.isFinite(t));

        const SINGLE_FIELD_EDIT_EVENTS = new Set([
            'delivery_date_changed',
            'delivery_type_changed',
            'patient_name_changed',
            'stl_url_changed',
            'images_url_changed',
            'priority_changed',
            'urgency_changed',
            'supplier_changed',
            'designer_changed',
            'order_field_changed',
        ]);

        const deduplicatedTimelineEvents = timelineEvents.filter(ev => {
            if (!SINGLE_FIELD_EDIT_EVENTS.has(ev.eventType)) return true;
            const ts = new Date(ev.changedAt).getTime();
            if (!Number.isFinite(ts)) return true;
            return !editAppliedTimestamps.some(editTs => Math.abs(editTs - ts) <= 3000);
        });

        const eventItems: UnifiedLogItem[] = deduplicatedTimelineEvents.map(ev => {
            const title = ev.eventType === 'production_status_changed'
                ? resolveStatusChangeTitle(ev.newValue)
                : (EVENT_LABELS[ev.eventType] || ev.eventType);

            const diffChips: string[] = [];
            if (isRecord(ev.metadata) && isRecord(ev.metadata.changes)) {
                const oldValues = isRecord(ev.metadata.oldValues) ? ev.metadata.oldValues : {};
                for (const [field, nextRaw] of Object.entries(ev.metadata.changes)) {
                    if (!(field in FIELD_LABELS)) continue;
                    const label = FIELD_LABELS[field];
                    const oldStr = formatFieldValue(field, oldValues[field]);
                    const newStr = formatFieldValue(field, nextRaw);
                    diffChips.push(`${label}: ${oldStr} ← ${newStr}`);
                }
            }

            const oldVal = formatLogValue(ev.oldValue);
            const newVal = formatLogValue(ev.newValue);
            const reasonVal = formatLogValue(ev.reason);
            const transition = oldVal && newVal
                ? `${oldVal} ← ${newVal}`
                : (newVal || reasonVal || ev.notes || '');

            const detailParts = [
                transition,
                ev.notes && ev.notes !== transition ? ev.notes : '',
            ].filter(Boolean);

            return {
                id: `ev-${ev.id}`,
                category: resolveEventCategory(ev),
                title,
                detail: detailParts.join(' · ') || undefined,
                diffChips: diffChips.length > 0 ? diffChips : undefined,
                actor: resolveUserName(ev.changedBy, ev.actorRole),
                role: ev.actorRole ? (ROLE_LABELS[ev.actorRole] || ev.actorRole) : undefined,
                timestamp: ev.changedAt,
            };
        });

        const hasOrderCreatedEvent = timelineEvents.some(ev => ev.eventType === 'order_created');
        const historyItems: UnifiedLogItem[] = historyEntries
            .filter(h => {
                if (h.action_type === 'CREATE' && hasOrderCreatedEvent) return false;
                if (!h.user_id && (!h.user_name || h.user_name === 'System/Unknown')) return false;
                return true;
            })
            .flatMap((h): UnifiedLogItem[] => {
                const diffChips = h.changes
                    ? Object.entries(h.changes)
                        .filter(([k]) => k in FIELD_LABELS)
                        .map(([k, v]) => `${FIELD_LABELS[k]}: ${formatFieldValue(k, v?.old)} ← ${formatFieldValue(k, v?.new)}`)
                    : [];
                if (h.action_type === 'UPDATE' && diffChips.length === 0) return [];
                return [{
                    id: `hist-${h.id}`,
                    category: h.action_type === 'CREATE' ? 'creation' : 'edit',
                    title: HISTORY_ACTION_LABELS[h.action_type] || h.action_type || 'تعديل بيانات الأوردر',
                    diffChips: diffChips.length > 0 ? diffChips : undefined,
                    actor: h.user_name && h.user_name !== 'System/Unknown'
                        ? h.user_name
                        : resolveUserName(h.user_id),
                    timestamp: h.created_at,
                }];
            });

        // Design submission entries (from design_revisions, or fallback to order.designSubmittedAt / system comment)
        const designItems: UnifiedLogItem[] = designRevisions.map(rev => ({
            id: `rev-${rev.id}`,
            category: 'design',
            title: `تم تسليم التصميم (نسخة #${rev.revisionNo})`,
            actor: resolveUserName(rev.submittedBy || order.designerId, 'designer'),
            role: 'مصمم',
            timestamp: rev.submittedAt || rev.createdAt,
        }));

        const hasDesignSubmissionAlready =
            designItems.length > 0 ||
            timelineEvents.some(ev => ev.eventType === 'production_status_changed' && ['Waiting Dr Approval', 'waiting_doctor'].includes(ev.newValue || ''));

        if (!hasDesignSubmissionAlready && order.designSubmittedAt) {
            designItems.push({
                id: 'design-submitted-fallback',
                category: 'design',
                title: 'تم تسليم التصميم',
                actor: designer?.name || 'المصمم',
                role: 'مصمم',
                timestamp: order.designSubmittedAt,
            });
        } else if (!hasDesignSubmissionAlready) {
            const designComment = (order.comments || []).find(
                c => c.text?.includes('تم تسليم التصميم') || c.text?.includes('تم رفع التصميم')
            );
            if (designComment) {
                designItems.push({
                    id: `design-comment-${designComment.id}`,
                    category: 'design',
                    title: 'تم تسليم التصميم',
                    actor: designComment.userName || designer?.name || 'المصمم',
                    timestamp: designComment.createdAt,
                });
            } else if (order.designUrl) {
                designItems.push({
                    id: 'design-url-fallback',
                    category: 'design',
                    title: 'تم إرفاق رابط التصميم',
                    detail: 'تاريخ الرفع غير مسجل في قاعدة البيانات',
                    actor: designer?.name || 'المصمم',
                    role: 'مصمم',
                    timestamp: order.updatedAt || order.createdAt,
                });
            }
        }

        const combined = [...eventItems, ...historyItems, ...designItems].sort(
            (a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime()
        );

        if (combined.length === 0 && order.createdAt) {
            combined.push({
                id: 'created-fallback',
                category: 'creation',
                title: 'تم إنشاء الأوردر',
                detail: `حالة #${order.caseId}`,
                actor: rep?.name || 'النظام',
                timestamp: order.createdAt,
            });
        }

        return (
            <div className="space-y-4">
                {(issueState !== 'none' || orderIssues.length > 0) && (
                    <div className="p-4 rounded-2xl bg-red-50 border border-red-200 space-y-2.5">
                        <div className="flex items-center justify-between">
                            <span className="font-extrabold text-red-800 flex items-center gap-1.5">
                                <AlertTriangle size={15} />
                                <span>
                                    {issueState !== 'none'
                                        ? `حالة المشكلة الحالية: ${ISSUE_STATE_LABELS_AR[issueState]}`
                                        : `سجل المشاكل (${orderIssues.length})`}
                                </span>
                            </span>
                        </div>
                        {orderIssues.map(issue => (
                            <div key={issue.id} className="p-2.5 rounded-xl bg-white border border-red-100 text-xs space-y-1">
                                <div className="flex items-center justify-between gap-2">
                                    <span className="font-bold text-red-800">
                                        {issue.issueType} · {issue.causeCategory}
                                    </span>
                                    <span className="font-mono text-[10.5px] text-slate-400">
                                        {formatDateTime(issue.createdAt)}
                                    </span>
                                </div>
                                {issue.notes && <p className="text-[#42565a]">{issue.notes}</p>}
                                <div className="flex items-center justify-between text-[10.5px] text-slate-500">
                                    <span>المسجل: {issue.reporterName || resolveUserName(issue.reporterId)}</span>
                                    {issue.resolvedAt && <span className="text-emerald-700 font-bold">تم الحل</span>}
                                </div>
                            </div>
                        ))}
                    </div>
                )}

                <div className="space-y-2">
                    <div className="font-extrabold text-[#1f2e3c]">السجل الزمني للأحداث والتعديلات</div>
                    {historyLoading ? (
                        <div className="text-center py-4 text-slate-400">جاري تحميل السجل...</div>
                    ) : (
                        <div className="relative pr-4 space-y-2.5 before:content-[''] before:absolute before:top-3 before:bottom-3 before:right-[11px] before:w-0.5 before:bg-[#dce1e6]">
                            {combined.map(item => {
                                const style = CATEGORY_STYLE[item.category];
                                const IconComp = style.Icon;
                                return (
                                    <div key={item.id} className="relative flex items-start gap-2.5">
                                        <span className={`relative z-10 mt-2.5 w-6 h-6 rounded-full border-2 flex items-center justify-center shrink-0 ${style.nodeCls}`}>
                                            <IconComp size={12} />
                                        </span>
                                        <div className={`flex-1 min-w-0 p-3 rounded-xl border ${style.cardCls}`}>
                                            <div className="flex items-center justify-between gap-2 flex-wrap">
                                                <div className="flex items-center gap-1.5 min-w-0">
                                                    <span className={`px-1.5 py-0.5 rounded text-[10px] font-bold shrink-0 ${style.badgeCls}`}>
                                                        {style.label}
                                                    </span>
                                                    <span className="font-extrabold text-[#1f2e3c] truncate">{item.title}</span>
                                                </div>
                                                <span className="font-mono text-[10.5px] text-slate-500 shrink-0">
                                                    {formatDateTime(item.timestamp)}
                                                </span>
                                            </div>
                                            {item.detail && (
                                                <p className="text-[11.5px] text-[#42565a] mt-1 break-words">{item.detail}</p>
                                            )}
                                            {item.diffChips && item.diffChips.length > 0 && (
                                                <div className="mt-1.5 flex flex-wrap gap-1.5">
                                                    {item.diffChips.map((chip, idx) => (
                                                        <span
                                                            key={idx}
                                                            className="px-2 py-0.5 rounded-lg bg-white border border-[#dce1e6] text-[11px] font-semibold text-[#1f2e3c]"
                                                        >
                                                            {chip}
                                                        </span>
                                                    ))}
                                                </div>
                                            )}
                                            <div className="text-[10.5px] text-[#2a70ab] font-semibold mt-1.5">
                                                بواسطة: {item.actor}{item.role ? ` (${item.role})` : ''}
                                            </div>
                                        </div>
                                    </div>
                                );
                            })}
                        </div>
                    )}
                </div>
            </div>
        );
    };

    const desktopTabs: { key: DesktopTab; label: string; badge?: number; urgent?: boolean; dot?: boolean }[] = [
        { key: 'details', label: 'التفاصيل والملفات' },
        { key: 'comments', label: 'التعليقات', badge: visibleComments.length || undefined },
        { key: 'chat', label: 'شات الطبيب', badge: unreadChatCount || undefined, urgent: unreadChatCount > 0 },
        { key: 'history', label: 'السجل والمشاكل', dot: issueState !== 'none' },
    ];

    const mobileTabs: { key: MobileTab; label: string; badge?: number }[] = [
        { key: 'summary', label: 'الملخص' },
        { key: 'comms', label: 'التواصل', badge: unreadChatCount || visibleComments.length || undefined },
        { key: 'history', label: 'السجل' },
    ];

    return (
        <div className="flex-1 min-w-0 flex flex-col bg-white rounded-2xl border border-[#dce1e6] overflow-hidden shadow-xs relative h-full">
            {/* Pinned Inspector Header */}
            <div className={`p-4 pb-3 ${headerTint} shrink-0 space-y-2.5`}>
                {onMobileBack && (
                    <button
                        type="button"
                        onClick={onMobileBack}
                        className="inline-flex items-center gap-1 text-xs font-bold text-[#2a70ab] cursor-pointer mb-1 lg:hidden"
                    >
                        <ArrowRight size={14} />
                        <span>رجوع للأوردرات</span>
                    </button>
                )}

                <div className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                        <div className="flex items-center gap-2.5 flex-wrap">
                            <h2 className="text-lg sm:text-xl font-extrabold text-[#1f2e3c]">{order.patientName}</h2>
                            <span className="text-[#dce1e6] font-bold">·</span>
                            <span className="text-base sm:text-lg font-extrabold text-[#2a70ab] flex items-center gap-1.5">
                                <Stethoscope size={17} className="shrink-0" />
                                <span>د. {doctorDisplayName}</span>
                            </span>
                            <span className="font-mono text-xs font-bold px-2 py-0.5 rounded-lg bg-white border border-[#dce1e6] text-[#42565a]">
                                #{order.caseId}
                            </span>
                            <span className={`px-2 py-0.5 rounded-full text-xs font-bold ${badgeCls}`}>{statusLabel}</span>
                        </div>
                        <div className="text-xs font-bold text-[#42565a] mt-1 flex items-center gap-1.5 flex-wrap">
                            {order.branchName && (
                                <span className="px-1.5 py-0.5 rounded bg-amber-50 border border-amber-200 text-amber-800 text-[10.5px] font-bold">
                                    {order.branchName}
                                </span>
                            )}
                            {performingDoctorName && (
                                <span className="px-2 py-0.5 rounded bg-purple-50 border border-purple-200 text-purple-800 text-[10.5px] font-bold">
                                    الطبيب المنفذ: د. {performingDoctorName}
                                </span>
                            )}
                            {standingDoctorInstructions && (
                                <button
                                    type="button"
                                    onClick={() => { setDesktopTab('comments'); setMobileTab('comms'); }}
                                    className="px-2 py-0.5 rounded bg-amber-50 border border-amber-200 text-amber-800 text-[10.5px] font-bold hover:bg-amber-100 cursor-pointer inline-flex items-center gap-1"
                                >
                                    <Bookmark size={11} />
                                    <span>تعليمات دائمة للطبيب</span>
                                </button>
                            )}
                            {rep && <span className="text-[#42565a] font-normal">· المندوب: {rep.name}</span>}
                        </div>
                    </div>

                    {/* Utility Buttons */}
                    <div className="flex items-center gap-1.5 flex-wrap relative">
                        <div className="hidden lg:flex items-center bg-white border border-[#dce1e6] rounded-xl overflow-hidden text-[11px] font-mono">
                            <button
                                type="button"
                                onClick={() => stepOrder(-1)}
                                disabled={curIdx <= 0}
                                className="p-1.5 hover:bg-slate-50 disabled:opacity-35 cursor-pointer"
                                title="الحالة السابقة (↑)"
                            >
                                <ChevronUp size={14} />
                            </button>
                            <span className="px-1.5 text-[#42565a] font-bold">
                                {curIdx + 1}/{filteredOrders.length}
                            </span>
                            <button
                                type="button"
                                onClick={() => stepOrder(1)}
                                disabled={curIdx >= filteredOrders.length - 1}
                                className="p-1.5 hover:bg-slate-50 disabled:opacity-35 cursor-pointer"
                                title="الحالة التالية (↓)"
                            >
                                <ChevronDown size={14} />
                            </button>
                        </div>

                        <button
                            type="button"
                            onClick={handleCopyForLab}
                            className="px-2.5 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold flex items-center gap-1 cursor-pointer"
                            title="نسخ ملخص للمعمل الخارجي"
                        >
                            <MessageCircle size={13} />
                            <span>نسخ للمعمل</span>
                        </button>

                        <button
                            type="button"
                            onClick={() => onEdit(order)}
                            className="px-2.5 py-1.5 rounded-xl border border-[#dce1e6] bg-white hover:bg-slate-50 text-[#1f2e3c] text-xs font-bold flex items-center gap-1 cursor-pointer"
                        >
                            <Edit3 size={13} />
                            <span>تعديل</span>
                        </button>

                        {!isDesigner && onExportInvoice && (
                            <button
                                type="button"
                                onClick={() => onExportInvoice(order)}
                                className="px-2.5 py-1.5 rounded-xl border border-[#dce1e6] bg-white hover:bg-slate-50 text-[#1f2e3c] text-xs font-bold flex items-center gap-1 cursor-pointer"
                            >
                                <FileText size={13} />
                                <span>فاتورة</span>
                            </button>
                        )}

                        {isAdmin && (
                            <div className="relative">
                                <button
                                    type="button"
                                    onClick={() => setShowAdminMenu(v => !v)}
                                    className="p-1.5 rounded-xl border border-[#dce1e6] bg-white hover:bg-slate-50 cursor-pointer"
                                    title="خيارات الأدمن"
                                >
                                    <MoreHorizontal size={15} />
                                </button>
                                {showAdminMenu && (
                                    <div className="absolute left-0 top-full mt-1 z-30 w-52 rounded-xl border border-[#dce1e6] bg-white p-1.5 shadow-xl text-xs space-y-0.5">
                                        <div className="px-2.5 py-1 text-[10.5px] font-extrabold text-[#42565a]">
                                            نقل سريع لمرحلة الإنتاج (أدمن)
                                        </div>
                                        {PRODUCTION_STATUSES.map(st => {
                                            const isCurrent = prodStatus === st;
                                            return (
                                                <button
                                                    key={st}
                                                    type="button"
                                                    disabled={isCurrent}
                                                    onClick={async () => {
                                                        setShowAdminMenu(false);
                                                        try {
                                                            await adminOverrideProductionStatus(order.id, st);
                                                            onStatusChange(order.id, 'same');
                                                            showToast(`تم نقل المرحلة إلى: ${PRODUCTION_STATUS_LABELS_AR[st]}`, 'success');
                                                        } catch (err) {
                                                            showToast(err instanceof Error ? err.message : 'تعذر نقل المرحلة', 'error');
                                                        }
                                                    }}
                                                    className={`w-full text-right px-2.5 py-1.5 rounded-lg font-bold flex items-center justify-between gap-2 ${
                                                        isCurrent
                                                            ? 'bg-[#eef3f7] text-[#2a70ab] cursor-default'
                                                            : 'text-[#1f2e3c] hover:bg-[#eef3f7] cursor-pointer'
                                                    }`}
                                                >
                                                    <span>{PRODUCTION_STATUS_LABELS_AR[st]}</span>
                                                    {isCurrent && <span className="text-[10px]">الحالية</span>}
                                                </button>
                                            );
                                        })}
                                        {onArchiveToggle && (
                                            <>
                                                <div className="my-1 border-t border-[#dce1e6]" />
                                                <button
                                                    type="button"
                                                    onClick={() => { setShowAdminMenu(false); void onArchiveToggle(order); }}
                                                    className="w-full text-right px-2.5 py-1.5 rounded-lg hover:bg-[#eef3f7] font-bold text-[#1f2e3c] flex items-center gap-1.5 cursor-pointer"
                                                >
                                                    <Archive size={13} />
                                                    <span>{order.isArchived ? 'استعادة من الأرشيف' : 'أرشفة الحالة'}</span>
                                                </button>
                                            </>
                                        )}
                                    </div>
                                )}
                            </div>
                        )}

                        {isAdmin && onDelete && (
                            <button
                                type="button"
                                onClick={() => setShowDeleteConfirm(true)}
                                className="p-1.5 rounded-xl border border-red-200 bg-red-50/70 hover:bg-red-100 text-red-600 cursor-pointer"
                                title="حذف الحالة"
                            >
                                <Trash2 size={15} />
                            </button>
                        )}
                    </div>
                </div>

                {/* Dates, Accounting Delivery Badge & Related Cases */}
                <div className="flex flex-wrap items-center gap-2 text-[11px] text-[#42565a]">
                    <span className="font-mono">استلام {formatShortDate(order.createdAt)}</span>
                    <span>·</span>
                    <span className={`font-mono font-bold ${isLate ? 'text-red-600' : ''}`}>
                        تسليم {formatShortDate(order.deliveryDate)}
                    </span>
                    {prodStatus === 'final_delivered' && order.accountingDeliveryDate && (
                        <span className="px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 font-bold text-[10px]">
                            تاريخ تسليم يدوي {formatShortDate(order.accountingDeliveryDate)}
                        </span>
                    )}
                    {relatedOrders.map(rc => (
                        <button
                            key={rc.id}
                            type="button"
                            onClick={() => onSelectOrder(rc.id)}
                            className="px-2 py-0.5 rounded bg-white border border-[#2a70ab]/40 text-[#2a70ab] font-bold hover:bg-[#eef3f7] cursor-pointer flex items-center gap-1"
                        >
                            <Link2 size={11} />
                            <span>{rc.isRedo ? 'إعادة' : 'أصل'}: #{rc.caseId}</span>
                        </button>
                    ))}
                </div>

                {/* Row 2: Dedicated Hero Workflow Action Bar */}
                <div className="pt-2 border-t border-black/10">
                    <WorkflowActionBar
                        order={order}
                        userRole={userRole}
                        onStatusChange={onStatusChange}
                        onRedo={onRedo}
                        hero
                    />
                </div>
            </div>

            {/* Smart Contextual Alert Banner */}
            {(order.intakeState === 'pending_review' || unreadChatCount > 0 || (isAdmin && order.rejectionFinancialReviewStatus === 'pending') || isLate) && (
                <div className="shrink-0">
                    {order.intakeState === 'pending_review' && onOpenAccept && (
                        <div className="px-4 py-2 bg-teal-50 border-b border-teal-200 flex items-center justify-between gap-2 text-xs text-teal-900">
                            <span className="font-bold">طلب جديد وارد من بوابة الطبيب بانتظار القبول والتعيين</span>
                            <button
                                type="button"
                                onClick={() => onOpenAccept(order)}
                                className="px-2.5 py-1 rounded-lg bg-emerald-600 text-white font-bold cursor-pointer"
                            >
                                قبول الحالة
                            </button>
                        </div>
                    )}
                    {unreadChatCount > 0 && (
                        <div className="px-4 py-2 bg-sky-50 border-b border-sky-200 flex items-center justify-between gap-2 text-xs text-[#1f2e3c]">
                            <span className="font-bold">د. {doctorDisplayName} بعت {unreadChatCount} رسائل جديدة</span>
                            <button
                                type="button"
                                onClick={() => { setDesktopTab('chat'); setMobileTab('comms'); }}
                                className="px-2.5 py-1 rounded-lg bg-[#2a70ab] text-white font-bold cursor-pointer"
                            >
                                الرد في الشات
                            </button>
                        </div>
                    )}
                    {isAdmin && order.rejectionFinancialReviewStatus === 'pending' && (
                        <div className="px-4 py-2 bg-red-50 border-b border-red-200 flex items-center justify-between gap-2 text-xs text-red-900">
                            <span className="font-bold">بانتظار المراجعة المالية للمرتجع</span>
                        </div>
                    )}
                    {isLate && (
                        <div className="px-4 py-1.5 bg-red-600 text-white flex items-center justify-between text-[11px] font-bold">
                            <span>الحالة متأخرة عن موعد التسليم ({formatShortDate(order.deliveryDate)})</span>
                        </div>
                    )}
                </div>
            )}

            {/* Copied WhatsApp Preview Box */}
            {whatsAppPreview && (
                <div className="mx-4 mt-3 p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-xs space-y-1.5 shrink-0">
                    <div className="flex items-center justify-between font-bold text-emerald-800">
                        <span>الرسالة المنسوخة للمعمل الخارجي (بدون طبيب أو أسعار):</span>
                        <button type="button" onClick={() => setWhatsAppPreview(null)} className="text-emerald-700 cursor-pointer">
                            <X size={14} />
                        </button>
                    </div>
                    <pre dir="auto" className="bg-white p-2.5 rounded-lg border border-emerald-200 font-sans text-xs text-[#1f2e3c] whitespace-pre-wrap leading-relaxed select-all">
                        {whatsAppPreview}
                    </pre>
                </div>
            )}

            {/* Desktop 4-Tab Bar */}
            <div className="hidden lg:flex px-4 border-b border-[#dce1e6] bg-white items-center gap-1 overflow-x-auto scrollbar-hide shrink-0">
                {desktopTabs.map(t => (
                    <button
                        key={t.key}
                        type="button"
                        onClick={() => setDesktopTab(t.key)}
                        className={`shrink-0 px-3 py-2.5 text-xs font-bold border-b-2 transition cursor-pointer flex items-center gap-1.5 ${
                            desktopTab === t.key
                                ? 'border-[#2a70ab] text-[#2a70ab]'
                                : 'border-transparent text-[#42565a] hover:text-[#1f2e3c]'
                        }`}
                    >
                        <span>{t.label}</span>
                        {t.badge ? (
                            <span className={`px-1.5 rounded-full text-[10px] font-mono ${t.urgent ? 'bg-red-600 text-white' : 'bg-[#eef3f7] text-[#42565a]'}`}>
                                {t.badge}
                            </span>
                        ) : null}
                        {t.dot ? <span className="w-2 h-2 rounded-full bg-red-600" /> : null}
                    </button>
                ))}
            </div>

            {/* Mobile 3-Tab Bar */}
            <div className="flex lg:hidden px-3 border-b border-[#dce1e6] bg-white items-center gap-1 shrink-0">
                {mobileTabs.map(t => (
                    <button
                        key={t.key}
                        type="button"
                        onClick={() => setMobileTab(t.key)}
                        className={`flex-1 py-2.5 text-xs font-bold border-b-2 transition cursor-pointer flex items-center justify-center gap-1.5 ${
                            mobileTab === t.key
                                ? 'border-[#2a70ab] text-[#2a70ab]'
                                : 'border-transparent text-[#42565a]'
                        }`}
                    >
                        <span>{t.label}</span>
                        {t.badge ? (
                            <span className="px-1.5 rounded-full text-[10px] font-mono bg-[#eef3f7] text-[#42565a]">
                                {t.badge}
                            </span>
                        ) : null}
                    </button>
                ))}
            </div>

            {/* Tab Content */}
            <div className="flex-1 overflow-y-auto overflow-x-hidden p-4 space-y-4 text-xs">
                <div className="hidden lg:block space-y-4">
                    {desktopTab === 'details' && renderDetailsSection()}
                    {desktopTab === 'comments' && renderCommentsSection()}
                    {desktopTab === 'chat' && renderChatSection()}
                    {desktopTab === 'history' && renderHistorySection()}
                </div>
                <div className="lg:hidden space-y-4">
                    {mobileTab === 'summary' && renderDetailsSection()}
                    {mobileTab === 'comms' && (
                        <div className="space-y-6">
                            <div>
                                <h3 className="font-extrabold text-[#1f2e3c] mb-2 flex items-center gap-1.5">
                                    <MessageCircle size={14} className="text-[#2a70ab]" />
                                    <span>شات الطبيب</span>
                                </h3>
                                {renderChatSection()}
                            </div>
                            <div className="pt-4 border-t border-[#dce1e6]">
                                <h3 className="font-extrabold text-[#1f2e3c] mb-2 flex items-center gap-1.5">
                                    <Lock size={14} className="text-amber-600" />
                                    <span>التعليقات الداخلية</span>
                                </h3>
                                {renderCommentsSection()}
                            </div>
                        </div>
                    )}
                    {mobileTab === 'history' && renderHistorySection()}
                </div>
            </div>

            {/* Delete / Void Delivered Order ConfirmDialog */}
            <ConfirmDialog
                isOpen={showDeleteConfirm}
                onCancel={() => { setShowDeleteConfirm(false); setDeleteReason(''); }}
                onConfirm={async () => {
                    if (!onDelete) return;
                    if (isVoidDelivered && !deleteReason.trim()) return;
                    setDeleting(true);
                    try {
                        await onDelete(order, isVoidDelivered ? deleteReason.trim() : undefined);
                        setShowDeleteConfirm(false);
                        setDeleteReason('');
                    } finally {
                        setDeleting(false);
                    }
                }}
                title={isVoidDelivered ? 'إبطال أوردر أُنشئ بالغلط' : 'حذف الأوردر'}
                message={
                    isVoidDelivered
                        ? `سيتم إبطال الأوردر #${order.caseId} (${order.patientName}) مع تسجيل سبب الإبطال:`
                        : `هل أنت متأكد من حذف الأوردر #${order.caseId} (${order.patientName})؟`
                }
                confirmLabel={isVoidDelivered ? 'تأكيد الإبطال' : 'حذف'}
                variant="danger"
                isLoading={deleting}
                confirmDisabled={isVoidDelivered && !deleteReason.trim()}
            >
                {isVoidDelivered && (
                    <textarea
                        value={deleteReason}
                        onChange={e => setDeleteReason(e.target.value)}
                        rows={3}
                        placeholder="اكتب سبب إبطال الأوردر المسلم..."
                        className="mt-2 w-full rounded-xl border border-[#dce1e6] p-2.5 text-xs focus:outline-none focus:border-red-500"
                    />
                )}
            </ConfirmDialog>
        </div>
    );
}
