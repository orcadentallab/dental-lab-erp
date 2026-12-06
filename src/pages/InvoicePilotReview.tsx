import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { SupplierPaymentCreditNotice } from '../components/finance/SupplierPaymentTarget';
import {
    AlertTriangle,
    ArrowRight,
    CheckCircle2,
    ChevronLeft,
    Clock,
    Download,
    Eye,
    FileSpreadsheet,
    FolderPlus,
    Layers,
    Link2,
    Lock,
    Receipt,
    Search,
} from 'lucide-react';
import { Link, useSearchParams } from 'react-router-dom';
import { db, type Order, type Supplier } from '../services/db';
import { getOrder, getOrders, getOrdersByIds, getRedoOrdersByOriginalIds } from '../services/supabase/orders';
import {
    confirmExactClaimMatches,
    saveClaimNoCharge,
    previewExactClaimMatches,
    type ExactClaimMatch,
    type ClaimSuggestionLine,
    createClaim,
    downloadClaimFile,
    groupClaimLines,
    recordClaimDraftDocument,
    recordClaimDraftLines,
    listClaims,
    linkClaimOrder,
    loadClaim,
    loadClaimOrderCosts,
    loadClaimReview,
    loadDatedClaimOrders,
    loadOrderClaimLinks,
    loadOrderPayableAdjustments,
    readClaimSuggestions,
    refreshClaimMatches,
    saveClaimDecision,
    updateClaimStatus,
    saveClaimReading,
    type Claim,
    type ClaimDecision,
    type ClaimFile,
    type ClaimLine,
    type ClaimLinkException,
    type ClaimSuggestionSnapshot,
    type DecisionDetails,
    type DecisionType,
    type OrderClaimLink,
} from '../services/supabase/labClaims';
import { canAutoExtractClaimFile, extractClaimStatement } from '../lib/claimImport/extract';
import { claimLabPolicy, piasters, type StatementDraft } from '../lib/claimImport/model';
import { claimOrderCostDifference, effectiveOrderLabCost } from '../lib/claimCostMatching';
import { claimLineStatuses, getClaimLineStatus, isClaimLineStatus, type ClaimLineStatus } from '../lib/claimLineStatus';
import { renderInvoiceCloseoutReport } from '../lib/invoiceCloseoutReport';
import { groupCompetingInvoiceLines } from '../lib/invoiceRepeatReview';
import { normalizeCompactSearchText } from '../lib/searchUtils';
import { createTryInDraft } from '../lib/invoiceTryInDraft';
import ClaimCostApplyPreview from '../components/finance/ClaimCostApplyPreview';
import LabClaimAccounting from '../components/finance/LabClaimAccounting';
import { groupClaimReviewRepeats } from '../lib/claimRepeats';
import { ClaimRepeatList } from '../components/finance/ClaimRepeatList';
import ClaimIntelligence from '../components/finance/ClaimIntelligence';
import { suggestionWarnings, suggestionReasons } from '../lib/claimMatchLabels';
import { ClaimAttachments, SourceDocument } from '../components/finance/ClaimAttachments';
import ClaimMonthOverview from '../components/finance/ClaimMonthOverview';
import { previousClaimMonth } from '../lib/claimMonthOverview';
import { ClaimReviewTabs, type ClaimReviewTab } from '../components/finance/ClaimReviewTabs';
import ClaimStatementImport, { ClaimTotalWarning } from '../components/finance/ClaimStatementImport';
import ClaimReadingEditor from '../components/finance/ClaimReadingEditor';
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

const linkExceptionLabels: Record<ClaimLinkException['reason'], string> = {
    order_not_delivered: 'تسليم الأوردر غير مسجل في السيستم. لو الحالة اتسلّمت، سجل التسليم على الأوردر. لو لسه، ارفض مبلغ البند أو سيبه للمراجعة.',
    duplicate_serial: 'رقم الشيت مكرر داخل المطالبة.',
    identity_conflict: 'بيانات الحالة لا تطابق الأوردر المسجل بهذا الرقم.',
    equal_amount_without_verified_identity: 'المبلغ مكرر وهوية الحالة تحتاج تأكيد.',
};

const label = (value: string) => reasonLabels[value] ?? value;

function isFreeModify(line: ClaimLine) {
    const raw=line.raw_text;
    return line.claimed_amount===0 && !raw.voidAtSource &&
        /(^|[^a-z])modify([^a-z]|$)|بلا مقابل/i.test([raw.service,raw.sourceWarning,raw.sourceFlag].join(' '));
}

function costOrderId(line: ClaimLine) {
    return line.claimed_amount !== null && !line.raw_text.voidAtSource && !isFreeModify(line)
        ? line.matched_order_id
        : null;
}

function FreeClaimLine({line,resolved,busy,canAdvance,onSave}: {
    line: ClaimLine; resolved: boolean; busy: boolean;
    canAdvance: boolean;
    onSave: (reference: string | null, resolve: boolean, advance?: boolean) => Promise<boolean>;
}) {
    const [reference,setReference]=useState<Order|null>(null);
    const [results,setResults]=useState<Order[]>([]);
    const [error,setError]=useState('');
    useEffect(()=>{
        let live=true;
        if (line.reference_order_id) void getOrder(line.reference_order_id).then(order=>{
            if (live) setReference(order ?? null);
        }).catch(()=>{if(live)setError('تعذر تحميل الأوردر المرجعي.');});
        return ()=>{live=false;};
    },[line.reference_order_id]);
    return <section className={claimsCardClass+' space-y-3'} aria-label="بند بلا مقابل">
        <h2 className="font-bold">{line.raw_text.patientName} · بند بلا مقابل، بدون أثر مالي</h2>
        {resolved ? <ClaimsBadge tone="emerald">المقبول 0 ج.م · تم الحسم</ClaimsBadge> :
            <div className="flex flex-wrap gap-2">
                <button type="button" className={claimsButtonSecondary} disabled={busy}
                    onClick={() => void onSave(null, true)}>اعتماد بند بلا مقابل</button>
                <button type="button" className={claimsButtonPrimary} disabled={busy || !canAdvance}
                    onClick={() => void onSave(null, true, true)}>احفظ وانتقل للتالي <ChevronLeft className="h-4 w-4" /></button>
            </div>}
        <details className="space-y-2">
            <summary className="cursor-pointer text-sm font-bold">ربط للإشارة فقط، بدون أثر مالي</summary>
            {line.reference_order_id&&reference&&<p>{reference.patientName} · <bdi>{reference.caseId}</bdi></p>}
            {line.reference_order_id&&<button type="button" className={claimsButtonSecondary} disabled={busy}
                onClick={()=>void onSave(null,false)}>إلغاء الربط المرجعي</button>}
            <form className="flex flex-wrap gap-2" onSubmit={async event=>{
                event.preventDefault();
                const query=String(new FormData(event.currentTarget).get('reference')??'').trim();
                if(query.length<2) return;
                setError('');
                try {setResults((await getOrders(1,25,{search:query,includeArchived:true})).data);}
                catch {setError('تعذر البحث عن الأوردر.');}
            }}>
                <label className="text-sm">كود أو اسم الحالة الأصلية
                    <input name="reference" className={claimsFieldClass} required minLength={2} />
                </label>
                <button type="submit" className={claimsButtonSecondary} disabled={busy}>بحث عن مرجع</button>
            </form>
            {results.map(order=><button key={order.id} type="button" className={claimsButtonSecondary} disabled={busy}
                onClick={async ()=>{if(await onSave(order.id,false)) setResults([]);}}>
                {order.patientName} · <bdi>{order.caseId}</bdi> · ربط للإشارة فقط
            </button>)}
            {error&&<ClaimsAlertBanner tone="error" message={error}/>}
        </details>
    </section>;
}

export default function InvoicePilotReview() {
    const [claims, setClaims] = useState<Claim[]>([]);
    const [suppliers, setSuppliers] = useState<Supplier[]>([]);
    const [params, setParams] = useSearchParams();
    const selected = params.get('claim') ?? '';
    const [month,setMonth] = useState(previousClaimMonth);
    const [newLab, setNewLab] = useState('');
    const [newMonth, setNewMonth] = useState('');
    const [newTotal, setNewTotal] = useState('');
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
    function setSelected(id: string, showClosing = false) {
        const next = new URLSearchParams(params);
        if (showClosing) next.set('tab', 'month');
        else next.delete('tab');
        if (id) next.set('claim', id);
        else {
            next.delete('claim');
            if (claim) setMonth(claim.period.slice(0, 7));
        }
        setParams(next);
    }
    const labName = (id: string) => suppliers.find((item) => item.id === id)?.name ?? 'معمل خارجي';

    async function onCreate(file: File, draft: StatementDraft, serial: boolean, warning: string | null) {
        const claimTotal = piasters(newTotal);
        if (!newLab || !/^\d{4}-\d{2}$/.test(newMonth) || claimTotal === null) {
            throw new Error('اختر المعمل والشهر وأدخل إجمالي المطالبة.');
        }
        setBusy(true);
        setError('');
        try {
            let next = claims.find(item=>item.lab_id===newLab && item.period===newMonth+'-01');
            if (!next) {
                const created = await createClaim(newLab,newMonth,claimTotal/100);
                setClaims(previous=>[created,...previous]);
                next = created;
            }
            if (Math.round((next.claimed_total ?? -1) * 100) !== claimTotal) {
                throw new Error('فيه مطالبة للشهر ده بإجمالي مختلف. افتح المطالبة الموجودة لإضافة المستند.');
            }
            await recordClaimDraftDocument(next, file, draft, serial, warning);
            await refreshClaimMatches(next.id).catch(()=>setError('تم حفظ البنود. أعد تشغيل اقتراحات المطابقة من صفحة المراجعة.'));
            setMonth(newMonth);
            setNewLab('');
            setNewTotal('');
            setSelected(next.id);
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
                        <span>مطالبات الشهر</span>
                    </button>
                )}
            </header>

            {error && <ClaimsAlertBanner tone="error" message={error} />}
            {loading && <ClaimsLoadingState message="جارٍ تحميل المطالبات…" />}

            {claim ? (
                <ClaimReview
                    key={claim.id}
                    claim={claim}
                    claims={claims}
                    initialTab={params.get('tab') === 'month' ? 'month' : 'lines'}
                    onSelectMonth={(period, id) => {
                        setSelected(id ?? '', Boolean(id));
                        if (!id) setMonth(period.slice(0, 7));
                    }}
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
                        <ClaimMonthOverview month={month} onMonth={value=>{setMonth(value);setNewLab('');}}
                            labs={suppliers.filter(item=>(item.supplierType??'external_lab')==='external_lab')}
                            onOpen={id=>setSelected(id)} onCreate={id=>{setNewLab(id);setNewMonth(month);setNewTotal('');}} />
                        {newLab && <section className={claimsCardClass+' space-y-3'} aria-label="إنشاء مطالبة">
                            <div className="flex items-center justify-between">
                                <h2 className="text-base font-bold">رفع مطالبة</h2>
                                <button type="button" className={claimsButtonSecondary} disabled={busy} onClick={()=>setNewLab('')}>إلغاء</button>
                            </div>
                            <SupplierPaymentCreditNotice labId={newLab} />
                            <ClaimStatementImport key={newLab} lab={labName(newLab)}
                                busy={busy} typedTotal={piasters(newTotal)} onSave={onCreate}>
                                <fieldset disabled={busy} className="grid items-end gap-3 sm:grid-cols-3">
                                    <label className="text-xs font-semibold text-surface-700">
                                        المعمل
                                        <select className={claimsFieldClass + ' mt-1'} value={newLab} onChange={event=>setNewLab(event.target.value)}>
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
                                        <input className={claimsFieldClass + ' mt-1'} type="month" value={newMonth} onChange={event=>setNewMonth(event.target.value)} />
                                    </label>
                                    <label className="text-xs font-semibold text-surface-700">
                                        إجمالي المستند (ج.م)
                                        <input
                                            className={claimsFieldClass + ' mt-1'}
                                            type="number"
                                            min="0"
                                            step="0.01"
                                            value={newTotal} onChange={event=>setNewTotal(event.target.value)}
                                        />
                                    </label>
                                </fieldset>
                            </ClaimStatementImport>
                        </section>}
                    </div>
                )
            )}
        </div>
    );
}

