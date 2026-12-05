import { useEffect, useState, type FormEvent } from 'react';
import {
    decideUnclaimedOrders,
    listClaimOrderDispositions,
    type ClaimOrderAction,
    type ClaimOrderDisposition,
    type ClaimSuggestionSnapshot,
    type UnclaimedOrderDecisionAction,
} from '../../services/supabase/labClaims';
import { ClaimsAlertBanner, ClaimsBadge } from './claimsUi';
import { claimsButtonPrimary, claimsButtonSecondary, claimsFieldClass, formatDateTimeAr, formatEgp } from './claimsUiTokens';

const decisionOptions: { value: UnclaimedOrderDecisionAction; label: string }[] = [
    { value: 'settled_earlier', label: 'تم سداده/تسويته في شهر سابق (خارج هذه المطالبة)' },
    { value: 'not_billed_keep', label: 'المعمل لم يطالب به — نُبقيه كما هو' },
    { value: 'other_month_claim', label: 'يخص مطالبة شهر آخر' },
];

const titles: Record<ClaimOrderAction, string> = {
    next_claim: 'اترك للمطالبة التالية',
    add_line: 'أضف بندًا يدويًا',
    zero_preview: 'معاينة تصفير التكلفة',
    settled_earlier: 'تم سداده/تسويته في شهر سابق',
    not_billed_keep: 'المعمل لم يطالب به — نُبقيه كما هو',
    other_month_claim: 'يخص مطالبة شهر آخر',
};

