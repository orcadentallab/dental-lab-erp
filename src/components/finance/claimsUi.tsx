import type { ReactNode } from 'react';
import {
    AlertCircle,
    AlertTriangle,
    CheckCircle2,
    Inbox,
    Loader2,
    Lock,
    RefreshCw,
} from 'lucide-react';
import { twMerge } from 'tailwind-merge';
import { claimsButtonSecondary, type ClaimsTone } from './claimsUiTokens';

const toneBadgeStyles: Record<ClaimsTone, string> = {
    emerald: 'border-emerald-200 bg-emerald-50 text-emerald-800',
    amber: 'border-amber-200 bg-amber-50 text-amber-900',
    red: 'border-red-200 bg-red-50 text-red-800',
    blue: 'border-blue-200 bg-blue-50 text-blue-800',
    primary: 'border-primary-200 bg-primary-50 text-primary-800',
    slate: 'border-surface-200 bg-surface-100 text-surface-700',
};

const toneTileStyles: Record<ClaimsTone, { box: string; icon: string; value: string }> = {
    emerald: {
        box: 'border-emerald-200/80 bg-emerald-50/70',
        icon: 'bg-emerald-100 text-emerald-700',
        value: 'text-emerald-900',
    },
    amber: {
        box: 'border-amber-200/80 bg-amber-50/70',
        icon: 'bg-amber-100 text-amber-800',
        value: 'text-amber-950',
    },
    red: {
        box: 'border-red-200/80 bg-red-50/70',
        icon: 'bg-red-100 text-red-700',
        value: 'text-red-900',
    },
    blue: {
        box: 'border-blue-200/80 bg-blue-50/70',
        icon: 'bg-blue-100 text-blue-700',
        value: 'text-blue-900',
    },
    primary: {
        box: 'border-primary-200/80 bg-primary-50/70',
        icon: 'bg-primary-100 text-primary-700',
        value: 'text-primary-900',
    },
    slate: {
        box: 'border-surface-200 bg-surface-50',
        icon: 'bg-surface-200/80 text-surface-700',
        value: 'text-surface-900',
    },
};

export function ClaimsBadge({
    tone = 'slate',
    icon,
    children,
    className,
}: {
    tone?: ClaimsTone;
    icon?: ReactNode;
    children: ReactNode;
    className?: string;
}) {
    return (
        <span
            className={twMerge(
                'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-bold leading-none',
                toneBadgeStyles[tone],
                className,
            )}
        >
            {icon}
            <span>{children}</span>
        </span>
    );
}

export function ClaimsMetricTile({
    label,
    value,
    tone = 'slate',
    icon,
    hint,
}: {
    label: string;
    value: ReactNode;
    tone?: ClaimsTone;
    icon?: ReactNode;
    hint?: string;
}) {
    const styles = toneTileStyles[tone];
    return (
        <div className={twMerge('rounded-xl border p-3 transition-colors', styles.box)}>
            <div className="flex items-center justify-between gap-2">
                <dt className="text-xs font-semibold text-surface-600">{label}</dt>
                {icon && (
                    <span className={twMerge('grid h-7 w-7 shrink-0 place-items-center rounded-lg', styles.icon)}>
                        {icon}
                    </span>
                )}
            </div>
            <dd className={twMerge('mt-1.5 text-base font-extrabold tabular-nums sm:text-lg', styles.value)}>
                {value}
            </dd>
            {hint && <p className="mt-0.5 text-[11px] text-surface-500">{hint}</p>}
        </div>
    );
}

export function ClaimsLoadingState({ message = 'جارٍ التحميل…' }: { message?: string }) {
    return (
        <div
            role="status"
            className="flex flex-col items-center justify-center gap-3 rounded-2xl border border-surface-200/80 bg-white p-8 text-center shadow-sm"
        >
            <Loader2 className="h-8 w-8 animate-spin text-primary-600" />
            <p className="text-sm font-semibold text-surface-600">{message}</p>
        </div>
    );
}

export function ClaimsEmptyState({
    title,
    description,
    icon,
}: {
    title: string;
    description?: string;
    icon?: ReactNode;
}) {
    return (
        <div className="flex flex-col items-center justify-center gap-2 rounded-2xl border border-dashed border-surface-200 bg-surface-50/60 p-8 text-center">
            <span className="grid h-12 w-12 place-items-center rounded-2xl bg-surface-100 text-surface-400">
                {icon ?? <Inbox className="h-6 w-6" />}
            </span>
            <p className="text-sm font-bold text-surface-800">{title}</p>
            {description && <p className="max-w-md text-xs text-surface-500">{description}</p>}
        </div>
    );
}

export function ClaimsAlertBanner({
    tone,
    message,
    onRetry,
    busy,
}: {
    tone: 'error' | 'success' | 'warning' | 'locked';
    message: string;
    onRetry?: () => void;
    busy?: boolean;
}) {
    const config = {
        error: {
            role: 'alert' as const,
            cls: 'border-red-200 bg-red-50 text-red-900',
            icon: <AlertCircle className="h-5 w-5 shrink-0 text-red-600" />,
        },
        success: {
            role: 'status' as const,
            cls: 'border-emerald-200 bg-emerald-50 text-emerald-950',
            icon: <CheckCircle2 className="h-5 w-5 shrink-0 text-emerald-600" />,
        },
        warning: {
            role: 'status' as const,
            cls: 'border-amber-200 bg-amber-50 text-amber-950',
            icon: <AlertTriangle className="h-5 w-5 shrink-0 text-amber-600" />,
        },
        locked: {
            role: 'status' as const,
            cls: 'border-red-200 bg-red-50/90 text-red-900',
            icon: <Lock className="h-5 w-5 shrink-0 text-red-600" />,
        },
    }[tone];

    return (
        <div
            role={config.role}
            className={twMerge(
                'flex flex-wrap items-center justify-between gap-3 rounded-xl border px-4 py-3 text-sm font-semibold',
                config.cls,
            )}
        >
            <div className="flex items-center gap-2.5">
                {config.icon}
                <span>{message}</span>
            </div>
            {onRetry && (
                <button
                    type="button"
                    disabled={busy}
                    onClick={onRetry}
                    className={claimsButtonSecondary + ' min-h-9 px-3 py-1.5 text-xs'}
                >
                    <RefreshCw className="h-3.5 w-3.5" />
                    <span>إعادة المحاولة</span>
                </button>
            )}
        </div>
    );
}
