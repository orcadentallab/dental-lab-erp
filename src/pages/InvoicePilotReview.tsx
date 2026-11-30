import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import {
    AlertTriangle,
    ArrowRight,
    Building2,
    CheckCircle2,
    Clock,
    Download,
    Eye,
    FileSpreadsheet,
    FileText,
    FolderPlus,
    Layers,
    Link2,
    Lock,
    PlusCircle,
    Receipt,
    Search,
    Sparkles,
    Upload,
} from 'lucide-react';
import { db, type Order, type Supplier } from '../services/db';
import {
    addClaimLine,
    createClaim,
    groupClaimLines,
    listClaims,
    loadClaim,
    saveClaimDecision,
    signedClaimFile,
    updateClaimStatus,
    uploadClaimFile,
    type Claim,
    type ClaimDecision,
    type ClaimFile,
    type ClaimLine,
    type ClaimLineText,
    type DecisionDetails,
    type DecisionType,
} from '../services/supabase/labClaims';
import { renderInvoiceCloseoutReport } from '../lib/invoiceCloseoutReport';
import { groupCompetingInvoiceLines } from '../lib/invoiceRepeatReview';
import { createTryInDraft } from '../lib/invoiceTryInDraft';
import ClaimCostApplyPreview from '../components/finance/ClaimCostApplyPreview';
import LabClaimAccounting from '../components/finance/LabClaimAccounting';
import ClaimIntelligence from '../components/finance/ClaimIntelligence';
import ClaimFinancialApply from '../components/finance/ClaimFinancialApply';
import {
    ClaimsAlertBanner,
    ClaimsBadge,
    ClaimsEmptyState,
    ClaimsLoadingState,
    ClaimsMetricTile,
} from '../components/finance/claimsUi';
import {
    claimsButtonPrimary,
    claimsButtonSecondary,
    claimsCardClass,
    claimsFieldClass,
    claimsSubCardClass,
    type ClaimsTone,
    formatEgp,
    formatMonthAr,
} from '../components/finance/claimsUiTokens';

const statusMeta: Record<Claim['status'], { label: string; tone: ClaimsTone }> = {
    draft: { label: 'مسودة', tone: 'slate' },
    in_review: { label: 'قيد المراجعة', tone: 'amber' },
    reviewed: { label: 'تمت المراجعة', tone: 'emerald' },
};

const decisionsAr: Record<DecisionType, string> = {
    accept: 'قبول مبلغ البند',
    adjust: 'تعديل المبلغ المقبول',
    reject: 'استبعاد البند',
    query: 'يحتاج استيضاح',
};

const issueLabels: Record<string, string> = {
    doctor_rejected: 'مرتجع طبيب',
    lab_rejected: 'رفض معمل',
    rejected: 'مرفوض',
    returned: 'راجع للتعديل',
    redo: 'إعادة شغل',
    cancelled: 'ملغي',
};

const reasonLabels: Record<string, string> = {
    name_similarity: 'تشابه الاسم',
    exact_name: 'الاسم مطابق',
    exact_full_name: 'الاسم الكامل مطابق',
    near_date: 'تاريخ قريب',
    same_date: 'نفس التاريخ',
    same_units: 'نفس العدد',
    same_amount: 'نفس المبلغ',
    same_service_label: 'نفس الخدمة',
    verified_external_reference: 'مرجع الشيت مطابق',
    source_fields_uncertain: 'قراءة المصدر تحتاج تأكيد',
    missing_case_details: 'تفاصيل الخدمة ناقصة',
    previously_billed: 'سبق تسجيله',
    identity_not_verified: 'الهوية تحتاج تأكيد',
    order_issue_requires_financial_review: 'حالة الأوردر تؤثر على الاستحقاق',
    amount_or_component_differs: 'فرق مبلغ أو مرحلة',
    different_units_or_stage: 'فرق عدد أو مرحلة',
    date_far_apart: 'فرق كبير في التاريخ',
    manual_transliteration_hint: 'الاسم منقول صوتيًا',
    included_stage_not_whole_case_cost: 'مرحلة مشمولة',
};

const label = (value: string) => reasonLabels[value] ?? value;
const moneyInput = (value: FormDataEntryValue | null) => (value === null || value === '' ? null : Number(value));

