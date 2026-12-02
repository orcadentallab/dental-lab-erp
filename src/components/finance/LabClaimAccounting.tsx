import { useEffect, useState, type FormEvent } from 'react';
import {
    AlertTriangle,
    ArrowLeftRight,
    CalendarClock,
    CheckCircle2,
    Download,
    ExternalLink,
    Landmark,
    Lock,
    RotateCcw,
    Scale,
    Unlock,
    Wallet,
    X,
} from 'lucide-react';
import { supabase } from '../../lib/supabase';
import { renderInvoiceCloseoutReport } from '../../lib/invoiceCloseoutReport';
import type { Claim, ClaimLine } from '../../services/supabase/labClaims';
import {
    ClaimsAlertBanner,
    ClaimsBadge,
    ClaimsEmptyState,
    ClaimsLoadingState,
    ClaimsMetricTile,
} from './claimsUi';
import {
    claimsButtonDanger,
    claimsButtonPrimary,
    claimsButtonSecondary,
    claimsCardClass,
    claimsFieldClass,
    claimsSubCardClass,
    formatEgp,
    formatMonthAr,
} from './claimsUiTokens';

type PaymentConflict = {payment_id:string; payment_date:string; allocated_period:string; allocated_amount:number; basis:string};
type Payment = { id: string; date: string; amount: number; description?: string; allocated?: number };
type CarryItem = {
    obligation_id: string;
    case_id: string;
    patient_name: string;
    doctor_name?: string;
    service_name?: string;
    accounting_date: string;
    remaining: number;
    candidateLine?: number;
    monthLocked?: boolean;
};
type ReconciliationOrder = {
    obligation_id: string;
    order_id: string;
    case_id: string;
    patient_name: string;
    doctor_name: string;
    service_name: string;
    accounting_date: string;
    net_amount: number;
    allocated_amount: number;
    remaining: number;
    in_claim: boolean;
};
type ReconciliationPayment = {
    id: string;
    date: string;
    amount: number;
    description: string;
    allocated_after: number;
    allocated_older: number;
    unallocated: number;
};
type ReconciliationData = {
    ourBalance: number;
    olderBalance: number;
    unpaidAfterOpening: ReconciliationOrder[];
    payments: ReconciliationPayment[];
};
type MoneyEvent = {
    id: string;
    kind: string;
    reason: string;
    occurred_at: string;
    reversed: boolean;
    transfer?: { amount: number; from_obligation: string; to_obligation: string };
};
type Statement = {
    opening: number;
    claimed: number | null;
    accepted: number;
    paid: number;
    closing: number;
    remainder: number;
    allocated: number;
    locked: boolean;
    closeId: string | null;
    openingDate?: string;
    cutoffDays: number;
    pending: CarryItem[];
    settlementCandidates: CarryItem[];
    reconciliation?: ReconciliationData;
    decisions: { line: number; patient: string; decision: string; amount: number | null; reason: string }[];
    settlementEntries: { id: string; eventId: string; amount: number; reason: string; reversed: boolean }[];
    payments: Payment[];
};
type MoneyView = {
    available: Payment[];
    linked: Payment[];
    events: MoneyEvent[];
    allocations: { payment_id: string; line_id: string; amount: number }[];
};
type MonthEvent = {id:string; kind:string; reason:string; occurred_at:string};
type MoneyRequest = {
    p_action: string;
    p_payment: string | null;
    p_line: string | null;
    p_from: string | null;
    p_amount: number | null;
    p_reverse: string | null;
    p_reason: string;
};

const decisions: Record<string, string> = {
    accept: 'قبول',
    adjust: 'تعديل',
    reject: 'استبعاد',
    query: 'استيضاح',
};
const eventLabels: Record<string, string> = {
    link: 'ربط دفعة',
    unlink: 'فك الربط',
    allocate: 'تخصيص',
    transfer: 'نقل تخصيص',
    reverse: 'عكس التخصيص',
};
const monthActionLabels: Record<string, string> = {
    close: 'إقفال الشهر',
    reopen: 'عكس الإقفال',
    cutoff: 'تغيير القطع',
    opening_date: 'تعديل تاريخ الرصيد الافتتاحي',
    settle: 'تسوية الأرصدة المحددة',
    reverse_settlement: 'عكس التسوية',
};

