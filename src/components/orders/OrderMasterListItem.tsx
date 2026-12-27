import { AtSign } from 'lucide-react';
import type { Doctor, Order, Supplier, User } from '../../services/db';
import { getEffectiveIssueState, getEffectiveOrderDisplayStatus, getEffectiveProductionStatus } from '../../constants/orderLifecycle';
import { ISSUE_STATE_LABELS_AR } from '../../constants/workflow';
import { getForwardActions, type WorkflowAction } from '../../constants/workflowTransitions';
import { checkIsLate, getStatusText } from '../../utils/orderUtils';

export interface OrderMasterListItemProps {
    order: Order;
    doctors: Doctor[];
    suppliers: Supplier[];
    users: User[];
    isSelected: boolean;
    density: 'comfortable' | 'compact';
    isAdmin: boolean;
    hideFinancials: boolean;
    unreadChatCount?: number;
    userRole?: string;
    currentUserId?: string;
    currentUserName?: string;
    onSelect: (order: Order) => void;
    onQuickForward?: (order: Order, action: WorkflowAction) => void;
}

function formatShortDate(iso?: string | null): string {
    if (!iso) return '—';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso.slice(0, 10);
    return `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}`;
}

export function OrderMasterListItem({
    order,
    doctors,
    suppliers,
    users,
    isSelected,
    density,
    isAdmin,
    hideFinancials,
    unreadChatCount = 0,
    currentUserId,
    currentUserName,
    onSelect,
    onQuickForward,
}: OrderMasterListItemProps) {
    const resolvedDoctor = doctors.find(d => d.id === order.doctorId);
    const parentDoctor = resolvedDoctor?.parentId ? doctors.find(d => d.id === resolvedDoctor.parentId) : undefined;
    const doctorDisplayName = parentDoctor ? parentDoctor.name : (resolvedDoctor?.name || 'طبيب غير محدد');
    const performingDoctorName = parentDoctor ? resolvedDoctor?.name : undefined;

    const supplier = suppliers.find(s => s.id === order.supplierId);
    const labName = supplier?.name || 'بانتظار التعيين';
    const designer = users.find(u => u.id === order.designerId);

    const prodStatus = getEffectiveProductionStatus(order);
    const issueState = getEffectiveIssueState(order);
    const isLate = checkIsLate(order);
    const isMentioned = Boolean(
        currentUserId &&
        (order.comments || []).some(
            c =>
                (Array.isArray(c.mentionedUserIds) && c.mentionedUserIds.includes(currentUserId)) ||
                (currentUserName && c.text?.includes(`@${currentUserName}`))
        )
    );

    const statusLabel =
        issueState !== 'none'
            ? ISSUE_STATE_LABELS_AR[issueState]
            : getStatusText(getEffectiveOrderDisplayStatus(order) || order.status);

    const isProblem =
        issueState === 'doctor_rejected' ||
        issueState === 'lab_rejected' ||
        issueState === 'redo' ||
        issueState === 'cancelled';

    const theme = isProblem
        ? {
              card: 'border-r-4 border-r-red-600 bg-red-50/85 border-red-200/80 hover:bg-red-50',
              badge: 'bg-red-100 text-red-700 border border-red-200',
          }
        : issueState === 'returned'
            ? {
                  card: 'border-r-4 border-r-amber-500 bg-amber-50/80 border-amber-200/80 hover:bg-amber-50',
                  badge: 'bg-amber-100 text-amber-800 border border-amber-200',
              }
            : prodStatus === 'final_delivered'
                ? {
                      card: 'border-r-4 border-r-emerald-600 bg-emerald-50/75 border-emerald-200/80 hover:bg-emerald-50',
                      badge: 'bg-emerald-100 text-emerald-800 border border-emerald-200',
                  }
                : order.intakeState === 'pending_review'
                    ? {
                          card: 'border-r-4 border-r-teal-600 bg-teal-50/50 border-teal-200/80 hover:bg-teal-50',
                          badge: 'bg-teal-100 text-teal-800 border border-teal-200',
                      }
                    : {
                          card: 'border-r-4 border-r-[#2a70ab] bg-white border-[#dce1e6] hover:bg-slate-50',
                          badge:
                              prodStatus === 'final_ready'
                                  ? 'bg-sky-100 text-[#255989] border border-sky-200'
                                  : 'bg-[#eef3f7] text-[#2a70ab] border border-[#dce1e6]',
                      };

    const items = order.items || [];
    const totalUnits = items.reduce((sum, it) => {
        const count = Array.isArray(it.teethNumbers) && it.teethNumbers.length > 0 ? it.teethNumbers.length : 1;
        return sum + count;
    }, 0);
    const firstSvc = items[0]?.serviceType || '';
    const extraSvcs = items.length > 1 ? ` + ${items.length - 1} خدمات` : '';

    const deliveryTypeLabel =
        order.deliveryType === 'TryIn' &&
        prodStatus !== 'finalization' &&
        prodStatus !== 'final_ready' &&
        prodStatus !== 'final_delivered'
            ? 'Try-In'
            : 'Final';

    const formatMoney = (val?: number | null) =>
        hideFinancials ? '•••• ج' : `${Number(val || 0).toLocaleString()} ج`;

    const forwardActions = getForwardActions(prodStatus, issueState, {
        deliveryType: order.deliveryType,
        workflowType: order.workflowType,
        designUrl: order.designUrl,
        designRevisionId: order.designRevisionId,
        intakeState: order.intakeState,
    });
    const quickForward = forwardActions.find(a => !a.requiresNote);

    const connector = isSelected ? (
        <span
            className="hidden lg:block absolute -left-2 top-1/2 -translate-y-1/2 w-3.5 h-3.5 rotate-45 bg-[#2a70ab] rounded-[2px] shadow-xs"
            aria-hidden="true"
        />
    ) : null;

    if (density === 'compact') {
        return (
            <div
                onClick={() => onSelect(order)}
                className={`relative rounded-xl border px-3 py-2 cursor-pointer transition ${theme.card} ${
                    isSelected ? 'lg:ring-2 lg:ring-[#2a70ab] lg:shadow-md' : 'shadow-xs'
                }`}
            >
                {connector}
                <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 min-w-0">
                        <span className="font-mono text-[10.5px] font-bold text-[#42565a] shrink-0">#{order.caseId}</span>
                        <span className="text-[13.5px] font-extrabold text-[#1f2e3c] truncate">{order.patientName}</span>
                        {isMentioned && (
                            <span className="px-1.5 py-0.5 rounded-full bg-sky-100 text-[#2a70ab] border border-sky-200 text-[9.5px] font-bold inline-flex items-center gap-0.5 shrink-0">
                                <AtSign size={10} />
                                <span>إشارة</span>
                            </span>
                        )}
                    </div>
                    <span className={`px-1.5 py-0.5 rounded-full text-[10px] font-bold shrink-0 ${theme.badge}`}>
                        {statusLabel}
                    </span>
                </div>
                <div className="mt-1 flex items-center justify-between gap-2 text-[11px] text-[#42565a]">
                    <span className="truncate font-semibold text-[#2a70ab]">
                        د. {doctorDisplayName} <span className="text-[#42565a] font-normal">· {labName}</span>
                    </span>
                    <span className="font-mono shrink-0">
                        {formatShortDate(order.deliveryDate)}
                        {isAdmin && order.totalPrice ? (
                            <> · <strong className="text-[#1f2e3c]">{formatMoney(order.totalPrice)}</strong></>
                        ) : null}
                    </span>
                </div>
            </div>
        );
    }

    return (
        <div
            onClick={() => onSelect(order)}
            className={`relative rounded-2xl border p-3 cursor-pointer transition ${theme.card} ${
                isSelected ? 'lg:ring-2 lg:ring-[#2a70ab] lg:shadow-md' : 'shadow-xs'
            }`}
        >
            {connector}
            <div className="flex items-center justify-between gap-2 text-[11px]">
                <div className="flex items-center gap-1.5">
                    <span className="font-mono font-bold text-[#42565a]">#{order.caseId}</span>
                    <span className="px-1.5 py-0.5 rounded bg-white/80 border border-[#dce1e6] font-bold text-[10px]">
                        {deliveryTypeLabel}
                    </span>
                </div>
                <div className="flex items-center gap-1.5">
                    {isMentioned && (
                        <span className="px-1.5 py-0.5 rounded-full bg-sky-100 text-[#2a70ab] border border-sky-200 text-[10px] font-bold inline-flex items-center gap-0.5">
                            <AtSign size={10} />
                            <span>إشارة إليك</span>
                        </span>
                    )}
                    {isLate && (
                        <span className="px-1.5 py-0.5 rounded bg-red-600 text-white text-[10px] font-bold">متأخر</span>
                    )}
                    <span className={`px-2 py-0.5 rounded-full text-[10.5px] font-bold ${theme.badge}`}>
                        {statusLabel}
                    </span>
                </div>
            </div>

            <div className="mt-1.5 flex items-baseline justify-between gap-2">
                <div className="text-[15px] font-extrabold text-[#1f2e3c] truncate">{order.patientName}</div>
                <div className="text-[12.5px] font-bold text-[#2a70ab] shrink-0 truncate max-w-[55%]">
                    د. {doctorDisplayName}
                </div>
            </div>

            {(order.branchName || performingDoctorName) && (
                <div className="mt-1 flex items-center gap-1.5 flex-wrap">
                    {order.branchName && (
                        <span className="px-1.5 py-0.5 rounded bg-amber-50 border border-amber-200 text-amber-800 text-[10px] font-bold">
                            {order.branchName}
                        </span>
                    )}
                    {performingDoctorName && (
                        <span className="px-1.5 py-0.5 rounded bg-purple-50 border border-purple-200 text-purple-800 text-[10px] font-bold">
                            د. {performingDoctorName}
                        </span>
                    )}
                </div>
            )}

            <div className="mt-1 flex items-center justify-between gap-2 text-[11.5px] text-[#42565a]">
                <span className="truncate font-semibold">
                    {labName}
                    {designer ? ` · ${designer.name}` : ''}
                </span>
                <span className="font-mono shrink-0 flex items-center gap-1">
                    <span>تسليم {formatShortDate(order.deliveryDate)}</span>
                    {prodStatus === 'final_delivered' && order.accountingDeliveryDate && (
                        <span className="px-1 rounded bg-amber-100 text-amber-800 text-[9.5px] font-bold">
                            يدوي {formatShortDate(order.accountingDeliveryDate)}
                        </span>
                    )}
                </span>
            </div>

            <div className="mt-2 pt-1.5 border-t border-black/5 flex items-center justify-between gap-2 text-[11px]">
                <span className="text-[#42565a] truncate font-semibold">
                    {firstSvc}{' '}
                    <span className="font-mono font-bold text-[#1f2e3c]">×{totalUnits}</span>
                    {extraSvcs}
                    {order.shade ? (
                        <>
                            {' '}· <span className="font-mono font-bold">{order.shade}</span>
                        </>
                    ) : null}
                </span>
                <div className="flex items-center gap-1.5 shrink-0">
                    {unreadChatCount > 0 && (
                        <span className="px-1.5 py-0.5 rounded-full bg-[#2a70ab] text-white text-[10px] font-bold font-mono">
                            {unreadChatCount} رسائل
                        </span>
                    )}
                    {isAdmin && order.totalPrice ? (
                        <span className="font-mono font-extrabold text-[#1f2e3c]">{formatMoney(order.totalPrice)}</span>
                    ) : null}
                </div>
            </div>

            {/* Mobile 1-tap quick forward action */}
            {quickForward && onQuickForward && (
                <div className="mt-2 pt-2 border-t border-black/5 lg:hidden">
                    <button
                        type="button"
                        onClick={e => {
                            e.stopPropagation();
                            onQuickForward(order, quickForward);
                        }}
                        className="w-full min-h-10 rounded-xl bg-[#2a70ab] hover:bg-[#255989] text-white text-xs font-bold transition-colors"
                    >
                        {quickForward.label}
                    </button>
                </div>
            )}
        </div>
    );
}