function ClaimReview({
    claim,
    claims,
    initialTab,
    onSelectMonth,
    lab,
    labName,
    onStatus,
}: {
    claim: Claim;
    claims: Claim[];
    initialTab: ClaimReviewTab;
    onSelectMonth: (period: string, id?: string) => void;
    lab: string;
    labName: (id: string) => string;
    onStatus: (status: Claim['status']) => void;
}) {
    const [data, setData] = useState<Awaited<ReturnType<typeof loadClaim>>>();
    const [activeId, setActiveId] = useState<string | Pick<ClaimLine, 'id' | 'line_no'> | null>('');
    const [search, setSearch] = useState('');
    const [filter, setFilter] = useState('all');
    const [lineStatus, setLineStatus] = useState<ClaimLineStatus | ''>('');
    const [linkedOrderCosts, setLinkedOrderCosts] = useState(() => new Map<string, number | null>());
    const [orderCostError, setOrderCostError] = useState('');
    const [orderCostAttempt, setOrderCostAttempt] = useState(0);
    const [suggestions,setSuggestions]=useState<ClaimSuggestionSnapshot|null>(null);
    const [suggestionsBusy, setSuggestionsBusy] = useState(true);
    const [suggestionsError, setSuggestionsError] = useState('');
    const suggestionQueue = useRef(Promise.resolve());
    const suggestionRequest = useRef(0);
    const [exactPreview,setExactPreview] = useState<{lineId:string|null;matches:ExactClaimMatch[]}>();
    const [error, setError] = useState('');
    const [feedback, setFeedback] = useState('');
    const [busy, setBusy] = useState(false);
    const [groupMode, setGroupMode] = useState(false);
    const [showCostPreview, setShowCostPreview] = useState(false);
    const [monthLocked, setMonthLocked] = useState(false);
    const [tab,setTab] = useState<ClaimReviewTab>(initialTab);
    const [claimBalance, setClaimBalance] = useState<{ paid: number; remainder: number; allocated?: number }>();
    const [suggestedChoice, setSuggestedChoice] = useState<{ lineId: string; orderId: string }>();
    const [showStickySummary, setShowStickySummary] = useState(false);
    const summaryCardRef = useRef<HTMLElement>(null);
    const reviewArea = useRef<HTMLDivElement>(null);
    const lineDetailRef = useRef<HTMLDivElement>(null);
    const exactPreviewRef = useRef<HTMLElement>(null);
    useEffect(()=>{
        if (exactPreview) exactPreviewRef.current?.scrollIntoView({block:'center'});
    },[exactPreview]);
    const [checked, setChecked] = useState<string[]>([]);
    const [activeGroup, setActiveGroup] = useState<string[]>([]);
    const [extractingFileId, setExtractingFileId] = useState('');
    const claimLoaded = Boolean(data);

    const claimId = claim.id;
    const queueSuggestions = useCallback((read: () => Promise<ClaimSuggestionSnapshot | null>) => {
        const request = ++suggestionRequest.current;
        setSuggestionsBusy(true);
        setSuggestionsError('');
        const result = suggestionQueue.current.then(read);
        suggestionQueue.current = result.then(snapshot => {
            if (request === suggestionRequest.current) {
                setSuggestions(snapshot);
                setSuggestionsBusy(false);
            }
        }, () => {
            if (request === suggestionRequest.current) {
                setSuggestionsError('تعذر تحديث الترشيحات. استخدم زر تحديث الترشيحات للمحاولة مرة أخرى.');
                setSuggestionsBusy(false);
            }
        });
        return result;
    }, []);

    useEffect(() => {
        let live = true;
        void loadClaim(claimId)
            .then((value) => {
                if (live) setData(value);
            })
            .catch(() => {
                if (live) setError('تعذر تحميل بنود المطالبة.');
            });
        return () => {
            live = false;
        };
    }, [claimId]);

    useEffect(() => {
        void queueSuggestions(() => readClaimSuggestions(claimId)).catch(() => {});
        return () => { suggestionRequest.current += 1; };
    }, [claimId, queueSuggestions]);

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
    }, [claimLoaded]);

    async function reloadClaimReview() {
        const review = await loadClaimReview(claimId);
        setData(current => current && { ...current, ...review });
    }

    async function run(
        action: () => Promise<void | string>,
        success: string,
        options?: { files?: boolean; suggestions?: 'read' | 'generate' },
    ) {
        setBusy(true);
        setError('');
        setFeedback('');
        try {
            const message=await action();
            if (options?.files) setData(await loadClaim(claimId));
            else await reloadClaimReview();
            setFeedback(message ?? success);
            if (options?.suggestions) updateSuggestions(options.suggestions);
            return true;
        } catch (cause) {
            const message = cause && typeof cause === 'object' && 'message' in cause ? String(cause.message) : '';
            setError(message ? `تعذر تنفيذ الإجراء · ${message}` : 'تعذر تنفيذ الإجراء. أعد تحميل المطالبة وحاول مرة أخرى.');
            return false;
        } finally {
            setBusy(false);
        }
    }

    async function inspectExactMatches(lineId: string | null) {
        setBusy(true);
        setError('');
        setFeedback('');
        try {
            const matches=await previewExactClaimMatches(claim.id,lineId);
            if (!matches.length) {
                setFeedback('لا توجد مطابقات تامة جاهزة؛ راجع الترشيحات والاختلافات الظاهرة على البنود.');
                return;
            }
            setExactPreview({lineId,matches});
        } catch {
            setError('تعذر إعداد معاينة المطابقات.');
        } finally {
            setBusy(false);
        }
    }

    async function acceptExactMatches() {
        if (!exactPreview) return;
        await run(async ()=>{
            const count=await confirmExactClaimMatches(claim.id,exactPreview.lineId,exactPreview.matches);
            setExactPreview(undefined);
            return `تم ربط وقبول ${count} بند في المراجعة.`;
        }, '', { suggestions: 'read' });
    }

    function updateSuggestions(mode: 'read' | 'generate') {
        void queueSuggestions(() => mode === 'generate' ? refreshClaimMatches(claimId) : readClaimSuggestions(claimId))
            .catch(() => {});
    }

    const review = useMemo(() => {
        if (!data) return;
        const saved = new Map(data.decisions.map((row) => [row.line_id, row]));
        const linkExceptions = new Map<string, ClaimLinkException['reason'][]>();
        for (const {line_id,reason} of data.linkExceptions) {
            linkExceptions.set(line_id, [...(linkExceptions.get(line_id) ?? []), reason]);
        }
        const isIncluded = (line: ClaimLine) =>
            Boolean(!isFreeModify(line) && line.raw_text.includedTryIn && (line.claimed_amount === null || line.claimed_amount === 0) && !saved.has(line.id) && !linkExceptions.has(line.id));
        const harmony = ['harmony', 'harmonylab'].includes(lab.toLowerCase().replace(/[^a-z]/g, ''));
        const includedHarmonyTryIn = (line: ClaimLine) => harmony && line.claimed_amount === 0 &&
            !line.raw_text.voidAtSource && !line.raw_text.writtenPriceDifference &&
            !(Number(saved.get(line.id)?.decided_amount) > 0) &&
            /^(pmma|try[\s-]*in|ترا[ىي] *[إأا]ن|بروف[هة])$/i.test(line.raw_text.service?.trim() ?? '');
        const hiddenHarmonyTryIns = data.lines.filter(includedHarmonyTryIn).length;
        const lines = data.lines.filter(line => !includedHarmonyTryIn(line) && !isIncluded(line));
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

        const linkedCharges = new Map<string, { count: number; pending: number; sumPiasters: number }>();
        for (const line of lines) {
            const decision = saved.get(line.id);
            if (!line.matched_order_id || line.raw_text.voidAtSource || decision?.decision === 'reject' || decision?.details.noCharge ||
                decision?.details.tryInAmount != null || decision?.details.costDecision === 'try_in' ||
                (decision?.decided_amount ?? line.claimed_amount ?? 0) <= 0) continue;
            const group = linkedCharges.get(line.matched_order_id) ?? { count: 0, pending: 0, sumPiasters: 0 };
            const amount = decision?.decision === 'accept'
                ? decision.decided_amount ?? line.claimed_amount
                : decision?.decision === 'adjust' ? decision.decided_amount : null;
            group.count++;
            if (amount == null) group.pending++;
            else group.sumPiasters += Math.round(amount * 100);
            linkedCharges.set(line.matched_order_id, group);
        }
        const equalCostLinks = new Set(data.equalCostLinks);
        const accepted = (line: ClaimLine): number | null => {
            if (line.raw_text.voidAtSource) return null;
            if (isFreeModify(line)) return saved.get(line.id)?.details.noCharge ? 0 : null;
            const decision = saved.get(line.id);
            if (decision?.decided_amount === 0) return 0;
            if (linkExceptions.get(line.id)?.includes('order_not_delivered')) return null;
            if (equalCostLinks.has(line.id) && (!decision || decision.details.confirmedExactMatch ||
                (decision.decision === 'query' && decision.reason === 'تم تغيير الربط؛ راجع المبلغ المقبول مرة أخرى'))) return line.claimed_amount;
            if (decision) return decision.decided_amount;
            if (conflicts.has(line.id)) return null;
            if (linkExceptions.has(line.id)) return null;
            if (equalCostLinks.has(line.id)) return line.claimed_amount;
            if (line.match_status === 'zero_charge') return 0;
            if (line.match_status === 'matched' && line.suggested_order_id) return line.claimed_amount;
            return null;
        };

        const differences = lines.filter(
            (line) => accepted(line) !== null && line.claimed_amount !== null && line.claimed_amount !== accepted(line),
        );
        const pending = lines.filter((line) => !line.raw_text.voidAtSource && accepted(line) === null);
        const extractedTotal = lines.reduce((total,line)=>total+Math.round((line.claimed_amount??0)*100),0)/100;
        const acceptedTotal = lines.reduce((total,line)=>total+Math.round((accepted(line)??0)*100),0)/100;
        const netDifference = differences.reduce((total,line)=>total+Math.round((line.claimed_amount??0)*100)-Math.round((accepted(line)??0)*100),0)/100;
        const repeatGroups = groupClaimReviewRepeats(lines, suggestions);
        const repeatedIds = new Set([
            ...repeatGroups.flatMap(group => group.map(line => line.id)),
            ...[...manualGroups.values()].filter(group => group.length > 1).flat(),
            ...conflicts,
        ]);
        const suggestionsByLine = new Map(suggestions?.lines.map(item=>[item.lineId,item]));
        const exactLineIds = new Set(lines.filter(line=>{
            const item=suggestionsByLine.get(line.id);
            const decision=saved.get(line.id);
            return isFreeModify(line) ? !decision?.details.noCharge : !line.raw_text.voidAtSource && (equalCostLinks.has(line.id) || item?.exact && !item.warnings.length) && !linkExceptions.has(line.id)
                && (!decision || decision.decision==='query' && !decision.details.applyId)
                && (!line.matched_order_id || equalCostLinks.has(line.id) || line.matched_order_id===item?.candidates[0]?.orderId);
        }).map(line=>line.id));
        const differenceIds = new Set(differences.map(line => line.id));
        const statusCounts = new Map<ClaimLineStatus, number>();
        const statusByLine = new Map(lines.map(line => {
            const decision = saved.get(line.id);
            const suggestion = suggestionsByLine.get(line.id);
            const status = getClaimLineStatus({
                claimed: line.claimed_amount,
                accepted: accepted(line),
                linked: Boolean(line.matched_order_id),
                voidAtSource: line.raw_text.voidAtSource,
                freeModification: isFreeModify(line),
                noCharge: decision?.details.noCharge,
                rejected: decision?.decision === 'reject',
                conflict: conflicts.has(line.id),
                exact: exactLineIds.has(line.id),
                manualReview: linkExceptions.has(line.id),
                hasNoMatch: suggestions?.generation != null && !suggestion?.candidates.length && !line.raw_text.candidates?.length,
                equalCost: equalCostLinks.has(line.id),
                undelivered: linkExceptions.get(line.id)?.includes('order_not_delivered') ||
                    (!line.matched_order_id && suggestion?.candidates[0]?.delivered === false),
            });
            statusCounts.set(status, (statusCounts.get(status) ?? 0) + 1);
            return [line.id, status] as const;
        }));
        return {
            saved, linkExceptions, hiddenHarmonyTryIns, lines, groups, conflicts, manualGroups, equalCostLinks, accepted, linkedCharges,
            differences, differenceIds, pending, extractedTotal, acceptedTotal, netDifference, repeatGroups, repeatedIds,
            suggestionsByLine, exactLineIds, statusByLine, statusCounts,
        };
    }, [data, claim.lab_id, lab, suggestions]);

    const advanceFrom = typeof activeId === 'object' ? activeId : null;
    const selectedStatus = lineStatus && review?.statusCounts.get(lineStatus) ? lineStatus : '';
    const statusFilter = advanceFrom ? lineStatus : selectedStatus;
    useEffect(() => {
        if (lineStatus && !selectedStatus && !advanceFrom) setLineStatus('');
    }, [lineStatus, selectedStatus, advanceFrom]);

    const visible = useMemo(() => {
        if (!review) return [];
        const { lines, statusByLine, repeatedIds, accepted, differenceIds } = review;
        const query = normalizeCompactSearchText(search);
        return lines.filter(line =>
            (!activeGroup.length || activeGroup.includes(line.id)) &&
            (!statusFilter || statusByLine.get(line.id) === statusFilter) &&
            (!query ||
                [line.raw_text.patientName, line.raw_text.externalReference, line.raw_text.service].some((value) =>
                    value && normalizeCompactSearchText(value).includes(query),
                )) &&
            (filter === 'all' ||
                (filter === 'nonrepeated' && !repeatedIds.has(line.id)) ||
                (filter === 'repeated' && repeatedIds.has(line.id)) ||
                (filter === 'pending' && !line.raw_text.voidAtSource && accepted(line) === null) ||
                (filter === 'differences' && differenceIds.has(line.id)) ||
                (filter === 'reviewed' && accepted(line) !== null)));
    }, [review, activeGroup, statusFilter, search, filter]);

    const active = advanceFrom
        ? visible.find(line => line.line_no > advanceFrom.line_no) ?? visible.find(line => line.id === advanceFrom.id)
        : activeId === null ? undefined : visible.find(line => line.id === activeId) ?? visible[0];
    const canAdvance = Boolean(active && visible.at(-1)?.id !== active.id);
    useEffect(() => {
        if (!advanceFrom) return;
        setActiveId(active?.id ?? null);
        if (active && active.id !== advanceFrom.id) {
            lineDetailRef.current?.focus({ preventScroll: true });
            lineDetailRef.current?.scrollIntoView({ block: 'start' });
        } else {
            setFeedback('تم حفظ قرار البند. مفيش بنود تالية في العرض الحالي.');
        }
    }, [advanceFrom, active]);

    const missingCostIds = useMemo(() => {
        const ids = new Set(review?.lines.map(costOrderId));
        return [...ids].filter(id => id && !linkedOrderCosts.has(id)).sort().join(',');
    }, [review, linkedOrderCosts]);

    useEffect(() => {
        if (tab !== 'lines' || !missingCostIds) return;
        let live = true;
        void loadClaimOrderCosts(missingCostIds.split(',')).then(costs => {
            if (!live) return;
            setLinkedOrderCosts(current => new Map([...current, ...costs]));
            setOrderCostError('');
        }).catch(() => { if (live) setOrderCostError(missingCostIds); });
        return () => { live = false; };
    }, [missingCostIds, orderCostAttempt, tab]);

    function retryOrderCosts() {
        setOrderCostError('');
        setOrderCostAttempt(attempt => attempt + 1);
    }

    async function finishLineSave(line: ClaimLine, advance: boolean, saving: Promise<boolean>) {
        const saved = await saving;
        if (saved && advance) {
            setActiveId(selection => selection === activeId ? { id: line.id, line_no: line.line_no } : selection);
        }
        return saved;
    }

    if (!data || !review) {
        if (error) return <ClaimsAlertBanner tone="error" message={error} />;
        return <ClaimsLoadingState message="جارٍ تحميل بنود المطالبة…" />;
    }
    const {
        saved, linkExceptions, hiddenHarmonyTryIns, lines, groups, conflicts, manualGroups, equalCostLinks, accepted, linkedCharges,
        differences, pending, extractedTotal, acceptedTotal, netDifference, repeatGroups, repeatedIds,
        suggestionsByLine, exactLineIds, statusByLine, statusCounts,
    } = review;
    const orderCostsFailed = Boolean(missingCostIds && orderCostError === missingCostIds);
    const activeLinkedGroup = active?.matched_order_id ? linkedCharges.get(active.matched_order_id) : undefined;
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
        const columns = ['رقم البند', 'مرجع المصدر', 'المريض', 'الخدمة', 'المطالبة', 'المقبول', 'الفرق', 'السبب'];
        const rows = reportLines.map((line) => {
            const value = accepted(line);
            const values = [
                line.line_no,
                [line.raw_text.sourceSheet, line.raw_text.sourceLineNo ?? line.line_no].filter(Boolean).join(' / '),
                line.raw_text.patientName ?? '—',
                line.raw_text.service ?? '—',
                formatEgp(line.claimed_amount),
                formatEgp(value),
                formatEgp(value === null || line.claimed_amount === null ? null : line.claimed_amount - value),
                saved.get(line.id)?.reason || line.raw_text.sourceWarning || '',
            ];
            return vendor ? values : [...values, draftAction(saved.get(line.id))];
        });
        const summary = vendor
            ? ['يرجى مراجعة البنود التالية.']
            : [
                  `إجمالي المستند ${formatEgp(claim.claimed_total)}`,
                  `مجموع البنود ${formatEgp(extractedTotal)}`,
                  `تم الربط: ${lines.filter(line=>line.matched_order_id).length}`,
                  `المدفوع ${formatEgp(claimBalance?.paid)} · المخصص ${formatEgp(claimBalance?.allocated)} · المتبقي ${formatEgp(claimBalance?.remainder)}`,
                  `المقبول ${formatEgp(acceptedTotal)}`,
                  `الفرق ${formatEgp(netDifference)}`,
                  `${pending.length} بند يحتاج مراجعة.`,
              ];
        const report = renderInvoiceCloseoutReport(
            `${vendor ? 'كشف فروق المطالبة' : 'ملخص مراجعة المطالبة'} · ${lab} · ${claim.period.slice(0, 7)}`,
            summary,
            vendor ? columns : [...columns, 'قرار داخلي'],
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
        setLineStatus('');
        setActiveId(ids[0] ?? '');
    }

    const claimStatus = statusMeta[claim.status];
    const statedPiasters = claim.claimed_total === null ? null : Math.round(claim.claimed_total * 100);
    const extractedPiasters = data.lines.reduce((sum, line) => sum + Math.round((line.claimed_amount ?? 0) * 100), 0);
    const policy = claimLabPolicy(lab);
    const useSerial = policy.serial;
    const populatedFiles = new Set(data.lines.map(line => line.source_file_id));
    const savedHashes = new Set(data.files.flatMap(file =>
        file.sha256 && populatedFiles.has(file.id) ? [file.sha256] : []));
    const unextractedIds = new Set(data.files.filter(file => !populatedFiles.has(file.id)).map(file => file.id));
    const extractableFiles = data.files.filter(file => unextractedIds.has(file.id) && canAutoExtractClaimFile(policy.kind, file));

    async function extractStoredFile(file: ClaimFile) {
        if (busy || monthLocked || claim.status === 'reviewed' || extractingFileId) return;
        setExtractingFileId(file.id);
        try {
            await run(async () => {
                const downloaded = await downloadClaimFile(file);
                const draft = await extractClaimStatement(policy.kind, downloaded);
                if (draft.lines.length === 0) {
                    throw new Error('لم تُقرأ بنود تلقائيًا من هذا المستند. افتح المستند وأضف البنود يدويًا.');
                }
                const savedCount = await recordClaimDraftLines(claim, file.id, draft, policy.serial, null);
                return savedCount > 0
                    ? `تم استخراج ${savedCount} بند.`
                    : 'بنود هذا المستند محفوظة بالفعل.';
            }, '', { files: true, suggestions: 'generate' });
        } finally {
            setExtractingFileId('');
        }
    }

    const matchedCount = lines.filter((line) => accepted(line) !== null && accepted(line) === line.claimed_amount).length;
    const linkedCount = lines.filter(line => line.matched_order_id).length;

    return (
        <div className="space-y-4">
            <ClaimReviewTabs current={tab} onChange={setTab} />
            <SupplierPaymentCreditNotice labId={claim.lab_id} claimId={claim.status==='reviewed'?claim.id:undefined} />
            <div hidden={tab!=='lines'} id="claim-panel-lines" role="tabpanel" aria-labelledby="claim-tab-lines" className="space-y-4">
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

            {/* Main Claim Header & Single Unified Summary Card */}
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
                            مطالبة شهر {formatMonthAr(claim.period)} · {lines.length} بند · مربوط {linkedCount}
                            {claimBalance ? ` · مدفوع ${formatEgp(claimBalance.paid)} · مخصص ${formatEgp(claimBalance.allocated ?? 0)}` : ''}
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

                <ClaimTotalWarning stated={statedPiasters} extracted={extractedPiasters} />
                {data.files.filter(file => file.draft_import_warning).map(file => (
                    <ClaimsAlertBanner key={file.id} tone="warning" message={file.original_name + ' · ' + file.draft_import_warning} />
                ))}
                <dl className="grid grid-cols-2 gap-2.5 md:grid-cols-4">
                    <ClaimsMetricTile
                        label="إجمالي المستند"
                        value={formatEgp(claim.claimed_total)}
                        tone="primary"
                        icon={<Receipt className="h-4 w-4" />}
                        hint={`مجموع البنود ${formatEgp(extractedTotal)} · ${lines.length} بند`}
                    />
                    <ClaimsMetricTile
                        label="المقبول"
                        value={formatEgp(acceptedTotal)}
                        tone="emerald"
                        icon={<CheckCircle2 className="h-4 w-4" />}
                        hint={`مربوط ${linkedCount} · مطابق ${matchedCount}`}
                    />
                    <ClaimsMetricTile
                        label="صافي الفروق"
                        value={formatEgp(netDifference)}
                        tone={netDifference === 0 ? 'slate' : 'amber'}
                        icon={<AlertTriangle className="h-4 w-4" />}
                        hint={`${differences.length} بند به فرق`}
                    />
                    <ClaimsMetricTile
                        label="بانتظار مراجعة"
                        value={pending.length}
                        tone={pending.length > 0 ? 'red' : 'emerald'}
                        icon={<Clock className="h-4 w-4" />}
                        hint={claimBalance
                            ? `${claimBalance.remainder < 0 ? 'رصيد غير مستهلك' : 'متبقي'} ${formatEgp(Math.abs(claimBalance.remainder))}`
                            : undefined}
                    />
                </dl>

                <div className="flex flex-wrap items-center gap-2 border-t border-surface-100 pt-3">
                    {!monthLocked && claim.status !== 'reviewed' && exactLineIds.size > 0 && (
                        <button
                            type="button"
                            className={claimsButtonPrimary + ' w-full sm:w-auto'}
                            disabled={busy}
                            onClick={() => void inspectExactMatches(null)}
                        >
                            <CheckCircle2 className="h-4 w-4" />
                            <span>اقبل كل المطابق تماما ({exactLineIds.size})</span>
                        </button>
                    )}
                    <button
                        type="button"
                        className={(exactLineIds.size > 0 && !monthLocked && claim.status !== 'reviewed' ? claimsButtonSecondary : claimsButtonPrimary) + ' w-full sm:w-auto'}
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

            {/* Conditional Action Banners (only visible when action is required) */}
            {!monthLocked && claim.status !== 'reviewed' && extractableFiles.length > 0 && (
                <section className={claimsCardClass + ' space-y-3 border-amber-200 bg-amber-50/50'} aria-label="استخراج بنود المستندات المرفوعة">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                            <h3 className="text-sm font-bold text-amber-950">مستندات مرفوعة بدون بنود مستخرجة</h3>
                            <p className="text-xs text-amber-900/90">
                                توجد مرفقات محفوظة في هذه المطالبة ولم تُستخرج بنودها بعد. استخرج البنود الآن لتشغيل المطابقة التلقائية.
                            </p>
                        </div>
                    </div>
                    <ul className="space-y-2">
                        {extractableFiles.map(file => (
                            <li key={file.id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-200/80 bg-white px-3 py-2">
                                <span className="text-xs font-bold text-surface-900">{file.original_name}</span>
                                <button
                                    type="button"
                                    className={claimsButtonPrimary}
                                    disabled={busy || Boolean(extractingFileId)}
                                    onClick={() => void extractStoredFile(file)}
                                >
                                    {extractingFileId === file.id ? 'جارٍ استخراج البنود…' : 'استخراج البنود والمطابقة تلقائيًا'}
                                </button>
                            </li>
                        ))}
                    </ul>
                </section>
            )}

            {hiddenHarmonyTryIns > 0 && <p className="text-sm text-surface-600">تراي إن مشمول خارج المراجعة · {hiddenHarmonyTryIns} بند</p>}
            <ClaimRepeatList groups={repeatGroups} decisions={data.decisions}
                locked={busy||monthLocked} onShow={openGroup}
                onGroup={ids=>void run(()=>groupClaimLines(claim.id,ids),'تم حفظ مجموعة المراجعة')} />

            {exactPreview&&<section className="space-y-3 rounded-xl border border-primary-200 bg-primary-50 p-4"
                role="dialog" aria-label="تأكيد المطابقات التامة" ref={exactPreviewRef}>
                <h3 className="font-bold">تأكيد الربط وقبول المبلغ · {exactPreview.matches.length} بند</h3>
                <ul className="max-h-60 divide-y divide-primary-200 overflow-auto text-sm">
                    {exactPreview.matches.map(match=><li key={match.lineId} className="flex flex-wrap justify-between gap-2 py-2">
                        <span>{match.patient} · <bdi>{match.noCharge ? 'بند بلا مقابل' : match.caseId}</bdi>{match.date&&<> · <bdi>{match.date}</bdi></>}</span>
                        <strong>{formatEgp(match.amount)}</strong>
                    </li>)}
                </ul>
                <p className="text-sm">إجمالي المقبول {formatEgp(exactPreview.matches.reduce((sum,match)=>sum+Math.round(match.amount*100),0)/100)} · حفظ قرار المراجعة فقط.</p>
                <div className="flex flex-wrap gap-2">
                    <button type="button" className={claimsButtonPrimary} disabled={busy} onClick={()=>void acceptExactMatches()}>تأكيد الربط والقبول</button>
                    <button type="button" className={claimsButtonSecondary} disabled={busy} onClick={()=>setExactPreview(undefined)}>إلغاء</button>
                </div>
            </section>}

            {feedback && <ClaimsAlertBanner tone="success" message={feedback} />}
            {error && <ClaimsAlertBanner tone="error" message={error} />}
            {orderCostsFailed && (
                <ClaimsAlertBanner tone="warning" message="تعذر تحميل فرق تكلفة بعض الأوردرات." onRetry={retryOrderCosts} />
            )}

            {/* Main Lines Review Workspace: Instant Filters + Master-Detail */}
            <div className={claimsCardClass + ' space-y-3 p-3 sm:p-4'}>
                <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap gap-1.5" role="group" aria-label="تصفية البنود">
                        {[
                            { id: 'all', label: 'الكل', count: lines.length },
                            { id: 'nonrepeated', label: 'بدون تكرار', count: lines.length - repeatedIds.size },
                            { id: 'repeated', label: 'مكررة', count: repeatedIds.size },
                            { id: 'pending', label: 'تحتاج مراجعة', count: pending.length },
                            { id: 'differences', label: 'فروق', count: differences.length },
                            { id: 'reviewed', label: 'تم حسمها', count: lines.filter(line => accepted(line) !== null).length },
                        ].map((item) => (
                            <button
                                key={item.id}
                                type="button"
                                aria-pressed={filter === item.id}
                                onClick={() => { setActiveGroup([]); setFilter(item.id); setLineStatus(''); }}
                                className={`inline-flex min-h-9 items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-bold transition-colors ${
                                    filter === item.id
                                        ? 'border-primary-600 bg-primary-600 text-white shadow-sm'
                                        : 'border-surface-200 bg-surface-50 text-surface-700 hover:bg-surface-100'
                                }`}
                            >
                                <span>{item.label}</span>
                                <span className={`rounded-full px-1.5 py-0.5 text-[11px] tabular-nums ${
                                    filter === item.id ? 'bg-white/20 text-white' : 'bg-white text-surface-600'
                                }`}>
                                    {item.count}
                                </span>
                            </button>
                        ))}
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                        {activeGroup.length > 0 && (
                            <button type="button" className={claimsButtonSecondary} onClick={() => setActiveGroup([])}>
                                كل بنود المطالبة
                            </button>
                        )}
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
                            <span>{groupMode ? 'إلغاء التحديد' : 'تجميع'}</span>
                        </button>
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
                </div>
                <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(14rem,auto)]">
                    <div className="relative">
                        <Search className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-surface-400" />
                        <input
                            className={claimsFieldClass + ' pr-9'}
                            value={search}
                            onChange={(event) => setSearch(event.target.value)}
                            placeholder="بحث باسم المريض أو الخدمة أو مرجع الشيت..."
                            aria-label="بحث البنود"
                        />
                    </div>
                    <label className="flex items-center gap-2 text-xs font-bold text-surface-700">
                        <span className="shrink-0">موقف البند</span>
                        <select
                            className={claimsFieldClass + ' min-w-0 truncate'}
                            value={selectedStatus}
                            onChange={event => {
                                const value = event.target.value;
                                setLineStatus(isClaimLineStatus(value) ? value : '');
                                setFilter('all');
                                setActiveGroup([]);
                            }}
                        >
                            <option value="">كل المواقف ({lines.length})</option>
                            {Object.keys(claimLineStatuses).filter(isClaimLineStatus).map(status => {
                                const count = statusCounts.get(status);
                                return count ? (
                                    <option key={status} value={status}>{claimLineStatuses[status].label} ({count})</option>
                                ) : null;
                            })}
                        </select>
                    </label>
                </div>
            </div>

            {/* Main Split Review Area */}
            <div ref={reviewArea} className="grid scroll-mt-24 items-start gap-5 lg:grid-cols-[330px_minmax(0,1fr)]">
                <nav
                    className={claimsCardClass + ' max-h-[480px] space-y-2 overflow-auto p-3 lg:sticky lg:top-16 lg:max-h-[calc(100vh-7rem)]'}
                    aria-label="بنود المطالبة"
                >
                    {!visible.length ? (
                        <ClaimsEmptyState title="لا توجد بنود في هذا العرض" description="جرّب تغيير البحث أو التصفية." />
                    ) : (
                        visible.map((line) => {
                            const isSelected = line.id === active?.id;
                            const isConflict = conflicts.has(line.id);
                            const decision = saved.get(line.id);
                            const status = claimLineStatuses[statusByLine.get(line.id) ?? 'pending'];
                            const linkedId = costOrderId(line);
                            const orderCost = linkedId ? linkedOrderCosts.get(linkedId) : undefined;
                            const costDifference = claimOrderCostDifference(orderCost, line.claimed_amount);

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
                                                <span className="ml-1.5 inline-block rounded bg-surface-100 px-1.5 py-0.5 text-[11px] font-bold text-surface-600 tabular-nums">
                                                    #{line.line_no}
                                                </span>
                                                {line.raw_text.patientName || 'اسم غير مقروء'}
                                            </strong>
                                            <span className="shrink-0 text-xs font-extrabold tabular-nums text-surface-900">
                                                {formatEgp(line.claimed_amount)}
                                            </span>
                                        </div>
                                        <p className="mt-1 text-xs text-surface-500">
                                            {line.raw_text.service || '—'}{line.raw_text.date && <> · تاريخ بند المعمل <bdi>{line.raw_text.date}</bdi></>}
                                        </p>
                                        {linkedId && (
                                            <p className={`mt-1 text-xs font-semibold ${costDifference === 0
                                                ? 'text-emerald-700' : costDifference === null ? 'text-surface-500' : 'text-amber-800'}`}>
                                                {costDifference === null
                                                    ? orderCost === null || orderCostsFailed
                                                        ? 'فرق تكلفة الأوردر غير متاح'
                                                        : 'جارٍ تحميل فرق تكلفة الأوردر…'
                                                    : costDifference === 0
                                                        ? 'تكلفة الأوردر مطابقة للمطالبة'
                                                        : <>
                                                            تكلفة الأوردر {costDifference > 0 ? 'أعلى' : 'أقل'} من المطالبة بـ{' '}
                                                            <bdi>{formatEgp(Math.abs(costDifference))}</bdi>
                                                        </>}
                                            </p>
                                        )}
                                        <div className="mt-2 flex flex-wrap items-center justify-between gap-1.5">
                                            <ClaimsBadge tone={status.tone}>{status.label}</ClaimsBadge>
                                            {isConflict && line.matched_order_id && <ClaimsBadge tone="red">راجع التكرار</ClaimsBadge>}
                                            {decision && (
                                                <span className="text-[11px] font-semibold text-surface-600">
                                                    {decision.details.noCharge ? 'بدون أثر مالي' : decisionsAr[decision.decision]}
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

                <div ref={lineDetailRef} tabIndex={-1} className="min-w-0 scroll-mt-16 space-y-4">
                    {active && !equalCostLinks.has(active.id) && linkExceptions.get(active.id)?.filter(reason =>
                        reason !== 'order_not_delivered' && !saved.has(active.id)).map(reason=>(
                        <ClaimsAlertBanner key={reason} tone="warning" message={linkExceptionLabels[reason]} />
                    ))}
                    {active?.raw_text.voidAtSource && <>
                        <ClaimsAlertBanner tone="warning" message={`مشطوب في المستند · المبلغ المكتوب ${formatEgp(active.raw_text.sourceAmountPiasters==null?null:active.raw_text.sourceAmountPiasters/100)}`} />
                        {original&&<SourceDocument key={original.id} file={original}/>}
                    </>}
                    {active && isFreeModify(active) && <>
                        <FreeClaimLine key={active.id} line={active} resolved={Boolean(saved.get(active.id)?.details.noCharge)}
                            canAdvance={canAdvance}
                            busy={busy||monthLocked||claim.status==='reviewed'} onSave={(reference,resolve,advance=false)=>finishLineSave(active, advance, run(
                                ()=>saveClaimNoCharge(active,reference,resolve),
                                resolve?'تم اعتماد البند بلا مقابل':'تم حفظ الربط للإشارة فقط'))} />
                        {original&&<SourceDocument key={original.id} file={original}/>}
                    </>}
                    {active && !active.raw_text.voidAtSource && !isFreeModify(active) && (
                        <LineReview
                            key={active.id + ':' + active.reading_revision + ':' + (saved.get(active.id)?.id ?? '')}
                            line={active}
                            claim={claim}
                            preferredOrder={suggestedChoice?.lineId === active.id ? suggestedChoice.orderId : undefined}
                            file={original}
                            suggestion={suggestionsByLine.get(active.id)}
                            suggestionsBusy={suggestionsBusy}
                            suggestionsError={Boolean(suggestionsError)}
                            equalCostLink={equalCostLinks.has(active.id)}
                            linkedDeliveryBlocked={linkExceptions.get(active.id)?.includes('order_not_delivered') ?? false}
                            exact={exactLineIds.has(active.id) && !equalCostLinks.has(active.id)}
                            onExact={()=>void inspectExactMatches(active.id)}
                            latest={saved.get(active.id)}
                            busy={busy || monthLocked}
                            canAdvance={canAdvance}
                            conflict={conflicts.has(active.id) && !equalCostLinks.has(active.id)}
                            splitOrderReview={activeLinkedGroup && activeLinkedGroup.count > 1 ? activeLinkedGroup : undefined}
                            labName={labName}
                            onDeliveryRecheck={() => void run(async () => {
                                await queueSuggestions(() => monthLocked || claim.status === 'reviewed'
                                    ? readClaimSuggestions(claimId) : refreshClaimMatches(claimId));
                            }, 'تم تحديث بيانات التسليم')}
                            onFinancialChanged={async () => {
                                setLinkedOrderCosts(new Map());
                                retryOrderCosts();
                                await reloadClaimReview();
                                updateSuggestions('generate');
                            }}
                            linkLocked={claim.status === 'reviewed'}
                            onLink={(id, confirmedLab) => run(async () => {
                                await linkClaimOrder(active, id, confirmedLab);
                                setSuggestedChoice(undefined);
                            }, id ? 'تم حفظ ربط الحالة' : 'تم إلغاء ربط الحالة', {
                                suggestions: id && suggestionsByLine.get(active.id)?.candidates.some(candidate => candidate.orderId === id)
                                    ? 'read'
                                    : 'generate',
                            })}
                            onSave={(id, type, amount, reason, details, advance) =>
                                finishLineSave(active, advance, run(
                                    async () => {
                                        await saveClaimDecision(
                                            active,
                                            id,
                                            type,
                                            amount,
                                            reason,
                                            details,
                                            saved.get(active.id)?.id ?? null,
                                        );
                                    },
                                    'تم حفظ قرار البند',
                                    { suggestions: 'read' },
                                ))
                            }
                        />
                    )}
                    {active && !monthLocked && claim.status !== 'reviewed' && !saved.get(active.id)?.details.applyId && (
                        <ClaimReadingEditor key={active.id + ':' + active.reading_revision} line={active}
                            period={claim.period} busy={busy} useSerial={useSerial}
                            onSave={(reading, amount) => run(async () => {
                                await saveClaimReading(claim.id, active, reading, amount, null);
                                setSuggestedChoice(undefined);
                            }, 'تم حفظ تصحيح القراءة', { suggestions: 'generate' })} />
                    )}
                </div>
            </div>

            {/* Secondary Tools Section (below the main workspace) */}
            <div className="space-y-3 border-t border-surface-200/80 pt-4">
                <ClaimIntelligence
                    snapshot={suggestions}
                    loading={suggestionsBusy}
                    snapshotError={suggestionsError}
                    onRequest={queueSuggestions}
                    onDraft={async lineId=>{
                        await reloadClaimReview();
                        updateSuggestions('read');
                        if (lineId) openGroup([lineId]);
                    }}
                    claim={claim}
                    activeId={active?.id ?? ''}
                    locked={monthLocked}
                    onShow={(lineId) => openGroup([lineId])}
                    onUse={(lineId, orderId) => {
                        setSuggestedChoice({ lineId, orderId });
                        openGroup([lineId]);
                        requestAnimationFrame(() => reviewArea.current?.scrollIntoView({ block: 'start', behavior: 'smooth' }));
                    }}
                />

                {!monthLocked && claim.status !== 'reviewed' && (
                    <div className="grid gap-3 md:grid-cols-2">
                        <ClaimReadingEditor period={claim.period} busy={busy} useSerial={useSerial} files={data.files}
                            onSave={(reading, amount, fileId) => run(async () => {
                                const lineId = await saveClaimReading(claim.id, undefined, reading, amount, fileId);
                                openGroup([]);
                                setActiveId(lineId);
                            }, 'تم حفظ البند اليدوي', { suggestions: 'generate' })} />
                        <details className={claimsCardClass}>
                            <summary className="cursor-pointer text-sm font-bold text-surface-900">رفع مستند إضافي</summary>
                            <ClaimStatementImport lab={lab} busy={busy} typedTotal={statedPiasters} existingTotal={extractedPiasters} savedHashes={savedHashes} additional
                                onSave={async (file, draft, serial, warning) => {
                                    await recordClaimDraftDocument(claim, file, draft, serial, warning);
                                    setData(await loadClaim(claimId));
                                    setFeedback('تم حفظ المستند وبنوده.');
                                    updateSuggestions('generate');
                                }} />
                        </details>
                    </div>
                )}

                <ClaimAttachments
                    files={data.files}
                    unextractedIds={unextractedIds}
                    canExtract={(file) => !monthLocked && claim.status !== 'reviewed' && canAutoExtractClaimFile(policy.kind, file)}
                    extractingId={extractingFileId}
                    onExtract={(file) => void extractStoredFile(file)}
                />

                <DatedClaimOrders lab_id={claim.lab_id} period={claim.period} />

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
            </div>
            </div>
            <div hidden={tab==='lines'} id={'claim-panel-'+(tab==='month'?'month':'accounts')} role="tabpanel" aria-labelledby={'claim-tab-'+(tab==='month'?'month':'accounts')}>
            <LabClaimAccounting
                claim={claim}
                claims={claims}
                lab={lab}
                lines={data.lines}
                unmatchedLines={pending.length}
                unclaimedOrders={suggestions?.unclaimed}
                onUnclaimedChanged={async () => {
                    await reloadClaimReview();
                    updateSuggestions('generate');
                }}
                onSelectMonth={onSelectMonth}
                onReviewClaim={() => {
                    setSearch('');
                    setActiveGroup([]);
                    setFilter(pending.length ? 'pending' : 'all');
                    setLineStatus('');
                    setTab('lines');
                    document.getElementById('claim-tab-lines')?.focus();
                }}
                revision={data}
                view={tab}
                onLock={setMonthLocked}
                onBalance={setClaimBalance}
            />

            </div>
        </div>
    );
}


function DatedClaimOrders({ lab_id, period }: Pick<Claim, 'lab_id' | 'period'>) {
    const [orders, setOrders] = useState<Awaited<ReturnType<typeof loadDatedClaimOrders>>>();
    const [error, setError] = useState(false);

    async function load() {
        setError(false);
        try {
            setOrders(await loadDatedClaimOrders({ lab_id, period }));
        } catch {
            setError(true);
        }
    }

    return (
        <details className={claimsCardClass} onToggle={event => { if (event.currentTarget.open) void load(); }}>
            <summary className="flex cursor-pointer items-center justify-between text-sm font-bold text-surface-900">
                <span>حالات بتاريخ محاسبي يدوي</span>
                {orders && <ClaimsBadge tone="blue">{orders.length}</ClaimsBadge>}
            </summary>
            {error ? <p className="mt-2 text-sm text-red-700">تعذر تحميل الحالات. افتح القسم مرة أخرى للمحاولة.</p>
                : !orders ? <p className="mt-2 text-sm text-surface-600">جارٍ تحميل الحالات…</p>
                : orders.length === 0 ? <p className="mt-2 text-sm text-surface-600">لا توجد حالات بتاريخ محاسبي يدوي.</p>
                : (
                    <ul className="mt-3 divide-y divide-surface-100">
                        {orders.map(order => (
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
                )}
        </details>
    );
}

function ClaimOrderDelivery({ order }: { order: Order }) {
    const date = order.accountingDeliveryDate ?? order.actualDeliveryDate;
    const label = order.accountingDeliveryDate ? 'تاريخ التسليم المحاسبي' : 'التسليم الفعلي';

    if (order.productionStatus !== 'final_delivered') {
        return (
            <>
                <ClaimsBadge tone="red">التسليم غير مسجل</ClaimsBadge>
                {date && <> · {label} <bdi>{date}</bdi></>}
            </>
        );
    }

    if (date) return <>{label} <bdi>{date}</bdi></>;
    return <>التسليم مسجل · التاريخ غير مسجل</>;
}

function LineReview({
    line,
    claim,
    preferredOrder,
    suggestion,
    suggestionsBusy,
    suggestionsError,
    exact,
    equalCostLink,
    linkedDeliveryBlocked,
    onExact,
    file,
    latest,
    busy,
    canAdvance,
    conflict,
    splitOrderReview,
    labName,
    onSave,
    onLink,
    linkLocked,
    onFinancialChanged,
    onDeliveryRecheck,
}: {
    line: ClaimLine;
    claim: Claim;
    preferredOrder?: string;
    suggestion?: ClaimSuggestionLine;
    suggestionsBusy: boolean;
    suggestionsError: boolean;
    exact: boolean;
    equalCostLink: boolean;
    linkedDeliveryBlocked: boolean;
    onExact: () => void;
    file?: ClaimFile;
    latest?: ClaimDecision;
    busy: boolean;
    canAdvance: boolean;
    conflict: boolean;
    splitOrderReview?: { pending: number; sumPiasters: number };
    labName: (id: string) => string;
    onSave: (id: string | null, type: DecisionType, amount: number | null, reason: string,
        details: DecisionDetails, advance: boolean) => Promise<boolean>;
    onLink: (orderId: string | null, confirmedLab?: {id:string|null}) => Promise<boolean>;
    linkLocked: boolean;
    onFinancialChanged: () => Promise<void>;
    onDeliveryRecheck: () => void;
}) {
    const legacyCandidates = line.raw_text.candidates ?? [];
    const autoCandidates = suggestion?.candidates ?? [];
    const [chosenOrder, setOrderId] = useState<{ forSuggestion: string | undefined; id: string }>();
    const orderId =
        (chosenOrder?.forSuggestion === preferredOrder && chosenOrder?.id) ||
        preferredOrder ||
        line.matched_order_id ||
        autoCandidates[0]?.orderId ||
        line.suggested_order_id ||
        '';
    const [resultOrders, setResultOrders] = useState<Order[]>([]);
    const [search, setSearch] = useState('');
    const [message, setMessage] = useState('');
    const [otherLabConfirmation,setOtherLabConfirmation] = useState<string>();
    const [alreadyClaimedConfirmation, setAlreadyClaimedConfirmation] = useState<string>();
    const [orderLinksState, setOrderLinksState] = useState<{ key: string; map?: Map<string, OrderClaimLink[]> }>();
    const [orderLoadAttempt, setOrderLoadAttempt] = useState(0);
    const [orderAdjustmentsState, setOrderAdjustmentsState] = useState<{
        key: string;
        status: 'loaded' | 'error';
        map: Map<string, number>;
    }>();
    const [showOverride,setShowOverride] = useState(false);
    const zeroDraft=line.raw_text.unmatchedDraftAction==='zero_preview';
    const [type, setType] = useState<DecisionType>(equalCostLink && latest?.decision === 'query' && latest.reason === 'تم تغيير الربط؛ راجع المبلغ المقبول مرة أخرى' ? 'accept' : latest?.decision ?? (equalCostLink?'accept':zeroDraft?'adjust':'query'));
    const [amount, setAmount] = useState(latest?.decided_amount?.toString() ?? line.claimed_amount?.toString() ?? (zeroDraft?'0':''));
    const [reason, setReason] = useState(latest?.details.confirmedExactMatch ? '' : latest?.reason ?? (line.raw_text.unmatchedDraftAction?line.raw_text.sourceWarning??'':''));
    const [action, setAction] = useState(
        latest?.details.tryInAmount
            ? 'try_in'
            : latest?.details.separateWork
              ? 'separate_work'
              : ['correct_order', 'agreed_amount', 'try_in', 'rejection'].find(
                    (value) => value === latest?.details.costDecision,
                ) ?? (zeroDraft?'correct_order':''),
    );
    const [description, setDescription] = useState(latest?.details.separateWork?.description ?? '');
    const [orders, setOrders] = useState<Order[]>([]);
    const [ordersError, setOrdersError] = useState(false);
    const [loadedOrderKeys, setLoadedOrderKeys] = useState('');
    const candidateKeys = [
        ...new Set([orderId, preferredOrder, line.matched_order_id, line.suggested_order_id, ...autoCandidates.map(item=>item.orderId),
            ...legacyCandidates.map(item=>item.orderId)].filter(Boolean)),
    ].sort().join(',');

    useEffect(() => {
        if (!candidateKeys) return;
        let live = true;
        void getOrdersByIds(candidateKeys.split(','), { includeComments: false }).then(rows => {
            if (live) {
                setOrders(rows);
                setLoadedOrderKeys(candidateKeys);
                setOrdersError(false);
            }
        }).catch(() => { if (live) setOrdersError(true); });
        return () => {
            live = false;
        };
    }, [candidateKeys, orderLoadAttempt]);

    const allVisibleOrderIds = [...new Set([
        ...candidateKeys.split(',').filter(Boolean), ...resultOrders.map(order => order.id),
    ])].sort().join(',');
    useEffect(() => {
        if (!allVisibleOrderIds) return;
        let live = true;
        const ids = allVisibleOrderIds.split(',');
        void loadOrderClaimLinks(ids, claim.id).then(map => {
            if (live) setOrderLinksState({ key: allVisibleOrderIds, map });
        }).catch(() => { if (live) setOrderLinksState({ key: allVisibleOrderIds }); });
        void loadOrderPayableAdjustments(ids).then(map => {
            if (live) setOrderAdjustmentsState({ key: allVisibleOrderIds, status: 'loaded', map });
        }).catch(() => {
            if (live) setOrderAdjustmentsState({ key: allVisibleOrderIds, status: 'error', map: new Map() });
        });
        return () => {
            live = false;
        };
    }, [allVisibleOrderIds, claim.id, orderLoadAttempt]);

    const adjustmentsError =
        Boolean(allVisibleOrderIds) &&
        orderAdjustmentsState?.key === allVisibleOrderIds &&
        orderAdjustmentsState.status === 'error';
    const adjustmentsReady =
        !allVisibleOrderIds ||
        (orderAdjustmentsState?.key === allVisibleOrderIds && orderAdjustmentsState.status === 'loaded');

    const orderAdjustment = (order?: Pick<Order, 'id' | 'supplierId'>): number | undefined => {
        if (!order) return undefined;
        if (!order.supplierId) return 0;
        if (!adjustmentsReady) return undefined;
        return orderAdjustmentsState?.map.get(`${order.id}:${order.supplierId}`) ?? 0;
    };

    const orderClaimLinks = orderLinksState?.key === allVisibleOrderIds ? orderLinksState.map : undefined;
    const orderLinksError = orderLinksState?.key === allVisibleOrderIds && !orderClaimLinks;
    const otherClaimLinks = (id: string) => orderClaimLinks?.get(id) ?? [];

    const selected = [...orders, ...resultOrders].find((item) => item.id === orderId);
    const selectedOtherClaims = selected ? otherClaimLinks(selected.id) : [];
    const problem =
        selected?.issueState && selected.issueState !== 'none'
            ? issueLabels[selected.issueState] ?? 'تحتاج مراجعة مالية'
            : '';
    const isOtherLab = selected && selected.supplierId !== claim.lab_id;
    const linkedOrder=[...orders,...resultOrders].find(order=>order.id===line.matched_order_id);
    const deliveryBlocked = linkedDeliveryBlocked || Boolean(selected && selected.productionStatus !== 'final_delivered');
    const orderToCheck = linkedDeliveryBlocked ? line.matched_order_id : selected?.id;
    const recordedLab = (id: string | null | undefined) => id ? labName(id) : 'بدون معمل خارجي مسجّل';
    const systemCost = effectiveOrderLabCost(selected, orderAdjustment(selected));

    async function confirmLink(order: Order) {
        if (!orderClaimLinks) return;
        if (otherClaimLinks(order.id).length > 0) {
            setAlreadyClaimedConfirmation(order.id);
            return;
        }
        if (order.supplierId === claim.lab_id) {
            await onLink(order.id);
            return;
        }
        setOtherLabConfirmation(order.id);
    }
    const splitOrder = Boolean(splitOrderReview);
    const splitAccepted = splitOrderReview?.pending === 0 && orderId === line.matched_order_id
        ? splitOrderReview.sumPiasters / 100 : null;
    const comparisonAmount = splitOrder ? splitAccepted : line.claimed_amount;
    const costDifference = claimOrderCostDifference(systemCost, comparisonAmount);
    const comparable = costDifference !== null;
    const hasDifference = comparable && costDifference !== 0;
    const positiveDecision = type === 'accept' ? (line.claimed_amount ?? 0) > 0 : type === 'adjust' && Number(amount) > 0;
    const saveDisabled = busy || Boolean(latest?.details.applyId) || (type !== 'reject' && Boolean(selected) && !adjustmentsReady) ||
        (positiveDecision && (deliveryBlocked || !selected));
    const defaultAcceptance=equalCostLink && !deliveryBlocked && type==='accept' && !action && orderId===line.matched_order_id;
    const reviewCost=hasDifference || Boolean(problem || isOtherLab || conflict || zeroDraft || line.raw_text.writtenPriceDifference ||
        selected?.isRedo || (line.raw_text.service && /try\s*in|تراي|بروفة/i.test(line.raw_text.service)));
    const [related,setRelated]=useState<{forId:string;original?:Order;replacements:Order[]}>();
    const selectedId=selected?.id;
    const originalId=selected?.originalOrderId;
    useEffect(()=>{
        if (!selectedId) return;
        let live=true;
        void Promise.all([
            originalId?getOrder(originalId):Promise.resolve(null),
            getRedoOrdersByOriginalIds([originalId??selectedId]),
        ]).then(([original,replacements])=>{if(live)setRelated({forId:selectedId,original:original??undefined,replacements});})
          .catch(()=>{if(live)setRelated(undefined);});
        return ()=>{live=false;};
    },[selectedId,originalId]);

    async function findCases(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        if (search.trim().length < 2) return;
        setMessage('');
        try {
            setResultOrders((await getOrders(1, 30, { search: search.trim(), includeArchived: true })).data);
        } catch {
            setMessage('تعذر البحث عن الحالات.');
        }
    }

    function submit(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        const advance = event.nativeEvent instanceof SubmitEvent && event.nativeEvent.submitter?.getAttribute('value') === 'next';
        if (saveDisabled || (advance && !canAdvance)) return;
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
        if (type !== 'reject' && orderId && orderId !== line.matched_order_id) {
            setMessage('ثبّت ربط الحالة قبل حفظ قرار المبلغ.');
            return;
        }
        if (!reason.trim() && !defaultAcceptance) {
            setMessage('اكتب سبب القرار.');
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
        void onSave(line.matched_order_id, type, value, reason.trim() || 'المبلغ مطابق لتكلفة المعمل', {
            linkedCaseId: line.matched_order_id ? linkedOrder?.caseId ?? latest?.details.linkedCaseId : undefined,
            reviewGroupId: latest?.details.reviewGroupId,
            costDecision: action || undefined,
            tryInAmount,
            separateWork: action === 'separate_work' ? { description: description.trim() } : undefined,
        }, advance);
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
                        {(() => {
                            const cost = effectiveOrderLabCost(order, orderAdjustment(order));
                            return cost === undefined
                                ? adjustmentsError
                                    ? 'تعذر التحقق'
                                    : 'جارٍ التحقق…'
                                : formatEgp(cost);
                        })()}
                    </span>
                </div>
                <span className="mt-1.5 block text-xs text-surface-600">
                    <ClaimOrderDelivery order={order} /> ·{' '}
                    {order.items.map((item) => item.serviceType + ' (' + item.teethNumbers.join('، ') + ')').join(' · ') ||
                        'تفاصيل الخدمة غير متاحة'}
                </span>
                <div className="mt-2 flex flex-wrap gap-1.5">
                    {otherClaimLinks(order.id).map((link) => (
                        <ClaimsBadge key={link.lineId} tone="amber">
                            مربوط بمطالبة {formatMonthAr(link.period)} (بند {link.lineNo})
                        </ClaimsBadge>
                    ))}
                    {order.supplierId !== claim.lab_id && (
                        <ClaimsBadge tone="red">معمل المطالبة {labName(claim.lab_id)} · معمل الأوردر {recordedLab(order.supplierId)}</ClaimsBadge>
                    )}
                    {order.issueState && order.issueState !== 'none' && (
                        <ClaimsBadge tone="red">{issueLabels[order.issueState] ?? 'تحتاج مراجعة مالية'}</ClaimsBadge>
                    )}
                </div>
                {more}
            </button>
        );
    }

    const savedAmount = linkedDeliveryBlocked && (latest?.decided_amount ?? 0) > 0
        ? null : latest?.decided_amount ?? (defaultAcceptance ? line.claimed_amount : null);
    const savedDifference = line.claimed_amount != null && savedAmount != null ? line.claimed_amount - savedAmount : null;
    const cleanLinkedAndDecided = Boolean(linkedOrder) && !deliveryBlocked && !conflict && !problem && !isOtherLab &&
        (equalCostLink || (Boolean(latest) && latest?.decision !== 'query' && !hasDifference));

    const candidateBody = (
        <div className="space-y-3">
            <div className="space-y-2" aria-label="الأوردرات المرشحة">
                <div className="flex flex-wrap items-center gap-2">
                    <ClaimsBadge tone={deliveryBlocked ? 'red' : exact || equalCostLink ? 'emerald' : autoCandidates.length ? 'amber' : 'slate'}>
                        {deliveryBlocked ? 'التسليم غير مسجل' : exact || equalCostLink ? 'مطابق تماما' : autoCandidates.length || legacyCandidates.length ? 'يحتاج مراجعة'
                            : suggestionsBusy ? 'جارٍ التحقق من الترشيحات'
                            : suggestionsError ? 'تعذر تحميل الترشيحات'
                            : suggestion ? 'لا يوجد تطابق' : 'لا توجد ترشيحات محفوظة'}
                    </ClaimsBadge>
                    {exact && autoCandidates[0]?.delivered !== false && (
                        <button type="button" className={claimsButtonPrimary} disabled={busy || linkLocked} onClick={onExact}>
                            مطابق، اربط واقبل
                        </button>
                    )}
                </div>
                {suggestion?.warnings.length ? (
                    <p className="text-sm text-amber-900">
                        {suggestion.warnings.map(key => suggestionWarnings[key] ?? key).join(' · ')}
                    </p>
                ) : null}
                {autoCandidates.map((candidate, index) => {
                    const order = orders.find(item => item.id === candidate.orderId);
                    const evidence = (
                        <span className="mt-1 block text-xs text-surface-600">
                            {index === 0 ? 'أفضل ترشيح' : 'ترشيح بديل'} · {candidate.serviceNameDiffers && 'تسمية الخدمة مختلفة · '} {candidate.reasons.map(key => suggestionReasons[key] ?? label(key)).join(' · ')}
                        </span>
                    );
                    return order ? selectOrder(order, evidence) : (
                        <div key={candidate.orderId} className="rounded-xl border border-surface-200 p-3 text-sm">
                            <bdi>{candidate.caseId}</bdi> · {candidate.patient} · {formatEgp(candidate.cost)}
                            {candidate.delivered === false && <div className="mt-1"><ClaimsBadge tone="red">التسليم غير مسجل</ClaimsBadge></div>}
                            {!candidate.sameLab && (
                                <p className="text-red-800">
                                    معمل المطالبة {labName(claim.lab_id)} · معمل الأوردر {recordedLab(candidate.labId)}
                                </p>
                            )}
                            {evidence}
                        </div>
                    );
                })}
                {legacyCandidates.filter(candidate => !autoCandidates.some(auto => auto.orderId === candidate.orderId)).map(candidate => {
                    const order = orders.find(item => item.id === candidate.orderId);
                    return order ? selectOrder(order, <span className="text-xs text-surface-600">ترشيح من المراجعة المستوردة</span>) : null;
                })}
            </div>
            <details className="rounded-xl border border-surface-200 p-3">
                <summary className="cursor-pointer text-sm font-semibold">بحث يدوي لو الأوردر الصحيح مش في الترشيحات</summary>
                <form onSubmit={findCases} className="mt-3 flex flex-col gap-2 sm:flex-row">
                    <input className={claimsFieldClass + ' flex-1'} placeholder="ابحث بكود الحالة أو اسم المريض..."
                        aria-label="ابحث عن حالة" value={search} onChange={event => setSearch(event.target.value)} />
                    <button type="submit" className={claimsButtonSecondary + ' w-full sm:w-auto'}>
                        <Search className="h-4 w-4" /> بحث
                    </button>
                </form>
                {resultOrders.length > 0 && <div className="mt-2 space-y-2">
                    {resultOrders.map(order => selectOrder(orders.find(item => item.id === order.id) ?? order))}
                </div>}
            </details>
        </div>
    );

    return (
        <div className="min-w-0 space-y-4">
            {/* Active Line Info & Quick Cost Comparison Card */}
            <section className={claimsCardClass + ' space-y-3'}>
                <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                        <div className="flex flex-wrap items-center gap-2">
                            <h2 className="text-lg font-bold text-surface-900">
                                {line.raw_text.patientName || 'اسم غير مقروء'}
                            </h2>
                            <ClaimsBadge tone="primary">بند {line.line_no}</ClaimsBadge>
                            {comparable && !hasDifference && !deliveryBlocked && <ClaimsBadge tone="emerald">{splitOrder ? 'الإجمالي مطابق' : 'المبلغ مطابق'}</ClaimsBadge>}
                        </div>
                        <p className="mt-1 text-sm font-medium text-surface-700">
                            {line.raw_text.service || '—'} · {line.raw_text.units ?? '—'} وحدة
                        </p>
                        <p className="mt-1 text-xs text-surface-500">
                            {line.raw_text.date ? <>تاريخ بند المعمل <bdi>{line.raw_text.date}</bdi></> : line.raw_text.source || '—'}{' '}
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

                <dl className="grid grid-cols-2 gap-2 rounded-xl border border-surface-200/80 bg-surface-50/60 p-2.5 text-xs sm:grid-cols-4">
                    <div>
                        <dt className="text-surface-500">المطالبة</dt>
                        <dd className="mt-0.5 font-bold tabular-nums text-surface-900">{formatEgp(line.claimed_amount)}</dd>
                    </div>
                    <div>
                        <dt className="text-surface-500">تكلفة أوركا</dt>
                        <dd className="mt-0.5 font-bold tabular-nums text-surface-900">{formatEgp(systemCost)}</dd>
                    </div>
                    <div>
                        <dt className="text-surface-500">المقبول</dt>
                        <dd className="mt-0.5 font-bold tabular-nums text-emerald-700">{formatEgp(savedAmount)}</dd>
                    </div>
                    <div>
                        <dt className="text-surface-500">الفرق</dt>
                        <dd className={`mt-0.5 font-bold tabular-nums ${savedDifference ? 'text-amber-700' : 'text-surface-700'}`}>
                            {savedDifference != null ? formatEgp(savedDifference) : '—'}
                        </dd>
                    </div>
                </dl>

                {line.raw_text.writtenPriceDifference && <ClaimsAlertBanner tone="warning" message="فرق السعر في المصدر. المبلغ الظاهر هو المبلغ المكتوب في المطالبة." />}
                {line.raw_text.originalTranscription && <details className="text-xs">
                    <summary className="cursor-pointer font-semibold">القيم الأصلية من المصدر</summary>
                    <dl className="mt-2 grid grid-cols-2 gap-1 sm:grid-cols-3">
                        {Object.entries(line.raw_text.originalTranscription).map(([key,value])=><div key={key}>
                            <dt className="text-surface-500">{key}</dt><dd>{value==null||value===''?'—':String(value)}</dd>
                        </div>)}
                    </dl>
                </details>}
                {line.raw_text.documentDate&&<p className="text-xs text-surface-600">تاريخ المستند <bdi>{line.raw_text.documentDate}</bdi></p>}
                {line.raw_text.sourceOrderReference&&<p className="text-xs text-surface-600">مرجع المعمل <bdi>{line.raw_text.sourceOrderReference}</bdi></p>}
                {line.raw_text.sourceFlag && <ClaimsAlertBanner tone="warning" message={line.raw_text.sourceFlag} />}
                {line.raw_text.sourceWarning && <ClaimsAlertBanner tone="warning" message={line.raw_text.sourceWarning} />}
                {deliveryBlocked && (
                    <div className="space-y-2">
                        <ClaimsAlertBanner tone="error" message={linkExceptionLabels.order_not_delivered} />
                        <div className="flex flex-wrap gap-2">
                            {orderToCheck && (
                                <Link className={claimsButtonSecondary}
                                    to={`/orders?modal=edit&order=${orderToCheck}`}
                                    target="_blank" rel="noopener">افتح الأوردر</Link>
                            )}
                            <button type="button" className={claimsButtonSecondary} disabled={busy} onClick={() => {
                                setOrderLoadAttempt(attempt => attempt + 1);
                                onDeliveryRecheck();
                            }}>تحقق من التسليم</button>
                        </div>
                    </div>
                )}
                {splitOrder ? (
                    <ClaimsAlertBanner
                        tone={comparable && !hasDifference ? 'success' : 'warning'}
                        message={splitAccepted == null
                            ? 'أكثر من بند مربوط بنفس الأوردر. المقارنة تتم على الإجمالي بعد حسم المبالغ المقبولة.'
                            : `إجمالي المقبول للأوردر ${formatEgp(splitAccepted)} · تكلفة الأوردر ${formatEgp(systemCost)}.`}
                    />
                ) : conflict && (
                    <ClaimsAlertBanner
                        tone="warning"
                        message="الأوردر مرشح لأكثر من بند مدفوع. راجع المجموعة قبل احتساب المقبول."
                    />
                )}
                {problem && (
                    <ClaimsAlertBanner tone="error" message={`${problem} · راجع استحقاق المعمل قبل القرار.`} />
                )}
                {selectedOtherClaims.length > 0 && (
                    <ClaimsAlertBanner
                        tone="warning"
                        message={`هذا الأوردر مربوط بالفعل في ${selectedOtherClaims
                            .map((l) => `مطالبة ${formatMonthAr(l.period)} (بند ${l.lineNo})`)
                            .join('، ')} — تأكد أن البند ليس تكرارًا لمطالبة سابقة.`}
                    />
                )}
                {isOtherLab && (
                    <ClaimsAlertBanner tone="error" message={`معمل المطالبة ${labName(claim.lab_id)} · معمل الأوردر ${recordedLab(selected.supplierId)}. راجع مرحلة الشغل قبل الربط أو اعتماد المبلغ.`} />
                )}
            </section>

            {/* Order Linking */}
            <section className={claimsCardClass + ' space-y-3'}>
                <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                        <Link2 className="h-4 w-4 text-primary-600" />
                        <h3 className="text-sm font-bold text-surface-900">ربط الأوردر</h3>
                    </div>
                    {line.matched_order_id && (
                        <button type="button" className={claimsButtonSecondary}
                            disabled={busy || linkLocked || Boolean(latest?.details.applyId)} onClick={async () => {
                                if (await onLink(null)) setOrderId(undefined);
                            }}>إلغاء ربط الحالة</button>
                    )}
                </div>
                {linkedOrder&&<div className="rounded-xl border border-emerald-200 bg-emerald-50 p-3" aria-label="الأوردر المرتبط">
                    <span className="font-bold text-emerald-900">الأوردر المرتبط</span>
                    <p className="text-sm">
                        <bdi className="font-mono">{linkedOrder.caseId}</bdi> · {linkedOrder.patientName} ·
                        {' '}<ClaimOrderDelivery order={linkedOrder} /> ·
                        {' '}
                        {(() => {
                            const cost = effectiveOrderLabCost(linkedOrder, orderAdjustment(linkedOrder));
                            return cost === undefined
                                ? adjustmentsError
                                    ? 'تعذر التحقق من التسويات'
                                    : 'جارٍ التحقق…'
                                : formatEgp(cost);
                        })()} · {recordedLab(linkedOrder.supplierId)}
                    </p>
                    {linkedOrder.supplierId !== claim.lab_id&&<p className="mt-1 text-sm font-bold text-red-800">
                        معمل المطالبة {labName(claim.lab_id)} · معمل الأوردر {recordedLab(linkedOrder.supplierId)}
                    </p>}
                    {latest?.decided_amount == null && !equalCostLink && !linkedDeliveryBlocked && <p className="mt-1 text-sm text-surface-700">الخطوة التالية: اعتمد مبلغ البند من قرار المراجعة.</p>}
                </div>}
                {line.matched_order_id && !linkedOrder && !ordersError && (
                    <p className="text-sm">
                        {loadedOrderKeys === candidateKeys
                            ? 'تم حفظ الربط. بيانات الأوردر المرتبط غير متاحة.'
                            : 'تم حفظ الربط. جارٍ تحميل بيانات الأوردر المرتبط.'}
                    </p>
                )}
                {latest?.details.linkedCaseId && !line.matched_order_id && !orderId && (
                    <p className="rounded-xl bg-surface-50 px-3 py-2 text-xs text-surface-700">
                        مرجع الربط المستورد <bdi className="font-mono font-semibold">{latest.details.linkedCaseId}</bdi>
                    </p>
                )}
                {cleanLinkedAndDecided ? (
                    <details className="rounded-xl border border-surface-200/80 bg-surface-50/50 p-3">
                        <summary className="cursor-pointer text-xs font-bold text-surface-700">
                            عرض الترشيحات أو تغيير الربط
                        </summary>
                        <div className="mt-3">{candidateBody}</div>
                    </details>
                ) : candidateBody}
                {(ordersError || orderLinksError || adjustmentsError) && (
                    <ClaimsAlertBanner tone="warning" message="تعذر تحميل بعض بيانات الأوردرات."
                        onRetry={() => {
                            setOrdersError(false);
                            setOrderLinksState(undefined);
                            setOrderAdjustmentsState(undefined);
                            setOrderLoadAttempt(attempt => attempt + 1);
                        }} />
                )}
                {selected && orderId!==line.matched_order_id && <button type="button" className={claimsButtonSecondary}
                    disabled={busy || linkLocked || Boolean(latest?.details.applyId) || !orderClaimLinks} onClick={()=>void confirmLink(selected)}>
                    {!orderClaimLinks && !orderLinksError ? 'جارٍ التحقق من المطالبات المرتبطة…' : 'تأكيد ربط الحالة للمراجعة'}
                </button>}
                {selected && selected.id === alreadyClaimedConfirmation && selected.id !== line.matched_order_id && (
                    <section className="space-y-2 rounded-xl border border-amber-300 bg-amber-50 p-3" aria-label="تأكيد وجود الأوردر في مطالبة أخرى">
                        <h4 className="font-bold text-amber-950">تنبيه: هذا الأوردر مربوط بالفعل بمطالبة أخرى</h4>
                        <ul className="space-y-1 text-xs text-amber-900">
                            {otherClaimLinks(selected.id).map((link) => (
                                <li key={link.lineId}>
                                    مطالبة {formatMonthAr(link.period)} · بند {link.lineNo} ·{' '}
                                    {formatEgp(link.decidedAmount ?? link.claimedAmount)}
                                </li>
                            ))}
                        </ul>
                        <p className="text-sm text-amber-900">
                            تأكد من أن هذا البند شغل مستقل (مثل تراي إن أو إعادة) وليس تكرارًا لنفس التكلفة.
                        </p>
                        <button
                            type="button"
                            className={claimsButtonPrimary}
                            disabled={busy || linkLocked}
                            onClick={async () => {
                                setAlreadyClaimedConfirmation(undefined);
                                if (selected.supplierId === claim.lab_id) {
                                    await onLink(selected.id);
                                } else {
                                    setOtherLabConfirmation(selected.id);
                                }
                            }}
                        >
                            تأكيد الربط رغم وجوده في مطالبة أخرى
                        </button>
                        <button
                            type="button"
                            className={claimsButtonSecondary + ' mr-2'}
                            disabled={busy}
                            onClick={() => setAlreadyClaimedConfirmation(undefined)}
                        >
                            إلغاء
                        </button>
                    </section>
                )}
                {selected && selected.id===otherLabConfirmation && selected.id!==line.matched_order_id&&(
                    <section className="space-y-2 rounded-xl border border-red-200 bg-red-50 p-3" aria-label="تأكيد اختلاف المعمل">
                        <h4 className="font-bold text-red-900">أكد الربط مع معمل مختلف</h4>
                        <p>معمل المطالبة {labName(claim.lab_id)} · معمل الأوردر {recordedLab(selected.supplierId)}</p>
                        <p className="text-sm">تأكيد الربط يحفظ اختيار الأوردر للمراجعة. تطبيق أي تغيير مالي له معاينة وتأكيد مستقل.</p>
                        <button type="button" className={claimsButtonPrimary} disabled={busy||linkLocked} onClick={async ()=>{
                            if (await onLink(selected.id,{id:selected.supplierId ?? null})) setOtherLabConfirmation(undefined);
                        }}>تأكيد الربط رغم اختلاف المعمل</button>
                        <button type="button" className={claimsButtonSecondary+' mr-2'} disabled={busy}
                            onClick={()=>setOtherLabConfirmation(undefined)}>إلغاء</button>
                    </section>
                )}
            </section>

            {(() => {
                const cleanMatchedNoDiff =
                    Boolean(linkedOrder) &&
                    !deliveryBlocked &&
                    comparable &&
                    !hasDifference &&
                    !reviewCost &&
                    !showOverride &&
                    !latest?.details.applyId &&
                    (equalCostLink || (latest?.decision === 'accept' && !latest?.details.costDecision));

                const decisionAndApply = (
                    <>
                        {/* Decision Form */}
                        <form className={claimsCardClass + ' space-y-4'} onSubmit={submit}>
                            <div className="flex flex-wrap items-center justify-between gap-2">
                                <h3 className="text-sm font-bold text-surface-900">قرار المراجعة</h3>
                                {reviewCost&&!splitOrder&&!deliveryBlocked&&systemCost!=null&&<button type="button" disabled={busy} className={claimsButtonSecondary}
                                    onClick={()=>{setType('adjust');setAction('');setAmount(String(systemCost));setReason('اعتماد تكلفة أوركا المسجلة');}}>
                                    اعتماد تكلفة أوركا للمراجعة
                                </button>}
                            </div>
                            {related&&related.forId===selectedId&&(related.original||related.replacements.length>0)&&
                                <p className="text-sm">الأصلي <bdi>{related.original?.caseId??selected?.caseId}</bdi> · البديل <bdi>{related.replacements.map(order=>order.caseId).join('، ')||'—'}</bdi></p>}

                            {equalCostLink && !showOverride && defaultAcceptance && (
                                <button type="button" className={claimsButtonSecondary} onClick={()=>setShowOverride(true)}>تعديل قرار المبلغ</button>
                            )}
                            {(!defaultAcceptance || showOverride) && (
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
                                {(type === 'accept' || type === 'adjust') && (reviewCost || Boolean(action) || !comparable) && (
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
                            )}
                            <label className="block text-xs font-semibold text-surface-700">
                                {defaultAcceptance ? 'ملاحظة اختيارية' : 'السبب أو الملاحظة'}
                                <textarea
                                    rows={2}
                                    className={claimsFieldClass + ' mt-1 min-h-20'}
                                    value={reason}
                                    placeholder="اكتب سبب القرار أو التعديل المالي..."
                                    onChange={(event) => setReason(event.target.value)}
                                />
                            </label>
                            {message && <ClaimsAlertBanner tone="error" message={message} />}
                            <div className="flex flex-wrap gap-2">
                                <button type="submit" className={claimsButtonSecondary + ' w-full sm:w-auto'} disabled={saveDisabled}>
                                    <CheckCircle2 className="h-4 w-4" />
                                    حفظ للمراجعة
                                </button>
                                <button type="submit" value="next" className={claimsButtonPrimary + ' w-full sm:w-auto'}
                                    disabled={saveDisabled || !canAdvance}>
                                    احفظ وانتقل للتالي <ChevronLeft className="h-4 w-4" />
                                </button>
                            </div>
                        </form>

                        {/* Financial Apply / Preview / Confirmation / Result / Reverse */}
                        <ClaimFinancialApply
                            claimId={claim.id}
                            lineId={line.id}
                            orderId={orderId}
                            reason={reason.trim() || (defaultAcceptance ? 'المبلغ مطابق لتكلفة المعمل' : '')}
                            disabled={busy || splitOrder || !orderId || orderId!==line.matched_order_id || !adjustmentsReady || (positiveDecision && deliveryBlocked)}
                            conflict={conflict}
                            kind={
                                type === 'query' || action === 'separate_work' || (!action && type !== 'reject' && !defaultAcceptance)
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
                    </>
                );

                if (!cleanMatchedNoDiff) return decisionAndApply;

                return (
                    <details className="rounded-2xl border border-emerald-200/80 bg-emerald-50/40 p-4">
                        <summary className="flex cursor-pointer flex-wrap items-center justify-between gap-2 text-xs font-bold text-emerald-900">
                            <span>المبلغ مطابق ومقبول — لا يلزم تعديل مالي</span>
                            <span className="font-semibold text-surface-600">فتح قرار المراجعة أو التنفيذ (اختياري)</span>
                        </summary>
                        <div className="mt-3 space-y-4">{decisionAndApply}</div>
                    </details>
                );
            })()}

            {file && <SourceDocument key={file.id} file={file} />}
        </div>
    );
}
