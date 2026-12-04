import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { ClaimAttachments } from '../../src/components/finance/ClaimAttachments';
import { canAutoExtractClaimFile } from '../../src/lib/claimImport/extract';

vi.mock('../../src/services/supabase/labClaims', () => ({ signedClaimFile: vi.fn() }));

describe('saved claim attachments', () => {
    const pdfFile = {
        id: 'file',
        mime: 'application/pdf',
        original_name: 'statement.pdf',
        storage_path: 'claim/hash',
        draft_import_warning: null,
        draft_imported_at: null,
    };

    it('renders restored files even when no claim line links to them', () => {
        const afterReload = renderToStaticMarkup(createElement(ClaimAttachments, { files: [pdfFile] }));
        expect(afterReload).toContain('statement.pdf');
        expect(afterReload).not.toContain('claim/hash');
        expect(afterReload).not.toContain('استخراج البنود تلقائيًا');
    });

    it('renders self-service extraction button only for unextracted extractable files', () => {
        const withExtract = renderToStaticMarkup(createElement(ClaimAttachments, {
            files: [pdfFile],
            unextractedIds: new Set(['file']),
            canExtract: (file) => canAutoExtractClaimFile('table-pdf', file),
            onExtract: () => {},
        }));
        expect(withExtract).toContain('استخراج البنود تلقائيًا');

        const alreadyExtracted = renderToStaticMarkup(createElement(ClaimAttachments, {
            files: [pdfFile],
            unextractedIds: new Set(),
            canExtract: (file) => canAutoExtractClaimFile('table-pdf', file),
            onExtract: () => {},
        }));
        expect(alreadyExtracted).not.toContain('استخراج البنود تلقائيًا');
    });

    it('identifies which stored files support automatic extraction by lab policy', () => {
        expect(canAutoExtractClaimFile('table-pdf', { mime: 'application/pdf', original_name: 'allstars.pdf' })).toBe(true);
        expect(canAutoExtractClaimFile('table-pdf', { mime: 'image/jpeg', original_name: 'scan.jpg' })).toBe(false);
        expect(canAutoExtractClaimFile('text-pdf', { mime: 'application/pdf', original_name: 'drm.pdf' })).toBe(true);
        expect(canAutoExtractClaimFile('harmony-photo', { mime: 'text/csv', original_name: 'sheet.csv' })).toBe(true);
        expect(canAutoExtractClaimFile('harmony-photo', { mime: 'image/jpeg', original_name: 'photo.jpg' })).toBe(false);
        expect(canAutoExtractClaimFile('manual', { mime: 'application/pdf', original_name: 'manual.pdf' })).toBe(false);
    });

    it('omits the gallery for a claim without files', () => {
        expect(renderToStaticMarkup(createElement(ClaimAttachments, { files: [] }))).toBe('');
    });
});
