/* eslint-disable @typescript-eslint/no-explicit-any */
import { memo, useState, useEffect, useRef } from 'react';
import { ConfirmDialog } from '../ui/ConfirmDialog';
import { useToast } from '../../context/ToastContext';
import {
    Check, MessageCircle, Clock, Link as LinkIcon, AlertTriangle,
    User, UserCheck, PenTool, Calendar, Settings, Building2, StickyNote, Image as ImageIcon,
    Trash2, History, Box, FileDown, Archive as ArchiveIcon, RotateCcw,
    Edit3, DollarSign, Copy
} from 'lucide-react';
import OrderHistoryModal from './OrderHistoryModal';
import {designExecutionUrl,openDesignExecution} from '../../services/supabase/designQc';
import { db } from '../../services/db';
import type { Order, OrderEvent, OrderHistoryEntry } from '../../services/db';
import clsx from 'clsx';
import { checkIsLate } from '../../utils/orderUtils';
import { Card } from '../ui/Card';
import { Button } from '../ui/Button';
import { Input } from '../ui/Input';
import { motion } from 'framer-motion';
import { Link } from 'react-router-dom';
import { canAccessDesignerFeatures, hasRepresentativeScope } from '../../lib/userRoles';
import { isExplicitProductionRoute } from '../../services/supabase/production';
import { CaseDoctorChatButton } from '../doctors/CaseDoctorChat';
import { filterVisibleOrderComments, getLatestVisibleOrderComment, getOrderCardDisplayDate } from '../../utils/orderDisplay';
import type { OrderClaimLink } from '../../services/supabase/labClaims';
import { formatMonthAr } from '../finance/claimsUiTokens';
import { ensureAbsoluteUrl } from '../../lib/urlUtils';
import ProductionStatusBadge from './ProductionStatusBadge';
import IssueStateBadge from './IssueStateBadge';
import CaseLocationChip from './CaseLocationChip';
import { getDoctorOrderDisplayAmount, getEffectiveProductionStatus, getEffectiveIssueState, getCaseLocation, isNonProductiveOrder } from '../../constants/orderLifecycle';
import { getLabCostMetadata } from '../../constants/financialObligations';
import WorkflowActionBar from './WorkflowActionBar';
import type { RejectionFinancialContext } from '../../constants/rejectionFinancialDecision';

interface OrderCardProps {
    order: Order;
    fullDoctors?: any[];
    doctors: Record<string, string>;
    suppliers: Record<string, string>;
    users: Record<string, string>;
    designerFixedSalary?: Record<string, boolean>;
    originalOrderCaseId?: string;
    redoOrders?: { id: string; caseId?: string }[];
    userRole?: string;
    onStatusChange: (id: string, status: Order['status'] | 'same', context?: RejectionFinancialContext) => void | Promise<void>;
    onUpdate?: () => void | Promise<void>;
    showFinancials?: boolean;
    onEdit?: (order: Order) => void;
    onAddNote?: (order: Order) => void;
    onDoctorChat?: (order: Order) => void;
    doctorChatUnread?: number;
    onUpdateDesignUrl?: (order: Order) => void;
    onTechAction?: (id: string, action: 'Approved' | 'Rejected' | 'NeedDetails' | 'PMMA_First') => void;
    onRedo?: (order: Order) => void;
    onFeedback?: (order: Order) => void;
    hideSensitiveInfo?: boolean;
    onDelete?: (order: Order, reason?: string) => Promise<void>;
    isHighlighted?: boolean;
    onAccept?: (order: Order) => void;
    onExportInvoice?: (order: Order) => void;
    activeStage?: {
        stageId: string;
        stageCode: string;
        stageName: string;
        status: string;
        since: string | null;
    };

    currentUser?: any;
    claimLinks?: OrderClaimLink[];
}

function formatStageDuration(since: string | null): string {
    if (!since) return '';
    const diffMs = Date.now() - new Date(since).getTime();
    if (diffMs < 0) return '';
    const mins = Math.floor(diffMs / 60000);
    if (mins < 60) return `${mins} د`;
    const hours = Math.floor(mins / 60);
    if (hours < 24) return `${hours} س`;
    const days = Math.floor(hours / 24);
    return `${days} يوم`;
}