export default function InvoicePilotReview() {
    const [claims, setClaims] = useState<Claim[]>([]);
    const [suppliers, setSuppliers] = useState<Supplier[]>([]);
    const [selected, setSelected] = useState('');
    const [loading, setLoading] = useState(true);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');

    useEffect(() => {
        let live = true;
        void Promise.all([listClaims(), db.getSuppliers()])
            .then(([next, labs]) => {
                if (!live) return;
                setClaims(next);
                setSuppliers(labs);
            })
            .catch(() => {
                if (live) setError('تعذر تحميل المطالبات. تحقق من صلاحيتك ثم أعد المحاولة.');
            })
            .finally(() => {
                if (live) setLoading(false);
            });
        return () => {
            live = false;
        };
    }, []);

    const claim = claims.find((item) => item.id === selected);
    const labName = (id: string) => suppliers.find((item) => item.id === id)?.name ?? 'معمل خارجي';

    async function onCreate(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        const fields = new FormData(event.currentTarget);
        setBusy(true);
        setError('');
        try {
            const next = await createClaim(
                String(fields.get('lab') ?? ''),
                String(fields.get('month') ?? ''),
                moneyInput(fields.get('total')),
            );
            setClaims((previous) => [next, ...previous]);
            setSelected(next.id);
        } catch {
            setError('تعذر إنشاء المطالبة. تأكد من بياناتها ومن عدم وجود مطالبة لنفس المعمل والشهر.');
        } finally {
            setBusy(false);
        }
    }

    return (
        <div dir="rtl" className="space-y-6 text-surface-900">
            <header className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-surface-200/80 bg-white p-4 shadow-sm sm:p-5">
                <div className="flex items-center gap-3">
                    <span className="grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-primary-50 text-primary-600">
                        <Receipt className="h-6 w-6" />
                    </span>
                    <div>
                        <p className="text-xs font-semibold text-surface-500">الحسابات والمالية</p>
                        <h1 className="text-xl font-bold text-surface-900 sm:text-2xl">مطالبات المعامل</h1>
                    </div>
                </div>
                {claim && (
                    <button type="button" className={claimsButtonSecondary} onClick={() => setSelected('')}>
                        <ArrowRight className="h-4 w-4" />
                        <span>كل المطالبات</span>
                    </button>
                )}
            </header>

            {error && <ClaimsAlertBanner tone="error" message={error} />}
            {loading && <ClaimsLoadingState message="جارٍ تحميل المطالبات…" />}

            {claim ? (
                <ClaimReview
                    key={claim.id}
                    claim={claim}
                    lab={labName(claim.lab_id)}
                    labName={labName}
                    onStatus={(status) =>
                        setClaims((previous) =>
                            previous.map((item) => (item.id === claim.id ? { ...item, status } : item)),
                        )
                    }
                />
            ) : (
                !loading && (
                    <div className="space-y-5">
                        <details className={claimsCardClass}>
                            <summary className="flex cursor-pointer items-center justify-between text-sm font-bold text-surface-900">
                                <span className="flex items-center gap-2">
                                    <PlusCircle className="h-5 w-5 text-primary-600" />
                                    إنشاء مطالبة جديدة
                                </span>
                                <span className="text-xs font-medium text-surface-500">اضغط لفتح النموذج</span>
                            </summary>
                            <form className="mt-4 grid items-end gap-3 sm:grid-cols-2 lg:grid-cols-4" onSubmit={onCreate}>
                                <label className="text-xs font-semibold text-surface-700">
                                    المعمل
                                    <select className={claimsFieldClass + ' mt-1'} name="lab" required defaultValue="">
                                        <option value="">اختر المعمل</option>
                                        {suppliers
                                            .filter(
                                                (item) =>
                                                    item.isActive !== false &&
                                                    (item.supplierType ?? 'external_lab') === 'external_lab',
                                            )
                                            .map((item) => (
                                                <option key={item.id} value={item.id}>
                                                    {item.name}
                                                </option>
                                            ))}
                                    </select>
                                </label>
                                <label className="text-xs font-semibold text-surface-700">
                                    شهر الشغل
                                    <input className={claimsFieldClass + ' mt-1'} type="month" name="month" required />
                                </label>
                                <label className="text-xs font-semibold text-surface-700">
                                    إجمالي المستند (ج.م)
                                    <input
                                        className={claimsFieldClass + ' mt-1'}
                                        type="number"
                                        min="0"
                                        step="0.01"
                                        name="total"
                                    />
                                </label>
                                <button type="submit" className={claimsButtonPrimary + ' w-full'} disabled={busy}>
                                    <PlusCircle className="h-4 w-4" />
                                    <span>إنشاء مطالبة</span>
                                </button>
                            </form>
                        </details>

                        <section className={claimsCardClass + ' space-y-3'} aria-label="قائمة المطالبات">
                            <div className="flex items-center justify-between gap-2">
                                <h2 className="text-base font-bold text-surface-900">المطالبات المحفوظة</h2>
                                <ClaimsBadge tone="primary">{claims.length} مطالبة</ClaimsBadge>
                            </div>

                            {!claims.length ? (
                                <ClaimsEmptyState
                                    title="لا توجد مطالبات محفوظة"
                                    description="أنشئ مطالبة جديدة للمعمل والشهر المطلوب للبدء في مراجعة البنود."
                                />
                            ) : (
                                <ul className="divide-y divide-surface-100">
                                    {claims.map((item) => {
                                        const meta = statusMeta[item.status];
                                        return (
                                            <li key={item.id}>
                                                <button
                                                    type="button"
                                                    className="flex w-full flex-wrap items-center justify-between gap-3 rounded-xl px-3 py-3.5 text-start transition-colors hover:bg-primary-50/60"
                                                    onClick={() => setSelected(item.id)}
                                                >
                                                    <div className="flex items-center gap-3">
                                                        <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-surface-100 text-surface-600">
                                                            <Building2 className="h-5 w-5" />
                                                        </span>
                                                        <div>
                                                            <strong className="block text-sm font-bold text-surface-900">
                                                                {labName(item.lab_id)}
                                                            </strong>
                                                            <span className="text-xs font-medium text-surface-500">
                                                                {formatMonthAr(item.period)}
                                                            </span>
                                                        </div>
                                                    </div>
                                                    <div className="flex items-center gap-3">
                                                        <span className="text-sm font-extrabold tabular-nums text-surface-900">
                                                            {formatEgp(item.claimed_total)}
                                                        </span>
                                                        <ClaimsBadge tone={meta.tone}>{meta.label}</ClaimsBadge>
                                                    </div>
                                                </button>
                                            </li>
                                        );
                                    })}
                                </ul>
                            )}
                        </section>
                    </div>
                )
            )}
        </div>
    );
}

