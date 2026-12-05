import { useState } from 'react';
import { suggestionReasons, suggestionWarnings } from '../../lib/claimMatchLabels';
import {
    AlertCircle,
    AlertTriangle,
    Eye,
    EyeOff,
    HelpCircle,
    History,
    RefreshCw,
    ShieldCheck,
    Sparkles,
} from 'lucide-react';
import {
    writeClaimSuggestion,
    type Claim,
    type ClaimSuggestionSnapshot,
} from '../../services/supabase/labClaims';
import { UnmatchedClaimOrders } from './UnmatchedClaimOrders';
import { ClaimsAlertBanner, ClaimsBadge } from './claimsUi';
import {
    claimsButtonSecondary,
    claimsCardClass,
    claimsFieldClass,
    claimsSubCardClass,
    type ClaimsTone,
    formatDateTimeAr,
    formatEgp,
} from './claimsUiTokens';

const confidenceMeta: Record<
    'high' | 'medium' | 'low' | 'none',
    { label: string; tone: ClaimsTone }
> = {
    high: { label: 'ثقة عالية', tone: 'emerald' },
    medium: { label: 'ثقة متوسطة', tone: 'blue' },
    low: { label: 'ثقة منخفضة', tone: 'amber' },
    none: { label: 'دون مطابقة', tone: 'slate' },
};

type Request = {
    key: string;
    action: 'generate' | 'dismiss' | 'restore';
    line: string | null;
    generation: number | null;
    reverse: number | null;
    reason: string;
};

function ConfidenceIcon({ level }: { level: 'high' | 'medium' | 'low' | 'none' }) {
    if (level === 'high') return <ShieldCheck className="h-3.5 w-3.5" />;
    if (level === 'medium') return <Sparkles className="h-3.5 w-3.5" />;
    if (level === 'low') return <AlertCircle className="h-3.5 w-3.5" />;
    return <HelpCircle className="h-3.5 w-3.5" />;
}

