import { useEffect, useState } from 'react';
import {
    AlertTriangle, Archive, ArrowRight, ChevronDown, ChevronUp, Copy, Download,
    Edit3, Eye, EyeOff, FileText, History, Image as ImageIcon, Link2, Lock,
    MessageCircle, MoreHorizontal, Package, Send, Trash2, Upload, X,
} from 'lucide-react';
import type { Doctor, Order, Supplier, User } from '../../services/db';
import { getEffectiveIssueState, getEffectiveOrderDisplayStatus, getEffectiveProductionStatus } from '../../constants/orderLifecycle';
import { ISSUE_STATE_LABELS_AR } from '../../constants/workflow';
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
    onAddComment?: (orderId: string, text: string) => Promise<void>;
    onArchiveToggle?: (order: Order) => Promise<void>;
    onAdminJump?: (order: Order) => void;
    hideFinancials?: boolean;
    onToggleHideFinancials?: () => void;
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
    onAdminJump,
    hideFinancials: controlledHideFinancials,
    onToggleHideFinancials,
}: OrderInspectorProps) {
    const { showToast } = useToast();
    const [desktopTab, setDesktopTab] = useState<DesktopTab>('details');
    const [mobileTab, setMobileTab] = useState<MobileTab>('summary');
    const [internalHideFinancials, setInternalHideFinancials] = useState(false);
    const hideFinancials = controlledHideFinancials ?? internalHideFinancials;
    const toggleHideFinancials = onToggleHideFinancials ?? (() => setInternalHideFinancials(v => !v));
    const [whatsAppPreview, setWhatsAppPreview] = useState<string | null>(null);
    const [commentText, setCommentText] = useState('');
    const [submittingComment, setSubmittingComment] = useState(false);
    const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
    const [deleteReason, setDeleteReason] = useState('');
    const [deleting, setDeleting] = useState(false);
    const [showAdminMenu, setShowAdminMenu] = useState(false);
    const [hasPortalAccount, setHasPortalAccount] = useState<boolean | null>(null);
    const [inviteUrl, setInviteUrl] = useState<string | null>(null);
    const [creatingInvite, setCreatingInvite] = useState(false);

    const isAdmin = userRole === 'admin';
    const isDesigner = userRole === 'designer';

    useEffect(() => {
        setWhatsAppPreview(null);
        setShowAdminMenu(false);
        setInviteUrl(null);
        setHasPortalAccount(null);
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
            await onAddComment(order.id, commentText.trim());
            setCommentText('');
        } finally {
            setSubmittingComment(false);
        }
    };

    const formatMoney = (val?: number | null) =>
        hideFinancials ? '•••• ج' : `${Number(val || 0).toLocaleString()} ج`;

    const renderDetailsSection = () => (
        <div className="space-y-4">
            {/* Compact 1-Row Files Ribbon (NO dark CAD box) */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                <div className="p-2.5 rounded-xl border border-[#dce1e6] bg-[#f8fafc] flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 min-w-0">
                        <Link2 size={14} className="text-[#2a70ab] shrink-0" />
                        <span className="font-bold truncate">رابط التصميم</span>
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                        {order.designUrl ? (
                            <>
                                <button
                                    type="button"
                                    onClick={() => copyText(order.designUrl!, 'رابط التصميم')}
                                    className="px-2 py-1 rounded-lg bg-[#2a70ab] text-white font-bold text-[10.5px] cursor-pointer"
                                >
                                    نسخ
                                </button>
                                <a
                                    href={order.designUrl}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="p-1 rounded-lg bg-white border border-[#dce1e6] hover:bg-slate-100"
                                    title="فتح / تحميل"
                                >
                                    <Download size={13} />
                                </a>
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
                        <Package size={14} className="text-[#2a70ab]" />
                        <span>ملف STL</span>
                    </span>
                    {order.stlUrl ? (
                        <button
                            type="button"
                            onClick={() => copyText(order.stlUrl!, 'رابط STL')}
                            className="px-2 py-1 rounded-lg bg-white border border-[#dce1e6] text-[#2a70ab] font-bold text-[10.5px] cursor-pointer"
                        >
                            نسخ
                        </button>
                    ) : (
                        <span className="text-slate-400 text-[10.5px]">غير مرفق</span>
                    )}
                </div>

                <div className="p-2.5 rounded-xl border border-[#dce1e6] bg-[#f8fafc] flex items-center justify-between gap-2">
                    <span className="flex items-center gap-1.5 font-bold">
                        <ImageIcon size={14} className="text-[#2a70ab]" />
                        <span>الصور السريرية</span>
                    </span>
                    {order.imagesUrl ? (
                        <button
                            type="button"
                            onClick={() => copyText(order.imagesUrl!, 'رابط الصور')}
                            className="px-2 py-1 rounded-lg bg-white border border-[#dce1e6] text-[#2a70ab] font-bold text-[10.5px] cursor-pointer"
                        >
                            نسخ
                        </button>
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
                <div className="space-y-2">
                    {(order.items || []).map((it, idx) => {
                        const teeth = Array.isArray(it.teethNumbers) ? it.teethNumbers : [];
                        const count = teeth.length > 0 ? teeth.length : 1;
                        return (
                            <div key={idx} className="flex flex-wrap items-center justify-between gap-2 p-2.5 rounded-xl bg-[#f8fafc] border border-[#dce1e6]">
                                <div className="flex items-center gap-2 flex-wrap">
                                    <span className="font-bold text-[#1f2e3c]">{it.serviceType}</span>
                                    <span className="px-2 py-0.5 rounded-md bg-[#2a70ab]/10 text-[#2a70ab] font-mono font-bold">
                                        ×{count}
                                    </span>
                                    <div className="flex items-center gap-1 flex-wrap">
                                        {teeth.map(t => (
                                            <span key={t} className="px-1.5 py-0.5 rounded bg-white border border-[#dce1e6] font-mono text-[10.5px]">
                                                {t}
                                            </span>
                                        ))}
                                    </div>
                                </div>
                                {isAdmin && (
                                    <span className="font-mono font-bold text-[#1f2e3c]">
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

    const renderCommentsSection = () => (
        <div className="space-y-3">
            {visibleComments.length > 0 ? (
                visibleComments.map(c => (
                    <div key={c.id} className="p-3 rounded-xl bg-[#f8fafc] border border-[#dce1e6]">
                        <div className="flex items-center justify-between text-[11px] mb-1">
                            <span className="font-bold text-[#1f2e3c]">{c.userName}</span>
                            <span className="text-slate-400 font-mono">{formatShortDate(c.createdAt)}</span>
                        </div>
                        <p className="text-[#42565a] whitespace-pre-wrap">{c.text}</p>
                    </div>
                ))
            ) : (
                <div className="text-center py-6 text-slate-400">لا توجد تعليقات داخلية بعد.</div>
            )}
            {onAddComment && (
                <div className="flex gap-2 pt-2">
                    <input
                        value={commentText}
                        onChange={e => setCommentText(e.target.value)}
                        onKeyDown={e => { if (e.key === 'Enter') void handleSendComment(); }}
                        placeholder="أضف تعليقاً داخلياً للفريق..."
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
            )}
        </div>
    );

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
            <div className="space-y-3">
                <DoctorCaseChat orderId={order.id} lab doctorName={doctorDisplayName} inboxLink />
            </div>
        );
    };

    const renderHistorySection = () => (
        <div className="space-y-4">
            {issueState !== 'none' && (
                <div className="p-4 rounded-2xl bg-red-50 border border-red-200 space-y-2">
                    <div className="flex items-center justify-between">
                        <span className="font-extrabold text-red-800 flex items-center gap-1.5">
                            <AlertTriangle size={15} />
                            <span>حالة المشكلة: {ISSUE_STATE_LABELS_AR[issueState]}</span>
                        </span>
                    </div>
                </div>
            )}
            <div className="space-y-2">
                <div className="font-extrabold text-[#1f2e3c]">السجل الزمني للحالة</div>
                {(order.statusHistory || []).length > 0 ? (
                    [...(order.statusHistory || [])].reverse().map((h, i) => (
                        <div key={i} className="flex items-start gap-2.5 p-2.5 rounded-xl bg-[#f8fafc] border border-[#dce1e6]">
                            <History size={14} className="mt-0.5 text-[#2a70ab] shrink-0" />
                            <div className="flex-1 min-w-0">
                                <div className="flex items-center justify-between gap-2">
                                    <span className="font-bold text-[#1f2e3c] truncate">{getStatusText(h.status)}</span>
                                    <span className="font-mono text-[10.5px] text-slate-400 shrink-0">{formatShortDate(h.enteredAt)}</span>
                                </div>
                            </div>
                        </div>
                    ))
                ) : (
                    <div className="text-center py-4 text-slate-400">لا يوجد سجل تغييرات مسجل.</div>
                )}
            </div>
        </div>
    );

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
                        <div className="flex items-center gap-2 flex-wrap">
                            <h2 className="text-lg font-extrabold text-[#1f2e3c]">{order.patientName}</h2>
                            <span className="font-mono text-xs font-bold px-2 py-0.5 rounded-lg bg-white border border-[#dce1e6] text-[#42565a]">
                                #{order.caseId}
                            </span>
                            <span className={`px-2 py-0.5 rounded-full text-xs font-bold ${badgeCls}`}>{statusLabel}</span>
                        </div>
                        <div className="text-xs font-bold text-[#2a70ab] mt-1 flex items-center gap-1.5 flex-wrap">
                            <span>د. {doctorDisplayName}</span>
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
                                    <div className="absolute left-0 top-full mt-1 z-30 w-44 rounded-xl border border-[#dce1e6] bg-white p-1.5 shadow-xl text-xs">
                                        {onAdminJump && (
                                            <button
                                                type="button"
                                                onClick={() => { setShowAdminMenu(false); onAdminJump(order); }}
                                                className="w-full text-right px-3 py-2 rounded-lg hover:bg-[#eef3f7] font-bold text-[#1f2e3c] cursor-pointer"
                                            >
                                                نقل سريع للإنتاج
                                            </button>
                                        )}
                                        {onArchiveToggle && (
                                            <button
                                                type="button"
                                                onClick={() => { setShowAdminMenu(false); void onArchiveToggle(order); }}
                                                className="w-full text-right px-3 py-2 rounded-lg hover:bg-[#eef3f7] font-bold text-[#1f2e3c] flex items-center gap-1.5 cursor-pointer"
                                            >
                                                <Archive size={13} />
                                                <span>{order.isArchived ? 'استعادة من الأرشيف' : 'أرشفة الحالة'}</span>
                                            </button>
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
