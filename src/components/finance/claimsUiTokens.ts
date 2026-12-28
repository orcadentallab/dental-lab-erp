import { formatAppDateTime } from '../../utils/dateFormat';

export type ClaimsTone = 'emerald' | 'amber' | 'red' | 'blue' | 'primary' | 'slate';

export const claimsCardClass =
    'rounded-2xl border border-surface-200/80 bg-white p-4 shadow-sm transition-colors sm:p-5';

export const claimsSubCardClass =
    'rounded-xl border border-surface-200/80 bg-surface-50/70 p-3';

export const claimsFieldClass =
    'min-h-11 w-full rounded-xl border border-surface-200 bg-surface-50 px-3 py-2 text-sm text-surface-900 transition-all placeholder:text-surface-400 focus:border-primary-500 focus:bg-white focus:outline-none focus:ring-2 focus:ring-primary-500/20 disabled:cursor-not-allowed disabled:opacity-60';

export const claimsButtonPrimary =
    'inline-flex min-h-11 items-center justify-center gap-2 rounded-xl bg-primary-600 px-4 py-2 text-sm font-semibold text-white shadow-sm shadow-primary-500/25 transition-all hover:bg-primary-700 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-50';

export const claimsButtonSecondary =
    'inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border border-surface-200 bg-white px-3.5 py-2 text-sm font-semibold text-surface-700 transition-all hover:bg-surface-50 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-50';

export const claimsButtonDanger =
    'inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border border-red-200 bg-red-50 px-3.5 py-2 text-sm font-semibold text-red-700 transition-all hover:bg-red-100 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-50';

export function formatEgp(amount: number | null | undefined, withCurrency = true): string {
    if (amount == null || !Number.isFinite(amount)) return '—';
    const formatted = amount.toLocaleString('en-US');
    return withCurrency ? `${formatted} ج.م` : formatted;
}

export function formatCount(value: number): string {
    return value.toLocaleString('en-US');
}

export function formatMonthAr(period: string): string {
    const raw = period.slice(0, 7);
    const [year, month] = raw.split('-').map(Number);
    if (!year || !month) return raw;
    const date = new Date(Date.UTC(year, month - 1, 1));
    return date.toLocaleDateString('ar-EG-u-nu-latn', { month: 'long', year: 'numeric', timeZone: 'UTC' });
}

export function formatDateTimeAr(value: string | Date, timeZone?: string): string {
    return formatAppDateTime(value, { timeZone });
}
