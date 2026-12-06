import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import {
    AlertTriangle,
    ArrowLeftRight,
    CheckCircle2,
    ChevronDown,
    Download,
    ExternalLink,
    Landmark,
    Lock,
    RotateCcw,
    Unlock,
    Wallet,
    X,
} from 'lucide-react';
import { supabase } from '../../lib/supabase';
import { firstClaimMonth, previousClaimMonth } from '../../lib/claimMonthOverview';
import { buildSupplierStatementDeepLink } from '../../lib/supplierStatementClaims';
import { renderInvoiceCloseoutReport } from '../../lib/invoiceCloseoutReport';
import { labMonthReadiness } from '../../lib/labMonthReadiness';
import { loadClaimMonthOverview, type Claim, type ClaimLine, type ClaimSuggestionSnapshot } from '../../services/supabase/labClaims';
import { UnmatchedClaimOrders } from './UnmatchedClaimOrders';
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
    formatDateTimeAr,
    formatEgp,
    formatMonthAr,
} from './claimsUiTokens';

type PaymentConflict = {payment_id:string; payment_date:string; allocated_period:string; allocated_amount:number; basis:string};
type Payment = { id: string; date: string; amount: number; description?: string; allocated?: number; directed?: boolean };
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
    allocated_undated?: number;
    unallocated: number;
};
type ReconciliationData = {
    ourBalance: number;
    olderBalance: number;
    undatedBalance?: number;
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
    closingAtClose?: number;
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
    directedAllocations?: {id:string;payment_id:string;case_id:string;amount:number}[];
};
type MonthEvent = {id:string; kind:string; reason:string; occurred_at:string};
type CostMismatch = { lineId: string; lineNo: number; lineCount?: number; patient: string | null; caseId: string | null; decided: number; system: number | null; reason: string };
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

const monthErrorLabels: Record<string, string> = {
    'Finish the claim review before closing': 'أكمل مراجعة المطالبة قبل الإقفال.',
    'Close the prior claim month first': 'أقفل شهر المطالبة الأقدم أولًا.',
    'Reopen the later month first': 'أعد فتح الشهر الأحدث أولًا.',
    'Close revision changed': 'تغيرت حالة الإقفال. أعد تحميل الصفحة وحاول مرة أخرى.',
    'Settlement candidate changed': 'تغيرت البنود المتاحة للتسوية. أعد تحميل الصفحة وراجع الاختيار.',
    'Lab, month, request key and reason required': 'أدخل سبب الإجراء.',
};

const arNumber = new Intl.NumberFormat('en-US');

function MonthStep({ number, title, summary, done, collapsed = done, keepOpen = false, children }: {
    number?: number;
    title: string;
    summary?: string;
    done: boolean;
    collapsed?: boolean;
    keepOpen?: boolean;
    children: ReactNode;
}) {
    return (
        <details open={!collapsed || keepOpen} className="group rounded-xl border border-surface-200 bg-white">
            <summary className="flex cursor-pointer list-none items-center gap-3 rounded-xl px-3 py-3 focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary-500 sm:px-4 [&::-webkit-details-marker]:hidden">
                {number !== undefined && (
                    <span className={`grid size-8 shrink-0 place-items-center rounded-lg text-sm font-bold ${done ? 'bg-emerald-50 text-emerald-800' : 'bg-primary-50 text-primary-800'}`}>
                        {arNumber.format(number)}
                    </span>
                )}
                <span className="min-w-0 flex-1">
                    <span className="block text-sm font-bold text-surface-900 sm:text-base">{title}</span>
                    {summary && <span className="mt-0.5 block text-xs leading-relaxed text-surface-600">{summary}</span>}
                </span>
                {done && <CheckCircle2 className="size-4 shrink-0 text-emerald-700" aria-label="تم" />}
                <ChevronDown className="size-4 shrink-0 text-surface-500 group-open:rotate-180" aria-hidden="true" />
            </summary>
            <div className="space-y-3 border-t border-surface-200 p-3 sm:p-4">{children}</div>
        </details>
    );
}