export default function ClaimIntelligence({
    claim,
    activeId,
    locked,
    onUse,
    onShow,
    snapshot,
    loading,
    snapshotError,
    onRequest,
    onDraft,
}: {
    claim: Claim;
    activeId: string;
    locked: boolean;
    onUse: (lineId: string, orderId: string) => void;
    onShow: (lineId: string) => void;
    snapshot: ClaimSuggestionSnapshot | null;
    loading: boolean;
    snapshotError: string;
    onRequest: (request: () => Promise<ClaimSuggestionSnapshot | null>) => Promise<ClaimSuggestionSnapshot | null>;
    onDraft: (lineId:string|null)=>Promise<void>;
}) {
    const [error, setError] = useState('');
    const [busy, setBusy] = useState(false);
    const [request, setRequest] = useState<Request>();
    const [reason, setReason] = useState('');
    const { id } = claim;

    const active = snapshot?.lines.find((line) => line.lineId === activeId);
    const dismissal = active && snapshot?.dismissed[active.lineId];

    async function run(next: Request) {
        setBusy(true);
        setError('');
        setRequest(next);
        try {
            await onRequest(
                () => writeClaimSuggestion(
                    id,
                    next.key,
                    next.action,
                    next.line,
                    next.generation,
                    next.reverse,
                    next.reason,
                ),
            );
            setRequest(undefined);
            setReason('');
        } catch {
            setError('تعذر تحديث الاقتراحات. تقدر تعيد نفس الطلب.');
        } finally {
            setBusy(false);
        }
    }

    function refresh() {
        void run({
            key: crypto.randomUUID(),
            action: 'generate',
            line: null,
            generation: null,
            reverse: null,
            reason: 'تحديث ترشيحات المطالبة',
        });
    }

    function disposition() {
        if (!active || !snapshot || !reason.trim()) return;
        void run({
            key: crypto.randomUUID(),
            action: dismissal ? 'restore' : 'dismiss',
            line: active.lineId,
            generation: snapshot.generation,
            reverse: dismissal || null,
            reason: reason.trim(),
        });
    }

    const warningLines = snapshot
        ? snapshot.lines.filter((line) => line.warnings.length && !snapshot.dismissed[line.lineId])
        : [];
    const unclaimedCount = snapshot?.unclaimed.length ?? 0;

    return (
        <section aria-label="ملخص المطابقة الذكية" className={claimsCardClass + ' space-y-3'}>
            <header className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2.5">
                    <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-primary-50 text-primary-600">
                        <Sparkles className="h-5 w-5" />
                    </span>
                    <div>
                        <div className="flex flex-wrap items-center gap-2">
                            <h2 className="text-sm font-bold text-surface-900 sm:text-base">التنبيهات والمطابقة الذكية</h2>
                            {snapshot && (
                                <>
                                    <ClaimsBadge tone={warningLines.length > 0 ? 'amber' : 'slate'}>
                                        تنبيهات {warningLines.length}
                                    </ClaimsBadge>
                                    <ClaimsBadge tone={unclaimedCount > 0 ? 'amber' : 'slate'}>
                                        غير مرتبطة {unclaimedCount}
                                    </ClaimsBadge>
                                </>
                            )}
                        </div>
                        {snapshot?.generatedAt && (
                            <p className="text-xs text-surface-500">
                                آخر تحليل <bdi>{formatDateTimeAr(snapshot.generatedAt)}</bdi>
                            </p>
                        )}
                    </div>
                </div>
                <button type="button" className={claimsButtonSecondary} disabled={busy || loading} onClick={refresh}>
                    <RefreshCw className={`h-4 w-4 ${busy || loading ? 'animate-spin' : ''}`} />
                    <span>تحديث الترشيحات</span>
                </button>
            </header>
            {snapshotError && !error && <ClaimsAlertBanner tone="warning" message={snapshotError} />}

            {snapshot && (
                <div className="grid gap-3 md:grid-cols-2">
                    <details className="rounded-xl border border-surface-200/80 bg-surface-50/50 p-3">
                        <summary className="flex cursor-pointer items-center justify-between text-xs font-bold text-surface-800">
                            <span className="flex items-center gap-2">
                                <AlertTriangle className="h-4 w-4 text-amber-600" />
                                تنبيهات البنود
                            </span>
                            <ClaimsBadge tone={warningLines.length > 0 ? 'amber' : 'slate'}>
                                {warningLines.length}
                            </ClaimsBadge>
                        </summary>
                        {warningLines.length === 0 ? (
                            <p className="mt-2.5 text-xs text-surface-500">لا توجد تنبيهات نشطة.</p>
                        ) : (
                            <ul className="mt-2.5 space-y-1.5">
                                {warningLines.map((line) => (
                                    <li key={line.lineId}>
                                        <button
                                            type="button"
                                            className="w-full rounded-lg border border-amber-200/60 bg-white px-3 py-2 text-start text-xs font-semibold text-primary-700 transition-colors hover:bg-amber-50"
                                            onClick={() => {
                                                setReason('');
                                                onShow(line.lineId);
                                            }}
                                        >
                                            بند {line.lineNo} · {line.warnings.map((key) => suggestionWarnings[key] ?? key).join('، ')}
                                        </button>
                                    </li>
                                ))}
                            </ul>
                        )}
                    </details>

                    <UnmatchedClaimOrders claimId={claim.id} orders={snapshot.unclaimed}
                        locked={locked||claim.status==='reviewed'} onChanged={async lineId=>{
                            await run({key:crypto.randomUUID(),action:'generate',generation:null,line:null,reverse:null,
                                reason:'تحديث المطابقة بعد قرار أوردر غير مرتبط'});
                            await onDraft(lineId);
                        }} />
                </div>
            )}

            {active && (
                <details className={claimsSubCardClass + ' space-y-3'}>
                    <summary className="flex cursor-pointer flex-wrap items-center justify-between gap-2 text-xs font-bold text-surface-900">
                        <span>تحليل وإخفاء اقتراح البند {active.lineNo}</span>
                        <ClaimsBadge
                            tone={confidenceMeta[active.confidence].tone}
                            icon={<ConfidenceIcon level={active.confidence} />}
                        >
                            {confidenceMeta[active.confidence].label}
                        </ClaimsBadge>
                    </summary>

                    <div className="mt-3 space-y-3">
                        {dismissal ? (
                            <p className="rounded-lg bg-surface-100 px-3 py-2 text-xs font-medium text-surface-600">
                                الاقتراح مخفي لهذا البند.
                            </p>
                        ) : (
                            <>
                                {active.warnings.length > 0 && (
                                    <ul className="flex flex-wrap gap-1.5" aria-label="تنبيهات البند">
                                        {active.warnings.map((key) => (
                                            <li key={key}>
                                                <ClaimsBadge tone="amber" icon={<AlertTriangle className="h-3 w-3" />}>
                                                    {suggestionWarnings[key] ?? key}
                                                </ClaimsBadge>
                                            </li>
                                        ))}
                                    </ul>
                                )}

                                {active.candidates.length > 0 && (
                                    <div className="space-y-2">
                                        {active.candidates.map((candidate) => (
                                            <div
                                                key={candidate.orderId}
                                                className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-surface-200/80 bg-white p-3"
                                            >
                                                <div className="space-y-1">
                                                    <div className="flex flex-wrap items-center gap-2">
                                                        <ClaimsBadge tone="primary">
                                                            درجة التطابق {candidate.score}/100
                                                        </ClaimsBadge>
                                                        <bdi className="font-mono text-xs font-semibold text-surface-500">
                                                            {candidate.caseId}
                                                        </bdi>
                                                    </div>
                                                    <p className="text-xs text-surface-800">
                                                        {candidate.patient??'—'} · {candidate.services?.join('، ')||'—'} · العدد {candidate.units??'—'}
                                                        {' · '}الأسنان {candidate.teeth?.join('، ')||'—'} · {formatEgp(candidate.cost)}
                                                    </p>
                                                    <p className="text-xs">المعمل {candidate.sameLab?'مطابق':'يحتاج مراجعة'} · {candidate.status??'—'} {candidate.issue&&candidate.issue!=='none'?candidate.issue:''}</p>
                                                    <p className="text-xs">
                                                        تاريخ المطالبة <bdi>{candidate.sourceDate ?? '—'}</bdi> ·{' '}
                                                        {candidate.delivered === false
                                                            ? <ClaimsBadge tone="red">التسليم غير مسجل</ClaimsBadge>
                                                            : <>تاريخ التسليم <bdi>{candidate.orderDate ?? '—'}</bdi></>}
                                                    </p>
                                                    {(!candidate.sameLab || (candidate.sheetLabId && candidate.sheetLabId!==candidate.labId)) &&
                                                        <p className="break-all text-xs text-red-800">معمل المطالبة {candidate.claimLabId??claim.lab_id} · معمل الأوردر {candidate.labId??'غير مسجل'} · معمل مرجع الشيت {candidate.sheetLabId??'—'}</p>}
                                                    <details className="text-xs">
                                                        <summary className="cursor-pointer">أسباب الترشيح</summary>
                                                        {candidate.reasons.map(key=>suggestionReasons[key]??key).join(' · ')||'مرشح يحتاج مقارنة'}
                                                    </details>
                                                    {candidate.amountDifference !== null && candidate.amountDifference !== 0 && (
                                                        <p className="text-xs font-bold text-amber-800">
                                                            فرق المبلغ: {formatEgp(candidate.amountDifference)}
                                                        </p>
                                                    )}
                                                </div>
                                                {!locked && (
                                                    <button
                                                        type="button"
                                                        className={claimsButtonSecondary + ' w-full sm:w-auto'}
                                                        onClick={() => onUse(active.lineId, candidate.orderId)}
                                                    >
                                                        اختيار للمراجعة
                                                    </button>
                                                )}
                                            </div>
                                        ))}
                                    </div>
                                )}

                                {active.history && (
                                    <p className="flex flex-wrap items-center gap-1.5 rounded-xl bg-white/80 px-3 py-2 text-xs text-surface-700">
                                        <History className="h-3.5 w-3.5 shrink-0 text-surface-400" />
                                        <span>من آخر {active.history.months} شهر</span>
                                        {active.history.usual !== null && (
                                            <span>
                                                · المعتاد <strong className="tabular-nums">{formatEgp(active.history.usual)}</strong> من{' '}
                                                {active.history.sampleCount} بنود مماثلة
                                            </span>
                                        )}
                                        {active.history.rejected > 0 && (
                                            <span className="font-semibold text-red-700">
                                                · {active.history.rejected} بنود مرفوضة
                                            </span>
                                        )}
                                    </p>
                                )}
                            </>
                        )}

                        <form
                            className="flex flex-col gap-2 pt-1 sm:flex-row sm:items-end"
                            onSubmit={(event) => {
                                event.preventDefault();
                                disposition();
                            }}
                        >
                            <label className="flex-1 text-xs font-semibold text-surface-700">
                                سبب {dismissal ? 'الاستعادة' : 'الإخفاء'}
                                <input
                                    required
                                    value={reason}
                                    placeholder={dismissal ? 'سبب استعادة الاقتراح...' : 'سبب إخفاء الاقتراح...'}
                                    onChange={(event) => setReason(event.target.value)}
                                    className={claimsFieldClass + ' mt-1'}
                                />
                            </label>
                            <button type="submit" className={claimsButtonSecondary + ' w-full sm:w-auto'} disabled={busy || loading}>
                                {dismissal ? <Eye className="h-4 w-4" /> : <EyeOff className="h-4 w-4" />}
                                <span>{dismissal ? 'استعادة الاقتراح' : 'إخفاء الاقتراح'}</span>
                            </button>
                        </form>
                    </div>
                </details>
            )}

            {error && (
                <ClaimsAlertBanner
                    tone="error"
                    message={error}
                    busy={busy}
                    onRetry={request ? () => void run(request) : undefined}
                />
            )}
        </section>
    );
}
