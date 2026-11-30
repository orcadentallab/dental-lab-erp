import { useEffect, useState } from 'react';
import {
    AlertTriangle,
    ArrowLeft,
    CheckCircle2,
    History,
    RotateCcw,
    ShieldCheck,
    X,
} from 'lucide-react';
import { supabase } from '../../lib/supabase';
import { ClaimsAlertBanner, ClaimsBadge } from './claimsUi';
import {
    claimsButtonDanger,
    claimsButtonPrimary,
    claimsButtonSecondary,
    claimsCardClass,
    claimsFieldClass,
    claimsSubCardClass,
    formatEgp,
} from './claimsUiTokens';

type ApplyKind = 'cost' | 'rejection' | 'try_in' | 'zero';
type Preview = {
    caseId: string;
    mode: string;
    oldPayable: number;
    newPayable: number;
    paid: number;
    remaining: number;
    held: number;
    newLab: number | null;
    newCost: number | null;
    locked: boolean;
    state: { lab: number | null; cost: number | null; designer: number | null; rejected: number | null };
};
type Outcome = { id: string; caseId: string; remaining: number; orderRemaining?: number; held: number; reversalOf?: string };
type Entry = { id: string; lineId: string; kind: ApplyKind | 'reverse'; reason: string; occurredAt: string; active: boolean; result: Outcome };
type Confirmation = {
    key: string;
    orderId: string;
    kind: ApplyKind;
    amount: number;
    reason: string;
    preview: Preview;
};
type Reversal = { key: string; original: string; reason: string };
type AppliedSummary = {
    isReversal: boolean;
    caseId: string;
    kindLabel: string;
    reason: string;
    oldLab?: number | null;
    newLab?: number | null;
    oldCost?: number | null;
    newCost?: number | null;
    oldPayable?: number;
    newPayable?: number;
    outcome: Outcome;
};

const kinds: Record<ApplyKind | 'reverse', string> = {
    cost: 'تعديل تكلفة المعمل',
    rejection: 'تكلفة رفض أو إعادة',
    try_in: 'تراي إن مستقل',
    zero: 'استبعاد البند بصفر',
    reverse: 'عكس التنفيذ',
};

