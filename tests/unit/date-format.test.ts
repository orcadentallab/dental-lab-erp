import { describe, expect, it } from 'vitest';
import { formatAppDate, formatAppDateTime } from '../../src/utils/dateFormat';

const TODAY = new Date(2026, 11, 29); // 29 Dec 2026

describe('formatAppDate', () => {
    it('omits the year when the date is in the current year', () => {
        expect(formatAppDate('2026-12-16', { today: TODAY })).toBe('16-12');
        expect(formatAppDate(new Date(2026, 0, 5), { today: TODAY })).toBe('05-01');
    });

    it('shows the year when the date is in a past or future year', () => {
        expect(formatAppDate('2025-12-16', { today: TODAY })).toBe('16-12-2025');
        expect(formatAppDate('2027-01-05', { today: TODAY })).toBe('05-01-2027');
    });

    it('always shows the year when alwaysShowYear is true', () => {
        expect(formatAppDate('2026-12-16', { today: TODAY, alwaysShowYear: true })).toBe('16-12-2026');
    });

    it('handles full ISO timestamps and Date instances', () => {
        expect(formatAppDate('2026-12-16T10:30:00Z', { today: TODAY })).toBe('16-12');
        expect(formatAppDate('2025-03-04T10:30:00Z', { today: TODAY })).toBe('04-03-2025');
    });

    it('returns fallback for empty, null, or invalid values', () => {
        expect(formatAppDate('')).toBe('—');
        expect(formatAppDate(null)).toBe('—');
        expect(formatAppDate(undefined)).toBe('—');
        expect(formatAppDate('not-a-date', { fallback: '-' })).toBe('-');
    });
});

describe('formatAppDateTime', () => {
    it('formats date and time with Egyptian order and omits current year', () => {
        const result = formatAppDateTime('2026-12-16T14:30:00Z', { today: TODAY, timeZone: 'Africa/Cairo' });
        expect(result).toMatch(/^16-12 · /);
    });

    it('includes year when year differs from today', () => {
        const result = formatAppDateTime('2025-12-16T14:30:00Z', { today: TODAY, timeZone: 'Africa/Cairo' });
        expect(result).toMatch(/^16-12-2025 · /);
    });
});
