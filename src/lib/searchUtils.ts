export const generateArabicSearchPattern = (term: string): string => {
    const tokens = Array.from(term.trim())
        .filter(char => !/\s/.test(char))
        .map(char => {
            if (/[اأإآ]/.test(char)) return '[اأإآ]';
            if (/[يى]/.test(char)) return '[يى]';
            if (/[هة]/.test(char)) return '[هة]';
            return char.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        });

    return tokens.join('[[:space:]]*');
};

export const normalizeArabicText = (text: string): string => {
    return text
        .replace(/[أإآ]/g, 'ا')
        .replace(/[ى]/g, 'ي')
        .replace(/[ة]/g, 'ه');
};

/** Loose matching for text filters, without changing the stored names or references. */
export const normalizeCompactSearchText = (text: string): string =>
    normalizeArabicText(text.normalize('NFKC'))
        .replace(/ٱ/g, 'ا')
        .replace(/ؤ/g, 'و')
        .replace(/ئ/g, 'ي')
        .replace(/[٠-٩۰-۹]/g, (digit) => String(digit.charCodeAt(0) & 0xf))
        .replace(/[\p{M}\sـ\u200b-\u200f]/gu, '')
        .toLowerCase();

/**
 * Creates a PostgREST compatible regex string for client-side use if needed,
 * or for manual filtering.
 * Note: For Supabase .or(), we might need specific syntax.
 */
export const matchArabic = (text: string, term: string): boolean => {
    const pattern = generateArabicSearchPattern(term).replace(/\[\[:space:\]\]\*/g, '\\s*');
    const regex = new RegExp(pattern, 'i');
    return regex.test(text);
};
