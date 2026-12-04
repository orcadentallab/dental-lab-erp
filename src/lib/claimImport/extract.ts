import { isClaimCsv, readHarmonyCsv } from './harmonyCsv';
import type { ImportKind, StatementDraft } from './model';
import { readAllStars, readDrM, type WordBox } from './pdf';

const csvMimes = new Set(['text/csv', 'application/csv', 'application/vnd.ms-excel']);
const isCsvMime = (mime: string) => csvMimes.has(mime.toLowerCase());

export function canAutoExtractClaimFile(kind: ImportKind, file: { mime: string; original_name: string }) {
    if (kind === 'table-pdf' || kind === 'text-pdf') return file.mime === 'application/pdf';
    if (kind === 'harmony-photo') return isClaimCsv({ name: file.original_name }) || isCsvMime(file.mime);
    return false;
}

export async function extractClaimStatement(kind: ImportKind, file: File): Promise<StatementDraft> {
    if (kind === 'harmony-photo' && (isClaimCsv(file) || isCsvMime(file.type))) {
        return readHarmonyCsv(new TextDecoder('utf-8',{fatal:true}).decode(await file.arrayBuffer()));
    }
    if (kind === 'harmony-photo' || kind === 'manual') return { kind, lines:[],sourceTotal:null };
    if (file.type !== 'application/pdf') throw new Error('اختر ملف PDF لهذا المعمل.');
    const [{ getDocument, GlobalWorkerOptions }, { default: worker }] = await Promise.all([
        import('pdfjs-dist'), import('pdfjs-dist/build/pdf.worker.min.mjs?url'),
    ]);
    GlobalWorkerOptions.workerSrc = worker;
    const task = getDocument({ data: new Uint8Array(await file.arrayBuffer()) });
    try {
        const document = await task.promise;
        const pages: WordBox[][] = [];
        for (let page = 1; page <= document.numPages; page++) {
            const text = await (await document.getPage(page)).getTextContent();
            pages.push(text.items.flatMap(item => 'str' in item && item.str.trim() ? [
                {text:item.str.trim(), x:item.transform[4], y:item.transform[5]},
            ] : []));
        }
        return kind === 'table-pdf' ? readAllStars(pages) : readDrM(pages);
    } finally {
        await task.destroy();
    }
}