export default function LabClaimAccounting({
    claim,
    claims,
    lab,
    lines,
    unmatchedLines,
    unclaimedOrders,
    onUnclaimedChanged,
    onReviewClaim,
    onSelectMonth,
    revision,
    onLock,
    onBalance,
    view,
}: {
    claim: Claim;
    claims: Claim[];
    lab: string;
    lines: ClaimLine[];
    unmatchedLines: number;
    unclaimedOrders?: ClaimSuggestionSnapshot['unclaimed'];
    onUnclaimedChanged?: () => Promise<void>;
    onReviewClaim: () => void;
    onSelectMonth: (period: string, id?: string) => void;
    revision: object;
    view: 'lines' | 'accounts' | 'month';
    onLock: (locked: boolean) => void;
    onBalance: (balance: { paid: number; remainder: number; allocated?: number }) => void;
}) {
    const [statement, setStatement] = useState<Statement>();
    const [monthHistory,setMonthHistory] = useState<MonthEvent[]>();
    const [moneyView, setMoneyView] = useState<MoneyView>();
    const [paymentConflicts,setPaymentConflicts] = useState<PaymentConflict[]>();
    const [costMismatches, setCostMismatches] = useState<CostMismatch[]>();
    const [error, setError] = useState('');
    const [busy, setBusy] = useState(false);
    const [refresh, setRefresh] = useState(0);
    const [action, setAction] = useState('link');
    const [payment, setPayment] = useState('');
    const [source, setSource] = useState('');
    const [selectedSettlements, setSelectedSettlements] = useState<string[]>([]);
    const [labBalanceInput, setLabBalanceInput] = useState('');
    const [editingBalance, setEditingBalance] = useState(false);
    const [monthLocks, setMonthLocks] = useState<Map<string, boolean | undefined>>();
    const [moneyRequest, setMoneyRequest] = useState<{ key: string; request: MoneyRequest }>();
    const [monthRequest, setMonthRequest] = useState<{
        key: string;
        action: string;
        reason: string;
        data: Record<string, unknown>;
        previewLines?: CarryItem[];
    }>();
    const { id, lab_id, period } = claim;
    const labMonths = useMemo(() => {
        const entries = new Map<string, Claim | undefined>();
        for (const item of claims) {
            if (item.lab_id === lab_id) entries.set(item.period, item);
        }
        const latestMonth = previousClaimMonth();
        if (latestMonth >= firstClaimMonth && !entries.has(latestMonth + '-01')) {
            entries.set(latestMonth + '-01', undefined);
        }
        return [...entries].sort(([left], [right]) => left.localeCompare(right));
    }, [claims, lab_id]);
    const confirmationRef = useRef<HTMLDivElement>(null);

    useEffect(() => {
        if (view !== 'month') return;
        let active = true;
        const others = labMonths.filter(([month]) => month !== period);
        void Promise.allSettled(others.map(async ([month]) => {
            const rows = await loadClaimMonthOverview(month.slice(0, 7));
            return rows.find(row => row.lab_id === lab_id)?.locked;
        })).then(results => {
            if (active) setMonthLocks(new Map(others.map(([month], index) => {
                const result = results[index];
                return [month, result.status === 'fulfilled' ? result.value : undefined];
            })));
        });
        return () => { active = false; };
    }, [view, labMonths, period, lab_id]);

    useEffect(() => {
        if (view === 'month' && monthRequest) confirmationRef.current?.focus();
    }, [view, monthRequest]);

    useEffect(() => {
        let active = true;
        void supabase.rpc('lab_month_statement', { p_lab: lab_id, p_period: period }).then(month => {
            if (!active) return;
            if (month.error) {
                setError('تعذر تحميل الحسابات الشهرية.');
                return;
            }
            setStatement(month.data);
            setSelectedSettlements([]);
            onLock(Boolean(month.data.locked));
            onBalance({ paid: month.data.paid, remainder: month.data.remainder, allocated:month.data.allocated });
        });
        return () => {
            active = false;
        };
    }, [lab_id, period, onLock, onBalance, refresh, revision]);

    useEffect(() => {
        if (view !== 'accounts') return;
        let active = true;
        void Promise.all([
            supabase.rpc('lab_claim_money_view', { p_claim: id }),
            supabase.rpc('get_lab_claim_payment_conflicts', { p_claim: id }),
        ]).then(([finance, conflicts]) => {
            if (!active) return;
            if (finance.error) setError('تعذر تحميل الحسابات الشهرية.');
            else setMoneyView(finance.data);
            setPaymentConflicts(conflicts.error ? undefined : conflicts.data);
        });
        return () => { active = false; };
    }, [id, refresh, revision, view]);

    useEffect(() => {
        if (view !== 'month') return;
        let active = true;
        void Promise.all([
            supabase.rpc('lab_claim_cost_mismatches', { p_lab: lab_id, p_period: period }),
            supabase.from('lab_month_events').select('id,kind,reason,occurred_at').eq('lab_id', lab_id)
                .eq('period', period).order('occurred_at', { ascending: false }).order('id', { ascending: false }),
        ]).then(([mismatches, history]) => {
            if (!active) return;
            setCostMismatches(mismatches.error ? undefined : mismatches.data);
            setMonthHistory(history.error ? undefined : history.data);
        });
        return () => { active = false; };
    }, [lab_id, period, refresh, revision, view]);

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
            const message = failure instanceof Error ? failure.message : '';
            setError(actionType === 'money' ? message || 'تعذر تنفيذ الإجراء.'
                : monthErrorLabels[message] ?? (/^[\u0600-\u06ff]/.test(message) ? message
                    : 'تعذر تنفيذ الإجراء. أعد تحميل الصفحة وراجع حالة الشهر.'));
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

    if (view === 'lines') return null;
    if (!statement || (view === 'accounts' && !moneyView)) {
        if (error) return <ClaimsAlertBanner tone="error" message={error} />;
        return <ClaimsLoadingState message="جارٍ تحميل حساب المعمل…" />;
    }

    const sourceChoices = moneyView?.allocations.filter((item) => item.payment_id === payment) ?? [];
    const reconciliation = statement.reconciliation;
    const ourBalance = reconciliation ? Number(reconciliation.ourBalance ?? 0) : undefined;
    const openingDate = statement.openingDate ?? '2026-10-31';
    const { claimDone, settlementDone, balanceEntered, difference, missing } = labMonthReadiness({
        claimReviewed: claim.status === 'reviewed',
        unmatchedLines,
        unclaimedOrders: unclaimedOrders?.length,
        settlementCandidates: statement.settlementCandidates.length,
        ourBalance,
        labBalanceInput,
    });
    const olderMonths = labMonths.filter(([month, item]) => item && month < period);
    const priorOpen = olderMonths.find(([month]) => monthLocks?.get(month) === false);
    const priorUnknown = olderMonths.some(([month]) => monthLocks?.get(month) === undefined);
    const sequenceMessage = priorOpen ? `إقفال ${formatMonthAr(priorOpen[0])} أولًا` : '';
    const mismatchBlock = costMismatches === undefined || costMismatches.length > 0;
    const hasUndelivered = costMismatches?.some(item => item.reason === 'order_not_delivered');
    const closeReady = missing.length === 0 && !priorOpen && !priorUnknown && !mismatchBlock;
    const verdict = statement.locked ? 'الشهر مقفول'
        : hasUndelivered ? 'فيه أوردرات تسليمها غير مسجل'
        : costMismatches?.length ? `قرارات مختلفة عن تكلفة السيستم (${costMismatches.length})`
        : costMismatches === undefined ? 'تعذر التحقق من مطابقة القرارات لتكلفة السيستم'
        : missing.length || sequenceMessage ? `ناقص: ${[...missing, sequenceMessage].filter(Boolean).join('، ')}`
        : priorUnknown ? (monthLocks ? 'تعذر التحقق من إقفال الشهور السابقة' : 'جارٍ التحقق من إقفال الشهور السابقة…')
        : 'جاهز للإقفال';
    const closeEvent = monthHistory?.find(event => event.id === statement.closeId);

    return (
        <section className={claimsCardClass + ' space-y-5'} aria-label="حساب المعمل الشهري">
            {view === 'accounts' && moneyView && <div className="space-y-4">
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
                            الدفعات المرتبطة والتخصيص وإقفال الشهر المحاسبي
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

            {statement.accepted > 0 && statement.remainder === 0 ? (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-200 bg-emerald-50/80 px-4 py-3 text-sm font-bold text-emerald-950">
                    <span className="flex items-center gap-2">
                        <CheckCircle2 className="h-4 w-4 text-emerald-700" />
                        المطالبة مسددة ومغطاة بالدفعات بالكامل
                    </span>
                    <span className="tabular-nums text-xs sm:text-sm">
                        المقبول {formatEgp(statement.accepted)} · المدفوع {formatEgp(statement.paid)} · المتبقي {formatEgp(0)}
                    </span>
                </div>
            ) : statement.remainder !== 0 ? (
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
            ) : null}

            <dl className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                <ClaimsMetricTile
                    label="المقبول"
                    value={formatEgp(statement.accepted)}
                    tone="emerald"
                    hint={`المطالبة ${formatEgp(statement.claimed)}`}
                />
                <ClaimsMetricTile
                    label="المدفوع المرتبط"
                    value={formatEgp(statement.paid)}
                    tone="emerald"
                    hint={`${arNumber.format(moneyView.linked.length)} دفعة مرتبطة`}
                />
                <ClaimsMetricTile
                    label={statement.remainder < 0 ? 'فائض مدفوع' : 'المتبقي على المطالبة'}
                    value={formatEgp(statement.remainder < 0 ? Math.abs(statement.remainder) : statement.remainder)}
                    tone={statement.remainder > 0 ? 'amber' : 'emerald'}
                />
                <ClaimsMetricTile
                    label="رصيد المطالبة الحالي"
                    value={formatEgp(statement.closing)}
                    tone={statement.closing > 0 ? 'amber' : 'emerald'}
                    hint={statement.closingAtClose==null
                        ? `افتتاحي ${formatEgp(statement.opening)} · مخصص للشهر ${formatEgp(statement.allocated)}`
                        : `الرصيد وقت الإقفال ${formatEgp(statement.closingAtClose)}`}
                />
            </dl>

            <section className="space-y-4 rounded-2xl border border-surface-200/80 bg-surface-50/40 p-4" aria-label="الدفعات والتخصيص">
                <div className="flex flex-wrap items-center justify-between gap-2 text-sm font-bold text-surface-900">
                    <span className="flex items-center gap-2">
                        <Wallet className="h-4 w-4 text-primary-600" />
                        الدفعات والتخصيص
                    </span>
                    <ClaimsBadge tone="primary">{arNumber.format(moneyView.linked.length)} دفعة مرتبطة</ClaimsBadge>
                </div>
                {claim.status==='reviewed' && statement.remainder>0 && (
                    <a className={claimsButtonSecondary}
                        href={`/finance/ledgers?${new URLSearchParams({supplier:lab_id,claim:id})}`}>سداد المطالبة</a>
                )}
                <a className={claimsButtonSecondary}
                    href={buildSupplierStatementDeepLink({supplierId:lab_id,period:period.slice(0,7),reconcile:true})}>مطابقة الحساب</a>

                {moneyView.linked.length === 0 ? (
                    <ClaimsEmptyState
                        title="لا توجد دفعات مرتبطة"
                        description="اربط دفعة مسجلة من الحركات المالية أو خصصها لبنود المطالبة."
                        icon={<Wallet className="h-5 w-5" />}
                    />
                ) : (
                    <ul className="grid gap-2 sm:grid-cols-2">
                        {moneyView.linked.map((item) => {
                            const allocatedAmount = item.allocated ?? 0;
                            const fullyAllocated = allocatedAmount >= item.amount;
                            return (
                                <li
                                    key={item.id}
                                    className="rounded-xl border border-surface-200/80 bg-white p-3 text-xs"
                                >
                                    <div className="flex items-start justify-between gap-2">
                                        <div className="space-y-0.5">
                                            <bdi className="font-mono font-semibold text-surface-600">{item.date}</bdi>
                                            {item.description && (
                                                <p className="text-[11px] text-surface-500">{item.description}</p>
                                            )}
                                        </div>
                                        <div className="flex flex-wrap items-center justify-end gap-2">
                                            <ClaimsBadge tone="emerald">مرتبطة بالمطالبة</ClaimsBadge>
                                            <strong className="text-sm font-extrabold tabular-nums text-surface-900">
                                                {formatEgp(item.amount)}
                                            </strong>
                                        </div>
                                    </div>
                                    <div className="mt-2 flex flex-wrap gap-2 text-[11px]">
                                        {fullyAllocated ? (
                                            <ClaimsBadge tone="emerald">مخصصة بالكامل على بنود الشهر</ClaimsBadge>
                                        ) : (
                                            <>
                                                <ClaimsBadge tone="blue">
                                                    مخصص لبنود هذا الشهر: {formatEgp(allocatedAmount)}
                                                </ClaimsBadge>
                                                <ClaimsBadge tone="slate">
                                                    غير مخصص لهذا الشهر: {formatEgp(item.amount - allocatedAmount)}
                                                </ClaimsBadge>
                                            </>
                                        )}
                                    </div>
                                    {item.directed && <ul className="mt-2 space-y-1">
                                        {moneyView.directedAllocations?.filter(allocation=>allocation.payment_id===item.id)
                                            .map(allocation=><li key={allocation.id}>
                                                <bdi>{allocation.case_id}</bdi> · {formatEgp(allocation.amount)}
                                            </li>)}
                                    </ul>}
                                </li>
                            );
                        })}
                    </ul>
                )}

                {paymentConflicts===undefined ? (
                    <ClaimsAlertBanner tone="warning" message="تعذر التحقق من تخصيصات الشهور الأخرى." />
                ) : paymentConflicts.length>0&&(
                    <section className={claimsSubCardClass + ' space-y-1.5'} aria-label="تخصيصات على شهور أخرى">
                        <h3 className="text-xs font-bold text-amber-900">تخصيصات مسجلة على شهور أخرى</h3>
                        <p className="text-xs text-surface-600">
                            بعض مبالغ الدفعات المرتبطة بهذه المطالبة مخصصة لمستحقات أو مطالبات في شهور أخرى.
                        </p>
                        <ul className="space-y-1 text-xs text-surface-800">
                            {paymentConflicts.map(row=><li key={row.payment_id+row.allocated_period+row.basis}>
                                دفعة <bdi>{row.payment_date}</bdi> · <strong className="tabular-nums">{formatEgp(row.allocated_amount)}</strong> ←{' '}
                                {row.basis==='claim'?'مطالبة':'مستحق'} شهر {formatMonthAr(row.allocated_period)}
                            </li>)}
                        </ul>
                    </section>
                )}

                {!statement.locked && (
                    <details open={moneyView.linked.length === 0 || statement.remainder > 0} className={claimsSubCardClass + ' space-y-3'}>
                        <summary className="flex cursor-pointer flex-wrap items-center justify-between gap-2 text-xs font-bold text-surface-800">
                            <span>إدارة ربط وتخصيص الدفعات (ربط / فك ربط / تخصيص يدوي)</span>
                            <a
                                className="inline-flex items-center gap-1 text-xs font-semibold text-primary-600 hover:underline"
                                href="/finance/transactions"
                                onClick={(event) => event.stopPropagation()}
                            >
                                <span>تسجيل دفعة في الحركات المالية</span>
                                <ExternalLink className="h-3.5 w-3.5" />
                            </a>
                        </summary>
                        <form className="space-y-3 border-t border-surface-200/70 pt-3" onSubmit={prepareMoney}>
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
                                        {(action === 'link' ? moneyView.available : moneyView.linked.filter(item=>!item.directed)).map((item) => (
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
                    </details>
                )}

                {moneyView.events.length > 0 && (
                    <details className={claimsSubCardClass + ' space-y-3'}>
                        <summary className="cursor-pointer text-xs font-bold text-surface-800">
                            سجل حركات الدفعات ({arNumber.format(moneyView.events.length)})
                        </summary>
                        <ul className="space-y-2 border-t border-surface-200/70 pt-3 text-xs">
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
                                        <div className="flex items-center gap-2">
                                            <bdi className="text-[11px] text-surface-500">
                                                {formatDateTimeAr(entry.occurred_at, 'Africa/Cairo')}
                                            </bdi>
                                            {entry.reversed && <ClaimsBadge tone="red">معكوس</ClaimsBadge>}
                                        </div>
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
                    </details>
                )}
            </section>
            </div>}

            {view === 'month' && (
                <div dir="rtl" lang="ar" className="space-y-4">
                    <header className="flex flex-wrap items-center justify-between gap-2">
                        <h2 className="text-base font-bold text-surface-900 sm:text-lg">
                            {lab} · {formatMonthAr(period)}
                        </h2>
                        <button type="button" className={claimsButtonSecondary} onClick={printStatement}>
                            <Download className="size-4" aria-hidden="true" />
                            تنزيل كشف الشهر
                        </button>
                    </header>

                    <p
                        role="status"
                        className={`flex items-start gap-2.5 rounded-xl border px-3 py-3 text-base font-bold leading-relaxed sm:px-4 ${
                            statement.locked || closeReady
                                ? 'border-emerald-200 bg-emerald-50 text-emerald-950'
                                : 'border-amber-200 bg-amber-50 text-amber-950'
                        }`}
                    >
                        {statement.locked ? <Lock className="mt-1 size-4 shrink-0" aria-hidden="true" />
                            : closeReady ? <CheckCircle2 className="mt-1 size-4 shrink-0" aria-hidden="true" />
                            : <AlertTriangle className="mt-1 size-4 shrink-0" aria-hidden="true" />}
                        {verdict}
                    </p>

                    <nav aria-label="شهور مطالبات المعمل">
                        <ul className="flex flex-wrap gap-2">
                            {labMonths.map(([month, item]) => {
                                const current = month === period;
                                const locked = current ? statement.locked : monthLocks?.get(month);
                                const waiting = !item ? 'بانتظار المطالبة'
                                    : item.status !== 'reviewed' ? 'بانتظار المراجعة'
                                    : labMonths.some(([earlier, earlierClaim]) => earlierClaim && earlier < month &&
                                        (earlier === period ? !statement.locked : monthLocks?.get(earlier) === false))
                                        ? 'بانتظار إقفال شهر أقدم' : '';
                                const status = locked ? 'مقفول'
                                    : locked === undefined && item ? (monthLocks ? 'الحالة غير متاحة' : 'جارٍ التحقق')
                                    : waiting || 'مفتوح';
                                return (
                                    <li key={month}>
                                        <button
                                            type="button"
                                            aria-current={current ? 'true' : undefined}
                                            className={`flex min-h-11 flex-wrap items-center gap-2 rounded-lg border px-3 py-2 text-xs font-semibold focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary-500 ${
                                                current ? 'border-primary-300 bg-primary-50 text-primary-900' : 'border-surface-200 bg-white text-surface-700 hover:bg-surface-50'
                                            }`}
                                            onClick={() => { if (!current) onSelectMonth(month, item?.id); }}
                                        >
                                            {formatMonthAr(month)}
                                            <ClaimsBadge tone={locked ? 'emerald' : waiting && locked !== undefined ? 'amber' : 'slate'}>
                                                {status}
                                            </ClaimsBadge>
                                        </button>
                                    </li>
                                );
                            })}
                        </ul>
                    </nav>

                    <div className="space-y-2.5">
                        <MonthStep
                            number={1}
                            title="راجع مطالبة الشهر"
                            summary={`المطالبة ${statement.claimed === null ? 'غير مسجلة' : formatEgp(statement.claimed)} · المستحق المقبول ${formatEgp(statement.accepted)} · المدفوع المسجل ${formatEgp(statement.paid)}`}
                            done={statement.locked || claimDone}
                        >
                            <p className="text-sm text-surface-700">
                                {statement.locked || claimDone ? 'تمت مراجعة مطالبة الشهر.'
                                    : unmatchedLines > 0 ? `${arNumber.format(unmatchedLines)} من البنود تحتاج مطابقة أو قرارًا.`
                                    : 'اكتملت مطابقة البنود. اعتمد المراجعة من حالة المراجعة في المطالبة.'}
                            </p>
                            <button type="button" className={claimsButtonSecondary} onClick={onReviewClaim}>
                                فتح بنود المطالبة
                            </button>
                            {unclaimedOrders && unclaimedOrders.length > 0 && (
                                <UnmatchedClaimOrders
                                    claimId={claim.id}
                                    orders={unclaimedOrders}
                                    locked={statement.locked}
                                    onChanged={async () => {
                                        setRefresh((version) => version + 1);
                                        if (onUnclaimedChanged) await onUnclaimedChanged();
                                    }}
                                />
                            )}
                        </MonthStep>

                        <MonthStep
                            number={2}
                            title="سوِّ الرصيد القديم"
                            summary={settlementDone ? 'لا توجد بنود قديمة تنتظر التسوية'
                                : `${arNumber.format(statement.settlementCandidates.length)} من البنود القديمة تنتظر التسوية`}
                            done={settlementDone}
                            collapsed={statement.locked || settlementDone}
                        >
                            <p className="text-sm text-surface-700">
                                تسوية البنود القديمة تتم مرة واحدة على حساب المعمل، حتى تاريخ الافتتاح <bdi>{openingDate}</bdi>.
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
                            {statement.settlementEntries.map((item) => (
                                <p key={item.eventId + item.id} className="rounded-lg bg-white px-3 py-2 text-xs text-surface-700">
                                    <strong className="tabular-nums">{formatEgp(item.amount)}</strong> · {item.reason}{item.reversed && ' · معكوسة'}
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
                                            setError('اختر طلبًا واحدًا على الأقل للتسوية.');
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
                            {!statement.locked && (
                                <details className={claimsSubCardClass + ' space-y-2'}>
                                    <summary className="cursor-pointer text-sm font-semibold">تعديل تاريخ الافتتاح</summary>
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
                                </details>
                            )}
                        </MonthStep>

                        <MonthStep
                            title="مقارنة الرصيد (اختيارية)"
                            summary={statement.locked ? undefined
                                : difference === 0 ? 'الرصيدان متطابقان'
                                : balanceEntered ? 'فيه فرق في الرصيد' : 'يمكنك مقارنة الرصيد مع كشف المعمل'}
                            done={difference === 0}
                            collapsed
                            keepOpen={editingBalance}
                        >
                            {reconciliation ? (
                                <>
                                    <p className="text-sm text-surface-700">رصيد الحساب بعد تاريخ الافتتاح <bdi>{openingDate}</bdi>.</p>
                                    <dl className="grid gap-2 sm:grid-cols-3">
                                        <ClaimsMetricTile label="رصيدنا" value={<bdi>{formatEgp(ourBalance)}</bdi>} />
                                        {!statement.locked && (
                                            <div className="rounded-xl border border-surface-200 p-3">
                                                <dt><label htmlFor="closing-lab-balance" className="text-xs font-semibold text-surface-700">رصيد المعمل من كشف حسابه</label></dt>
                                                <dd>
                                                    <input
                                                        id="closing-lab-balance"
                                                        type="number"
                                                        step="0.01"
                                                        inputMode="decimal"
                                                        placeholder="أدخل الرصيد"
                                                        value={labBalanceInput}
                                                        onChange={(event) => setLabBalanceInput(event.target.value)}
                                                        onFocus={() => setEditingBalance(true)}
                                                        onBlur={() => setEditingBalance(false)}
                                                        className={claimsFieldClass + ' mt-1'}
                                                    />
                                                </dd>
                                            </div>
                                        )}
                                        {!statement.locked && (
                                            <ClaimsMetricTile
                                                label="الفرق"
                                                value={difference === null ? <span className="text-sm">أدخل رصيد المعمل من كشف حسابه</span>
                                                    : <bdi>{formatEgp(difference)}</bdi>}
                                                tone={difference === 0 ? 'emerald' : difference === null ? 'slate' : 'amber'}
                                            />
                                        )}
                                    </dl>
                                    {(reconciliation.undatedBalance ?? 0) > 0 && (
                                        <p className="text-xs text-amber-900">
                                            مستحقات بدون تاريخ تسليم مسجل <bdi>{formatEgp(reconciliation.undatedBalance ?? 0)}</bdi>
                                        </p>
                                    )}
                                    {(statement.pending.length > 0 || reconciliation.unpaidAfterOpening.length > 0 || reconciliation.payments.length > 0) && (
                                    <details className={claimsSubCardClass + ' space-y-3'}>
                                        <summary className="cursor-pointer text-sm font-semibold">تفاصيل رصيد الحساب</summary>
                                        {statement.pending.length > 0 && (
                                            <div className="space-y-1.5">
                                                <h4 className="text-xs font-bold">طلبات تنتظر المطالبة</h4>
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
                                            </div>
                                        )}
                                        {reconciliation.unpaidAfterOpening.length > 0 && (
                                            <div className="space-y-1.5">
                                                <div className="text-xs font-bold text-surface-700">
                                                    الطلبات غير المسددة بعد تاريخ الافتتاح ({reconciliation.unpaidAfterOpening.length})
                                                </div>
                                                <ul className="space-y-1.5 text-xs">
                                                    {reconciliation.unpaidAfterOpening.map((item) => (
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

                                        {reconciliation.payments.length > 0 && (
                                            <div className="space-y-1.5">
                                                <div className="text-xs font-bold text-surface-700">
                                                    الدفعات المؤثرة على المطابقة ({reconciliation.payments.length})
                                                </div>
                                                <ul className="space-y-1.5 text-xs">
                                                    {reconciliation.payments.map((pay) => (
                                                        <li
                                                            key={pay.id}
                                                            className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-surface-200/70 bg-white px-3 py-2"
                                                        >
                                                            <div className="space-y-0.5">
                                                                <div className="font-bold text-surface-900">
                                                                    <bdi>{pay.date}</bdi> · {pay.description || 'دفعة مسجلة'}
                                                                </div>
                                                                <div className="text-[11px] text-surface-500">
                                                                    مخصص لما بعد الافتتاح: {formatEgp(pay.allocated_after)} · للأقدم: {formatEgp(pay.allocated_older)}
                                                                    {(pay.allocated_undated ?? 0) > 0 && <> · بدون تاريخ تسليم: {formatEgp(pay.allocated_undated ?? 0)}</>}
                                                                    {' · غير مخصص: '}{formatEgp(pay.unallocated)}
                                                                </div>
                                                            </div>
                                                            <span className="font-bold tabular-nums">{formatEgp(pay.amount)}</span>
                                                        </li>
                                                    ))}
                                                </ul>
                                            </div>
                                        )}
                                    </details>
                                    )}
                                </>
                            ) : <p className="text-sm text-surface-700">تعذر تحميل رصيدنا.</p>}
                        </MonthStep>

                        <MonthStep
                            number={3}
                            title="أقفل الشهر"
                            summary={statement.locked ? (closeEvent ? `السبب: ${closeEvent.reason}` : 'تم إقفال الشهر')
                                : closeReady ? 'أدخل سبب الإقفال للمراجعة' : 'أكمل خطوات المراجعة'}
                            done={statement.locked}
                        >
                            <p className="text-sm text-surface-700">الإقفال يؤكد المستحق بعد مراجعة مطالبة الشهر. السداد مستقل عن الإقفال.</p>
                            {!statement.locked && costMismatches && costMismatches.length > 0 && (
                                <div className="space-y-1 rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-900" role="alert">
                                    <strong>{hasUndelivered ? 'بنود تحتاج مراجعة قبل الإقفال' : 'قرارات مختلفة عن تكلفة السيستم'} ({costMismatches.length})</strong>
                                    <ul className="space-y-1 text-xs">
                                        {costMismatches.map((item) => (
                                            <li key={item.lineId}>
                                                بند {item.lineNo}{item.lineCount && item.lineCount > 1 ? ` (${item.lineCount} بنود)` : ''} · {item.patient || '—'} · <bdi>{item.caseId || 'غير مربوط'}</bdi> ·{' '}
                                                {item.reason === 'order_not_delivered' ? 'التسليم غير مسجل'
                                                    : <>القرار {formatEgp(item.decided)} · السيستم {item.reason === 'unlinked' ? 'غير مربوط' : formatEgp(item.system)}</>}
                                            </li>
                                        ))}
                                    </ul>
                                </div>
                            )}
                            {!statement.locked && priorOpen && (
                                <button type="button" className={claimsButtonSecondary} onClick={() => onSelectMonth(priorOpen[0], priorOpen[1]?.id)}>
                                    افتح {formatMonthAr(priorOpen[0])} لمراجعته
                                </button>
                            )}
                            {!statement.locked && !priorOpen && priorUnknown && (
                                <p className="text-sm text-surface-700">
                                    {monthLocks ? 'تعذر التحقق من الشهور السابقة. أعد تحميل الصفحة للمحاولة مرة أخرى.'
                                        : 'جارٍ التحقق من إقفال الشهور السابقة…'}
                                </p>
                            )}
                            {(!statement.locked || statement.closeId) && (
                                <form
                                    className="flex flex-col gap-3 sm:flex-row sm:items-end"
                                    onSubmit={(event) => {
                                        if (!statement.locked && !closeReady) {
                                            event.preventDefault();
                                            return;
                                        }
                                        prepareMonth(
                                            event,
                                            statement.locked ? 'reopen' : 'close',
                                            statement.closeId ? { closeId: statement.closeId } : {},
                                        );
                                    }}
                                >
                                    <label className="min-w-0 flex-1 text-xs font-semibold text-surface-700">
                                        {statement.locked ? 'سبب إعادة فتح الشهر' : 'سبب إقفال الشهر'}
                                        <input
                                            required
                                            name="reason"
                                            disabled={busy || (!statement.locked && !closeReady)}
                                            placeholder={statement.locked ? undefined : 'مثال: راجعت المطالبة وتأكدت من المستحق'}
                                            className={claimsFieldClass + ' mt-1'}
                                        />
                                    </label>
                                    <button
                                        type="submit"
                                        disabled={busy || (!statement.locked && !closeReady)}
                                        className={(statement.locked ? claimsButtonDanger : claimsButtonPrimary) + ' w-full sm:w-auto'}
                                    >
                                        {statement.locked ? <Unlock className="size-4" aria-hidden="true" /> : <Lock className="size-4" aria-hidden="true" />}
                                        {statement.locked ? 'مراجعة إعادة الفتح' : 'مراجعة إقفال الشهر'}
                                    </button>
                                </form>
                            )}
                        </MonthStep>
                    </div>

                    <details className={claimsSubCardClass}>
                        <summary className="cursor-pointer text-sm font-bold">سجل الشهر</summary>
                        {monthHistory === undefined ? <p className="text-sm">تعذر تحميل سجل الشهر.</p>
                            : !monthHistory.length ? <p className="text-sm">لا توجد إجراءات مسجلة.</p>
                            : <ul className="divide-y divide-surface-200">
                                {monthHistory.map(event=><li key={event.id} className="py-2 text-sm">
                                    <strong>{monthActionLabels[event.kind] ?? 'إجراء مسجل'}</strong>
                                    <time className="mr-2 text-xs" dateTime={event.occurred_at}>
                                        {formatDateTimeAr(event.occurred_at, 'Africa/Cairo')}
                                    </time>
                                    <p>{event.reason}</p>
                                </li>)}
                            </ul>}
                    </details>
                </div>
            )}

            {(moneyRequest || monthRequest) && (
                <div
                    ref={confirmationRef}
                    tabIndex={-1}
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
                                البنود التي ستتم تسويتها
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
                                <span>الإجمالي ({arNumber.format(monthRequest.previewLines.length)} طلب)</span>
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
                            disabled={busy || (monthRequest?.action === 'close' && (!closeReady || statement.locked))}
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