export default function ClaimFinancialApply({
    claimId,
    lineId,
    orderId,
    kind,
    amount,
    reason,
    disabled,
    conflict,
    onChanged,
}: {
    claimId: string;
    lineId: string;
    orderId: string;
    kind: ApplyKind | null;
    amount: number | null;
    reason: string;
    disabled: boolean;
    conflict: boolean;
    onChanged: () => Promise<void>;
}) {
    const [entries, setEntries] = useState<Entry[]>([]);
    const [revision, setRevision] = useState(0);
    const [confirmation, setConfirmation] = useState<Confirmation>();
    const [reversal, setReversal] = useState<Reversal>();
    const [undoReason, setUndoReason] = useState('');
    const [resultSummary, setResultSummary] = useState<AppliedSummary>();
    const [error, setError] = useState('');
    const [busy, setBusy] = useState(false);

    useEffect(() => {
        let active = true;
        void supabase.rpc('get_lab_claim_applies', { p_claim: claimId }).then(({ data, error: failure }) => {
            if (!active) return;
            if (failure) setError('تعذر تحميل سجل التنفيذ.');
            else setEntries(Array.isArray(data) ? data : []);
        });
        return () => {
            active = false;
        };
    }, [claimId, revision]);

    const active = entries.find((entry) => entry.lineId === lineId && entry.active);
    const lineEntries = entries.filter((entry) => entry.lineId === lineId);
    const invalid =
        disabled ||
        busy ||
        !kind ||
        !orderId ||
        amount === null ||
        !Number.isFinite(amount) ||
        !reason.trim() ||
        (kind === 'cost' && conflict);

    async function preview() {
        if (invalid || !kind || amount === null) return;
        setBusy(true);
        setError('');
        try {
            const { data, error: failure } = await supabase.rpc('preview_lab_claim_apply', {
                p_line: lineId,
                p_order: orderId,
                p_kind: kind,
                p_amount: amount,
            });
            if (failure) throw new Error(failure.message);
            setConfirmation({ key: crypto.randomUUID(), orderId, kind, amount, reason: reason.trim(), preview: data });
        } catch (failure) {
            setError(failure instanceof Error ? failure.message : 'تعذرت معاينة التنفيذ.');
        } finally {
            setBusy(false);
        }
    }

    async function execute(reverseRequest?: Reversal) {
        if (busy || disabled) return;
        if (!reverseRequest && (!confirmation || confirmation.preview.locked)) return;
        if (reverseRequest) setReversal(reverseRequest);
        setBusy(true);
        setError('');
        try {
            const response = reverseRequest
                ? await supabase.rpc('reverse_lab_claim_apply', {
                      p_key: reverseRequest.key,
                      p_original: reverseRequest.original,
                      p_reason: reverseRequest.reason,
                  })
                : confirmation &&
                  (await supabase.rpc('apply_lab_claim_decision', {
                      p_key: confirmation.key,
                      p_line: lineId,
                      p_order: confirmation.orderId,
                      p_kind: confirmation.kind,
                      p_amount: confirmation.amount,
                      p_preview: confirmation.preview,
                      p_reason: confirmation.reason,
                  }));
            if (!response) return;
            if (response.error) throw new Error(response.error.message);
            const outcome: Outcome = response.data;
            if (reverseRequest) {
                setResultSummary({
                    isReversal: true,
                    caseId: outcome.caseId,
                    kindLabel: kinds.reverse,
                    reason: reverseRequest.reason,
                    outcome,
                });
            } else if (confirmation) {
                setResultSummary({
                    isReversal: false,
                    caseId: confirmation.preview.caseId,
                    kindLabel: kinds[confirmation.kind],
                    reason: confirmation.reason,
                    oldLab: confirmation.preview.state.lab,
                    newLab: confirmation.preview.newLab,
                    oldCost: confirmation.preview.state.cost,
                    newCost: confirmation.preview.newCost,
                    oldPayable: confirmation.preview.oldPayable,
                    newPayable: confirmation.preview.newPayable,
                    outcome,
                });
            }
            setReversal(undefined);
            setConfirmation(undefined);
            setUndoReason('');
            setRevision((previous) => previous + 1);
            await onChanged();
        } catch (failure) {
            setError(failure instanceof Error ? failure.message : 'تعذر التنفيذ. تقدر تعيد نفس الطلب.');
        } finally {
            setBusy(false);
        }
    }

    const item = confirmation?.preview;
    const payableDelta = item ? item.newPayable - item.oldPayable : 0;

    return (
        <section className={claimsCardClass + ' space-y-4'} aria-label="تنفيذ قرار المطالبة">
            <header className="flex flex-wrap items-center justify-between gap-3 border-b border-surface-100 pb-3">
                <div className="flex items-center gap-2.5">
                    <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-primary-50 text-primary-600">
                        <ShieldCheck className="h-5 w-5" />
                    </span>
                    <div>
                        <h3 className="text-sm font-bold text-surface-900">تنفيذ قرار البند</h3>
                        <p className="text-xs text-surface-500">
                            {active ? 'تم تطبيق القرار على هذا البند ويمكن عكسه عند الحاجة' : 'معاينة الأثر المالي قبل الاعتماد النهائي'}
                        </p>
                    </div>
                </div>
                {active ? (
                    <ClaimsBadge tone="emerald" icon={<CheckCircle2 className="h-3.5 w-3.5" />}>
                        منفّذ
                    </ClaimsBadge>
                ) : (
                    <button
                        type="button"
                        disabled={invalid}
                        className={claimsButtonPrimary + ' w-full sm:w-auto'}
                        onClick={() => void preview()}
                    >
                        <ShieldCheck className="h-4 w-4" />
                        <span>معاينة التطبيق</span>
                    </button>
                )}
            </header>

            {active && (
                <div className={claimsSubCardClass + ' space-y-3'}>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-xs font-bold text-surface-700">
                            الإجراء النشط: {kinds[active.kind]}
                        </span>
                        <span className="text-xs text-surface-500">
                            <bdi>{new Date(active.occurredAt).toLocaleString('ar-EG')}</bdi>
                        </span>
                    </div>
                    <p className="text-xs text-surface-600">السبب: {active.reason}</p>
                    <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
                        <label className="flex-1 text-xs font-semibold text-surface-700">
                            ملاحظة العكس (اختياري)
                            <input
                                value={undoReason}
                                disabled={busy || Boolean(reversal)}
                                placeholder="اذكر سبب التراجع عن التنفيذ..."
                                onChange={(event) => setUndoReason(event.target.value)}
                                className={claimsFieldClass + ' mt-1'}
                            />
                        </label>
                        <button
                            type="button"
                            disabled={disabled || busy}
                            className={claimsButtonDanger + ' w-full sm:w-auto'}
                            onClick={() => {
                                setConfirmation(undefined);
                                void execute(
                                    reversal ?? {
                                        key: crypto.randomUUID(),
                                        original: active.id,
                                        reason: undoReason.trim() || 'عكس قرار التطبيق بطلب المراجع',
                                    },
                                );
                            }}
                        >
                            <RotateCcw className="h-4 w-4" />
                            <span>{reversal ? 'إعادة محاولة العكس' : 'عكس القرار'}</span>
                        </button>
                    </div>
                </div>
            )}

            {!active && !reason.trim() && (
                <p className="rounded-xl border border-surface-200/80 bg-surface-50 px-3.5 py-2.5 text-xs font-medium text-surface-600">
                    اكتب السبب في «قرار المراجعة» أعلاه لتفعيل معاينة التطبيق.
                </p>
            )}

            {item && confirmation && (
                <div
                    role="alertdialog"
                    aria-label="تأكيد تطبيق القرار"
                    className="space-y-4 rounded-2xl border-2 border-amber-300 bg-amber-50/90 p-4 shadow-sm"
                >
                    <div className="flex flex-wrap items-start justify-between gap-2 border-b border-amber-200/80 pb-3">
                        <div className="flex items-center gap-2.5">
                            <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-amber-100 text-amber-800">
                                <AlertTriangle className="h-5 w-5" />
                            </span>
                            <div>
                                <h4 className="text-sm font-bold text-amber-950">تأكيد {kinds[confirmation.kind]}</h4>
                                <p className="text-xs text-amber-800">
                                    مرجع الأوردر: <bdi className="font-mono font-semibold">{item.caseId}</bdi>
                                </p>
                            </div>
                        </div>
                        <ClaimsBadge tone={payableDelta === 0 ? 'slate' : payableDelta > 0 ? 'amber' : 'emerald'}>
                            أثر المستحق: {payableDelta > 0 ? '+' : ''}
                            {formatEgp(payableDelta)}
                        </ClaimsBadge>
                    </div>

                    <dl className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                        <div className="rounded-xl border border-amber-200/70 bg-white/80 p-3">
                            <dt className="text-xs font-semibold text-surface-500">تكلفة المعمل</dt>
                            <dd className="mt-1 flex items-center gap-2 text-sm font-bold tabular-nums text-surface-900">
                                <span className="text-surface-500 line-through">{formatEgp(item.state.lab)}</span>
                                <ArrowLeft className="h-3.5 w-3.5 text-amber-600" />
                                <span className="text-primary-700">{formatEgp(item.newLab)}</span>
                            </dd>
                        </div>
                        <div className="rounded-xl border border-amber-200/70 bg-white/80 p-3">
                            <dt className="text-xs font-semibold text-surface-500">تكلفة الأوردر</dt>
                            <dd className="mt-1 flex items-center gap-2 text-sm font-bold tabular-nums text-surface-900">
                                <span className="text-surface-500 line-through">{formatEgp(item.state.cost)}</span>
                                <ArrowLeft className="h-3.5 w-3.5 text-amber-600" />
                                <span className="text-primary-700">{formatEgp(item.newCost)}</span>
                            </dd>
                        </div>
                        <div className="rounded-xl border border-amber-200/70 bg-white/80 p-3">
                            <dt className="text-xs font-semibold text-surface-500">أثر المستحق للمعمل</dt>
                            <dd className="mt-1 flex items-center gap-2 text-sm font-bold tabular-nums text-surface-900">
                                <span className="text-surface-500">{formatEgp(item.oldPayable)}</span>
                                <ArrowLeft className="h-3.5 w-3.5 text-amber-600" />
                                <span className="text-amber-900">{formatEgp(item.newPayable)}</span>
                            </dd>
                        </div>
                        <div className="rounded-xl border border-amber-200/70 bg-white/80 p-3">
                            <dt className="text-xs font-semibold text-surface-500">المخصص حاليًا</dt>
                            <dd className="mt-1 text-sm font-bold tabular-nums text-surface-900">
                                {formatEgp(item.paid)}
                            </dd>
                        </div>
                    </dl>

                    <div className="space-y-1.5 text-xs text-amber-950">
                        {item.held > 0 && (
                            <p className="rounded-lg bg-amber-100/80 px-3 py-2 font-semibold">
                                فرق {formatEgp(item.held)} يبقى للمراجعة بدون توزيع تلقائي.
                            </p>
                        )}
                        {item.mode === 'zero' && <p>صفر على بند المطالبة فقط. الأوردر ومستحقه الحالي محفوظان.</p>}
                        {item.mode === 'rejection' && (
                            <p>المبلغ {formatEgp(confirmation.amount)} على تكلفة الرفض في الأوردر الأصلي.</p>
                        )}
                        {item.mode === 'try_in' && (
                            <p>مستحق تراي إن مستقل بقيمة {formatEgp(confirmation.amount)}. تكلفة الفاينال محفوظة.</p>
                        )}
                        <p className="rounded-lg bg-white/70 px-3 py-2 text-surface-700">
                            <span className="font-bold">السبب:</span> {confirmation.reason}
                        </p>
                    </div>

                    {item.locked && (
                        <ClaimsAlertBanner tone="locked" message="الشهر المحاسبي مقفول ولا يمكن تطبيق التعديل." />
                    )}

                    <div className="flex flex-col-reverse gap-2 pt-1 sm:flex-row">
                        <button
                            type="button"
                            className={claimsButtonSecondary + ' w-full sm:w-auto'}
                            disabled={busy}
                            onClick={() => setConfirmation(undefined)}
                        >
                            <X className="h-4 w-4" />
                            <span>إلغاء</span>
                        </button>
                        <button
                            type="button"
                            className={claimsButtonPrimary + ' w-full sm:flex-1'}
                            disabled={busy || disabled || item.locked}
                            onClick={() => void execute()}
                        >
                            <CheckCircle2 className="h-4 w-4" />
                            <span>تطبيق القرار</span>
                        </button>
                    </div>
                </div>
            )}

            {resultSummary && (
                <div
                    role="status"
                    className="space-y-3 rounded-2xl border border-emerald-200 bg-emerald-50/90 p-4 text-emerald-950"
                >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2 font-bold">
                            <CheckCircle2 className="h-5 w-5 text-emerald-600" />
                            <span>{resultSummary.isReversal ? 'تم عكس القرار بنجاح' : 'تم تطبيق القرار بنجاح'}</span>
                        </div>
                        <ClaimsBadge tone="emerald">{resultSummary.kindLabel}</ClaimsBadge>
                    </div>

                    {!resultSummary.isReversal && (
                        <dl className="grid grid-cols-1 gap-2 text-xs sm:grid-cols-3">
                            <div className="rounded-xl bg-white/80 p-2.5">
                                <dt className="text-surface-500">تكلفة المعمل</dt>
                                <dd className="mt-1 font-bold tabular-nums">
                                    {formatEgp(resultSummary.oldLab)} ← {formatEgp(resultSummary.newLab)}
                                </dd>
                            </div>
                            <div className="rounded-xl bg-white/80 p-2.5">
                                <dt className="text-surface-500">تكلفة الأوردر</dt>
                                <dd className="mt-1 font-bold tabular-nums">
                                    {formatEgp(resultSummary.oldCost)} ← {formatEgp(resultSummary.newCost)}
                                </dd>
                            </div>
                            <div className="rounded-xl bg-white/80 p-2.5">
                                <dt className="text-surface-500">أثر المستحق</dt>
                                <dd className="mt-1 font-bold tabular-nums">
                                    {formatEgp(resultSummary.oldPayable)} ← {formatEgp(resultSummary.newPayable)}
                                </dd>
                            </div>
                        </dl>
                    )}

                    <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs font-medium">
                        <span>
                            متبقي مستحقات الأوردر:{' '}
                            <strong className="tabular-nums">{formatEgp(resultSummary.outcome.orderRemaining)}</strong>
                        </span>
                        <span>
                            {resultSummary.outcome.remaining < 0 ? 'رصيد غير مستهلك في المطالبة:' : 'متبقي المطالبة:'}{' '}
                            <strong className="tabular-nums">{formatEgp(Math.abs(resultSummary.outcome.remaining))}</strong>
                        </span>
                    </div>
                    <p className="text-xs text-emerald-900/90">
                        <span className="font-bold">السبب:</span> {resultSummary.reason}
                    </p>
                </div>
            )}

            {lineEntries.length > 0 && (
                <details className="rounded-xl border border-surface-200/80 bg-surface-50/50 p-3">
                    <summary className="flex cursor-pointer items-center justify-between text-xs font-bold text-surface-700">
                        <span className="flex items-center gap-2">
                            <History className="h-4 w-4 text-surface-500" />
                            سجل التنفيذ ({lineEntries.length})
                        </span>
                    </summary>
                    <ul className="mt-3 space-y-2 text-xs">
                        {lineEntries.map((entry) => (
                            <li
                                key={entry.id}
                                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-surface-200/70 bg-white p-2.5"
                            >
                                <div className="space-y-0.5">
                                    <div className="flex items-center gap-2">
                                        <ClaimsBadge tone={entry.kind === 'reverse' ? 'red' : entry.active ? 'emerald' : 'slate'}>
                                            {kinds[entry.kind]}
                                        </ClaimsBadge>
                                        {entry.active && <span className="text-[11px] font-bold text-emerald-600">نشط</span>}
                                    </div>
                                    <p className="text-surface-700">{entry.reason}</p>
                                </div>
                                <bdi className="text-[11px] text-surface-500">
                                    {new Date(entry.occurredAt).toLocaleString('ar-EG')}
                                </bdi>
                            </li>
                        ))}
                    </ul>
                </details>
            )}

            {error && <ClaimsAlertBanner tone="error" message={error} />}
        </section>
    );
}
