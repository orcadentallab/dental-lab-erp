import { Bell, X } from 'lucide-react';
import type { ReactNode } from 'react';

interface OrderListModalProps {
    title: string;
    isOpen: boolean;
    onClose: () => void;
    children: ReactNode;
    showDoctor?: boolean;
    showDeliveryDate?: boolean;
    hideCaseId?: boolean;
    showOrderHeaders?: boolean;
    accent?: 'red' | 'amber' | 'blue' | 'teal';
    subtitle?: string;
    count?: number;
}

const ACCENT_HEADER_CLASSES: Record<'red' | 'amber' | 'blue' | 'teal', { header: string; icon: string; count: string }> = {
    red: {
        header: 'bg-red-50/70',
        icon: 'bg-red-100 text-red-700',
        count: 'bg-red-100 text-red-800 border border-red-200',
    },
    amber: {
        header: 'bg-amber-50/70',
        icon: 'bg-amber-100 text-amber-800',
        count: 'bg-amber-100 text-amber-800 border border-amber-200',
    },
    blue: {
        header: 'bg-[#eef3f7]',
        icon: 'bg-[#2a70ab]/15 text-[#2a70ab]',
        count: 'bg-[#2a70ab]/10 text-[#2a70ab] border border-[#2a70ab]/25',
    },
    teal: {
        header: 'bg-teal-50/70',
        icon: 'bg-teal-100 text-teal-800',
        count: 'bg-teal-100 text-teal-800 border border-teal-200',
    },
};

export default function OrderListModal({
    title,
    isOpen,
    onClose,
    children,
    accent = 'blue',
    subtitle,
    count,
}: OrderListModalProps) {
    if (!isOpen) return null;

    const theme = ACCENT_HEADER_CLASSES[accent];

    return (
        <div
            className="fixed inset-0 bg-[#1f2e3c]/50 backdrop-blur-[2px] flex items-center justify-center z-50 p-3 sm:p-5"
            onClick={(e) => {
                if (e.target === e.currentTarget) onClose();
            }}
        >
            <div
                className="bg-white rounded-2xl border border-[#dce1e6] w-full max-w-5xl max-h-[90vh] shadow-2xl overflow-hidden flex flex-col"
                dir="rtl"
            >
                {/* ORCA Modal Header */}
                <div className={`flex items-center justify-between gap-3 px-4 sm:px-5 py-4 border-b border-[#dce1e6] ${theme.header}`}>
                    <div className="flex items-center gap-3 min-w-0">
                        <div className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${theme.icon}`}>
                            <Bell size={18} />
                        </div>
                        <div className="min-w-0">
                            <div className="flex items-center gap-2 flex-wrap">
                                <h2 className="text-base sm:text-lg font-extrabold text-[#1f2e3c] truncate">{title}</h2>
                                {typeof count === 'number' && (
                                    <span className={`px-2.5 py-0.5 rounded-full text-xs font-extrabold font-mono ${theme.count}`}>
                                        {count}
                                    </span>
                                )}
                            </div>
                            {subtitle && <p className="text-xs text-[#42565a] mt-0.5">{subtitle}</p>}
                        </div>
                    </div>
                    <button
                        type="button"
                        onClick={onClose}
                        aria-label="إغلاق"
                        className="w-9 h-9 rounded-xl border border-[#dce1e6] bg-white hover:bg-[#eef3f7] text-[#42565a] hover:text-[#1f2e3c] grid place-items-center transition-colors cursor-pointer shrink-0"
                    >
                        <X size={18} />
                    </button>
                </div>

                {/* Cards Body */}
                <div className="flex-1 min-h-0 overflow-y-auto p-4 sm:p-5 bg-[#eef3f7]/55">
                    <div className="space-y-2.5">
                        {children}
                    </div>
                </div>
            </div>
        </div>
    );
}
