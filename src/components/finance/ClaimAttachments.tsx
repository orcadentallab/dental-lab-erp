import { useState } from 'react';
import { FileText } from 'lucide-react';
import { signedClaimFile, type ClaimFile } from '../../services/supabase/labClaims';
import { ClaimsAlertBanner } from './claimsUi';
import { claimsCardClass } from './claimsUiTokens';

export function SourceDocument({ file }: { file: ClaimFile }) {
    const [url, setUrl] = useState('');
    const [failed, setFailed] = useState(false);
    const [zoom, setZoom] = useState(100);
    const [contrast, setContrast] = useState(false);

    async function open() {
        setFailed(false);
        try {
            setUrl(await signedClaimFile(file));
        } catch {
            setFailed(true);
        }
    }

    return (
        <details
            className={claimsCardClass}
            onToggle={(event) => {
                if (event.currentTarget.open) void open();
            }}
        >
            <summary className="flex cursor-pointer items-center justify-between text-sm font-bold text-surface-900">
                <span className="flex items-center gap-2">
                    <FileText className="h-4 w-4 text-primary-600" />
                    المستند الأصلي ({file.original_name})
                </span>
            </summary>
            {failed && (
                <div className="mt-3">
                    <ClaimsAlertBanner tone="error" message="تعذر تحميل المستند. أغلق القسم وافتحه للمحاولة مرة أخرى." />
                </div>
            )}
            {url && (
                <div className="mt-3 space-y-3">
                    <a
                        className="inline-flex items-center gap-1.5 text-xs font-semibold text-primary-600 underline"
                        href={url}
                        target="_blank"
                        rel="noreferrer"
                    >
                        فتح في تبويب منفصل
                    </a>
                    {file.mime === 'application/pdf' ? (
                        <iframe
                            title="مستند المطالبة"
                            src={url}
                            className="h-[500px] w-full rounded-xl border border-surface-200"
                        />
                    ) : file.mime==='text/csv' ? null : (
                        <>
                            <div className="flex flex-wrap items-center gap-4 text-xs font-semibold text-surface-700">
                                <label className="flex items-center gap-2">
                                    التكبير
                                    <select
                                        className="rounded-lg border border-surface-200 bg-white px-2 py-1"
                                        value={zoom}
                                        onChange={(event) => setZoom(Number(event.target.value))}
                                    >
                                        {[100, 150, 200, 300].map((value) => (
                                            <option key={value}>{value}</option>
                                        ))}
                                    </select>
                                </label>
                                <label className="flex cursor-pointer items-center gap-2">
                                    <input
                                        type="checkbox"
                                        className="h-4 w-4 rounded border-surface-300 text-primary-600"
                                        checked={contrast}
                                        onChange={(event) => setContrast(event.target.checked)}
                                    />
                                    وضوح أعلى للحبر
                                </label>
                            </div>
                            <div className="max-h-[600px] overflow-auto rounded-xl border border-surface-200">
                                <img
                                    className="max-w-none"
                                    loading="lazy"
                                    alt="صورة المطالبة الأصلية"
                                    src={url}
                                    style={{ width: zoom + '%', filter: contrast ? 'grayscale(1) contrast(1.6)' : undefined }}
                                />
                            </div>
                        </>
                    )}
                </div>
            )}
        </details>
    );
}

export function ClaimAttachments({ files }: { files: ClaimFile[] }) {
    if (!files.length) return null;
    return (
        <section aria-label="مرفقات المطالبة" className="space-y-2">
            {files.map(file => <SourceDocument key={file.id} file={file} />)}
        </section>
    );
}
