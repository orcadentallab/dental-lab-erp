import { useEffect, useState } from 'react';
import {
    AlertCircle,
    AlertTriangle,
    CheckCircle2,
    Clock,
    Eye,
    EyeOff,
    HelpCircle,
    History,
    RefreshCw,
    ShieldCheck,
    Sparkles,
    Wallet,
} from 'lucide-react';
import {
    readClaimSuggestions,
    writeClaimSuggestion,
    type Claim,
    type ClaimSuggestionSnapshot,
} from '../../services/supabase/labClaims';
import { UnmatchedClaimOrders } from './UnmatchedClaimOrders';
import { ClaimsAlertBanner, ClaimsBadge, ClaimsMetricTile } from './claimsUi';
import {
    claimsButtonSecondary,
    claimsCardClass,
    claimsFieldClass,
    claimsSubCardClass,
    type ClaimsTone,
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

const reasons: Record<string, string> = {
    code: 'كود الأوردر',
    sheet_reference: 'رقم شيت موثّق',
    patient: 'اسم المريض',
    partial_patient: 'اسم قريب',
    doctor: 'الطبيب',
    date: 'تاريخ قريب',
    amount: 'نفس المبلغ',
    service: 'نفس الخدمة',
    teeth: 'نفس الأسنان',
    units: 'نفس العدد',
};

const warnings: Record<string, string> = {
    missing_order: 'بند بدون أوردر مرشح',
    different_lab: 'الأوردر عند معمل آخر',
    missing_lab:'المعمل غير مسجل على الأوردر',
    redo:'الأوردر إعادة شغل',
    cancelled:'الأوردر ملغى',
    written_price_difference:'المبلغ المكتوب لا يساوي العدد × سعر الوحدة',
    different_units:'عدد الوحدات مختلف',
    different_teeth:'الأسنان مختلفة',
    different_service:'الخدمة مختلفة',
    try_in_other_stage:'راجع معمل التراي إن ومرحلة الفاينال',
    previous_month:'تاريخ أوركا في الشهر السابق',
    next_month:'تاريخ أوركا في الشهر التالي',
    different_doctor: 'الطبيب مختلف',
    different_patient: 'اسم المريض مختلف',
    amount_difference: 'فرق عن تكلفة الأوردر',
    ambiguous: 'أكثر من مرشح قريب',
    order_issue: 'الأوردر عليه مرتجع أو مشكلة',
    missing_original: 'إعادة أو تراي إن بدون أوردر أصلي مؤكد',
    previously_billed: 'شغل مشابه اتحسب لنفس الأوردر في شهر سابق',
    possible_duplicate: 'تكرار محتمل أو مرحلتان لنفس الحالة',
    unusual_price: 'السعر بعيد عن المعتاد لنفس الخدمة والعدد',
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
    matched,
    differences,
    pending,
    balance,
    locked,
    onUse,
    onShow,
    onSnapshot,
    onDraft,
}: {
    claim: Claim;
    activeId: string;
    matched: number;
    differences: number;
    pending: number;
    balance?: { paid: number; remainder: number };
    locked: boolean;
    onUse: (lineId: string, orderId: string) => void;
    onShow: (lineId: string) => void;
    onSnapshot: (snapshot:ClaimSuggestionSnapshot|null)=>void;
    onDraft: (lineId:string|null)=>Promise<void>;
}) {
    const [snapshot, setSnapshot] = useState<ClaimSuggestionSnapshot | null>(null);
    const [error, setError] = useState('');
    const [busy, setBusy] = useState(false);
    const [request, setRequest] = useState<Request>();
    const [reason, setReason] = useState('');
    const { id } = claim;

    useEffect(() => {
        let active = true;
        void readClaimSuggestions(id)
            .then((result) => {
                if (active) setSnapshot(result);
            })
            .catch(() => {
                if (active) setError('تعذر تحميل اقتراحات المطابقة.');
            });
        return () => {
            active = false;
        };
    }, [id]);

    useEffect(()=>onSnapshot(snapshot),[snapshot,onSnapshot]);

    const active = snapshot?.lines.find((line) => line.lineId === activeId);
    const dismissal = active && snapshot?.dismissed[active.lineId];

    async function run(next: Request) {
        setBusy(true);
        setError('');
        setRequest(next);
        try {
            setSnapshot(
                await writeClaimSuggestion(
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
    const remainderTone: ClaimsTone = !balance ? 'slate' : balance.remainder > 0 ? 'red' : 'emerald';

    return (
        <section aria-label="ملخص المطابقة الذكية" className={claimsCardClass + ' space-y-4'}>
            <header className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2.5">
                    <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-primary-50 text-primary-600">
                        <Sparkles className="h-5 w-5" />
                    </span>
                    <div>
                        <h2 className="text-base font-bold text-surface-900">ملخص الشهر والمطابقة</h2>
                        {snapshot && (
                            <p className="text-xs text-surface-500">
                                آخر تحليل <bdi>{new Date(snapshot.generatedAt).toLocaleString('ar-EG')}</bdi> · اقتراحات للمراجعة
                            </p>
                        )}
                    </div>
                </div>
                <button type="button" className={claimsButtonSecondary} disabled={busy} onClick={refresh}>
                    <RefreshCw className={`h-4 w-4 ${busy ? 'animate-spin' : ''}`} />
                    <span>تحديث الترشيحات</span>
                </button>
            </header>

            <dl className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-5">
                <ClaimsMetricTile
                    label="مطابق"
                    value={matched}
                    tone="emerald"
                    icon={<CheckCircle2 className="h-4 w-4" />}
                />
                <ClaimsMetricTile
                    label="بها فروق"
                    value={differences}
                    tone={differences > 0 ? 'amber' : 'slate'}
                    icon={<AlertTriangle className="h-4 w-4" />}
                />
                <ClaimsMetricTile
                    label="بانتظار القرار"
                    value={pending}
                    tone={pending > 0 ? 'red' : 'emerald'}
                    icon={<Clock className="h-4 w-4" />}
                />
                <ClaimsMetricTile
                    label="المدفوع"
                    value={balance ? formatEgp(balance.paid) : '—'}
                    tone="primary"
                    icon={<Wallet className="h-4 w-4" />}
                />
                <ClaimsMetricTile
                    label={balance && balance.remainder < 0 ? 'رصيد غير مستهلك' : 'المتبقي'}
                    value={balance ? formatEgp(Math.abs(balance.remainder)) : '—'}
                    tone={remainderTone}
                    icon={<Wallet className="h-4 w-4" />}
                />
            </dl>

            {active && (
                <div className={claimsSubCardClass + ' space-y-3'}>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                        <h3 className="text-sm font-bold text-surface-900">تحليل البند {active.lineNo}</h3>
                        <ClaimsBadge
                            tone={confidenceMeta[active.confidence].tone}
                            icon={<ConfidenceIcon level={active.confidence} />}
                        >
                            {confidenceMeta[active.confidence].label}
                        </ClaimsBadge>
                    </div>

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
                                                {warnings[key] ?? key}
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
                                                <p className="text-xs">تاريخ المطالبة <bdi>{candidate.sourceDate??'—'}</bdi> · تاريخ أوركا <bdi>{candidate.orderDate??'—'}</bdi></p>
                                                {(!candidate.sameLab || (candidate.sheetLabId && candidate.sheetLabId!==candidate.labId)) &&
                                                    <p className="break-all text-xs text-red-800">معمل المطالبة {candidate.claimLabId??claim.lab_id} · معمل الأوردر {candidate.labId??'غير مسجل'} · معمل مرجع الشيت {candidate.sheetLabId??'—'}</p>}
                                                <details className="text-xs">
                                                    <summary className="cursor-pointer">أسباب الترشيح</summary>
                                                    {candidate.reasons.map(key=>reasons[key]??key).join(' · ')||'مرشح يحتاج مقارنة'}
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
                        <button type="submit" className={claimsButtonSecondary + ' w-full sm:w-auto'} disabled={busy}>
                            {dismissal ? <Eye className="h-4 w-4" /> : <EyeOff className="h-4 w-4" />}
                            <span>{dismissal ? 'استعادة الاقتراح' : 'إخفاء الاقتراح'}</span>
                        </button>
                    </form>
                </div>
            )}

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
                                            بند {line.lineNo} · {line.warnings.map((key) => warnings[key] ?? key).join('، ')}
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