function ClaimReview({
    claim,
    lab,
    labName,
    onStatus,
}: {
    claim: Claim;
    lab: string;
    labName: (id: string) => string;
    onStatus: (status: Claim['status']) => void;
}) {
    const [data, setData] = useState<Awaited<ReturnType<typeof loadClaim>>>();
    const [activeId, setActiveId] = useState('');
    const [search, setSearch] = useState('');
    const [filter, setFilter] = useState('all');
    const [error, setError] = useState('');
    const [feedback, setFeedback] = useState('');
    const [busy, setBusy] = useState(false);
    const [groupMode, setGroupMode] = useState(false);
    const [showCostPreview, setShowCostPreview] = useState(false);
    const [monthLocked, setMonthLocked] = useState(false);
    const [claimBalance, setClaimBalance] = useState<{ paid: number; remainder: number }>();
    const [suggestedChoice, setSuggestedChoice] = useState<{ lineId: string; orderId: string }>();
    const [showStickySummary, setShowStickySummary] = useState(false);
    const summaryCardRef = useRef<HTMLElement>(null);
    const reviewArea = useRef<HTMLDivElement>(null);
    const lineDetailRef = useRef<HTMLDivElement>(null);
    const [checked, setChecked] = useState<string[]>([]);
    const [activeGroup, setActiveGroup] = useState<string[]>([]);

    useEffect(() => {
        let live = true;
        void loadClaim(claim)
            .then((value) => {
                if (live) setData(value);
            })
            .catch(() => {
                if (live) setError('تعذر تحميل بنود المطالبة.');
            });
        return () => {
            live = false;
        };
    }, [claim]);

    useEffect(() => {
        const target = summaryCardRef.current;
        if (!target || typeof IntersectionObserver === 'undefined') return;
        const root = document.getElementById('dashboard-main');
        const observer = new IntersectionObserver(
            ([entry]) => {
                setShowStickySummary(!entry.isIntersecting && entry.boundingClientRect.top < 140);
            },
            { root: root ?? null, threshold: 0 },
        );
        observer.observe(target);
        return () => observer.disconnect();
    }, [data]);

    async function run(action: () => Promise<void>, success: string) {
        setBusy(true);
        setError('');
        setFeedback('');
        try {
            await action();
            setData(await loadClaim(claim));
            setFeedback(success);
        } catch {
            setError('تعذر تنفيذ الإجراء. أعد فتح المطالبة للتحقق من آخر حالة قبل المحاولة.');
        } finally {
            setBusy(false);
        }
    }

    if (!data) {
        if (error) return <ClaimsAlertBanner tone="error" message={error} />;
        return <ClaimsLoadingState message="جارٍ تحميل بنود المطالبة…" />;
    }

    const saved = new Map(data.decisions.map((row) => [row.line_id, row]));
    const isIncluded = (line: ClaimLine) =>
        Boolean(line.raw_text.includedTryIn && (line.claimed_amount === null || line.claimed_amount === 0) && !saved.has(line.id));
    const lines = data.lines.filter((line) => !isIncluded(line));
    const groups = groupCompetingInvoiceLines(
        lines.map((line) => ({
            id: line.id,
            supplierId: claim.lab_id,
            orderId: line.matched_order_id ?? line.suggested_order_id ?? saved.get(line.id)?.details.legacyOrderId,
            amount: line.claimed_amount,
            acceptedAmount: saved.get(line.id)?.decided_amount ?? undefined,
            separateWork: Boolean(saved.get(line.id)?.details.separateWork || saved.get(line.id)?.details.tryInAmount),
        })),
    );
    const conflicts = new Set(groups.flatMap((group) => group.map((row) => row.id)));
    const manualGroups = new Map<string, string[]>();
    for (const line of lines) {
        const id = line.review_group_id ?? saved.get(line.id)?.details.reviewGroupId;
        if (id) manualGroups.set(id, [...(manualGroups.get(id) ?? []), line.id]);
    }

    const accepted = (line: ClaimLine): number | null => {
        const decision = saved.get(line.id);
        if (decision?.decided_amount === 0) return 0;
        if (conflicts.has(line.id)) return null;
        if (decision) return decision.decided_amount;
        if (line.match_status === 'zero_charge') return 0;
        if (line.match_status === 'matched' && line.suggested_order_id) return line.claimed_amount;
        return null;
    };

    const differences = lines.filter(
        (line) => accepted(line) !== null && line.claimed_amount !== null && line.claimed_amount !== accepted(line),
    );
    const pending = lines.filter((line) => accepted(line) === null);
    const acceptedTotal = lines.reduce((total, line) => total + (accepted(line) ?? 0), 0);
    const netDifference = differences.reduce((total, line) => total + (line.claimed_amount ?? 0) - (accepted(line) ?? 0), 0);
    const visible = lines.filter(
        (line) =>
            (!activeGroup.length || activeGroup.includes(line.id)) &&
            (!search ||
                [line.raw_text.patientName, line.raw_text.externalReference, line.raw_text.service].some((value) =>
                    value?.includes(search.trim()),
                )) &&
            (filter === 'all' ||
                (filter === 'pending' && accepted(line) === null) ||
                (filter === 'differences' && differences.includes(line)) ||
                (filter === 'reviewed' && accepted(line) !== null)),
    );
    const active = visible.find((line) => line.id === activeId) ?? visible[0];
    const original = active ? data.files.find((file) => file.id === active.source_file_id) : undefined;
    const draftAction = (decision?: ClaimDecision) =>
        decision?.details.tryInAmount
            ? 'تراي إن'
            : decision?.details.separateWork
              ? 'شغل مستقل'
              : decision?.details.costDecision === 'correct_order'
                ? 'تصحيح تكلفة'
                : '—';

    function exportReport(vendor: boolean) {
        const reportLines = vendor ? differences.filter((line) => (line.claimed_amount ?? 0) > (accepted(line) ?? 0)) : lines;
        const columns = ['رقم البند', 'المريض', 'الخدمة', 'المطالبة', 'المقبول', 'الفرق'];
        const rows = reportLines.map((line) => {
            const value = accepted(line);
            const values = [
                line.line_no,
                line.raw_text.patientName ?? '—',
                line.raw_text.service ?? '—',
                formatEgp(line.claimed_amount),
                formatEgp(value),
                formatEgp(value === null || line.claimed_amount === null ? null : line.claimed_amount - value),
            ];
            return vendor ? values : [...values, draftAction(saved.get(line.id)), saved.get(line.id)?.reason ?? ''];
        });
        const summary = vendor
            ? ['يرجى مراجعة البنود التالية.']
            : [
                  `إجمالي المستند ${formatEgp(claim.claimed_total)}`,
                  `المقبول ${formatEgp(acceptedTotal)}`,
                  `الفرق ${formatEgp(netDifference)}`,
                  `${pending.length} بند يحتاج مراجعة.`,
              ];
        const report = renderInvoiceCloseoutReport(
            `${vendor ? 'كشف فروق المطالبة' : 'ملخص مراجعة المطالبة'} · ${lab} · ${claim.period.slice(0, 7)}`,
            summary,
            vendor ? columns : [...columns, 'قرار داخلي', 'ملاحظة'],
            rows,
        );
        const url = URL.createObjectURL(new Blob([report], { type: 'text/html;charset=utf-8' }));
        const anchor = document.createElement('a');
        anchor.href = url;
        anchor.download = `lab-claim-${claim.period.slice(0, 7)}-${vendor ? 'differences' : 'summary'}.html`;
        anchor.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
    }

    function openGroup(ids: string[]) {
        setActiveGroup(ids);
        setSearch('');
        setFilter('all');
        setActiveId(ids[0] ?? '');
    }

    const claimStatus = statusMeta[claim.status];

    return (
        <div className="space-y-5">
            {/* Compact Sticky Month Summary — appears ONLY after the main summary card scrolls out of view */}
            {showStickySummary && (
                <div
                    aria-label="شريط ملخص الشهر الثابت"
                    className="sticky top-0 z-20 rounded-xl border border-surface-200 bg-white/95 px-3 py-2 shadow-md backdrop-blur-md"
                >
                    <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-xs">
                        <div className="flex items-center gap-1.5">
                            <strong className="font-bold text-surface-900">{lab}</strong>
                            <span className="hidden text-surface-500 sm:inline">· {formatMonthAr(claim.period)}</span>
                            <ClaimsBadge tone={claimStatus.tone} className="px-2 py-0.5 text-[11px]">
                                {claimStatus.label}
                            </ClaimsBadge>
                            {monthLocked && (
                                <ClaimsBadge tone="red" icon={<Lock className="h-3 w-3" />} className="px-2 py-0.5 text-[11px]">
                                    مقفول
                                </ClaimsBadge>
                            )}
                        </div>
                        <div className="flex items-center gap-2.5 tabular-nums">
                            <span className="text-surface-600">
                                مقبول: <strong className="text-emerald-700">{formatEgp(acceptedTotal)}</strong>
                            </span>
                            <span className="text-surface-600">
                                بانتظار: <strong className={pending.length > 0 ? 'text-amber-700' : 'text-emerald-700'}>{pending.length}</strong>
                            </span>
                            {claimBalance && (
                                <span className="hidden text-surface-600 sm:inline">
                                    {claimBalance.remainder < 0 ? 'رصيد:' : 'متبقي:'}{' '}
                                    <strong className={claimBalance.remainder > 0 ? 'text-red-700' : 'text-emerald-700'}>
                                        {formatEgp(Math.abs(claimBalance.remainder))}
                                    </strong>
                                </span>
                            )}
                        </div>
                    </div>
                </div>
            )}

            {/* Main Claim Header & Summary Card */}
            <section ref={summaryCardRef} className={claimsCardClass + ' space-y-4'} aria-label="ملخص المطالبة">
                <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                            <h2 className="text-lg font-bold text-surface-900 sm:text-xl">{lab}</h2>
                            <ClaimsBadge tone={claimStatus.tone}>{claimStatus.label}</ClaimsBadge>
                            {monthLocked && (
                                <ClaimsBadge tone="red" icon={<Lock className="h-3 w-3" />}>
                                    الشهر مقفول
                                </ClaimsBadge>
                            )}
                        </div>
                        <p className="text-xs font-medium text-surface-500">
                            مطالبة شهر {formatMonthAr(claim.period)} · {lines.length} بند للمراجعة
                        </p>
                    </div>
                    <label className="flex items-center gap-2 text-xs font-semibold text-surface-700">
                        <span>حالة المراجعة</span>
                        <select
                            aria-label="حالة المراجعة"
                            className={claimsFieldClass + ' min-h-10 w-auto py-1.5'}
                            disabled={busy || monthLocked}
                            value={claim.status}
                            onChange={(event) => {
                                const value = event.currentTarget.value;
                                if (value !== 'draft' && value !== 'in_review' && value !== 'reviewed') return;
                                void run(async () => {
                                    await updateClaimStatus(claim.id, value);
                                    onStatus(value);
                                }, 'تم حفظ حالة المراجعة');
                            }}
                        >
                            {Object.entries(statusMeta).map(([value, meta]) => (
                                <option key={value} value={value}>
                                    {meta.label}
                                </option>
                            ))}
                        </select>
                    </label>
                </div>

                <dl className="grid grid-cols-2 gap-2.5 md:grid-cols-4">
                    <ClaimsMetricTile
                        label="إجمالي المستند"
                        value={formatEgp(claim.claimed_total)}
                        tone="primary"
                        icon={<Receipt className="h-4 w-4" />}
                    />
                    <ClaimsMetricTile
                        label="المقبول"
                        value={formatEgp(acceptedTotal)}
                        tone="emerald"
                        icon={<CheckCircle2 className="h-4 w-4" />}
                    />
                    <ClaimsMetricTile
                        label="صافي الفروق"
                        value={formatEgp(netDifference)}
                        tone={netDifference === 0 ? 'slate' : 'amber'}
                        icon={<AlertTriangle className="h-4 w-4" />}
                    />
                    <ClaimsMetricTile
                        label="بانتظار مراجعة"
                        value={pending.length}
                        tone={pending.length > 0 ? 'red' : 'emerald'}
                        icon={<Clock className="h-4 w-4" />}
                    />
                </dl>

                <div className="flex flex-wrap gap-2 pt-1">
                    <button
                        type="button"
                        className={claimsButtonPrimary + ' w-full sm:w-auto'}
                        aria-expanded={showCostPreview}
                        onClick={() => setShowCostPreview(!showCostPreview)}
                    >
                        <Eye className="h-4 w-4" />
                        <span>{showCostPreview ? 'إخفاء معاينة القرارات' : 'معاينة تنفيذ القرارات'}</span>
                    </button>
                    <button type="button" className={claimsButtonSecondary} onClick={() => exportReport(false)}>
                        <FileSpreadsheet className="h-4 w-4" />
                        <span>تنزيل ملخص المعمل</span>
                    </button>
                    <button
                        type="button"
                        className={claimsButtonSecondary}
                        disabled={!differences.some((line) => (line.claimed_amount ?? 0) > (accepted(line) ?? 0))}
                        onClick={() => exportReport(true)}
                    >
                        <Download className="h-4 w-4" />
                        <span>تنزيل كشف الفروق للمعمل</span>
                    </button>
                </div>

                {showCostPreview && (
                    <ClaimCostApplyPreview claim={claim} lab={lab} lines={data.lines} decisions={data.decisions} />
                )}
            </section>

            <ClaimIntelligence
                claim={claim}
                activeId={active?.id ?? ''}
                matched={lines.filter((line) => accepted(line) !== null && accepted(line) === line.claimed_amount).length}
                differences={differences.length}
                pending={pending.length}
                balance={claimBalance}
                locked={monthLocked}
                onShow={(lineId) => openGroup([lineId])}
                onUse={(lineId, orderId) => {
                    setSuggestedChoice({ lineId, orderId });
                    openGroup([lineId]);
                    requestAnimationFrame(() => reviewArea.current?.scrollIntoView({ block: 'start', behavior: 'smooth' }));
                }}
            />

            <LabClaimAccounting
                claim={claim}
                lab={lab}
                lines={data.lines}
                revision={data}
                onLock={setMonthLocked}
                onBalance={setClaimBalance}
            />

            {data.datedOrders.length > 0 && (
                <section className={claimsCardClass + ' space-y-3'} aria-label="حالات بتاريخ محاسبي يدوي">
                    <div className="flex items-center justify-between gap-2">
                        <h3 className="text-sm font-bold text-surface-900">حالات بتاريخ محاسبي يدوي</h3>
                        <ClaimsBadge tone="blue">{data.datedOrders.length}</ClaimsBadge>
                    </div>
                    <ul className="divide-y divide-surface-100">
                        {data.datedOrders.map((order) => (
                            <li key={order.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5 text-sm">
                                <div>
                                    <span className="font-semibold text-surface-900">{order.patient_name}</span>
                                    <bdi className="mr-2 font-mono text-xs text-surface-500">{order.case_id}</bdi>
                                </div>
                                <div className="flex items-center gap-3 text-xs tabular-nums">
                                    <bdi className="text-surface-500">{order.accounting_delivery_date}</bdi>
                                    <strong className="text-sm font-bold text-surface-900">{formatEgp(order.lab_cost)}</strong>
                                </div>
                            </li>
                        ))}
                    </ul>
                </section>
            )}

            {!monthLocked && (
                <details className={claimsCardClass}>
                    <summary className="flex cursor-pointer items-center justify-between text-sm font-bold text-surface-900">
                        <span className="flex items-center gap-2">
                            <Upload className="h-4 w-4 text-primary-600" />
                            المرفقات وإضافة بند يدويًا
                        </span>
                        <ClaimsBadge tone="slate">{data.files.length} مرفق</ClaimsBadge>
                    </summary>
                    <div className="mt-4 space-y-4">
                        <form
                            className={claimsSubCardClass + ' flex flex-col gap-3 sm:flex-row sm:items-end'}
                            onSubmit={(event) => {
                                event.preventDefault();
                                const form = event.currentTarget;
                                const file = new FormData(form).get('file');
                                if (file instanceof File)
                                    void run(async () => {
                                        await uploadClaimFile(claim.id, file);
                                        form.reset();
                                    }, 'تم حفظ المرفق');
                            }}
                        >
                            <label className="flex-1 text-xs font-semibold text-surface-700">
                                رفع مستند المطالبة (PDF أو صورة)
                                <input
                                    type="file"
                                    name="file"
                                    className={claimsFieldClass + ' mt-1'}
                                    accept="application/pdf,image/jpeg,image/png"
                                    required
                                />
                            </label>
                            <button type="submit" className={claimsButtonSecondary + ' w-full sm:w-auto'} disabled={busy}>
                                <Upload className="h-4 w-4" />
                                <span>رفع مرفق</span>
                            </button>
                        </form>
                        <ClaimLineForm
                            files={data.files}
                            busy={busy}
                            onSave={(raw, amount, fileId) =>
                                run(
                                    () =>
                                        addClaimLine(
                                            claim,
                                            Math.max(0, ...data.lines.map((item) => item.line_no)) + 1,
                                            raw,
                                            amount,
                                            fileId,
                                        ),
                                    'تم حفظ البند',
                                )
                            }
                        />
                    </div>
                </details>
            )}

            {feedback && <ClaimsAlertBanner tone="success" message={feedback} />}
            {error && <ClaimsAlertBanner tone="error" message={error} />}

            {/* Filter & Grouping Toolbar */}
            <div className={claimsCardClass + ' flex flex-wrap items-center gap-2.5 p-3 sm:p-4'}>
                <div className="relative min-w-44 flex-1">
                    <Search className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-surface-400" />
                    <input
                        className={claimsFieldClass + ' pr-9'}
                        value={search}
                        onChange={(event) => setSearch(event.target.value)}
                        placeholder="بحث باسم المريض أو الخدمة أو مرجع الشيت..."
                        aria-label="بحث البنود"
                    />
                </div>
                <select
                    className={claimsFieldClass + ' w-full sm:w-44'}
                    value={filter}
                    onChange={(event) => setFilter(event.target.value)}
                    aria-label="تصفية البنود"
                >
                    <option value="all">كل البنود ({lines.length})</option>
                    <option value="pending">تحتاج مراجعة ({pending.length})</option>
                    <option value="reviewed">تم حسمها ({lines.length - pending.length})</option>
                    <option value="differences">فروق مسجلة ({differences.length})</option>
                </select>
                <button
                    type="button"
                    className={claimsButtonSecondary}
                    disabled={monthLocked}
                    onClick={() => {
                        setGroupMode(!groupMode);
                        setChecked([]);
                    }}
                >
                    <Layers className="h-4 w-4" />
                    <span>{groupMode ? 'إلغاء التحديد' : 'تجميع بنود يدويًا'}</span>
                </button>
                {activeGroup.length > 0 && (
                    <button type="button" className={claimsButtonSecondary} onClick={() => setActiveGroup([])}>
                        كل بنود المطالبة
                    </button>
                )}
                {groupMode && (
                    <button
                        type="button"
                        className={claimsButtonPrimary}
                        disabled={busy || monthLocked || checked.length < 2}
                        onClick={() => {
                            void run(async () => {
                                await groupClaimLines(claim.id, checked);
                                openGroup(checked);
                                setGroupMode(false);
                                setChecked([]);
                            }, 'تم حفظ المجموعة');
                        }}
                    >
                        <FolderPlus className="h-4 w-4" />
                        <span>حفظ المجموعة ({checked.length})</span>
                    </button>
                )}
            </div>

            {(groups.length > 0 || manualGroups.size > 0) && (
                <details className={claimsCardClass}>
                    <summary className="flex cursor-pointer items-center justify-between text-sm font-bold text-surface-900">
                        <span className="flex items-center gap-2">
                            <Layers className="h-4 w-4 text-amber-600" />
                            مجموعات البنود المتنافسة واليدوية
                        </span>
                        <ClaimsBadge tone="amber">{groups.length + manualGroups.size}</ClaimsBadge>
                    </summary>
                    <ul className="mt-3 divide-y divide-surface-100">
                        {[...groups.map((group) => group.map((row) => row.id)), ...manualGroups.values()].map(
                            (ids, index) => (
                                <li key={index} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
                                    <span className="text-sm font-semibold text-surface-800">
                                        {lines.find((line) => line.id === ids[0])?.raw_text.patientName || 'بنود مرتبطة'} ·{' '}
                                        <span className="text-xs text-surface-500">{ids.length} بنود</span>
                                    </span>
                                    <button
                                        type="button"
                                        className={claimsButtonSecondary}
                                        onClick={() => openGroup(ids)}
                                    >
                                        مراجعة المجموعة
                                    </button>
                                </li>
                            ),
                        )}
                    </ul>
                </details>
            )}

            {/* Main Split Review Area */}
            <div ref={reviewArea} className="grid scroll-mt-24 items-start gap-5 lg:grid-cols-[310px_minmax(0,1fr)]">
                <nav
                    className={claimsCardClass + ' max-h-[520px] space-y-2 overflow-auto p-3 lg:max-h-[760px]'}
                    aria-label="بنود المطالبة"
                >
                    {!visible.length ? (
                        <ClaimsEmptyState title="لا توجد بنود في هذا العرض" description="جرّب تغيير البحث أو التصفية." />
                    ) : (
                        visible.map((line) => {
                            const lineAccepted = accepted(line);
                            const isSelected = line.id === active?.id;
                            const isConflict = conflicts.has(line.id);
                            const isDiff = differences.includes(line);
                            const decision = saved.get(line.id);
                            const tone: ClaimsTone =
                                lineAccepted === null ? (isConflict ? 'red' : 'amber') : isDiff ? 'amber' : 'emerald';
                            const statusText =
                                lineAccepted === null
                                    ? isConflict
                                        ? 'راجع التكرار'
                                        : 'يحتاج مراجعة'
                                    : isDiff
                                      ? 'فرق مسجل'
                                      : 'تمت المراجعة';

                            return (
                                <div
                                    key={line.id}
                                    className={`flex items-start gap-2 rounded-xl border p-2.5 transition-all ${
                                        isSelected
                                            ? 'border-primary-500 bg-primary-50/70 ring-1 ring-primary-500/30'
                                            : 'border-surface-200/80 bg-white hover:border-surface-300 hover:bg-surface-50'
                                    }`}
                                >
                                    {groupMode && (
                                        <input
                                            type="checkbox"
                                            className="mt-1.5 h-4 w-4 rounded border-surface-300 text-primary-600 focus:ring-primary-500"
                                            aria-label={`تحديد البند ${line.line_no}`}
                                            checked={checked.includes(line.id)}
                                            onChange={(event) =>
                                                setChecked(
                                                    event.target.checked
                                                        ? [...checked, line.id]
                                                        : checked.filter((id) => id !== line.id),
                                                )
                                            }
                                        />
                                    )}
                                    <button
                                        type="button"
                                        className="min-h-11 w-full text-start"
                                        aria-pressed={isSelected}
                                        onClick={() => {
                                            setActiveId(line.id);
                                            if (window.innerWidth < 1024) {
                                                requestAnimationFrame(() =>
                                                    lineDetailRef.current?.scrollIntoView({
                                                        block: 'start',
                                                        behavior: 'smooth',
                                                    }),
                                                );
                                            }
                                        }}
                                    >
                                        <div className="flex items-start justify-between gap-2">
                                            <strong className="text-sm font-bold text-surface-900">
                                                {line.raw_text.patientName || 'اسم غير مقروء'}
                                            </strong>
                                            <span className="shrink-0 text-xs font-extrabold tabular-nums text-surface-900">
                                                {formatEgp(line.claimed_amount)}
                                            </span>
                                        </div>
                                        <p className="mt-1 text-xs text-surface-500">
                                            بند {line.line_no} · {line.raw_text.service || '—'}
                                        </p>
                                        <div className="mt-2 flex flex-wrap items-center justify-between gap-1.5">
                                            <ClaimsBadge tone={tone}>{statusText}</ClaimsBadge>
                                            {decision && (
                                                <span className="text-[11px] font-semibold text-surface-600">
                                                    {decisionsAr[decision.decision]}
                                                    {decision.details.applyId ? ' · منفّذ' : ''}
                                                </span>
                                            )}
                                        </div>
                                    </button>
                                </div>
                            );
                        })
                    )}
                </nav>

                <div ref={lineDetailRef} className="min-w-0 scroll-mt-16">
                    {active && (
                        <LineReview
                            key={active.id}
                            line={active}
                            claim={claim}
                            preferredOrder={suggestedChoice?.lineId === active.id ? suggestedChoice.orderId : undefined}
                            file={original}
                            latest={saved.get(active.id)}
                            busy={busy || monthLocked}
                            conflict={conflicts.has(active.id)}
                            labName={labName}
                            onFinancialChanged={async () => setData(await loadClaim(claim))}
                            onSave={(id, type, amount, reason, details) =>
                                run(
                                    () =>
                                        saveClaimDecision(
                                            active,
                                            id,
                                            type,
                                            amount,
                                            reason,
                                            details,
                                            saved.get(active.id)?.id ?? null,
                                        ),
                                    'تم حفظ قرار البند',
                                )
                            }
                        />
                    )}
                </div>
            </div>
        </div>
    );
}

function ClaimLineForm({
    files,
    busy,
    onSave,
}: {
    files: ClaimFile[];
    busy: boolean;
    onSave: (text: ClaimLineText, amount: number | null, file: string | null) => Promise<void>;
}) {
    return (
        <form
            className="grid gap-3 border-t border-surface-200/80 pt-4 md:grid-cols-3"
            onSubmit={(event) => {
                event.preventDefault();
                const form = event.currentTarget;
                const fields = new FormData(form);
                const text = (name: string) => String(fields.get(name) ?? '').trim() || undefined;
                void onSave(
                    {
                        patientName: text('patient'),
                        doctorName: text('doctor'),
                        orderCode: text('orderCode'),
                        service: text('service'),
                        externalReference: text('reference'),
                        units: moneyInput(fields.get('units')) ?? undefined,
                        date: text('date'),
                    },
                    moneyInput(fields.get('amount')),
                    text('source') ?? null,
                );
            }}
        >
            <label className="text-xs font-semibold text-surface-700">
                المريض <input className={claimsFieldClass + ' mt-1'} name="patient" required />
            </label>
            <label className="text-xs font-semibold text-surface-700">
                الطبيب <input className={claimsFieldClass + ' mt-1'} name="doctor" />
            </label>
            <label className="text-xs font-semibold text-surface-700">
                كود الأوردر عندنا <input className={claimsFieldClass + ' mt-1'} name="orderCode" />
            </label>
            <label className="text-xs font-semibold text-surface-700">
                الخدمة <input className={claimsFieldClass + ' mt-1'} name="service" />
            </label>
            <label className="text-xs font-semibold text-surface-700">
                عدد الوحدات <input className={claimsFieldClass + ' mt-1'} name="units" type="number" min="1" />
            </label>
            <label className="text-xs font-semibold text-surface-700">
                المبلغ (ج.م) <input className={claimsFieldClass + ' mt-1'} name="amount" type="number" min="0" step=".01" />
            </label>
            <label className="text-xs font-semibold text-surface-700">
                تاريخ البند <input className={claimsFieldClass + ' mt-1'} name="date" type="date" />
            </label>
            <label className="text-xs font-semibold text-surface-700">
                مرجع الشيت <input className={claimsFieldClass + ' mt-1'} name="reference" />
            </label>
            <label className="text-xs font-semibold text-surface-700">
                المصدر
                <select className={claimsFieldClass + ' mt-1'} name="source">
                    <option value="">—</option>
                    {files.map((file) => (
                        <option key={file.id} value={file.id}>
                            {file.original_name}
                        </option>
                    ))}
                </select>
            </label>
            <div className="md:col-span-3">
                <button type="submit" className={claimsButtonPrimary + ' w-full sm:w-auto'} disabled={busy}>
                    <Sparkles className="h-4 w-4" />
                    <span>حفظ البند وترشيح الحالة</span>
                </button>
            </div>
        </form>
    );
}

function SourceDocument({ file }: { file: ClaimFile }) {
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
                    ) : (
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

function LineReview({
    line,
    claim,
    preferredOrder,
    file,
    latest,
    busy,
    conflict,
    labName,
    onSave,
    onFinancialChanged,
}: {
    line: ClaimLine;
    claim: Claim;
    preferredOrder?: string;
    file?: ClaimFile;
    latest?: ClaimDecision;
    busy: boolean;
    conflict: boolean;
    labName: (id: string) => string;
    onSave: (id: string | null, type: DecisionType, amount: number | null, reason: string, details: DecisionDetails) => Promise<void>;
    onFinancialChanged: () => Promise<void>;
}) {
    const candidates = line.raw_text.candidates ?? [];
    const [chosenOrder, setOrderId] = useState<{ forSuggestion: string | undefined; id: string }>();
    const orderId =
        (chosenOrder?.forSuggestion === preferredOrder && chosenOrder?.id) ||
        preferredOrder ||
        line.matched_order_id ||
        line.suggested_order_id ||
        '';
    const [resultOrders, setResultOrders] = useState<Order[]>([]);
    const [search, setSearch] = useState('');
    const [message, setMessage] = useState('');
    const [type, setType] = useState<DecisionType>(latest?.decision ?? 'query');
    const [amount, setAmount] = useState(latest?.decided_amount?.toString() ?? line.claimed_amount?.toString() ?? '');
    const [reason, setReason] = useState(latest?.reason ?? '');
    const [action, setAction] = useState(
        latest?.details.tryInAmount
            ? 'try_in'
            : latest?.details.separateWork
              ? 'separate_work'
              : ['correct_order', 'agreed_amount', 'try_in', 'rejection'].find(
                    (value) => value === latest?.details.costDecision,
                ) ?? '',
    );
    const [description, setDescription] = useState(latest?.details.separateWork?.description ?? '');
    const [orders, setOrders] = useState<Order[]>([]);
    const candidateKeys = [
        ...new Set([preferredOrder, line.matched_order_id, line.suggested_order_id, ...candidates.map((item) => item.orderId)].filter(Boolean)),
    ].join(',');

    useEffect(() => {
        if (!candidateKeys) return;
        let live = true;
        void Promise.all(candidateKeys.split(',').map((id) => db.getOrder(id).catch(() => null))).then((rows) => {
            if (live) setOrders(rows.filter((order) => order !== null));
        });
        return () => {
            live = false;
        };
    }, [candidateKeys]);

    const selected = [...orders, ...resultOrders].find((item) => item.id === orderId);
    const problem =
        selected?.issueState && selected.issueState !== 'none'
            ? issueLabels[selected.issueState] ?? 'تحتاج مراجعة مالية'
            : '';
    const isOtherLab = selected && selected.supplierId !== claim.lab_id;

    async function findCases(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        if (search.trim().length < 2) return;
        setMessage('');
        try {
            setResultOrders((await db.getOrders(1, 30, { search: search.trim(), includeArchived: true })).data);
        } catch {
            setMessage('تعذر البحث عن الحالات.');
        }
    }

    function submit(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        setMessage('');
        const value =
            type === 'query' ? null : type === 'reject' ? 0 : type === 'accept' ? line.claimed_amount : Number(amount);
        if (
            (type === 'accept' || type === 'adjust') &&
            (!orderId || value === null || !Number.isFinite(value) || value < 0 || (type === 'adjust' && !amount.trim()))
        ) {
            setMessage('اختر الحالة وأدخل مبلغًا صالحًا.');
            return;
        }
        if (action === 'separate_work' && (value === null || value <= 0 || !description.trim())) {
            setMessage('سجل قيمة موجبة ووصف الشغل المستقل.');
            return;
        }
        let tryInAmount: number | undefined;
        if (action === 'try_in') {
            try {
                tryInAmount = createTryInDraft(orderId, claim.lab_id, value ?? 0).amount;
            } catch (error) {
                setMessage(error instanceof Error ? error.message : 'تعذر تسجيل التراي إن.');
                return;
            }
        }
        void onSave(orderId || null, type, value, reason, {
            linkedCaseId: selected?.caseId ?? latest?.details.linkedCaseId,
            reviewGroupId: latest?.details.reviewGroupId,
            costDecision: action || undefined,
            tryInAmount,
            separateWork: action === 'separate_work' ? { description: description.trim() } : undefined,
        });
    }

    function selectOrder(order: Order, more?: ReactNode) {
        const activeOrder = orderId === order.id;
        return (
            <button
                key={order.id}
                type="button"
                aria-pressed={activeOrder}
                className={`block min-h-11 w-full rounded-xl border p-3.5 text-start transition-all ${
                    activeOrder
                        ? 'border-primary-500 bg-primary-50/70 ring-1 ring-primary-500/30'
                        : 'border-surface-200 bg-white hover:border-surface-300 hover:bg-surface-50'
                }`}
                onClick={() => setOrderId({ forSuggestion: preferredOrder, id: order.id })}
            >
                <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                        <strong className="text-sm font-bold text-surface-900">{order.patientName}</strong>
                        <bdi className="rounded-md bg-surface-100 px-1.5 py-0.5 font-mono text-[11px] font-semibold text-surface-600">
                            {order.caseId}
                        </bdi>
                    </div>
                    <span className="text-sm font-extrabold tabular-nums text-primary-700">
                        {formatEgp(order.labCost)}
                    </span>
                </div>
                <span className="mt-1.5 block text-xs text-surface-600">
                    التسليم <bdi>{order.accountingDeliveryDate || order.actualDeliveryDate || 'غير مسجل'}</bdi> ·{' '}
                    {order.items.map((item) => item.serviceType + ' (' + item.teethNumbers.join('، ') + ')').join(' · ') ||
                        'تفاصيل الخدمة غير متاحة'}
                </span>
                <div className="mt-2 flex flex-wrap gap-1.5">
                    {order.supplierId !== claim.lab_id && (
                        <ClaimsBadge tone="red">معمل مختلف · {order.supplierId ? labName(order.supplierId) : 'داخلي'}</ClaimsBadge>
                    )}
                    {order.issueState && order.issueState !== 'none' && (
                        <ClaimsBadge tone="red">{issueLabels[order.issueState] ?? 'تحتاج مراجعة مالية'}</ClaimsBadge>
                    )}
                </div>
                {more}
            </button>
        );
    }

    return (
        <div className="min-w-0 space-y-4">
            {/* Active Line Info Card */}
            <section className={claimsCardClass + ' space-y-3'}>
                <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                        <div className="flex flex-wrap items-center gap-2">
                            <h2 className="text-lg font-bold text-surface-900">
                                {line.raw_text.patientName || 'اسم غير مقروء'}
                            </h2>
                            <ClaimsBadge tone="primary">بند {line.line_no}</ClaimsBadge>
                        </div>
                        <p className="mt-1 text-sm font-medium text-surface-700">
                            {line.raw_text.service || '—'} · {line.raw_text.units ?? '—'} وحدة
                        </p>
                        <p className="mt-1 text-xs text-surface-500">
                            {line.raw_text.date || line.raw_text.source || '—'}{' '}
                            {line.raw_text.externalReference && <>· مرجع {line.raw_text.externalReference}</>}
                        </p>
                    </div>
                    <div className="rounded-xl border border-primary-200/80 bg-primary-50/70 px-3.5 py-2 text-end">
                        <span className="block text-[11px] font-semibold text-surface-600">قيمة البند بالمطالبة</span>
                        <strong className="text-base font-extrabold tabular-nums text-primary-800">
                            {formatEgp(line.claimed_amount)}
                        </strong>
                    </div>
                </div>

                {line.raw_text.sourceWarning && <ClaimsAlertBanner tone="warning" message={line.raw_text.sourceWarning} />}
                {conflict && (
                    <ClaimsAlertBanner
                        tone="warning"
                        message="الأوردر مرشح لأكثر من بند مدفوع. راجع المجموعة قبل احتساب المقبول."
                    />
                )}
                {problem && (
                    <ClaimsAlertBanner tone="error" message={`${problem} · راجع استحقاق المعمل قبل القرار.`} />
                )}
                {isOtherLab && (
                    <ClaimsAlertBanner tone="error" message="معمل الأوردر مختلف عن المطالبة. راجع مرحلة الشغل." />
                )}
            </section>

            {file && <SourceDocument key={file.id} file={file} />}

            {/* Order Linking */}
            <section className={claimsCardClass + ' space-y-3'}>
                <div className="flex items-center gap-2">
                    <Link2 className="h-4 w-4 text-primary-600" />
                    <h3 className="text-sm font-bold text-surface-900">ربط الأوردر</h3>
                </div>
                {preferredOrder && orderId === preferredOrder && selected && (
                    <ClaimsAlertBanner
                        tone="success"
                        message={`مختار للمراجعة: ${selected.patientName} (${selected.caseId})`}
                    />
                )}
                {latest?.details.linkedCaseId && !orderId && (
                    <p className="rounded-xl bg-surface-50 px-3 py-2 text-xs text-surface-700">
                        مرجع الربط المستورد <bdi className="font-mono font-semibold">{latest.details.linkedCaseId}</bdi> ·
                        الحالة غير موجودة في قاعدة البيانات الحالية.
                    </p>
                )}
                <div className="space-y-2">
                    {candidates.map((candidate) => {
                        const order = orders.find((item) => item.id === candidate.orderId);
                        const reasonsNode = (
                            <span className="mt-1.5 block text-xs text-surface-500">
                                {candidate.reasons.map(label).join(' · ')}
                                {candidate.warnings.length > 0 && <> · {candidate.warnings.map(label).join(' · ')}</>}
                            </span>
                        );
                        return order ? (
                            selectOrder(order, reasonsNode)
                        ) : (
                            <p className="rounded-xl border border-surface-200 p-3 text-xs" key={candidate.caseId}>
                                <bdi className="font-mono font-semibold">{candidate.caseId}</bdi> · مرشح من المراجعة المستوردة
                                {reasonsNode}
                            </p>
                        );
                    })}
                </div>
                <form onSubmit={findCases} className="flex flex-col gap-2 sm:flex-row">
                    <input
                        className={claimsFieldClass + ' flex-1'}
                        placeholder="ابحث بكود الحالة أو اسم المريض..."
                        aria-label="ابحث عن حالة"
                        value={search}
                        onChange={(event) => setSearch(event.target.value)}
                    />
                    <button type="submit" className={claimsButtonSecondary + ' w-full sm:w-auto'}>
                        <Search className="h-4 w-4" />
                        <span>بحث</span>
                    </button>
                </form>
                {resultOrders.length > 0 && <div className="space-y-2">{resultOrders.map((order) => selectOrder(order))}</div>}
            </section>

            {/* Decision Form */}
            <form className={claimsCardClass + ' space-y-4'} onSubmit={submit}>
                <h3 className="text-sm font-bold text-surface-900">قرار المراجعة</h3>
                <div className="grid gap-3 sm:grid-cols-2">
                    <label className="text-xs font-semibold text-surface-700">
                        القرار
                        <select
                            className={claimsFieldClass + ' mt-1'}
                            value={type}
                            onChange={(event) => {
                                const value = event.target.value;
                                if (value === 'accept' || value === 'adjust' || value === 'reject' || value === 'query') {
                                    setType(value);
                                    if (value === 'reject' || value === 'query') setAction('');
                                }
                            }}
                        >
                            {Object.entries(decisionsAr).map(([value, title]) => (
                                <option key={value} value={value}>
                                    {title}
                                </option>
                            ))}
                        </select>
                    </label>
                    {type === 'adjust' && (
                        <label className="text-xs font-semibold text-surface-700">
                            المبلغ المقبول (ج.م)
                            <input
                                className={claimsFieldClass + ' mt-1'}
                                type="number"
                                min="0"
                                step=".01"
                                value={amount}
                                onChange={(event) => setAmount(event.target.value)}
                                required
                            />
                        </label>
                    )}
                    {(type === 'accept' || type === 'adjust') && (
                        <label className="text-xs font-semibold text-surface-700">
                            نوع المراجعة
                            <select
                                className={claimsFieldClass + ' mt-1'}
                                value={action}
                                onChange={(event) => setAction(event.target.value)}
                            >
                                <option value="">تكلفة المطالبة</option>
                                <option value="agreed_amount">مبلغ متفق عليه لتعديل التكلفة</option>
                                <option value="correct_order">تصحيح تكلفة</option>
                                <option value="rejection">تكلفة الرفض أو الإعادة</option>
                                <option value="try_in">تراي إن مستقل</option>
                                <option value="separate_work">شغل مستقل لنفس الأوردر</option>
                            </select>
                        </label>
                    )}
                    {action === 'separate_work' && (
                        <label className="text-xs font-semibold text-surface-700">
                            وصف الشغل
                            <input
                                required
                                className={claimsFieldClass + ' mt-1'}
                                value={description}
                                onChange={(event) => setDescription(event.target.value)}
                            />
                        </label>
                    )}
                </div>
                <label className="block text-xs font-semibold text-surface-700">
                    السبب أو الملاحظة
                    <textarea
                        rows={2}
                        className={claimsFieldClass + ' mt-1 min-h-20'}
                        value={reason}
                        placeholder="اكتب سبب القرار أو التعديل المالي..."
                        onChange={(event) => setReason(event.target.value)}
                    />
                </label>
                {message && <ClaimsAlertBanner tone="error" message={message} />}
                <button
                    type="submit"
                    className={claimsButtonSecondary + ' w-full sm:w-auto'}
                    disabled={busy || Boolean(latest?.details.applyId)}
                >
                    <CheckCircle2 className="h-4 w-4" />
                    <span>حفظ للمراجعة</span>
                </button>
            </form>

            {/* Financial Apply / Preview / Confirmation / Result / Reverse */}
            <ClaimFinancialApply
                claimId={claim.id}
                lineId={line.id}
                orderId={orderId}
                reason={reason}
                disabled={busy}
                conflict={conflict}
                kind={
                    type === 'query' || action === 'separate_work'
                        ? null
                        : type === 'reject'
                          ? 'zero'
                          : action === 'rejection'
                            ? 'rejection'
                            : action === 'try_in'
                              ? 'try_in'
                              : 'cost'
                }
                amount={
                    type === 'reject'
                        ? 0
                        : type === 'accept'
                          ? line.claimed_amount
                          : type === 'adjust' && amount.trim()
                            ? Number(amount)
                            : null
                }
                onChanged={onFinancialChanged}
            />
        </div>
    );
}
