import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { ClaimAttachments } from '../../src/components/finance/ClaimAttachments';

vi.mock('../../src/services/supabase/labClaims', () => ({ signedClaimFile: vi.fn() }));

describe('saved claim attachments', () => {
    it('renders restored files even when no claim line links to them', () => {
        const files = [{ id: 'file', mime: 'application/pdf', original_name: 'statement.pdf', storage_path: 'claim/hash' }];
        const afterReload = renderToStaticMarkup(createElement(ClaimAttachments, { files }));
        expect(afterReload).toContain('statement.pdf');
        expect(afterReload).not.toContain('claim/hash');
    });

    it('omits the gallery for a claim without files', () => {
        expect(renderToStaticMarkup(createElement(ClaimAttachments, { files: [] }))).toBe('');
    });
});
