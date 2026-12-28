import React from 'react';
import { LEGACY_EXTERNAL_REGISTRATION_ENABLED } from '../../constants/externalRegistration';
import { useNavigate } from 'react-router-dom';
import { Trash2 } from 'lucide-react';
import type { Order } from '../../services/db';
import { getTechStatusBadge, getStatusColor, getStatusText } from '../../utils/orderUtils';
import { getOrderCardDisplayDate } from '../../utils/orderDisplay';
import { getEffectiveIssueState, getEffectiveOrderDisplayStatus, getEffectiveProductionStatus } from '../../constants/orderLifecycle';

interface OrderListItemProps {
    order: Order;
    labName?: string;
    designerName?: string;
    doctorName?: string;
    showDoctor?: boolean;
    deliveryDateLabel?: React.ReactNode;
    deliveryDateValue?: React.ReactNode;
    showDeliveryDate?: boolean;
    hideCaseId?: boolean;
    onEditDeliveryDate?: (order: Order) => void;
    onMarkReviewed?: () => void;
    onRegister?: (orderId: string) => void;
    showRegister?: boolean;
    onAccept?: (order: Order) => void;
    onArchive?: (orderId: string) => void;
    customDetails?: React.ReactNode;
    customActions?: React.ReactNode;
}

const OrderListItem = React.memo(function OrderListItem({
    order,
    labName,
    designerName,
    doctorName,
    showDoctor = false,
    deliveryDateLabel,
    deliveryDateValue,
    showDeliveryDate = false,
    hideCaseId = false,
    onEditDeliveryDate,
    onMarkReviewed,
    onRegister,
    showRegister = false,
    onAccept,
    onArchive,
    customDetails,
    customActions
}: OrderListItemProps) {
    const navigate = useNavigate();
    const displayDate = getOrderCardDisplayDate(order);

    const handleNavigate = () => {
        navigate(`/orders?highlight=${order.id}`);
    };

    const handleRowClick = (e: React.MouseEvent<HTMLDivElement>) => {
        const target = e.target;
        if (target instanceof Element && target.closest('button, a, input, select, textarea, label')) return;
        handleNavigate();
    };

    const assigneeDisplayName = [labName, designerName].filter(Boolean).join(' · ') || '—';
    const displayStatus = getEffectiveOrderDisplayStatus(order) || 'غير محدد';
    const issueState = getEffectiveIssueState(order);
    const isDelivered = getEffectiveProductionStatus(order) === 'final_delivered' && issueState === 'none';
    const canArchiveIssue = ['doctor_rejected', 'lab_rejected', 'returned', 'redo'].includes(issueState);

    const cardBorder =
        ['doctor_rejected', 'lab_rejected', 'redo', 'cancelled'].includes(issueState)
            ? 'border-r-4 border-r-red-600'
            : issueState === 'returned'
                ? 'border-r-4 border-r-amber-500'
                : order.intakeState === 'pending_review'
                    ? 'border-r-4 border-r-teal-600'
                    : 'border-r-4 border-r-[#2a70ab]';

    return (
        <div
            onClick={handleRowClick}
            title="فتح الحالة في صفحة الأوردرات"
            className={`bg-white rounded-2xl border border-[#dce1e6] ${cardBorder} p-3.5 shadow-xs hover:shadow-sm transition space-y-2.5 cursor-pointer`}
        >
            {/* Row 1: Case ID + Patient + Doctor + Status */}
            <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 flex-wrap min-w-0">
                    {!hideCaseId && (
                        <button
                            type="button"
                            dir="ltr"
                            onClick={handleNavigate}
                            className="font-mono text-xs font-bold px-2 py-0.5 rounded-lg bg-[#f8fafc] border border-[#dce1e6] text-[#1f2e3c] hover:bg-[#eef3f7] hover:text-[#2a70ab] cursor-pointer"
                        >
                            #{order.caseId}
                        </button>
                    )}
                    <span className="text-sm sm:text-base font-extrabold text-[#1f2e3c] truncate">
                        {order.patientName}
                    </span>
                    {(showDoctor || doctorName) && doctorName && (
                        <>
                            <span className="text-[#dce1e6] font-bold">·</span>
                            <span className="text-xs sm:text-sm font-extrabold text-[#2a70ab] truncate">
                                {doctorName}
                            </span>
                        </>
                    )}
                    {order.branchName && (
                        <span className="text-[10.5px] bg-amber-50 text-amber-800 border border-amber-200 px-1.5 py-0.5 rounded font-bold truncate max-w-[130px]" title={order.branchName}>
                            {order.branchName}
                        </span>
                    )}
                </div>

                <div className="flex items-center gap-1.5 flex-wrap shrink-0">
                    <span className={`text-[11px] px-2.5 py-0.5 rounded-full font-bold border ${getStatusColor(displayStatus)}`}>
                        {getStatusText(displayStatus)}
                    </span>
                    {order.technicianStatus && order.technicianStatus !== 'Pending' && (
                        <div className="scale-90 origin-right">
                            {getTechStatusBadge(order.technicianStatus)}
                        </div>
                    )}
                </div>
            </div>

            {/* Row 2: Services + Lab/Designer + Delivery Date */}
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#42565a]">
                <div className="flex items-center gap-1.5 flex-wrap min-w-0">
                    {order.items?.slice(0, 3).map((item, idx) => (
                        <span key={idx} dir="auto" className="px-2 py-0.5 rounded-lg bg-[#f8fafc] border border-[#dce1e6] font-semibold text-[#1f2e3c]">
                            {item.serviceType}
                        </span>
                    ))}
                    {order.items && order.items.length > 3 && (
                        <span className="text-[11px] font-bold text-[#42565a] bg-[#eef3f7] px-1.5 py-0.5 rounded-lg">
                            +{order.items.length - 3}
                        </span>
                    )}
                    <span className="text-[#dce1e6]">|</span>
                    <span dir="auto" className="font-semibold text-[#42565a] truncate">
                        {assigneeDisplayName}
                    </span>
                </div>

                {showDeliveryDate && (
                    <div className="flex items-center gap-1.5 shrink-0 font-mono font-bold text-[#1f2e3c]">
                        <span dir="auto">{deliveryDateValue || displayDate.date || '—'}</span>
                        {(deliveryDateLabel || displayDate.label) && (
                            <span className="text-[10.5px] font-sans font-normal text-[#42565a]">
                                ({deliveryDateLabel || displayDate.label})
                            </span>
                        )}
                    </div>
                )}
            </div>

            {/* Optional Custom Details */}
            {customDetails && (
                <div className="px-3 py-2 rounded-xl bg-[#f8fafc] border border-[#dce1e6] text-xs text-[#42565a] break-words [overflow-wrap:anywhere]">
                    {customDetails}
                </div>
            )}

            {/* Actions Row */}
            <div className="pt-2 border-t border-[#dce1e6]/70 flex flex-wrap items-center justify-end gap-2">
                {customActions ? (
                    customActions
                ) : (
                    <>
                        {(canArchiveIssue || order.technicianStatus === 'Rejected') && onArchive && (
                            <button
                                type="button"
                                onClick={() => {
                                    if (confirm('هل أنت متأكد من أرشفة هذه الحالة؟')) {
                                        onArchive(order.id);
                                    }
                                }}
                                className="px-3 py-1.5 rounded-xl border border-[#dce1e6] bg-white hover:bg-red-50 hover:text-red-700 text-[#42565a] text-xs font-bold transition-colors flex items-center gap-1 cursor-pointer"
                                title="أرشفة"
                            >
                                <Trash2 size={13} />
                                <span>أرشفة</span>
                            </button>
                        )}
                        <button
                            type="button"
                            onClick={handleNavigate}
                            className="px-3.5 py-1.5 rounded-xl border border-[#dce1e6] bg-white hover:bg-[#eef3f7] text-[#1f2e3c] text-xs font-bold transition-colors cursor-pointer"
                        >
                            تفاصيل
                        </button>
                        {onEditDeliveryDate && (
                            <button
                                type="button"
                                onClick={() => onEditDeliveryDate(order)}
                                className="px-3.5 py-1.5 rounded-xl bg-[#2a70ab] hover:bg-[#255989] text-white text-xs font-bold transition-colors cursor-pointer"
                            >
                                تعديل التسليم
                            </button>
                        )}
                        {onMarkReviewed && (
                            <button
                                type="button"
                                onClick={onMarkReviewed}
                                className="px-3.5 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold transition-colors cursor-pointer"
                            >
                                تمت المراجعة
                            </button>
                        )}
                        {LEGACY_EXTERNAL_REGISTRATION_ENABLED && showRegister && !order.isRegistered && isDelivered && onRegister && (
                            <button
                                type="button"
                                onClick={() => onRegister(order.id)}
                                className="px-3.5 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold transition-colors cursor-pointer"
                            >
                                تسجيل
                            </button>
                        )}
                        {onAccept && (
                            <button
                                type="button"
                                onClick={() => onAccept(order)}
                                className="px-3.5 py-1.5 rounded-xl bg-teal-600 hover:bg-teal-700 text-white text-xs font-bold transition-colors cursor-pointer"
                            >
                                قبول الحالة
                            </button>
                        )}
                    </>
                )}
            </div>
        </div>
    );
});

export default OrderListItem;
