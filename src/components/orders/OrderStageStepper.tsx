import { differenceInCalendarDays, differenceInHours } from 'date-fns';
import type { Order } from '../../services/db';
import { getEffectiveProductionStatus } from '../../constants/orderLifecycle';

interface OrderStageStepperProps {
    order: Order;
    labName: string;
    designerName?: string;
    isLate?: boolean;
    hasIssue?: boolean;
}

function formatTimeInStage(order: Order): string {
    const refDateStr = order.statusHistory?.[order.statusHistory.length - 1]?.enteredAt || order.createdAt;
    if (!refDateStr) return 'حديثاً';
    const refDate = new Date(refDateStr);
    if (Number.isNaN(refDate.getTime())) return 'حديثاً';
    const now = new Date();
    const hours = Math.max(0, differenceInHours(now, refDate));
    if (hours < 1) return 'أقل من ساعة';
    if (hours < 24) return `منذ ${hours} ساعة`;
    const days = differenceInCalendarDays(now, refDate);
    if (days === 1) return 'منذ يوم';
    if (days === 2) return 'منذ يومين';
    return `منذ ${days} أيام`;
}

export function OrderStageStepper({ order, labName, designerName, isLate, hasIssue }: OrderStageStepperProps) {
    const isSplit = order.workflowType === 'split';
    const isTryIn = order.deliveryType === 'TryIn';
    const prodStatus = getEffectiveProductionStatus(order);

    let steps: string[];
    if (isTryIn) {
        steps = isSplit
            ? ['استلام', 'قيد التصميم', 'قيد التنفيذ', 'Try-In', 'موافقة الطبيب', 'تنفيذ الفاينال', 'جاهز نهائي', 'تم التسليم']
            : ['استلام', 'قيد التنفيذ', 'Try-In', 'موافقة الطبيب', 'تنفيذ الفاينال', 'جاهز نهائي', 'تم التسليم'];
    } else {
        steps = isSplit
            ? ['استلام', 'قيد التصميم', 'قيد التنفيذ', 'جاهز نهائي', 'تم التسليم']
            : ['استلام', 'قيد التنفيذ', 'جاهز نهائي', 'تم التسليم'];
    }

    let activeIdx = 0;
    const off = isSplit ? 1 : 0;
    if (isTryIn) {
        if (prodStatus === 'designing') activeIdx = 1;
        else if (prodStatus === 'in_production') activeIdx = 1 + off;
        else if (prodStatus === 'try_in_ready') activeIdx = 2 + off;
        else if (prodStatus === 'waiting_doctor') activeIdx = 3 + off;
        else if (prodStatus === 'finalization') activeIdx = 4 + off;
        else if (prodStatus === 'final_ready') activeIdx = steps.length - 2;
        else if (prodStatus === 'final_delivered') activeIdx = steps.length - 1;
    } else {
        if (prodStatus === 'designing') activeIdx = 1;
        else if (prodStatus === 'in_production' || prodStatus === 'finalization') activeIdx = isSplit ? 2 : 1;
        else if (prodStatus === 'final_ready') activeIdx = steps.length - 2;
        else if (prodStatus === 'final_delivered') activeIdx = steps.length - 1;
    }

    const stageTime = formatTimeInStage(order);

    return (
        <div className="rounded-2xl border border-[#dce1e6] bg-[#f8fafc] p-3 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="font-bold text-[#1f2e3c]">
                    مسار الحالة: <span className="text-[#2a70ab]">{labName}</span>
                    {designerName ? ` · المصمم: ${designerName}` : ''}
                </span>
                <span
                    className={`px-2 py-0.5 rounded-full text-[10.5px] font-bold ${
                        isLate || hasIssue
                            ? 'bg-red-100 text-red-700'
                            : 'bg-white border border-[#dce1e6] text-[#42565a]'
                    }`}
                >
                    {stageTime}
                </span>
            </div>
            <div className="flex items-center gap-1 overflow-x-auto scrollbar-hide">
                {steps.map((step, i) => (
                    <div key={step} className="flex items-center gap-1 shrink-0">
                        <span
                            className={`px-2 py-0.5 rounded-lg text-[10.5px] font-bold ${
                                i < activeIdx
                                    ? 'bg-emerald-100 text-emerald-800'
                                    : i === activeIdx
                                        ? 'bg-[#2a70ab] text-white'
                                        : 'bg-white border border-[#dce1e6] text-slate-400'
                            }`}
                        >
                            {step}
                        </span>
                        {i < steps.length - 1 && <span className="text-slate-300">←</span>}
                    </div>
                ))}
            </div>
        </div>
    );
}
