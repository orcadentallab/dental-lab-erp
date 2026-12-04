import { useRef, useState, type ReactNode } from 'react';
import { extractClaimStatement } from '../../lib/claimImport/extract';
import { isClaimCsv } from '../../lib/claimImport/harmonyCsv';
import { billedImportAmount, claimLabPolicy, type StatementDraft } from '../../lib/claimImport/model';
import { claimFileHash, hasClaimFileHash } from '../../services/supabase/labClaims';
import { ClaimsAlertBanner } from './claimsUi';
import { claimsButtonPrimary, claimsFieldClass, formatEgp } from './claimsUiTokens';

export function ClaimTotalWarning({ stated, extracted }: { stated: number | null; extracted: number }) {
    if (stated === null || stated === extracted) return null;
    return <ClaimsAlertBanner tone="warning" message={
        `إجمالي المستند ${formatEgp(stated / 100)} · مجموع البنود ${formatEgp(extracted / 100)} · الفرق ${formatEgp(Math.abs(stated - extracted) / 100)} (${extracted < stated ? 'مجموع البنود أقل' : 'مجموع البنود أعلى'} من المستند)`
    } />;
}

export default function ClaimStatementImport({ lab, busy, typedTotal, existingTotal = 0, additional = false, savedHashes, children, onSave }: {
    lab: string;
    busy: boolean;
    typedTotal: number | null;
    existingTotal?: number;
    additional?: boolean;
    savedHashes?: ReadonlySet<string>;
    children?: ReactNode;
    onSave: (file: File, draft: StatementDraft, serial: boolean, warning: string | null) => Promise<void>;
}) {
    const policy = claimLabPolicy(lab);
    const [selection, setSelection] = useState<{ file: File; draft: StatementDraft; warning: string | null }>();
    const [reading, setReading] = useState(false);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState('');
    const [duplicate, setDuplicate] = useState(false);
    const [hash, setHash] = useState('');
    const input = useRef<HTMLInputElement>(null);
    const request = useRef(0);
    const saveLock = useRef(false);

    async function selectFile(file?: File) {
        const id = ++request.current;
        setSelection(undefined);
        setDuplicate(false);
        setHash('');
        setError('');
        setReading(false);
        if (!file) return;
        if ((!['application/pdf','image/jpeg','image/png'].includes(file.type) && !isClaimCsv(file)) ||
            !file.size || file.size > 20 * 1024 * 1024) {
            setError('اختر PDF أو CSV أو صورة JPG أو PNG حتى ٢٠ ميجابايت.');
            return;
        }

        setReading(true);
        void claimFileHash(file).then(value => {
            if (id === request.current) setHash(value);
            return hasClaimFileHash(value);
        }).then(found => {
            if (id === request.current) setDuplicate(found);
        }).catch(() => {});
        try {
            let draft: StatementDraft;
            let warning: string | null = null;
            try {
                draft = await extractClaimStatement(policy.kind, file);
                if (draft.lines.length === 0) warning = 'لم تُقرأ بنود من هذا المستند. أضفها يدويًا في المطالبة.';
            } catch {
                draft = { kind: policy.kind, lines: [], sourceTotal: null };
                warning = 'تعذرت قراءة المستند تلقائيًا. يمكنك فتحه وإضافة البنود يدويًا في المطالبة.';
            }
            if (id === request.current) setSelection({ file, draft, warning });
        } finally {
            if (id === request.current) setReading(false);
        }
    }

    const disabled = busy || saving || reading;
    const newTotal = savedHashes?.has(hash) ? 0 : selection?.draft.lines.reduce((sum, row) => sum + billedImportAmount(row), 0) ?? 0;
    return (
        <form className="mt-4 space-y-3" onSubmit={async event => {
            event.preventDefault();
            if (!selection || saveLock.current || disabled) return;
            saveLock.current = true;
            setSaving(true);
            setError('');
            try {
                await onSave(selection.file, selection.draft, policy.serial, selection.warning);
                ++request.current;
                setSelection(undefined);
                setDuplicate(false);
                if (input.current) input.current.value = '';
            } catch (cause) {
                const message = cause && typeof cause === 'object' && 'message' in cause ? String(cause.message) : '';
                setError(message ? `تعذر حفظ المطالبة · ${message}` : 'تعذر حفظ المطالبة. حاول مرة أخرى.');
            } finally {
                setSaving(false);
                saveLock.current = false;
            }
        }}>
            {children}
            <label className="block text-xs font-semibold text-surface-700">
                ملف المطالبة
                <input ref={input} type="file" className={claimsFieldClass + ' mt-1'}
                    accept="application/pdf,text/csv,.csv,image/jpeg,image/png" required disabled={busy || saving}
                    onChange={event => void selectFile(event.currentTarget.files?.[0])} />
            </label>
            {reading && <p role="status" className="text-sm text-surface-600">جارٍ قراءة الملف…</p>}
            {selection && <p className="text-sm text-surface-600">عدد البنود المقروءة {selection.draft.lines.length}</p>}
            {selection?.warning && <ClaimsAlertBanner tone="warning" message={selection.warning} />}
            {duplicate && <ClaimsAlertBanner tone="warning" message="سبق رفع ملف بنفس المحتوى. إذا لم تُستخرج بنوده بعد فسيتم استكمال استخراجها دون تكرار." />}
            {selection && <ClaimTotalWarning stated={typedTotal} extracted={existingTotal + newTotal} />}
            {error && <ClaimsAlertBanner tone="error" message={error} />}
            <button type="submit" className={claimsButtonPrimary} disabled={!selection || disabled || (!additional && typedTotal === null)}>
                {saving ? 'جارٍ الحفظ…' : additional ? 'حفظ المستند وبنوده' : 'حفظ المطالبة وفتحها'}
            </button>
        </form>
    );
}