export function UnmatchedClaimOrders({
    claimId,
    orders,
    locked,
    onChanged,
}: {
    claimId: string;
    orders: ClaimSuggestionSnapshot['unclaimed'];
    locked: boolean;
    onChanged: (lineId: string | null) => Promise<void>;
}) {
    const [records, setRecords] = useState<ClaimOrderDisposition[]>([]);
    const [activeOrderId, setActiveOrderId] = useState<string>();
    const [singleAction, setSingleAction] = useState<UnclaimedOrderDecisionAction>('settled_earlier');
    const [singleNote, setSingleNote] = useState('');
    const [selectedIds, setSelectedIds] = useState<string[]>([]);
    const [bulkAction, setBulkAction] = useState<UnclaimedOrderDecisionAction>('settled_earlier');
    const [bulkNote, setBulkNote] = useState('');
    const [error, setError] = useState('');
    const [busy, setBusy] = useState(false);

    useEffect(() => {
        let live = true;
        void listClaimOrderDispositions(claimId)
            .then((data) => {
                if (live) setRecords(data);
            })
            .catch(() => {
                if (live) setError('تعذر تحميل قرارات الأوردرات غير الواردة في المطالبة.');
            });
        return () => {
            live = false;
        };
    }, [claimId]);

    useEffect(() => {
        const orderSet = new Set(orders.map((item) => item.orderId));
        setSelectedIds((prev) => prev.filter((id) => orderSet.has(id)));
        if (activeOrderId && !orderSet.has(activeOrderId)) {
            setActiveOrderId(undefined);
        }
    }, [orders, activeOrderId]);

    async function submitSingle(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        if (!activeOrderId || busy || locked) return;
        setBusy(true);
        setError('');
        try {
            await decideUnclaimedOrders(claimId, [activeOrderId], singleAction, singleNote);
            setRecords(await listClaimOrderDispositions(claimId));
            setActiveOrderId(undefined);
            setSingleNote('');
            await onChanged(null);
        } catch (err) {
            setError(typeof err === 'object' && err && 'message' in err ? String(err.message) : 'تعذر حفظ القرار.');
        } finally {
            setBusy(false);
        }
    }

    async function submitBulk(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        if (!selectedIds.length || busy || locked) return;
        setBusy(true);
        setError('');
        try {
            await decideUnclaimedOrders(claimId, selectedIds, bulkAction, bulkNote);
            setRecords(await listClaimOrderDispositions(claimId));
            setSelectedIds([]);
            setBulkNote('');
            await onChanged(null);
        } catch (err) {
            setError(typeof err === 'object' && err && 'message' in err ? String(err.message) : 'تعذر تطبيق القرار الجماعي.');
        } finally {
            setBusy(false);
        }
    }

    const allSelected = orders.length > 0 && orders.every((row) => selectedIds.includes(row.orderId));

    return (
        <details open={orders.length > 0} className="rounded-xl border border-surface-200 p-3">
            <summary className="cursor-pointer font-bold">
                أوردرات ليست في المطالبة <ClaimsBadge tone={orders.length > 0 ? 'amber' : 'emerald'}>{orders.length}</ClaimsBadge>
            </summary>
            {error && <ClaimsAlertBanner tone="warning" message={error} />}
            {!orders.length && !records.length && (
                <p className="mt-2 text-sm text-surface-600">لا توجد أوردرات غير واردة في المطالبة.</p>
            )}

            {!locked && orders.length > 1 && (
                <div className="mt-3 flex flex-wrap items-center gap-3">
                    <label className="flex cursor-pointer items-center gap-2 text-xs font-semibold text-surface-700">
                        <input
                            type="checkbox"
                            checked={allSelected}
                            onChange={(event) => {
                                if (event.target.checked) {
                                    setSelectedIds(orders.map((row) => row.orderId));
                                } else {
                                    setSelectedIds([]);
                                }
                            }}
                        />
                        <span>تحديد الكل ({orders.length})</span>
                    </label>
                </div>
            )}

            {!locked && selectedIds.length > 0 && (
                <form
                    onSubmit={(event) => void submitBulk(event)}
                    className="mt-2 flex flex-wrap items-end gap-2 rounded-lg border border-primary-200 bg-primary-50/50 p-2.5 text-xs"
                >
                    <label className="min-w-48 flex-1 font-semibold text-surface-700">
                        تطبيق قرار على المحدد ({selectedIds.length})
                        <select
                            className={claimsFieldClass + ' mt-1'}
                            value={bulkAction}
                            onChange={(event) => setBulkAction(event.target.value as UnclaimedOrderDecisionAction)}
                        >
                            {decisionOptions.map((option) => (
                                <option key={option.value} value={option.value}>
                                    {option.label}
                                </option>
                            ))}
                        </select>
                    </label>
                    <label className="min-w-40 flex-1 font-semibold text-surface-700">
                        ملاحظة اختيارية
                        <input
                            className={claimsFieldClass + ' mt-1'}
                            value={bulkNote}
                            onChange={(event) => setBulkNote(event.target.value)}
                            placeholder="ملاحظة اختيارية..."
                        />
                    </label>
                    <button type="submit" disabled={busy} className={claimsButtonPrimary}>
                        تطبيق على المحدد ({selectedIds.length})
                    </button>
                </form>
            )}

            <ul className="divide-y divide-surface-100">
                {orders.map((row) => {
                    const checked = selectedIds.includes(row.orderId);
                    const editing = activeOrderId === row.orderId;
                    return (
                        <li key={row.orderId} className="space-y-2 py-3">
                            <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
                                <div className="flex flex-wrap items-center gap-2">
                                    {!locked && (
                                        <input
                                            type="checkbox"
                                            aria-label={`تحديد ${row.caseId}`}
                                            checked={checked}
                                            onChange={(event) => {
                                                setSelectedIds((prev) =>
                                                    event.target.checked
                                                        ? [...prev, row.orderId]
                                                        : prev.filter((id) => id !== row.orderId),
                                                );
                                            }}
                                        />
                                    )}
                                    <span className="font-semibold text-surface-900">{row.patientName || '—'}</span>
                                    <bdi className="text-xs text-surface-500">{row.date}</bdi>
                                    <bdi className="font-mono text-xs text-surface-600">{row.caseId}</bdi>
                                    <strong className="tabular-nums text-surface-900">{formatEgp(row.cost)}</strong>
                                    {row.candidateLine != null && (
                                        <ClaimsBadge tone="amber">مرشح للبند {row.candidateLine}</ClaimsBadge>
                                    )}
                                    {row.carriedForward && <ClaimsBadge tone="blue">مرحّل من المطالبة السابقة</ClaimsBadge>}
                                </div>
                                {!locked && (
                                    <button
                                        type="button"
                                        className={claimsButtonSecondary}
                                        disabled={busy}
                                        onClick={() => {
                                            setError('');
                                            setSingleNote('');
                                            setActiveOrderId(editing ? undefined : row.orderId);
                                        }}
                                    >
                                        {editing ? 'إغلاق' : 'اتخاذ قرار'}
                                    </button>
                                )}
                            </div>
                            {editing && !locked && (
                                <form
                                    onSubmit={(event) => void submitSingle(event)}
                                    className="flex flex-wrap items-end gap-2 rounded-lg border border-surface-200 bg-surface-50/70 p-2.5 text-xs"
                                >
                                    <label className="min-w-48 flex-1 font-semibold text-surface-700">
                                        القرار
                                        <select
                                            className={claimsFieldClass + ' mt-1'}
                                            value={singleAction}
                                            onChange={(event) =>
                                                setSingleAction(event.target.value as UnclaimedOrderDecisionAction)
                                            }
                                        >
                                            {decisionOptions.map((option) => (
                                                <option key={option.value} value={option.value}>
                                                    {option.label}
                                                </option>
                                            ))}
                                        </select>
                                    </label>
                                    <label className="min-w-40 flex-1 font-semibold text-surface-700">
                                        ملاحظة اختيارية
                                        <input
                                            className={claimsFieldClass + ' mt-1'}
                                            value={singleNote}
                                            onChange={(event) => setSingleNote(event.target.value)}
                                            placeholder="ملاحظة اختيارية..."
                                        />
                                    </label>
                                    <button type="submit" disabled={busy} className={claimsButtonPrimary}>
                                        حفظ القرار
                                    </button>
                                    <button
                                        type="button"
                                        disabled={busy}
                                        className={claimsButtonSecondary}
                                        onClick={() => setActiveOrderId(undefined)}
                                    >
                                        إلغاء
                                    </button>
                                </form>
                            )}
                        </li>
                    );
                })}
            </ul>

            {records.length > 0 && (
                <ul className="space-y-1.5 border-t border-surface-100 pt-3 text-xs text-surface-700" aria-label="سجل قرارات الأوردرات">
                    {records.map((row) => (
                        <li key={row.order_id + row.action} className="rounded-lg bg-surface-50 px-2.5 py-1.5">
                            <strong>{titles[row.action] ?? row.action}</strong> · {row.reason} ·{' '}
                            <bdi>{formatDateTimeAr(row.recorded_at)}</bdi>
                        </li>
                    ))}
                </ul>
            )}
        </details>
    );
}
