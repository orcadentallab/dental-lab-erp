export interface FormatAppDateOptions {
    today?: Date;
    alwaysShowYear?: boolean;
    fallback?: string;
}

export interface FormatAppDateTimeOptions extends FormatAppDateOptions {
    timeZone?: string;
}

const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

function pad2(n: number): string {
    return String(n).padStart(2, '0');
}

/**
 * Formats a date in Egyptian order (`DD-MM` for the current year,
 * `DD-MM-YYYY` when the year differs from `today` or `alwaysShowYear` is set).
 */
export function formatAppDate(
    value: string | Date | null | undefined,
    options: FormatAppDateOptions = {}
): string {
    const { today = new Date(), alwaysShowYear = false, fallback = '—' } = options;
    if (!value) return fallback;

    let year: number;
    let month: number;
    let day: number;

    if (typeof value === 'string') {
        const trimmed = value.trim();
        if (!trimmed) return fallback;
        const isoMatch = trimmed.match(ISO_DATE_RE);
        if (isoMatch) {
            year = Number(isoMatch[1]);
            month = Number(isoMatch[2]);
            day = Number(isoMatch[3]);
        } else {
            const parsed = new Date(trimmed);
            if (Number.isNaN(parsed.getTime())) return fallback;
            year = parsed.getFullYear();
            month = parsed.getMonth() + 1;
            day = parsed.getDate();
        }
    } else {
        if (Number.isNaN(value.getTime())) return fallback;
        year = value.getFullYear();
        month = value.getMonth() + 1;
        day = value.getDate();
    }

    const dd = pad2(day);
    const mm = pad2(month);
    if (alwaysShowYear || year !== today.getFullYear()) {
        return `${dd}-${mm}-${year}`;
    }
    return `${dd}-${mm}`;
}

/**
 * Formats a timestamp as `<DD-MM[-YYYY]> · <HH:MM>` using Western digits.
 */
export function formatAppDateTime(
    value: string | Date | null | undefined,
    options: FormatAppDateTimeOptions = {}
): string {
    const { today = new Date(), alwaysShowYear = false, fallback = '—', timeZone } = options;
    if (!value) return fallback;

    const d = value instanceof Date ? value : new Date(value);
    if (Number.isNaN(d.getTime())) return fallback;

    const datePart = timeZone
        ? formatAppDate(
            new Intl.DateTimeFormat('en-CA', {
                timeZone,
                year: 'numeric',
                month: '2-digit',
                day: '2-digit',
            }).format(d),
            { today, alwaysShowYear, fallback }
        )
        : formatAppDate(d, { today, alwaysShowYear, fallback });

    const timePart = d.toLocaleTimeString('ar-EG-u-nu-latn', {
        hour: '2-digit',
        minute: '2-digit',
        ...(timeZone ? { timeZone } : {}),
    });

    return `${datePart} · ${timePart}`;
}