function OrderCard({
    order,
    fullDoctors,
    doctors,
    suppliers,
    users,
    designerFixedSalary = {},
    originalOrderCaseId,
    redoOrders = [],
    userRole,
    onStatusChange,
    onUpdate,
    onEdit,
    onAddNote,
    onDoctorChat,
    doctorChatUnread,
    onUpdateDesignUrl,
    onTechAction,
    hideSensitiveInfo,
    onDelete,
    isHighlighted = false,
    onAccept,
    onRedo,
    // onPrint removed
    onExportInvoice,
    activeStage,

    currentUser,
    claimLinks,
}: OrderCardProps) {
    const { success, error: toastError } = useToast();
    const isDesigner = userRole === 'designer' || currentUser?.role === 'designer';

    const handleOpenExternalUrl = (rawUrl: string | undefined | null, errorMsg: string) => {
        if (!rawUrl) return;
        const absoluteUrl = ensureAbsoluteUrl(rawUrl);
        if (!absoluteUrl) {
            toastError(errorMsg);
            return;
        }
        const link = document.createElement('a');
        link.href = absoluteUrl;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
    };

    const handleCopyDesignUrl = async () => {
        try {
            const absoluteUrl = await designExecutionUrl(order.id,order.designUrl);
            if (!absoluteUrl) {
                toastError('رابط التصميم غير صالح أو معطوب');
                return;
            }
            await navigator.clipboard.writeText(absoluteUrl);
            success('تم نسخ أحدث رابط تصميم');
        } catch (error) {
            toastError(error instanceof Error ? error.message : 'تعذر نسخ رابط التصميم');
        }
    };

    // Confirmation State — handled by WorkflowActionBar
    const [isEditingCost, setIsEditingCost] = useState(false);
    const [editCostValue, setEditCostValue] = useState<number | ''>('');
    const [editDesignerCostValue, setEditDesignerCostValue] = useState<number | ''>('');
    const [editDoctorAmount, setEditDoctorAmount] = useState<number | ''>('');
    const [deferLabCost, setDeferLabCost] = useState(true);
    const [deferDesignerCost, setDeferDesignerCost] = useState(true);
    const [financialEditReason, setFinancialEditReason] = useState('');
    const [isSavingFinancialReview, setIsSavingFinancialReview] = useState(false);


    const handleUpdateRejectedCost = async () => {
        if (editDoctorAmount === '' || editDoctorAmount < 0 || editDoctorAmount > (order.totalPrice || 0)) {
            toastError('مبلغ الطبيب يجب أن يكون بين صفر وإجمالي سعر الأوردر');
            return;
        }
        if (!financialEditReason.trim()) {
            toastError('سبب التعديل المالي مطلوب');
            return;
        }

        if (order.supplierId && !deferLabCost && editCostValue !== ''
            && (!Number.isFinite(editCostValue) || editCostValue < 0)) {
            toastError('استحقاق المعمل يجب أن يكون صفرًا أو مبلغًا موجبًا');
            return;
        }

        setIsSavingFinancialReview(true);
        try {
            await db.updateRejectedOrderFinancials(order.id, {
                doctorAmount: Number(editDoctorAmount),
                labCost: deferLabCost ? null : (editCostValue === '' ? 0 : Number(editCostValue)),
                labCostStatus: order.supplierId ? (deferLabCost ? 'pending' : 'resolved') : 'not_applicable',
                designerCost: deferDesignerCost ? null : (editDesignerCostValue === '' ? 0 : Number(editDesignerCostValue)),
                designerCostStatus: order.designerId
                    ? (deferDesignerCost ? 'pending' : 'resolved')
                    : 'not_applicable',
                reason: financialEditReason,
            });
            success('تم تحديث المراجعة المالية وإعادة توزيع الحسابات بنجاح');
            await onUpdate?.();
            setIsEditingCost(false);
        } catch (error) {
            toastError(error instanceof Error
                ? error.message
                : 'فشل التعديل المالي، ولم يتم تغيير أي بيانات.');
        } finally {
            setIsSavingFinancialReview(false);
        }
    };

    const isLate = checkIsLate(order);
    const cardRef = useRef<HTMLDivElement>(null);

    useEffect(() => {
        if (isHighlighted && cardRef.current) {
            cardRef.current.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
    }, [isHighlighted]);

    const [showHistory, setShowHistory] = useState(false);
    const [historyLoading, setHistoryLoading] = useState(false);
    const [historyData, setHistoryData] = useState<OrderHistoryEntry[]>([]);
    const [eventsLoading, setEventsLoading] = useState(false);
    const [eventsError, setEventsError] = useState(false);
    const [eventsData, setEventsData] = useState<OrderEvent[]>([]);
    const canViewBusinessTimeline = userRole === 'admin' || userRole === 'accountant' || hasRepresentativeScope(userRole);

    const handleShowHistory = async () => {
        setShowHistory(true);
        setHistoryLoading(true);
        setEventsError(false);
        if (canViewBusinessTimeline) {
            setEventsLoading(true);
        }
        try {
            const data = await db.getOrderHistory(order.id);
            setHistoryData(data);
        } catch (error) {
            console.error('Failed to load history', error);
        } finally {
            setHistoryLoading(false);
        }

        if (canViewBusinessTimeline) {
            try {
                const events = await db.getOrderTimeline(order.id);
                setEventsData(events);
            } catch (error) {
                console.error('Failed to load order events', error);
                setEventsError(true);
            } finally {
                setEventsLoading(false);
            }
        }
    };

    const visibleComments = filterVisibleOrderComments(order.comments);
    const latestComment = getLatestVisibleOrderComment(order.comments);
    const redoReason = order.comments
        ?.find(comment => comment.text.startsWith('إعادة إنتاج من #'))
        ?.text.match(/السبب:\s*([^—]+)/)?.[1]?.trim();
    const displayDate = getOrderCardDisplayDate(order);
    const hasManualLabCost = order.manualCost !== null && order.manualCost !== undefined;
    const isSalariedDesigner = Boolean(order.designerId && designerFixedSalary[order.designerId] === true);
    // order.cost bundles the design price for split cases with a per-piece designer,
    // so the milling-only figure has to come from the shared lab-cost resolver.
    const displayedLabCost = getLabCostMetadata(order, isSalariedDesigner).cost;
    const hasManualDesignCost = order.manualDesignPrice !== null && order.manualDesignPrice !== undefined;
    const displayedDesignCost = order.manualDesignPrice ?? order.designPrice ?? 0;
    const showDesignerCost = Boolean(order.designerId && designerFixedSalary[order.designerId] === false);
    const productionStatus = getEffectiveProductionStatus(order);
    const managedByProduction = isExplicitProductionRoute(order.routeOverrideId) || Boolean(activeStage && !order.supplierId);
    const canOpenProduction = ['admin', 'coordinator', 'production_manager', 'technician'].includes(userRole ?? '');
    const productionTab = activeStage?.stageCode === 'doctor_input_wait' ? 'input' : activeStage?.stageCode === 'doctor_review' ? 'doctor' : 'floor';
    const issueState = getEffectiveIssueState(order);
    const usesRejectionCost = issueState === 'doctor_rejected' || issueState === 'redo';
    const hasZeroEffectiveCost = isNonProductiveOrder(order);
    const isFinancialIssue = usesRejectionCost || issueState === 'lab_rejected';
    const isFinancialReviewPending = isFinancialIssue && (
        order.rejectionFinancialReviewStatus !== 'resolved'
        || (issueState === 'redo' && Boolean(order.supplierId) && order.rejectedLabCostStatus === 'pending')
    );
    const effectiveDoctorAmount = getDoctorOrderDisplayAmount(order);
    const hasZeroEffectiveSalePrice = effectiveDoctorAmount === 0;
    const effectiveDisplayedLabCost = hasZeroEffectiveCost ? 0 : displayedLabCost;
    const effectiveDisplayedDesignCost = hasZeroEffectiveCost ? 0 : displayedDesignCost;

    const compactCost = (value: number, isManual: boolean, tone: 'teal' | 'indigo') => (
        <span className={clsx(
            'inline-flex shrink-0 items-center gap-1 rounded px-1 py-0.5 text-[9px] font-black tabular-nums',
            tone === 'teal'
                ? 'bg-teal-100 text-teal-800 dark:bg-teal-950/50 dark:text-teal-200'
                : 'bg-indigo-100 text-indigo-800 dark:bg-indigo-950/50 dark:text-indigo-200'
        )}>
            {value.toLocaleString('en-EG')} ج.م
            {isManual && (
                <span className="rounded-full bg-amber-100 px-1 text-[8px] text-amber-700 dark:bg-amber-900/50 dark:text-amber-300">
                    يدوي
                </span>
            )}
        </span>
    );

    // Terminal statuses (red/rose/slate): Doctor Rejected, Lab Rejected, Cancelled, and legacy Rejected — these get archive button and styling
    const isRedStatus = ['doctor_rejected', 'lab_rejected', 'redo', 'cancelled'].includes(issueState) || order.technicianStatus === 'Rejected';
    const isDelivered = productionStatus === 'final_delivered' && issueState === 'none';
    const canArchiveOrders = userRole === 'admin';
    const [confirmDelete, setConfirmDelete] = useState(false);
    const [deleteReason, setDeleteReason] = useState('');
    const [deleteError, setDeleteError] = useState('');
    const [deleting, setDeleting] = useState(false);
    const deletePending = useRef(false);
    const voidDeliveredOrder = productionStatus === 'final_delivered';

    const submitDelete = async () => {
        const reason = deleteReason.trim();
        if (!onDelete || deletePending.current || (voidDeliveredOrder && !reason)) return;
        deletePending.current = true;
        setDeleting(true);
        setDeleteError('');
        try {
            await onDelete(order, voidDeliveredOrder ? reason : undefined);
            setConfirmDelete(false);
        } catch (error) {
            setDeleteError(error instanceof Error ? error.message : 'تعذّر حذف الأوردر');
        } finally {
            deletePending.current = false;
            setDeleting(false);
        }
    };
    const deleteTitle = 'حذف';

    const resolvedDoctor = fullDoctors?.find((d: any) => d.id === order.doctorId);
    const parentDoctor = resolvedDoctor?.parentId ? fullDoctors?.find((d: any) => d.id === resolvedDoctor.parentId) : null;
    const doctorDisplayName = parentDoctor ? `${parentDoctor.name}` : `${doctors[order.doctorId] || 'غير معروف'}`;

    const handleArchive = async (archive: boolean) => {
        if (!canArchiveOrders) return;
        if (!confirm(archive ? 'أرشفة الطلب؟ سيختفي من القائمة الرئيسية.' : 'إلغاء الأرشفة؟')) return;
        try {
            await db.updateOrder(order.id, { isArchived: archive });
            if (onStatusChange) onStatusChange(order.id, 'same');
            success(archive ? 'تمت الأرشفة بنجاح' : 'تم إلغاء الأرشفة');
        } catch (error) {
            console.error(error);
        }
    };

    const handleRestore = async () => {
        if (!canArchiveOrders) return;
        if (!confirm('استعادة الطلب؟')) return;
        try {
            if (order.isDeleted) {
                await db.updateOrder(order.id, { isDeleted: false });
                success('تم استعادة الطلب المحذوف بنجاح');
            } else if (order.isArchived) {
                await db.updateOrder(order.id, { isArchived: false });
                success('تم استعادة الطلب من الأرشيف بنجاح');
            }
            if (onStatusChange) onStatusChange(order.id, 'same');
        } catch (error) {
            console.error(error);
        }
    };

    return (
        <motion.div
            ref={cardRef}
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.95 }}
            transition={{ duration: 0.2 }}
        >
            <Card
                variant={isHighlighted ? 'glass' : 'default'}
                className={clsx(
                    "relative transition-all duration-200 border-l-4",
                    isHighlighted ? 'ring-2 ring-primary-500 shadow-lg scale-[1.01] z-10' : 'hover:shadow-md',
                    isDelivered
                        ? 'bg-green-50 dark:bg-green-900/20 border-l-green-500 border-green-200 dark:border-green-800'
                        : issueState === 'returned'
                            ? 'bg-amber-50 dark:bg-amber-900/20 border-l-amber-500 border-amber-200 dark:border-amber-800'
                            : issueState === 'doctor_rejected' || issueState === 'redo'
                                ? 'bg-red-50 dark:bg-red-900/20 border-l-red-500 border-red-200 dark:border-red-800'
                                : issueState === 'lab_rejected'
                                    ? 'bg-rose-50 dark:bg-rose-900/20 border-l-rose-500 border-rose-200 dark:border-rose-800'
                                    : issueState === 'cancelled'
                                        ? 'bg-gray-100 dark:bg-gray-800/80 border-l-gray-500 border-gray-300 dark:border-gray-800 opacity-75'
                                        : order.technicianStatus === 'Rejected'
                                            ? 'bg-red-50/50 dark:bg-red-950/10 border-l-red-400 border-red-100 dark:border-red-950'
                                            : 'bg-white dark:bg-surface-800 border-l-primary-500 border-surface-200 dark:border-surface-700'
                )}
            >
                {order.isArchived && (
                    <div className="pointer-events-none absolute inset-x-0 top-0 z-10 flex justify-center">
                        <span className="inline-flex items-center gap-1.5 rounded-b-lg border-x border-b border-slate-500 bg-slate-700 px-3 py-1 text-[10px] font-black tracking-wide text-white shadow-md">
                            <ArchiveIcon size={12} strokeWidth={2.5} />
                            حالة مؤرشفة
                        </span>
                    </div>
                )}
                {/* Urgent Strip */}
                {(order.isUrgent || order.priority === 'Urgent') && (
                    <div className="absolute top-0 right-0 w-16 h-16 pointer-events-none overflow-hidden">
                        <div className="absolute top-0 right-0 transform translate-x-1/2 -translate-y-1/2 rotate-45 bg-red-500 text-white text-[9px] font-bold py-1 w-24 text-center shadow-sm">
                            عاجل 🔥
                        </div>
                    </div>
                )}

                <div className="flex flex-col h-full">
                    {/* Header */}
                    <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 bg-black/5 dark:bg-white/5 border-b border-black/5 dark:border-white/5">
                        <div className="flex min-w-0 flex-wrap items-center gap-2">
                            <span className="whitespace-nowrap font-mono text-xs font-bold text-primary-700 dark:text-primary-300 bg-primary-50 dark:bg-primary-900/30 px-1.5 py-0.5 rounded-md border border-primary-100 dark:border-primary-800">
                                #{order.caseId}
                            </span>
                            {order.accountingDeliveryDate && (
                                <span className="inline-flex max-w-full flex-wrap items-center gap-x-1.5 gap-y-0.5 rounded border border-amber-300 bg-amber-100 px-1.5 py-0.5 text-xs font-bold text-amber-900">
                                    <span className="whitespace-nowrap">تاريخ يدوي / Manual date</span>
                                    <time className="whitespace-nowrap tabular-nums" dir="ltr" dateTime={order.accountingDeliveryDate}>{order.accountingDeliveryDate}</time>
                                </span>
                            )}
                            {order.originalOrderId && originalOrderCaseId && (
                                <Link to={`/orders?highlight=${order.originalOrderId}`} className="inline-flex items-center gap-1 rounded-md border border-violet-300 bg-violet-100 px-2 py-1 text-[10px] font-black text-violet-800 shadow-sm dark:border-violet-700 dark:bg-violet-900/40 dark:text-violet-200">
                                    <RotateCcw size={11} strokeWidth={2.5} />
                                    إعادة من #{originalOrderCaseId}
                                </Link>
                            )}
                            {redoOrders.map(redo => (
                                <Link
                                    key={redo.id}
                                    to={`/orders?highlight=${redo.id}`}
                                    className="inline-flex items-center gap-1 rounded-md border border-amber-300 bg-amber-100 px-2 py-1 text-[10px] font-black text-amber-800 shadow-sm dark:border-amber-700 dark:bg-amber-900/40 dark:text-amber-200"
                                >
                                    <RotateCcw size={11} strokeWidth={2.5} />
                                    اتعادت في #{redo.caseId || '—'}
                                </Link>
                            ))}
                            {redoReason && <span className="rounded-md bg-amber-50 px-2 py-1 text-[10px] font-bold text-amber-800">سبب الإعادة: {redoReason}</span>}

                            {(userRole === 'admin' || hasRepresentativeScope(userRole)) && order.representativeId && users[order.representativeId] && (
                                <span
                                    className="inline-flex max-w-[160px] items-center gap-1.5 rounded-md border border-blue-100 bg-blue-50 px-2 py-0.5 text-xs dark:border-blue-800/30 dark:bg-blue-900/10"
                                    title={`المندوب: ${users[order.representativeId]}`}
                                >
                                    <UserCheck size={12} className="shrink-0 text-blue-600 dark:text-blue-400" />
                                    <span className="truncate font-semibold text-blue-800 dark:text-blue-200">{users[order.representativeId]}</span>
                                </span>
                            )}

                            {isDelivered && (
                                <span className="px-1.5 py-0.5 rounded-full text-[9px] font-bold bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-300 border border-green-200 dark:border-green-800 flex items-center gap-1">
                                    <Check size={9} strokeWidth={3} /> تم التسليم
                                </span>
                            )}
                            {isLate && (
                                <span className="px-1.5 py-0.5 rounded-full text-[9px] font-bold bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-300 border border-red-200 dark:border-red-800 flex items-center gap-1 animate-pulse">
                                    <Clock size={9} /> متأخر
                                </span>
                            )}
                            {order.deliveryType && (
                                <span className={`px-1.5 py-0.5 rounded-full text-[9px] font-bold border flex items-center gap-1 ${order.deliveryType === 'Final'
                                    ? 'bg-indigo-50 text-indigo-700 border-indigo-200 dark:bg-indigo-900/30 dark:text-indigo-300 dark:border-indigo-800'
                                    : 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-900/30 dark:text-amber-300 dark:border-amber-800'
                                    }`}>
                                    {order.deliveryType === 'Final' ? '✨ Final' : '🦷 Try In'}
                                </span>
                            )}
                            {order.isArchived && (
                                <span className="flex items-center gap-1 rounded-md border border-slate-600 bg-slate-700 px-2 py-1 text-[10px] font-black text-white shadow-sm">
                                    <ArchiveIcon size={11} strokeWidth={2.5} /> مؤرشف
                                </span>
                            )}
                        </div>

                        {/* Actions */}
                        <div className="flex flex-wrap items-center justify-end gap-1.5 sm:gap-2 flex-1 min-w-[150px]">
                            {/* Designer Action */}
                            {onUpdateDesignUrl && canAccessDesignerFeatures(currentUser) && (
                                <Button
                                    size="sm"
                                    variant={(order.designUrl || order.designRevisionId) ? 'outline' : 'primary'}
                                    className={clsx(
                                        "min-h-10 min-w-10 h-10 px-2 text-xs sm:min-h-0 sm:min-w-0 sm:h-6",
                                        !(order.designUrl || order.designRevisionId) ? "bg-orange-600 hover:bg-orange-700 text-white border-orange-600" : "text-blue-600 border-blue-200 hover:bg-blue-50"
                                    )}
                                    onClick={() => onUpdateDesignUrl(order)}
                                    title={(order.designUrl || order.designRevisionId) ? "تحديث رابط التصميم" : "رفع رابط التصميم"}
                                >
                                    <LinkIcon size={12} />
                                    <span className="hidden sm:inline ml-1">{(order.designUrl || order.designRevisionId) ? 'تحديث' : 'رفع تصميم'}</span>
                                </Button>
                            )}

                            {(order.designUrl || order.designRevisionId) && (
                                <>
                                    <Button
                                        size="sm"
                                        variant="outline"
                                        onClick={() => void openDesignExecution(order.id,order.designUrl).catch(e=>toastError(e.message))}
                                        className="min-h-10 min-w-10 h-10 px-2 text-xs text-orange-600 border-orange-200 hover:bg-orange-50 bg-white sm:min-h-0 sm:min-w-0 sm:h-6"
                                        title="تحميل التصميم"
                                    >
                                        <LinkIcon size={12} />
                                        <span className="hidden sm:inline ml-1">تحميل</span>
                                    </Button>
                                    <Button
                                        size="sm"
                                        variant="outline"
                                        onClick={handleCopyDesignUrl}
                                        className="min-h-10 min-w-10 h-10 px-2 text-xs text-emerald-600 border-emerald-200 hover:bg-emerald-50 bg-white sm:min-h-0 sm:min-w-0 sm:h-6"
                                        title="نسخ أحدث رابط تصميم"
                                        aria-label="نسخ أحدث رابط تصميم"
                                    >
                                        <Copy size={12} />
                                        <span className="hidden sm:inline ml-1">نسخ</span>
                                    </Button>
                                </>
                            )}

                            {order.stlUrl && (
                                <Button
                                    size="sm"
                                    variant="outline"
                                    onClick={() => handleOpenExternalUrl(order.stlUrl, 'رابط ملف STL غير صالح أو معطوب')}

                                    className="min-h-10 min-w-10 h-10 px-2 text-xs text-blue-600 border-blue-200 hover:bg-blue-50 bg-white sm:min-h-0 sm:min-w-0 sm:h-6"
                                    title="STL File"
                                >
                                    <Box size={12} />
                                    <span className="hidden sm:inline ml-1">STL</span>
                                </Button>
                            )}

                            {/* Accept Order Action (for Pending Review) */}
                            {!isDesigner && onAccept && order.intakeState === 'pending_review' && (
                                <Button
                                    size="sm"
                                    onClick={() => onAccept(order)}
                                    className="min-h-10 min-w-10 h-10 px-3 text-xs bg-teal-600 hover:bg-teal-700 text-white border-teal-600 shadow-sm shadow-teal-200 animate-pulse sm:min-h-0 sm:min-w-0 sm:h-6"
                                    title="Accept Order"
                                >
                                    <Check size={12} strokeWidth={3} />
                                    <span className="ml-1 font-bold">قبول الحالة</span>
                                </Button>
                            )}

                            {order.imagesUrl && (
                                <Button
                                    size="sm"
                                    variant="outline"
                                    onClick={() => handleOpenExternalUrl(order.imagesUrl, 'رابط الصور غير صالح أو معطوب')}
                                    className="min-h-10 min-w-10 h-10 px-2 text-xs text-teal-600 border-teal-200 hover:bg-teal-50 bg-white sm:min-h-0 sm:min-w-0 sm:h-6"
                                    title="Images"
                                >
                                    <ImageIcon size={12} />
                                    <span className="hidden sm:inline ml-1">IMG</span>
                                </Button>
                            )}

                            {onDoctorChat && <CaseDoctorChatButton onClick={() => onDoctorChat(order)} count={doctorChatUnread} />}
                            {onAddNote && (
                                <Button
                                    size="sm"
                                    variant="outline"
                                    onClick={() => onAddNote(order)}
                                    className="min-h-10 h-10 w-10 p-0 relative text-surface-600 border-surface-200 hover:bg-surface-50 bg-white sm:min-h-0 sm:h-6 sm:w-6"
                                    title="ملاحظات"
                                >
                                    <MessageCircle size={12} />
                                    {visibleComments.length > 0 && (
                                        <span className="absolute -top-1 -right-1 flex h-3 w-3 items-center justify-center rounded-full bg-red-500 text-[8px] font-bold text-white ring-1 ring-white">
                                            {visibleComments.length}
                                        </span>
                                    )}
                                </Button>
                            )}

                            <div className="h-4 w-px bg-surface-200 dark:bg-surface-700/50 mx-1"></div>

                            <div className="flex items-center gap-2 text-[10px] font-semibold text-surface-500 font-mono tracking-tight">
                                <span
                                    className="flex items-center gap-1"
                                    title="تاريخ استلام العمل"
                                >
                                    <Calendar size={11} className="text-surface-400" />
                                    <span className="text-surface-400 font-bold">استلام</span>
                                    <span className="font-black text-surface-600">{order.createdAt ? order.createdAt.split('T')[0] : '-'}</span>
                                </span>
                                <span className="h-3 w-px bg-surface-200 dark:bg-surface-700/50" />
                                <span
                                    className={clsx(
                                        "flex items-center gap-1",
                                        isLate ? "text-red-600" : "text-surface-500"
                                    )}
                                    title={displayDate.label}
                                >
                                    <Clock size={11} className={isLate ? "text-red-500" : "text-surface-400"} />
                                    <span className={clsx("font-bold", isLate ? "text-red-500" : "text-surface-400")}>{displayDate.label}</span>
                                    <span className={clsx("font-black", isLate ? "text-red-700" : "text-surface-600")}>{displayDate.date || '-'}</span>
                                </span>
                            </div>
                        </div>
                    </div>

                    {/* Content */}
                    <div className="p-3 grid grid-cols-2 lg:grid-cols-12 gap-3">
                        {/* Patient Info */}
                        <div className={`col-span-2 ${userRole === 'admin' ? 'lg:col-span-4' : 'lg:col-span-4'} flex flex-col sm:flex-row lg:flex-col gap-2 border-l-0 lg:border-l border-surface-100 dark:border-surface-700 pl-0 lg:pl-3`}>
                            <div className="flex items-center gap-2 flex-1">
                                <div className="p-1.5 rounded-lg bg-primary-50 dark:bg-primary-900/20 text-primary-600 shrink-0">
                                    <User size={16} />
                                </div>
                                <div className="min-w-0">
                                    <p className="font-bold text-base md:text-lg text-surface-900 dark:text-surface-100 leading-tight truncate">{order.patientName}</p>
                                    <p className="text-[10px] sm:text-xs text-surface-500">اسم المريض</p>
                                    {/* WF-4: Workflow status badges */}
                                    <div className="flex items-center gap-1 flex-wrap mt-1">
                                        {(!managedByProduction || !activeStage) && <ProductionStatusBadge status={getEffectiveProductionStatus(order)} />}
                                        <IssueStateBadge state={getEffectiveIssueState(order)} />
                                        {!isDesigner && (!managedByProduction || !activeStage) && <CaseLocationChip
                                            location={getCaseLocation(
                                                getEffectiveProductionStatus(order),
                                                getEffectiveIssueState(order),
                                                { workflowType: order.workflowType, supplierId: order.supplierId }
                                            )}
                                            stageName={productionStatus === 'final_delivered' ? undefined : activeStage?.stageName}
                                            stageSince={productionStatus === 'final_delivered' ? undefined : formatStageDuration(activeStage?.since ?? null)}
                                        />}
                                        {!isDesigner && activeStage && productionStatus !== 'final_delivered' && (
                                            <span
                                                className={clsx(
                                                    "inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-bold border",
                                                    activeStage.status === 'in_progress'
                                                        ? "bg-blue-50 dark:bg-blue-950/30 text-blue-700 dark:text-blue-300 border-blue-200 dark:border-blue-800"
                                                        : activeStage.status === 'waiting_external'
                                                        ? "bg-amber-50 dark:bg-amber-950/30 text-amber-700 dark:text-amber-300 border-amber-200 dark:border-amber-800"
                                                        : "bg-purple-50 dark:bg-purple-950/30 text-purple-700 dark:text-purple-300 border-purple-200 dark:border-purple-800"
                                                )}
                                                title={`مرحلة الإنتاج الحالية: ${activeStage.stageName}`}
                                            >
                                                {activeStage.stageName}{activeStage.since && ` · ${formatStageDuration(activeStage.since)}`}
                                            </span>
                                        )}
                                    </div>
                                </div>
                            </div>

                            {!isDesigner && !hideSensitiveInfo && (
                                <div className="flex items-center gap-2 flex-1">
                                    <div className="p-1.5 rounded-lg bg-surface-100 dark:bg-surface-800 text-surface-500 shrink-0">
                                        <User size={14} />
                                    </div>
                                    <div className="min-w-0 flex items-center gap-3 max-w-full">
                                        <div>
                                            <div className="flex items-center gap-2 flex-wrap">
                                                <p className="max-w-[220px] whitespace-normal break-words text-sm font-semibold leading-tight text-surface-700 dark:text-surface-300 md:text-base">d. {doctorDisplayName}</p>
                                                {order.branchName && (
                                                    <span className="text-[9px] bg-amber-50 dark:bg-amber-950/30 text-amber-700 dark:text-amber-300 border border-amber-200 dark:border-amber-900 px-1.5 py-0.5 rounded font-bold shrink-0">
                                                        {order.branchName}
                                                    </span>
                                                )}
                                            </div>
                                            <p className="text-[10px] sm:text-xs text-surface-400">الطبيب المعالج</p>
                                        </div>
                                        {parentDoctor && (
                                            <div className="shrink-0">
                                                <span className="text-[11px] font-bold bg-purple-50 dark:bg-purple-900/20 text-purple-700 dark:text-purple-300 px-2 py-1 mt-1 rounded-md border border-purple-200 dark:border-purple-800 flex items-center shadow-sm">
                                                    د. {resolvedDoctor?.name}
                                                </span>
                                            </div>
                                        )}
                                    </div>
                                </div>
                            )}
                        </div>

                        {/* Order Details */}
                        <div className={`col-span-2 ${userRole === 'admin' ? 'lg:col-span-4' : 'lg:col-span-8'} flex flex-col gap-2`}>
                            <div>
                                <span className="text-[9px] font-bold text-surface-400 uppercase tracking-wider mb-1 block">الخدمات المطلوبة</span>
                                <div className="flex flex-wrap gap-1.5">
                                    {(order.items || []).map((item, idx) => (
                                        <div key={idx} className="flex flex-col bg-surface-50 dark:bg-surface-800 border border-surface-200 dark:border-surface-700 px-2 py-1 rounded-md max-w-[140px]">
                                            <span className="text-xs font-bold text-primary-700 dark:text-primary-300 truncate" title={item.serviceType}>{item.serviceType}</span>
                                            {item.teethNumbers && (
                                                <span className="text-[9px] text-surface-500 font-mono mt-0.5 truncate">
                                                    Tooth: {Array.isArray(item.teethNumbers) ? item.teethNumbers.join(',') : item.teethNumbers}
                                                </span>
                                            )}
                                        </div>
                                    ))}
                                    {order.shade && (
                                        <div className="flex flex-col bg-amber-50 dark:bg-amber-900/10 border border-amber-100 dark:border-amber-800/30 px-2 py-1 rounded-md items-center justify-center min-w-[50px]">
                                            <span className="text-[8px] font-bold text-amber-600 uppercase">Shade</span>
                                            <span className="text-xs font-black text-amber-800 dark:text-amber-400">{order.shade}</span>
                                        </div>
                                    )}
                                </div>
                            </div>

                            {/* Assignment Info */}
                            <div className="flex flex-wrap gap-2 mt-1.5 origin-right">
                                {!isDesigner && order.supplierId && suppliers[order.supplierId] && (
                                    <div
                                        className="inline-flex max-w-full items-center gap-1.5 bg-teal-50 dark:bg-teal-900/10 px-2 py-0.5 rounded-md text-xs border border-teal-100 dark:border-teal-800/30"
                                        title={`المعمل: ${suppliers[order.supplierId]}`}
                                    >
                                        <Building2 size={12} className="text-teal-600 dark:text-teal-400 shrink-0" />
                                        <span className="text-[10px] font-black text-teal-700 dark:text-teal-300">المعمل</span>
                                        <span className="h-3 w-px bg-teal-200 dark:bg-teal-700/60" />
                                        <span className="max-w-[130px] truncate font-semibold text-teal-800 dark:text-teal-200">{suppliers[order.supplierId]}</span>
                                    </div>
                                )}
                                {!isDesigner && userRole === 'admin' && claimLinks && claimLinks.length > 0 && claimLinks.map((link) => (
                                    <div
                                        key={link.lineId}
                                        className="inline-flex max-w-full items-center gap-1 bg-blue-50 dark:bg-blue-900/20 px-2 py-0.5 rounded-md text-[11px] font-semibold text-blue-800 dark:text-blue-200 border border-blue-200 dark:border-blue-800/40"
                                        title={`مربوط بمطالبة ${formatMonthAr(link.period)} · بند ${link.lineNo} · ${link.claimStatus === 'reviewed' ? 'تمت المراجعة' : 'مسودة/قيد المراجعة'}`}
                                    >
                                        <span>مطالبة {formatMonthAr(link.period)}</span>
                                    </div>
                                ))}
                                {order.designerId && users[order.designerId] && (
                                    <div
                                        className="inline-flex max-w-full items-center gap-1.5 bg-indigo-50 dark:bg-indigo-900/10 px-2 py-0.5 rounded-md text-xs border border-indigo-100 dark:border-indigo-800/30"
                                        title={`المصمم: ${users[order.designerId]}`}
                                    >
                                        <PenTool size={12} className="text-indigo-600 dark:text-indigo-400 shrink-0" />
                                        <span className="text-[10px] font-black text-indigo-700 dark:text-indigo-300">المصمم</span>
                                        <span className="h-3 w-px bg-indigo-200 dark:bg-indigo-700/60" />
                                        <span className="max-w-[130px] truncate font-semibold text-indigo-800 dark:text-indigo-200">{users[order.designerId]}</span>
                                    </div>
                                )}
                            </div>
                        </div>

                        {/* Supplier/Designer Box - Admin Only */}
                        {userRole === 'admin' && (
                            <div className="col-span-1 lg:col-span-2 flex items-center justify-center min-h-[80px]">
                                <div className="h-full w-full flex flex-col items-center justify-center bg-gradient-to-br from-teal-50 to-indigo-50 dark:from-teal-900/20 dark:to-indigo-900/20 border border-teal-200 dark:border-teal-800/50 rounded-xl p-2">
                                    {/* Split Workflow: Designer + Supplier */}
                                    {order.workflowType === 'split' ? (
                                        <div className="flex flex-col items-center justify-center gap-1 w-full">
                                            {/* Designer (Top) */}
                                            <div className="flex items-center gap-1 text-center">
                                                <User size={14} className="text-indigo-600 dark:text-indigo-400" />
                                                <span className="max-w-[105px] whitespace-normal break-words text-center text-xs font-bold leading-tight text-indigo-700 dark:text-indigo-300">
                                                    {order.designerId && users[order.designerId] ? users[order.designerId] : 'مصمم'}
                                                </span>
                                                {showDesignerCost && !usesRejectionCost && compactCost(effectiveDisplayedDesignCost, hasZeroEffectiveCost ? false : hasManualDesignCost, 'indigo')}
                                            </div>
                                            {/* Divider */}
                                            <div className="w-full h-px bg-teal-200 dark:bg-teal-700/50 my-0.5"></div>
                                            {/* Supplier (Bottom) */}
                                            <div className="flex items-center gap-1 text-center">
                                                <Building2 size={14} className="text-teal-600 dark:text-teal-400" />
                                                <span className="max-w-[100px] whitespace-normal break-words text-center text-xs font-bold leading-tight text-teal-700 dark:text-teal-300">
                                                    {order.supplierId && suppliers[order.supplierId] ? suppliers[order.supplierId] : 'خراطة'}
                                                </span>
                                                {!usesRejectionCost && compactCost(effectiveDisplayedLabCost, hasZeroEffectiveCost ? false : hasManualLabCost, 'teal')}
                                            </div>
                                        </div>
                                    ) : order.supplierId && suppliers[order.supplierId] ? (
                                        /* Full External Lab */
                                        <>
                                            <Building2 size={16} className="text-teal-600 dark:text-teal-400 mb-1" />
                                            <span className="text-[10px] font-bold text-teal-600 dark:text-teal-400 uppercase tracking-wider">المعمل</span>
                                            <span className="mt-0.5 max-w-full whitespace-normal break-words text-center text-sm font-black leading-tight text-teal-700 dark:text-teal-300">
                                                {suppliers[order.supplierId]}
                                            </span>
                                            {!usesRejectionCost && compactCost(effectiveDisplayedLabCost, hasZeroEffectiveCost ? false : hasManualLabCost, 'teal')}
                                        </>
                                    ) : order.designerId && users[order.designerId] ? (
                                        /* Designer Only */
                                        <>
                                            <User size={16} className="text-indigo-600 dark:text-indigo-400 mb-1" />
                                            <span className="text-[10px] font-bold text-indigo-600 dark:text-indigo-400 uppercase tracking-wider">المصمم</span>
                                            <span className="text-sm font-black text-indigo-700 dark:text-indigo-300 leading-tight text-center mt-0.5">
                                                {users[order.designerId]}
                                            </span>
                                            {showDesignerCost && !usesRejectionCost && compactCost(effectiveDisplayedDesignCost, hasZeroEffectiveCost ? false : hasManualDesignCost, 'indigo')}
                                        </>
                                    ) : (
                                        /* Internal Lab */
                                        <>
                                            <Building2 size={16} className="text-surface-400 mb-1" />
                                            <span className="text-[10px] font-bold text-surface-400 uppercase tracking-wider">معمل داخلي</span>
                                        </>
                                    )}
                                </div>
                            </div>
                        )}

                        {/* Invoice Total - Admin Only - Far Right Column */}
                        {userRole === 'admin' && (
                            <div className="col-span-1 lg:col-span-2 flex flex-col gap-2 items-center justify-center min-h-[80px]">
                                <div className="h-full w-full flex flex-col items-center justify-center bg-gradient-to-br from-green-50 to-emerald-50 dark:from-green-900/20 dark:to-emerald-900/20 border border-green-200 dark:border-green-800/50 rounded-xl p-3">
                                    <span className="text-[10px] font-bold text-green-600 dark:text-green-400 uppercase tracking-wider mb-1">
                                        {hasZeroEffectiveSalePrice ? 'الإجمالي غير محتسب' : 'الإجمالي'}
                                    </span>
                                    {hasZeroEffectiveSalePrice ? (
                                        <>
                                            <span className="text-xs font-bold text-surface-500 line-through decoration-red-300 decoration-1 dark:text-surface-400 dark:decoration-red-700/60">
                                                {(order.totalPrice || 0).toLocaleString('en-EG')} ج.م
                                            </span>
                                            <span className="text-xl font-black text-red-600 dark:text-red-300 leading-none">
                                                0
                                            </span>
                                            <span className="text-[10px] font-bold text-red-500 dark:text-red-400 mt-0.5">ج.م</span>
                                        </>
                                    ) : (
                                        <>
                                            <span className="text-xl font-black text-green-700 dark:text-green-300 leading-none">
                                                {effectiveDoctorAmount.toLocaleString('en-EG')}
                                            </span>
                                            <span className="text-[10px] font-bold text-green-600 dark:text-green-400 mt-0.5">ج.م</span>
                                        </>
                                    )}
                                </div>

                                {/* Rejection Financial Review - Admin Only */}
                                {usesRejectionCost && (
                                    <button
                                        type="button"
                                        aria-label={issueState === 'redo' ? 'تعديل المراجعة المالية للأوردر الأصلي' : 'تعديل المراجعة المالية للأوردر المرفوض'}
                                        className="group w-full rounded-xl border border-red-200 bg-red-50 p-2 text-right transition-colors hover:bg-red-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-500 dark:border-red-800/50 dark:bg-red-900/20 dark:hover:bg-red-900/30"
                                        onClick={() => {
                                            setEditCostValue(order.rejectedLabCost ?? '');
                                            setEditDesignerCostValue(order.rejectedDesignerCost ?? '');
                                            setEditDoctorAmount(order.rejectedDoctorAmount ?? order.totalPrice ?? 0);
                                            setDeferLabCost(order.rejectedLabCostStatus !== 'resolved');
                                            setDeferDesignerCost(order.rejectedDesignerCostStatus !== 'resolved');
                                            setFinancialEditReason('تم الاتفاق مع الطبيب/المورد على مبلغ جديد');
                                            setIsEditingCost(true);
                                        }}
                                        title="تعديل تحمل الطبيب واستحقاق المورد والمصمم"
                                    >
                                        <div className="mb-1.5 flex items-center justify-between gap-2 border-b border-red-200/70 pb-1.5 dark:border-red-800/60">
                                            <span className="text-[10px] font-black text-red-700 dark:text-red-300">
                                                {isFinancialReviewPending ? 'بانتظار المراجعة المالية' : 'تعديل المراجعة المالية'}
                                            </span>
                                            <Edit3 size={12} className="text-red-500 transition-transform group-hover:scale-110" />
                                        </div>
                                        {isFinancialReviewPending ? (
                                            <div className="text-[10px] font-bold text-amber-700">لم يُحدد تحمّل الطبيب أو استحقاق الأطراف بعد.</div>
                                        ) : (
                                            <div className="flex items-center justify-between gap-2 text-[10px] font-bold text-red-700 dark:text-red-300">
                                                <span>تحمل الطبيب</span>
                                                <span>{effectiveDoctorAmount.toLocaleString('en-EG')} ج.م</span>
                                            </div>
                                        )}
                                        {order.supplierId && (
                                            <div className="mt-1 flex items-center justify-between gap-2 text-[10px] font-bold text-red-700 dark:text-red-300">
                                                <span>استحقاق المورد</span>
                                                <span>
                                                    {(order.rejectedLabCost || 0).toLocaleString('en-EG')} ج.م
                                                </span>
                                            </div>
                                        )}
                                        {showDesignerCost && order.designerId && (
                                            <div className="mt-1 flex items-center justify-between gap-2 text-[10px] font-bold text-red-700 dark:text-red-300">
                                                <span>استحقاق المصمم</span>
                                                <span>
                                                    {(order.rejectedDesignerCost || 0).toLocaleString('en-EG')} ج.م
                                                </span>
                                            </div>
                                        )}
                                    </button>
                                )}
                            </div>
                        )}
                    </div>

                    {/* Notes & Instructions */}
                    {(order.instructions || latestComment) && (
                        <div className="px-3 py-1.5 bg-yellow-50/40 dark:bg-yellow-900/5 border-t border-dashed border-surface-200 dark:border-surface-700">
                            {order.instructions && (
                                <div className="flex items-start gap-1.5 mb-0.5">
                                    <StickyNote size={12} className="text-yellow-600 mt-0.5 shrink-0" />
                                    <p className="text-[10px] text-surface-700 dark:text-surface-300 leading-relaxed font-medium">
                                        <span className="text-yellow-700 font-bold ml-1">تعليمات:</span>
                                        {order.instructions}
                                    </p>
                                </div>
                            )}
                            {latestComment && (
                                <div className="flex items-start gap-1.5">
                                    <MessageCircle size={12} className="text-primary-500 mt-0.5 shrink-0" />
                                    <p className="text-[10px] text-surface-600 dark:text-surface-400 leading-relaxed">
                                        <span className="text-primary-700 font-bold ml-1">{latestComment.userName}:</span>
                                        "{latestComment.text}"
                                    </p>
                                </div>
                            )}
                        </div>
                    )}

                    {/* Footer Actions */}
                    <div className="bg-black/5 dark:bg-white/5 px-2 sm:px-3 py-2 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:pb-2 border-t border-black/5 dark:border-white/5 flex flex-col sm:flex-row flex-wrap justify-between items-stretch sm:items-center gap-3">
                        {/* Left: Quick Actions */}
                        <div className="flex flex-wrap sm:flex-nowrap items-center gap-2 flex-1">
                            {managedByProduction && canOpenProduction && !isDelivered && (
                                <Link to={`/production/board?case=${encodeURIComponent(order.caseId)}&tab=${productionTab}`} className="rounded-lg border border-cyan-200 bg-cyan-50 px-3 py-2 text-xs font-bold text-cyan-900 hover:bg-cyan-100">
                                    فتح الحالة في الإنتاج
                                </Link>
                            )}
                            {/* Workflow Action Bar (WF-4) */}
                            {!isDesigner && <WorkflowActionBar
                                order={order}
                                userRole={userRole}
                                onStatusChange={onStatusChange}
                                onRedo={onRedo}
                                showRejectedDesignerCost={showDesignerCost}
                                showLegacyFallback={userRole === 'admin'}
                                managedByProduction={managedByProduction}
                                disabled={userRole === 'lab' && isDelivered}
                            />}

                            {/* Archive Action for Cancelled/Rejected only — NOT for Returned orders */}
                            {canArchiveOrders && isRedStatus && !order.isArchived && !order.isDeleted && (
                                <button
                                    onClick={() => handleArchive(true)}
                                    className="flex min-h-10 items-center gap-1 bg-red-50 hover:bg-red-100 text-red-700 px-3 py-1.5 rounded-lg text-xs font-bold transition-colors border border-red-200 sm:min-h-0"
                                    title="أرشفة الحالة (إخفاء)"
                                >
                                    <ArchiveIcon size={14} />
                                    <span>أرشفة</span>
                                </button>
                            )}

                            {/* Restore Action (both archived and deleted) */}
                            {canArchiveOrders && (order.isArchived || order.isDeleted) && (
                                <button
                                    onClick={handleRestore}
                                    className="flex min-h-10 items-center gap-1 bg-gray-100 hover:bg-gray-200 text-gray-700 px-3 py-1.5 rounded-lg text-xs font-bold transition-colors border border-gray-300 sm:min-h-0"
                                    title="استعادة الطلب"
                                >
                                    <RotateCcw size={14} />
                                    <span>استعادة</span>
                                </button>
                            )}

                            {/* Tech Actions - Only for admin, designer, lab */}
                            {onTechAction && issueState !== 'lab_rejected' && (canAccessDesignerFeatures(currentUser)
                                || ((userRole === 'admin' || hasRepresentativeScope(userRole)) && order.technicianStatus === 'Rejected')) && (
                                <>
                                    <div className="h-4 w-px bg-surface-300 mx-1 hidden sm:block"></div>
                                    <div className="flex bg-white rounded-lg border border-surface-200 p-0.5 shadow-sm">
                                        <button
                                            onClick={() => onTechAction(order.id, 'Approved')}
                                    className={`grid min-h-10 min-w-10 place-items-center rounded hover:bg-green-50 text-surface-400 hover:text-green-600 transition-colors sm:min-h-0 sm:min-w-0 sm:p-1.5 ${order.technicianStatus === 'Approved' ? 'bg-green-100 text-green-700' : ''}`}
                                            title="قبول"
                                        >
                                            <Check size={14} />
                                        </button>
                                        <button
                                            onClick={() => onTechAction(order.id, 'NeedDetails')}
                                            className={`grid min-h-10 min-w-10 place-items-center rounded hover:bg-orange-50 text-surface-400 hover:text-orange-600 transition-colors sm:min-h-0 sm:min-w-0 sm:p-1.5 ${order.technicianStatus === 'NeedDetails' ? 'bg-orange-100 text-orange-700' : ''}`}
                                            title="تفاصيل"
                                        >
                                            <MessageCircle size={14} />
                                        </button>
                                        {(userRole === 'admin' || (hasRepresentativeScope(userRole) && order.technicianStatus === 'Rejected')) && (
                                            <button
                                                onClick={() => onTechAction(order.id, 'Rejected')}
                                                className={`grid min-h-10 min-w-10 place-items-center rounded hover:bg-red-50 text-surface-400 hover:text-red-600 transition-colors sm:min-h-0 sm:min-w-0 sm:p-1.5 ${order.technicianStatus === 'Rejected' ? 'bg-red-100 text-red-700' : ''}`}
                                                title="رفض"
                                            >
                                                <AlertTriangle size={14} />
                                            </button>
                                        )}
                                    </div>
                                </>
                            )}

                        </div>

                        {/* Business tools are never part of the designer workspace. */}
                        {!isDesigner && <div className="flex items-center justify-end gap-1.5 sm:gap-2 mt-2 sm:mt-0 border-t border-surface-200/50 sm:border-0 pt-2 sm:pt-0">
                            {(userRole === 'admin' || hasRepresentativeScope(userRole) || currentUser?.customPermissions?.edit_orders) && onEdit && (
                                <Button size="sm" variant="ghost" aria-label="تعديل الأوردر" className="min-h-10 h-10 w-10 p-0 sm:min-h-0 sm:h-7 sm:w-7" onClick={() => onEdit(order)} title="تعديل">
                                    <Settings size={14} />
                                </Button>
                            )}
                            {userRole === 'admin' && onDelete && (
                                <Button size="sm" variant="ghost" aria-label="حذف الأوردر" className="min-h-10 h-10 w-10 p-0 text-red-500 hover:text-red-600 hover:bg-red-50 sm:min-h-0 sm:h-7 sm:w-7" onClick={() => { setDeleteReason(''); setDeleteError(''); setConfirmDelete(true); }} title={deleteTitle}>
                                    <Trash2 size={14} />
                                </Button>
                            )}


                            {!isDesigner && !hideSensitiveInfo && onExportInvoice && (
                                <Button size="sm" variant="ghost" aria-label="تصدير فاتورة الأوردر PDF" className="min-h-10 h-10 w-10 p-0 text-blue-500 hover:text-blue-700 hover:bg-blue-50 sm:min-h-0 sm:h-7 sm:w-7" onClick={() => onExportInvoice(order)} title="فاتورة PDF">
                                    <FileDown size={14} />
                                </Button>
                            )}
                            {!isDesigner && <Button size="sm" variant="ghost" aria-label="عرض سجل الأوردر" className="min-h-10 h-10 w-10 p-0 text-primary-500 sm:min-h-0 sm:h-7 sm:w-7" onClick={handleShowHistory} title="سجل">
                                <History size={14} />
                            </Button>}
                        </div>}
                    </div>
                </div>
            </Card>

            <OrderHistoryModal
                isOpen={showHistory}
                onClose={() => setShowHistory(false)}
                history={historyData}
                isLoading={historyLoading}
                events={eventsData}
                eventsLoading={eventsLoading}
                eventsError={eventsError}
                showBusinessTimeline={canViewBusinessTimeline}
                doctors={doctors}
                suppliers={suppliers}
                users={users}
            />


            {/* Edit Rejection Cost Dialog */}
            <ConfirmDialog
                isOpen={confirmDelete}
                title={voidDeliveredOrder ? 'إبطال أوردر أُنشئ بالغلط' : 'حذف الأوردر'}
                message={voidDeliveredOrder
                    ? 'سيختفي الأوردر من قوائم التشغيل، وتُعكس استحقاقاته، ويُحفظ السبب في سجل المراجعة.'
                    : 'سيختفي الأوردر من قوائم التشغيل.'}
                confirmLabel={voidDeliveredOrder ? 'تأكيد الإبطال' : 'تأكيد الحذف'}
                isLoading={deleting}
                confirmDisabled={voidDeliveredOrder && !deleteReason.trim()}
                onConfirm={submitDelete}
                onCancel={() => { if (!deletePending.current) setConfirmDelete(false); }}
            >
                {voidDeliveredOrder && (
                    <label className="block text-sm">
                        سبب الإبطال
                        <Input value={deleteReason} disabled={deleting} onChange={event => setDeleteReason(event.target.value)} />
                    </label>
                )}
                {deleteError && <p role="alert" className="mt-2 text-sm text-red-600">{deleteError}</p>}
            </ConfirmDialog>
            <ConfirmDialog
                isOpen={isEditingCost}
                title={issueState === 'redo' ? 'المراجعة المالية للأوردر الأصلي' : 'المراجعة المالية للأوردر المرفوض'}
                message="راجع مبلغ الطبيب واستحقاق المورد والمصمم. سيتم تطبيق التعديل وإعادة التوزيع كعملية واحدة."
                variant="info"
                confirmLabel="حفظ التعديلات"
                cancelLabel="إلغاء"
                onConfirm={handleUpdateRejectedCost}
                onCancel={() => setIsEditingCost(false)}
                confirmDisabled={isSavingFinancialReview || editDoctorAmount === '' || !financialEditReason.trim()}
            >
                <div className="space-y-4 text-right">
                    <div>
                        <label className="block text-sm font-medium text-surface-700 mb-1">
                            المبلغ الذي يتحمله الطبيب (ج.م)
                        </label>
                        <Input
                            type="number"
                            min="0"
                            max={order.totalPrice || 0}
                            value={editDoctorAmount}
                            onChange={(e) => setEditDoctorAmount(e.target.value === '' ? '' : Number(e.target.value))}
                            autoFocus
                        />
                    </div>
                    <div className="rounded-lg border border-surface-200 p-3">
                        <label className="mb-2 flex items-center gap-2 text-sm font-medium text-surface-700">
                            <input
                                type="checkbox"
                                checked={deferLabCost}
                                onChange={(e) => setDeferLabCost(e.target.checked)}
                                disabled={!order.supplierId}
                            />
                            تحديد استحقاق المورد لاحقًا
                        </label>
                    <label className="block text-sm font-medium text-surface-700 mb-1">
                        {issueState === 'redo' ? 'تكلفة الرفض المستحقة للمعمل الأصلي (ج.م)' : 'المبلغ المستحق للمعمل (ج.م)'}
                    </label>
                    <div className="relative">
                        <DollarSign className="absolute left-3 top-1/2 -translate-y-1/2 text-surface-400" size={16} />
                        <Input
                            type="number"
                            min="0"
                            className="pl-10"
                            value={editCostValue}
                            onChange={(e) => setEditCostValue(e.target.value ? Number(e.target.value) : '')}
                            disabled={deferLabCost || !order.supplierId}
                        />
                    </div>
                    </div>
                {showDesignerCost && (
                    <div className="rounded-lg border border-surface-200 p-3">
                        <label className="mb-2 flex items-center gap-2 text-sm font-medium text-surface-700">
                            <input
                                type="checkbox"
                                checked={deferDesignerCost}
                                onChange={(e) => setDeferDesignerCost(e.target.checked)}
                                disabled={!order.designerId}
                            />
                            تحديد استحقاق المصمم لاحقًا
                        </label>
                        <label className="block text-sm font-medium text-surface-700 mb-1">
                            المبلغ المستحق للمصمم (ج.م)
                        </label>
                        <Input
                            type="number"
                            min="0"
                            value={editDesignerCostValue}
                            onChange={(e) => setEditDesignerCostValue(e.target.value ? Number(e.target.value) : '')}
                            disabled={deferDesignerCost || !order.designerId}
                        />
                    </div>
                )}
                    <div>
                        <label className="block text-sm font-medium text-surface-700 mb-1">
                            سبب التعديل المالي <span className="text-red-500">*</span>
                        </label>
                        <textarea
                            value={financialEditReason}
                            onChange={(e) => setFinancialEditReason(e.target.value)}
                            rows={2}
                            className="w-full rounded-lg border border-surface-200 px-3 py-2 text-sm"
                            placeholder="مثال: تم الاتفاق مع الطبيب/المورد على مبلغ جديد"
                        />
                    </div>
                </div>
            </ConfirmDialog>
        </motion.div>
    );
};

export default memo(OrderCard);