export default function LabClaimAccounting({
    claim,
    lab,
    lines,
    revision,
    onLock,
    onBalance,
    view,
}: {
    claim: Claim;
    lab: string;
    lines: ClaimLine[];
    revision: object;
    view: 'accounts' | 'month';
    onLock: (locked: boolean) => void;
    onBalance: (balance: { paid: number; remainder: number; allocated?: number }) => void;
}) {
    const [statement, setStatement] = useState<Statement>();
    const [monthHistory,setMonthHistory] = useState<MonthEvent[]>();
    const [moneyView, setMoneyView] = useState<MoneyView>();
    const [paymentConflicts,setPaymentConflicts] = useState<PaymentConflict[]>();
    const [error, setError] = useState('');
    const [busy, setBusy] = useState(false);
    const [refresh, setRefresh] = useState(0);
    const [action, setAction] = useState('link');
    const [payment, setPayment] = useState('');
    const [source, setSource] = useState('');
    const [selectedSettlements, setSelectedSettlements] = useState<string[]>([]);
    const [labBalanceInput, setLabBalanceInput] = useState('');
    const [moneyRequest, setMoneyRequest] = useState<{ key: string; request: MoneyRequest }>();
    const [monthRequest, setMonthRequest] = useState<{
        key: string;
        action: string;
        reason: string;
        data: Record<string, unknown>;
        previewLines?: CarryItem[];
    }>();
    const { id, lab_id, period } = claim;

    useEffect(() => {
        let active = true;
        void Promise.all([
            supabase.rpc('lab_month_statement', { p_lab: lab_id, p_period: period }),
            supabase.rpc('lab_claim_money_view', { p_claim: id }),
            supabase.rpc('get_lab_claim_payment_conflicts',{p_claim:id}),
            supabase.from('lab_month_events').select('id,kind,reason,occurred_at').eq('lab_id',lab_id)
                .eq('period',period).order('occurred_at',{ascending:false}).order('id',{ascending:false}),
        ]).then(([month, finance, conflicts, history]) => {
            if (!active) return;
            if (month.error || finance.error) {
                setError('تعذر تحميل الحسابات الشهرية.');
                return;
            }
            setStatement(month.data);
            setSelectedSettlements([]);
            setMonthHistory(history.error ? undefined : history.data);
            setMoneyView(finance.data);
            setPaymentConflicts(conflicts.error?undefined:conflicts.data);
            onLock(Boolean(month.data.locked));
            onBalance({ paid: month.data.paid, remainder: month.data.remainder, allocated:month.data.allocated });
        });
        return () => {
            active = false;
        };
    }, [id, lab_id, period, onLock, onBalance, refresh, revision]);

    async function confirm(actionType: 'money' | 'month') {
        setBusy(true);
        setError('');
        try {
            const result =
                actionType === 'money' && moneyRequest
                    ? await supabase.rpc('lab_claim_money', { p_claim: id, p_key: moneyRequest.key, ...moneyRequest.request })
                    : monthRequest &&
                      (await supabase.rpc('lab_month_action', {
                          p_lab: lab_id,
                          p_period: period,
                          p_key: monthRequest.key,
                          p_action: monthRequest.action,
                          p_reason: monthRequest.reason,
                          p_data: monthRequest.data,
                      }));
            if (result && result.error) throw new Error(result.error.message);
            setMoneyRequest(undefined);
            setMonthRequest(undefined);
            setRefresh((version) => version + 1);
        } catch (failure) {
            setError(failure instanceof Error ? failure.message : 'تعذر تنفيذ الإجراء.');
        } finally {
            setBusy(false);
        }
    }

    function prepareMoney(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        const values = new FormData(event.currentTarget);
        const value = (name: string) => String(values.get(name) ?? '') || null;
        setMoneyRequest({
            key: crypto.randomUUID(),
            request: {
                p_action: action,
                p_payment: payment || null,
                p_line: value('line'),
                p_from: source || null,
                p_amount: value('amount') == null ? null : Number(value('amount')),
                p_reverse: null,
                p_reason: value('reason') ?? '',
            },
        });
    }

    function prepareMonth(
        event: FormEvent<HTMLFormElement>,
        kind: string,
        data: Record<string, unknown>,
        previewLines?: CarryItem[],
    ) {
        event.preventDefault();
        const values = new FormData(event.currentTarget);
        setMonthRequest({
            key: crypto.randomUUID(),
            action: kind,
            reason: String(values.get('reason') ?? ''),
            data,
            previewLines,
        });
    }

    function printStatement() {
        if (!statement) return;
        const totals: [string, number | null][] = [
            ['رصيد افتتاحي', statement.opening],
            ['المطالبة', statement.claimed],
            ['المقبول', statement.accepted],
            ['المدفوع', statement.paid],
            ['رصيد الإقفال', statement.closing],
        ];
        const rows = [
            ...statement.decisions.map((item) => [
                'قرار',
                item.line,
                item.patient || '—',
                formatEgp(item.amount),
                decisions[item.decision] ?? item.decision,
                item.reason,
            ]),
            ...statement.payments.map((item) => ['دفعة', item.date, item.id, formatEgp(item.amount), '', '']),
            ...statement.settlementEntries.map((item) => [
                'تسوية',
                '',
                item.id,
                formatEgp(item.amount),
                '',
                item.reason,
            ]),
            ...statement.pending.map((item) => [
                'بانتظار المطالبة',
                item.accounting_date,
                item.case_id,
                formatEgp(item.remaining),
                '',
                item.patient_name,
            ]),
        ];
        const content = renderInvoiceCloseoutReport(
            `كشف ${lab} · ${period.slice(0, 7)}`,
            totals.map(([label, value]) => `${label} ${formatEgp(value)}`),
            ['الحركة', 'التاريخ أو البند', 'المرجع', 'المبلغ', 'القرار', 'السبب'],
            rows,
        );
        const href = URL.createObjectURL(new Blob([content], { type: 'text/html;charset=utf-8' }));
        const link = document.createElement('a');
        link.href = href;
        link.download = `lab-statement-${period.slice(0, 7)}.html`;
        link.click();
        setTimeout(() => URL.revokeObjectURL(href), 1000);
    }

    if (!statement || !moneyView) {
        if (error) return <ClaimsAlertBanner tone="error" message={error} />;
        return <ClaimsLoadingState message="جارٍ تحميل حساب المعمل…" />;
    }

    const sourceChoices = moneyView.allocations.filter((item) => item.payment_id === payment);

    return (
        <section className={claimsCardClass + ' space-y-5'} aria-label="حساب المعمل الشهري">
            <header className="flex flex-wrap items-center justify-between gap-3 border-b border-surface-100 pb-4">
                <div className="flex items-center gap-3">
                    <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-primary-50 text-primary-600">
                        <Landmark className="h-5 w-5" />
                    </span>
                    <div>
                        <h2 className="text-base font-bold text-surface-900">
                            كشف حساب {lab} · {formatMonthAr(period)}
                        </h2>
                        <p className="text-xs text-surface-500">
                            الدفعات والتخصيص والتسويات وإقفال الشهر المحاسبي
                        </p>
                    </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                    <ClaimsBadge
                        tone={statement.locked ? 'red' : 'emerald'}
                        icon={statement.locked ? <Lock className="h-3.5 w-3.5" /> : <Unlock className="h-3.5 w-3.5" />}
                    >
                        {statement.locked ? 'الشهر مقفول' : 'الشهر مفتوح'}
                    </ClaimsBadge>
                    <button type="button" className={claimsButtonSecondary} onClick={printStatement}>
                        <Download className="h-4 w-4" />
                        <span>تنزيل الكشف المستقل</span>
                    </button>
                </div>
            </header>

            {statement.locked && (
                <ClaimsAlertBanner
                    tone="locked"
                    message="هذا الشهر مقفول محاسبيًا. التعديلات على الدفعات والقرارات والتسويات متوقفة حتى إعادة الفتح."
                />
            )}

            <dl className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-6">
                <ClaimsMetricTile label="الرصيد الافتتاحي" value={formatEgp(statement.opening)} tone="slate" />
                <ClaimsMetricTile label="المطالبة" value={formatEgp(statement.claimed)} tone="primary" />
                <ClaimsMetricTile label="المقبول" value={formatEgp(statement.accepted)} tone="emerald" />
                <ClaimsMetricTile label="المدفوع" value={formatEgp(statement.paid)} tone="emerald" />
                <ClaimsMetricTile label="المخصص" value={formatEgp(statement.allocated)} tone="blue" />
                <ClaimsMetricTile
                    label="رصيد الإقفال"
                    value={formatEgp(statement.closing)}
                    tone={statement.closing > 0 ? 'amber' : 'emerald'}
                />
            </dl>

            {statement.remainder !== 0 && (
                <div
                    className={`flex flex-wrap items-center justify-between gap-2 rounded-xl border px-4 py-3 text-sm font-bold ${
                        statement.remainder > 0
                            ? 'border-amber-200 bg-amber-50/80 text-amber-950'
                            : 'border-emerald-200 bg-emerald-50/80 text-emerald-950'
                    }`}
                >
                    <span>
                        {statement.remainder > 0 ? 'المتبقي على المطالبة' : 'الرصيد غير المستهلك من المدفوع'}
                    </span>
                    <span className="tabular-nums">{formatEgp(Math.abs(statement.remainder))}</span>
                </div>
            )}

            <div hidden={view!=='accounts'}>
            <details
                open
                className="space-y-4 rounded-2xl border border-surface-200/80 bg-surface-50/40 p-4"
            >
                <summary className="flex cursor-pointer items-center justify-between text-sm font-bold text-surface-900">
                    <span className="flex items-center gap-2">
                        <Wallet className="h-4 w-4 text-primary-600" />
                        الدفعات والتخصيص
                    </span>
                    <ClaimsBadge tone="primary">{moneyView.linked.length} دفعة مرتبطة</ClaimsBadge>
                </summary>

                {moneyView.linked.length === 0 ? (
                    <ClaimsEmptyState
                        title="لا توجد دفعات مرتبطة"
                        description="اربط دفعة مسجلة من الحركات المالية أو خصصها لبنود المطالبة."
                        icon={<Wallet className="h-5 w-5" />}
                    />
                ) : (
                    <ul className="grid gap-2 sm:grid-cols-2">
                        {moneyView.linked.map((item) => (
                            <li
                                key={item.id}
                                className="rounded-xl border border-surface-200/80 bg-white p-3 text-xs"
                            >
                                <div className="flex items-center justify-between gap-2">
                                    <bdi className="font-mono font-semibold text-surface-500">{item.date}</bdi>
                                    <strong className="text-sm font-extrabold tabular-nums text-surface-900">
                                        {formatEgp(item.amount)}
                                    </strong>
                                </div>
                                <div className="mt-2 flex flex-wrap gap-2 text-[11px]">
                                    <ClaimsBadge tone="emerald">مخصص: {formatEgp(item.allocated)}</ClaimsBadge>
                                    <ClaimsBadge tone="slate">
                                        غير مخصص: {formatEgp(item.amount - (item.allocated ?? 0))}
                                    </ClaimsBadge>
                                </div>
                            </li>
                        ))}
                    </ul>
                )}

                {paymentConflicts===undefined ? (
                    <ClaimsAlertBanner tone="warning" message="تعذر التحقق من تخصيصات الشهور الأخرى." />
                ) : paymentConflicts.length>0&&(
                    <section className={claimsSubCardClass} aria-label="تخصيصات على شهور أخرى">
                        <h3 className="font-bold text-amber-800">تخصيصات مسجلة على شهور أخرى</h3>
                        <ul className="space-y-1 text-sm">
                            {paymentConflicts.map(row=><li key={row.payment_id+row.allocated_period+row.basis}>
                                دفعة <bdi>{row.payment_date}</bdi> · {row.basis==='claim'?'مطالبة':'مستحق'} شهر {formatMonthAr(row.allocated_period)}
                                {' · '}{formatEgp(row.allocated_amount)} · <bdi className="break-all">{row.payment_id}</bdi>
                            </li>)}
                        </ul>
                    </section>
                )}
                {!statement.locked && (
                    <form className={claimsSubCardClass + ' space-y-3'} onSubmit={prepareMoney}>
                        <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="text-xs font-bold text-surface-800">إدارة ربط وتخصيص الدفعات</span>
                            <a
                                className="inline-flex items-center gap-1 text-xs font-semibold text-primary-600 hover:underline"
                                href="/finance/transactions"
                            >
                                <span>تسجيل دفعة في الحركات المالية</span>
                                <ExternalLink className="h-3.5 w-3.5" />
                            </a>
                        </div>
                        <div className="grid gap-3 sm:grid-cols-2">
                            <label className="text-xs font-semibold text-surface-700">
                                الإجراء
                                <select
                                    className={claimsFieldClass + ' mt-1'}
                                    value={action}
                                    onChange={(event) => {
                                        setAction(event.target.value);
                                        setPayment('');
                                        setSource('');
                                    }}
                                >
                                    <option value="link">ربط دفعة موجودة</option>
                                    <option value="allocate">تخصيص دفعة لبند</option>
                                    <option value="transfer">نقل تخصيص بين أوردرين</option>
                                    <option value="unlink">فك ربط دفعة</option>
                                </select>
                            </label>
                            <label className="text-xs font-semibold text-surface-700">
                                الدفعة
                                <select
                                    required
                                    className={claimsFieldClass + ' mt-1'}
                                    value={payment}
                                    onChange={(event) => {
                                        setPayment(event.target.value);
                                        setSource('');
                                    }}
                                >
                                    <option value="">اختر دفعة</option>
                                    {(action === 'link' ? moneyView.available : moneyView.linked).map((item) => (
                                        <option key={item.id} value={item.id}>
                                            {item.date} · {formatEgp(item.amount)} {item.description ?? ''}
                                        </option>
                                    ))}
                                </select>
                            </label>
                            {action === 'transfer' && (
                                <label className="text-xs font-semibold text-surface-700">
                                    من بند
                                    <select
                                        required
                                        className={claimsFieldClass + ' mt-1'}
                                        value={source}
                                        onChange={(event) => setSource(event.target.value)}
                                    >
                                        <option value="">اختر بندًا مخصصًا</option>
                                        {sourceChoices.map((item) => (
                                            <option key={item.line_id} value={item.line_id}>
                                                {lines.find((line) => line.id === item.line_id)?.raw_text.patientName ||
                                                    'بدون اسم'}{' '}
                                                · {formatEgp(item.amount)}
                                            </option>
                                        ))}
                                    </select>
                                </label>
                            )}
                            {(action === 'allocate' || action === 'transfer') && (
                                <>
                                    <label className="text-xs font-semibold text-surface-700">
                                        إلى بند
                                        <select required className={claimsFieldClass + ' mt-1'} name="line">
                                            <option value="">اختر بندًا</option>
                                            {lines
                                                .filter((line) => line.id !== source)
                                                .map((line) => (
                                                    <option key={line.id} value={line.id}>
                                                        {line.line_no} · {line.raw_text.patientName || 'بدون اسم'} ·{' '}
                                                        {formatEgp(line.claimed_amount)}
                                                    </option>
                                                ))}
                                        </select>
                                    </label>
                                    <label className="text-xs font-semibold text-surface-700">
                                        المبلغ
                                        <input
                                            required
                                            name="amount"
                                            type="number"
                                            min="0.01"
                                            step="0.01"
                                            className={claimsFieldClass + ' mt-1'}
                                        />
                                    </label>
                                </>
                            )}
                            <label className="text-xs font-semibold text-surface-700 sm:col-span-2">
                                السبب
                                <input required name="reason" placeholder="سبب الإجراء المالي..." className={claimsFieldClass + ' mt-1'} />
                            </label>
                        </div>
                        <button type="submit" className={claimsButtonSecondary + ' w-full sm:w-auto'}>
                            <ArrowLeftRight className="h-4 w-4" />
                            <span>مراجعة الإجراء</span>
                        </button>
                    </form>
                )}

                {moneyView.events.length > 0 && (
                    <ul className="space-y-2 text-xs">
                        {moneyView.events.map((entry) => (
                            <li
                                key={entry.id}
                                className="space-y-2 rounded-xl border border-surface-200/80 bg-white p-3"
                            >
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                    <div className="flex flex-wrap items-center gap-2">
                                        <ClaimsBadge tone={entry.reversed ? 'slate' : 'primary'}>
                                            {eventLabels[entry.kind] ?? entry.kind}
                                        </ClaimsBadge>
                                        <span className="font-semibold text-surface-800">{entry.reason}</span>
                                        {entry.transfer && (
                                            <span className="text-surface-500">
                                                · {formatEgp(entry.transfer.amount)} بين مستحقين لنفس المعمل
                                            </span>
                                        )}
                                    </div>
                                    {entry.reversed && <ClaimsBadge tone="red">معكوس</ClaimsBadge>}
                                </div>
                                {!statement.locked && !entry.reversed && ['allocate', 'transfer'].includes(entry.kind) && (
                                    <form
                                        className="flex flex-col gap-2 sm:flex-row"
                                        onSubmit={(event) => {
                                            event.preventDefault();
                                            const form = new FormData(event.currentTarget);
                                            setMoneyRequest({
                                                key: crypto.randomUUID(),
                                                request: {
                                                    p_action: 'reverse',
                                                    p_payment: null,
                                                    p_line: null,
                                                    p_from: null,
                                                    p_amount: null,
                                                    p_reverse: entry.id,
                                                    p_reason: String(form.get('reason') ?? ''),
                                                },
                                            });
                                        }}
                                    >
                                        <input
                                            required
                                            aria-label="سبب العكس"
                                            placeholder="سبب عكس التخصيص..."
                                            name="reason"
                                            className={claimsFieldClass + ' flex-1'}
                                        />
                                        <button type="submit" className={claimsButtonDanger + ' w-full sm:w-auto'}>
                                            <RotateCcw className="h-4 w-4" />
                                            <span>عكس</span>
                                        </button>
                                    </form>
                                )}
                            </li>
                        ))}
                    </ul>
                )}
            </details>
            </div>

            <div hidden={view!=='month'} className="space-y-4">
            <div className="grid gap-3 md:grid-cols-2">
                <details open className="space-y-3 rounded-2xl border border-surface-200/80 bg-surface-50/40 p-4">
                    <summary className="flex cursor-pointer items-center justify-between text-sm font-bold text-surface-900">
                        <span className="flex items-center gap-2">
                            <CalendarClock className="h-4 w-4 text-amber-600" />
                            بانتظار المطالبة
                        </span>
                        <ClaimsBadge tone={statement.pending.length > 0 ? 'amber' : 'slate'}>
                            {statement.pending.length}
                        </ClaimsBadge>
                    </summary>
                    <p className="text-xs text-surface-500">
                        الأوردرات غير المطالب بها بعد تاريخ الافتتاح ({statement.openingDate ?? '2026-10-31'}) حسب التاريخ المحاسبي.
                    </p>
                    {statement.pending.length > 0 && (
                        <ul className="space-y-1.5 text-xs">
                            {statement.pending.map((item) => (
                                <li
                                    key={item.obligation_id}
                                    className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-surface-200/70 bg-white px-3 py-2"
                                >
                                    <div className="space-y-0.5">
                                        <div className="flex flex-wrap items-center gap-1.5">
                                            <bdi className="font-mono text-[11px] font-bold text-surface-700">{item.case_id}</bdi>
                                            <span className="font-bold text-surface-900">{item.patient_name}</span>
                                            {item.candidateLine != null && (
                                                <span className="text-[11px] text-primary-600">
                                                    · مرشح للبند {item.candidateLine}
                                                </span>
                                            )}
                                        </div>
                                        <div className="text-[11px] text-surface-500">
                                            {item.doctor_name || 'بدون طبيب'} · {item.service_name || 'بدون خدمة'} · <bdi>{item.accounting_date}</bdi>
                                        </div>
                                    </div>
                                    <span className="font-bold tabular-nums">{formatEgp(item.remaining)}</span>
                                </li>
                            ))}
                        </ul>
                    )}
                    {!statement.locked && (
                        <form
                            className="space-y-2 border-t border-surface-200/70 pt-3"
                            onSubmit={(event) => {
                                const form = new FormData(event.currentTarget);
                                prepareMonth(event, 'opening_date', { openingDate: String(form.get('openingDate') ?? '') });
                            }}
                        >
                            <label className="block text-xs font-semibold text-surface-700">
                                تاريخ الرصيد الافتتاحي
                                <input
                                    required
                                    name="openingDate"
                                    type="date"
                                    defaultValue={statement.openingDate ?? '2026-10-31'}
                                    className={claimsFieldClass + ' mt-1'}
                                />
                            </label>
                            <label className="block text-xs font-semibold text-surface-700">
                                سبب تعديل تاريخ الافتتاح
                                <input required name="reason" className={claimsFieldClass + ' mt-1'} />
                            </label>
                            <button type="submit" className={claimsButtonSecondary + ' w-full sm:w-auto'}>
                                مراجعة الإعداد
                            </button>
                        </form>
                    )}
                </details>

                <details open className="space-y-3 rounded-2xl border border-surface-200/80 bg-surface-50/40 p-4">
                    <summary className="flex cursor-pointer items-center justify-between text-sm font-bold text-surface-900">
                        <span className="flex items-center gap-2">
                            <Scale className="h-4 w-4 text-primary-600" />
                            تسوية الأرصدة الأقدم
                        </span>
                        <ClaimsBadge tone={statement.settlementCandidates.length > 0 ? 'amber' : 'slate'}>
                            {statement.settlementCandidates.length}
                        </ClaimsBadge>
                    </summary>
                    <p className="text-xs text-surface-500">
                        الأوردرات غير المسددة بتاريخ محاسبي في أو قبل {statement.openingDate ?? '2026-10-31'}.
                    </p>
                    {statement.settlementCandidates.length > 0 && (
                        <div className="space-y-2">
                            {!statement.locked && (
                                <label className="flex items-center gap-2 text-xs font-semibold text-surface-700">
                                    <input
                                        type="checkbox"
                                        checked={
                                            statement.settlementCandidates.some((item) => !item.monthLocked) &&
                                            statement.settlementCandidates
                                                .filter((item) => !item.monthLocked)
                                                .every((item) => selectedSettlements.includes(item.obligation_id))
                                        }
                                        onChange={(event) => {
                                            if (event.target.checked) {
                                                setSelectedSettlements(
                                                    statement.settlementCandidates
                                                        .filter((item) => !item.monthLocked)
                                                        .map((item) => item.obligation_id),
                                                );
                                            } else {
                                                setSelectedSettlements([]);
                                            }
                                        }}
                                    />
                                    <span>تحديد الكل (الأشهر المفتوحة)</span>
                                </label>
                            )}
                            <ul className="space-y-1.5 text-xs">
                                {statement.settlementCandidates.map((item) => {
                                    const checked = selectedSettlements.includes(item.obligation_id);
                                    return (
                                        <li
                                            key={item.obligation_id}
                                            className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-surface-200/70 bg-white px-3 py-2"
                                        >
                                            <label className="flex flex-1 cursor-pointer items-start gap-2">
                                                {!statement.locked && (
                                                    <input
                                                        type="checkbox"
                                                        className="mt-0.5"
                                                        checked={checked}
                                                        onChange={(event) => {
                                                            setSelectedSettlements((prev) =>
                                                                event.target.checked
                                                                    ? [...prev, item.obligation_id]
                                                                    : prev.filter((id) => id !== item.obligation_id),
                                                            );
                                                        }}
                                                    />
                                                )}
                                                <div className="space-y-0.5">
                                                    <div className="flex flex-wrap items-center gap-1.5">
                                                        <bdi className="font-mono font-semibold text-surface-700">{item.case_id}</bdi>
                                                        <span className="font-bold text-surface-900">{item.patient_name}</span>
                                                        {item.monthLocked && (
                                                            <ClaimsBadge tone="red">الشهر مقفول</ClaimsBadge>
                                                        )}
                                                    </div>
                                                    <div className="text-[11px] text-surface-500">
                                                        {item.doctor_name || 'بدون طبيب'} · {item.service_name || 'بدون خدمة'} · <bdi>{item.accounting_date}</bdi>
                                                    </div>
                                                </div>
                                            </label>
                                            <span className="font-bold tabular-nums">{formatEgp(item.remaining)}</span>
                                        </li>
                                    );
                                })}
                            </ul>
                        </div>
                    )}
                    {statement.settlementEntries.map((item, index) => (
                        <p key={index} className="rounded-lg bg-white px-3 py-2 text-xs text-surface-700">
                            <strong className="tabular-nums">{formatEgp(item.amount)}</strong> · {item.reason}
                        </p>
                    ))}
                    {!statement.locked &&
                        [
                            ...new Map(
                                statement.settlementEntries
                                    .filter((item) => item.amount > 0 && !item.reversed)
                                    .map((item) => [item.eventId, item]),
                            ).values(),
                        ].map((item) => (
                            <form
                                key={item.eventId}
                                className="space-y-2 border-t border-surface-200/70 pt-3"
                                onSubmit={(event) => prepareMonth(event, 'reverse_settlement', { settlementId: item.eventId })}
                            >
                                <label className="block text-xs font-semibold text-surface-700">
                                    سبب عكس التسوية
                                    <input required name="reason" className={claimsFieldClass + ' mt-1'} />
                                </label>
                                <button type="submit" className={claimsButtonDanger + ' w-full sm:w-auto'}>
                                    مراجعة عكس التسوية
                                </button>
                            </form>
                        ))}
                    {!statement.locked && statement.settlementCandidates.length > 0 && (
                        <form
                            className="space-y-2 border-t border-surface-200/70 pt-3"
                            onSubmit={(event) => {
                                const chosen = statement.settlementCandidates.filter((item) =>
                                    selectedSettlements.includes(item.obligation_id),
                                );
                                if (chosen.length === 0) {
                                    event.preventDefault();
                                    setError('اختر أوردرًا واحدًا على الأقل للتسوية.');
                                    return;
                                }
                                setError('');
                                prepareMonth(
                                    event,
                                    'settle',
                                    {
                                        items: chosen.map((item) => ({
                                            id: item.obligation_id,
                                            v: item.remaining,
                                        })),
                                    },
                                    chosen,
                                );
                            }}
                        >
                            <label className="block text-xs font-semibold text-surface-700">
                                سبب التسوية
                                <input required name="reason" className={claimsFieldClass + ' mt-1'} />
                            </label>
                            <button
                                type="submit"
                                disabled={selectedSettlements.length === 0}
                                className={claimsButtonSecondary + ' w-full sm:w-auto'}
                            >
                                مراجعة تسوية المحدد ({selectedSettlements.length})
                            </button>
                        </form>
                    )}
                </details>
            </div>

            {statement.reconciliation && (() => {
                const ourBalance = Number(statement.reconciliation.ourBalance ?? 0);
                const parsedLab = labBalanceInput.trim() === '' ? null : Number(labBalanceInput);
                const diff = parsedLab != null && Number.isFinite(parsedLab) ? ourBalance - parsedLab : null;
                return (
                    <section className={claimsSubCardClass + ' space-y-3'} aria-label="مطابقة رصيد المعمل (للقراءة فقط)">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                            <h3 className="text-sm font-bold text-surface-900">مطابقة رصيد المعمل (للقراءة فقط)</h3>
                            <ClaimsBadge tone="slate">
                                بعد {statement.openingDate ?? '2026-10-31'}
                            </ClaimsBadge>
                        </div>
                        <div className="grid gap-3 sm:grid-cols-3">
                            <div className="rounded-xl border border-surface-200 bg-white p-3">
                                <div className="text-xs text-surface-500">رصيدنا (أوردرات بعد الافتتاح)</div>
                                <div className="mt-1 text-base font-extrabold tabular-nums text-surface-900">
                                    {formatEgp(ourBalance)}
                                </div>
                            </div>
                            <label className="rounded-xl border border-surface-200 bg-white p-3 text-xs text-surface-500">
                                <span>رصيد المعمل (يُدخله المالك)</span>
                                <input
                                    type="number"
                                    step="0.01"
                                    placeholder="0.00"
                                    value={labBalanceInput}
                                    onChange={(event) => setLabBalanceInput(event.target.value)}
                                    className={claimsFieldClass + ' mt-1'}
                                />
                            </label>
                            <div className="rounded-xl border border-surface-200 bg-white p-3">
                                <div className="text-xs text-surface-500">الفرق (رصيدنا - المعمل)</div>
                                <div
                                    className={`mt-1 text-base font-extrabold tabular-nums ${
                                        diff === null
                                            ? 'text-surface-400'
                                            : diff === 0
                                              ? 'text-emerald-700'
                                              : 'text-amber-700'
                                    }`}
                                >
                                    {diff === null ? '—' : formatEgp(diff)}
                                </div>
                            </div>
                        </div>

                        {statement.reconciliation.olderBalance > 0 && (
                            <ClaimsAlertBanner
                                tone="warning"
                                message={`يوجد رصيد غير مسوّى قبل أو في ${statement.openingDate ?? '2026-10-31'} بقيمة ${formatEgp(statement.reconciliation.olderBalance)}.`}
                            />
                        )}

                        {statement.reconciliation.unpaidAfterOpening.length > 0 && (
                            <div className="space-y-1.5">
                                <div className="text-xs font-bold text-surface-700">
                                    الأوردرات غير المسددة بعد تاريخ الافتتاح ({statement.reconciliation.unpaidAfterOpening.length})
                                </div>
                                <ul className="space-y-1.5 text-xs">
                                    {statement.reconciliation.unpaidAfterOpening.map((item) => (
                                        <li
                                            key={item.obligation_id}
                                            className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-surface-200/70 bg-white px-3 py-2"
                                        >
                                            <div className="space-y-0.5">
                                                <div className="flex flex-wrap items-center gap-1.5">
                                                    <bdi className="font-mono font-semibold text-surface-700">{item.case_id}</bdi>
                                                    <span className="font-bold text-surface-900">{item.patient_name}</span>
                                                    <ClaimsBadge tone={item.in_claim ? 'emerald' : 'amber'}>
                                                        {item.in_claim ? 'مرتبط بمطالبة' : 'بانتظار المطالبة'}
                                                    </ClaimsBadge>
                                                </div>
                                                <div className="text-[11px] text-surface-500">
                                                    {item.doctor_name || 'بدون طبيب'} · {item.service_name || 'بدون خدمة'} · <bdi>{item.accounting_date}</bdi>
                                                </div>
                                            </div>
                                            <span className="font-bold tabular-nums">{formatEgp(item.remaining)}</span>
                                        </li>
                                    ))}
                                </ul>
                            </div>
                        )}

                        {statement.reconciliation.payments.length > 0 && (
                            <div className="space-y-1.5">
                                <div className="text-xs font-bold text-surface-700">
                                    الدفعات المؤثرة على المطابقة ({statement.reconciliation.payments.length})
                                </div>
                                <ul className="space-y-1.5 text-xs">
                                    {statement.reconciliation.payments.map((pay) => (
                                        <li
                                            key={pay.id}
                                            className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-surface-200/70 bg-white px-3 py-2"
                                        >
                                            <div className="space-y-0.5">
                                                <div className="font-bold text-surface-900">
                                                    <bdi>{pay.date}</bdi> · {pay.description || pay.id}
                                                </div>
                                                <div className="text-[11px] text-surface-500">
                                                    مخصص لما بعد الافتتاح: {formatEgp(pay.allocated_after)} · للأقدم: {formatEgp(pay.allocated_older)} · غير مخصص: {formatEgp(pay.unallocated)}
                                                </div>
                                            </div>
                                            <span className="font-bold tabular-nums">{formatEgp(pay.amount)}</span>
                                        </li>
                                    ))}
                                </ul>
                            </div>
                        )}
                    </section>
                );
            })()}

            {(!statement.locked || statement.closeId) && (
                <form
                    className={claimsSubCardClass + ' flex flex-col gap-3 sm:flex-row sm:items-end'}
                    onSubmit={(event) =>
                        prepareMonth(
                            event,
                            statement.locked ? 'reopen' : 'close',
                            statement.closeId ? { closeId: statement.closeId } : {},
                        )
                    }
                >
                    <label className="flex-1 text-xs font-semibold text-surface-700">
                        {statement.locked ? 'سبب عكس الإقفال' : 'سبب إقفال الشهر'}
                        <input
                            required
                            name="reason"
                            placeholder={statement.locked ? 'سبب إعادة فتح الشهر...' : 'مثال: اكتمال مراجعة وسداد الشهر'}
                            className={claimsFieldClass + ' mt-1'}
                        />
                    </label>
                    <button
                        type="submit"
                        className={(statement.locked ? claimsButtonDanger : claimsButtonPrimary) + ' w-full sm:w-auto'}
                    >
                        {statement.locked ? <Unlock className="h-4 w-4" /> : <Lock className="h-4 w-4" />}
                        <span>{statement.locked ? 'مراجعة إعادة الفتح' : 'مراجعة إقفال الشهر'}</span>
                    </button>
                </form>
            )}

            <section className={claimsSubCardClass} aria-label="سجل الشهر">
                <h3 className="text-sm font-bold">سجل الشهر</h3>
                {monthHistory === undefined ? <p className="text-sm">تعذر تحميل سجل الشهر.</p>
                    : !monthHistory.length ? <p className="text-sm">لا توجد إجراءات مسجلة.</p>
                    : <ul className="divide-y divide-surface-200">
                        {monthHistory.map(event=><li key={event.id} className="py-2 text-sm">
                            <strong>{monthActionLabels[event.kind]??event.kind}</strong>
                            <time className="mr-2 text-xs" dateTime={event.occurred_at}>
                                {new Date(event.occurred_at).toLocaleString('ar-EG',{timeZone:'Africa/Cairo'})}
                            </time>
                            <p>{event.reason}</p>
                        </li>)}
                    </ul>}
            </section>
            </div>

            {(moneyRequest || monthRequest) && (
                <div
                    role="alertdialog"
                    aria-label="تأكيد الإجراء المالي"
                    className="space-y-3 rounded-2xl border-2 border-amber-300 bg-amber-50/90 p-4"
                >
                    <div className="flex items-center gap-2 font-bold text-amber-950">
                        <AlertTriangle className="h-5 w-5 text-amber-600" />
                        <span>
                            تأكيد{' '}
                            {moneyRequest
                                ? eventLabels[moneyRequest.request.p_action] ?? moneyRequest.request.p_action
                                : monthActionLabels[monthRequest?.action ?? ''] ?? monthRequest?.action}
                        </span>
                    </div>
                    <p className="text-sm text-amber-900">
                        {moneyRequest?.request.p_reason ?? monthRequest?.reason}
                        {moneyRequest?.request.p_amount != null && (
                            <strong className="mr-2 tabular-nums">· {formatEgp(moneyRequest.request.p_amount)}</strong>
                        )}
                    </p>
                    {monthRequest?.action === 'settle' && monthRequest.previewLines && (
                        <div className="space-y-1.5 rounded-xl border border-amber-200 bg-white p-3 text-xs text-surface-800">
                            <div className="font-bold text-amber-950">
                                معاينة الكتابة (تحديث <bdi>financial_obligations</bdi> وتسجيل <bdi>lab_month_settlement_entries</bdi>):
                            </div>
                            <ul className="space-y-1">
                                {monthRequest.previewLines.map((line) => (
                                    <li key={line.obligation_id} className="flex items-center justify-between gap-2">
                                        <span>
                                            <bdi className="font-mono">{line.case_id}</bdi> · {line.patient_name} · <bdi>{line.accounting_date}</bdi>
                                        </span>
                                        <strong className="tabular-nums">{formatEgp(line.remaining)}</strong>
                                    </li>
                                ))}
                            </ul>
                            <div className="flex items-center justify-between border-t border-surface-200 pt-1.5 font-bold">
                                <span>الإجمالي ({monthRequest.previewLines.length} أوردر)</span>
                                <span className="tabular-nums">
                                    {formatEgp(monthRequest.previewLines.reduce((sum, item) => sum + Number(item.remaining), 0))}
                                </span>
                            </div>
                        </div>
                    )}
                    <div className="flex flex-col-reverse gap-2 sm:flex-row">
                        <button
                            type="button"
                            className={claimsButtonSecondary + ' w-full sm:w-auto'}
                            disabled={busy}
                            onClick={() => {
                                setMoneyRequest(undefined);
                                setMonthRequest(undefined);
                            }}
                        >
                            <X className="h-4 w-4" />
                            <span>إلغاء</span>
                        </button>
                        <button
                            type="button"
                            className={claimsButtonPrimary + ' w-full sm:w-auto'}
                            disabled={busy}
                            onClick={() => void confirm(moneyRequest ? 'money' : 'month')}
                        >
                            <CheckCircle2 className="h-4 w-4" />
                            <span>تأكيد</span>
                        </button>
                    </div>
                </div>
            )}

            {error && <ClaimsAlertBanner tone="error" message={error} />}
        </section>
    );
}
