import { describe, expect, it } from 'vitest';
import { normalizeCompactSearchText } from '../../src/lib/searchUtils';

describe('claim line search', () => {
    it('finds Ahmed with or without hamza, marks and spaces', () => {
        const name = normalizeCompactSearchText('أَحمد\u00a0عماد');
        expect(name).toContain(normalizeCompactSearchText('احمد'));
        expect(name).toBe(normalizeCompactSearchText('احمدعماد'));
    });

    it('handles yeh, ta marbuta and tatweel without guessing different names', () => {
        const name = normalizeCompactSearchText('مــــروة   حمدى');
        expect(name).toBe(normalizeCompactSearchText('مروه حمدي'));
        expect(name).not.toContain(normalizeCompactSearchText('مريم'));
    });

    it('keeps references searchable across digit alphabets and case', () => {
        expect(normalizeCompactSearchText('LAB-١۲٣')).toBe(normalizeCompactSearchText('lab-123'));
    });
});
