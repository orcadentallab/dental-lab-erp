import { supabase } from '../../lib/supabase';
import type { MonthLabSummary } from '../../lib/claimMonthOverview';
import { effectiveOrderLabCost } from '../../lib/claimCostMatching';
import { isClaimCsv } from '../../lib/claimImport/harmonyCsv';
import { hasWrittenPriceDifference, claimWorkDate, type StatementDraft } from '../../lib/claimImport/model';

export type ClaimStatus = 'draft' | 'in_review' | 'reviewed';
export type DecisionType = 'accept' | 'adjust' | 'reject' | 'query';
export interface Claim {
    id: string;
    lab_id: string;
    period: string;
    status: ClaimStatus;
    claimed_total: number | null;
}
export interface ClaimFile {
    id: string;
    storage_path: string;
    sha256?: string;
    original_name: string;
    mime: string;
    draft_import_warning: string | null;
    draft_imported_at: string | null;
}
export interface ClaimLineText {
    patientName?: string;
    doctorName?: string;
    orderCode?: string;
    service?: string;
    units?: number;
    date?: string;
    externalReference?: string;
    source?: string;
    sourceWarning?: string;
    includedTryIn?: boolean;
    voidAtSource?: boolean;
    sourceCorrection?: string;
    sourceLineNo?: number;
    sourceSheet?: string;
    unitPricePiasters?: number;
    sourceAmountPiasters?: number | null;
    writtenPriceDifference?: boolean;
    unmatchedDraftAction?: 'add_line'|'zero_preview';
    sourceOrderReference?: string;
    documentDate?: string;
    sourceFlag?: string;
    originalTranscription?: Record<string,string|number|boolean|null|undefined>;
    teeth?: string;
    importAmounts?: {unitPrice:number|null;gross:number|null;discount:number|null};
    candidates?: Array<{orderId: string | null; caseId: string; reasons: string[]; warnings: string[]}>;
}

export type ClaimLinkException = {
    line_id: string;
    reason: 'duplicate_serial' | 'identity_conflict' | 'equal_amount_without_verified_identity' | 'order_not_delivered';
};

export interface ClaimSuggestionCandidate {
    orderId:string; caseId:string; score:number; sameLab:boolean; amountDifference:number|null; reasons:string[]; serviceNameDiffers?:boolean;
    patient?:string; orderDate?:string; sourceDate?:string|null; labId?:string|null; claimLabId?:string;
    sheetLabId?:string|null; status?:string; issue?:string; units?:number|null; teeth?:string[]; services?:string[]; cost?:number|null;
    delivered?: boolean;
}
export interface ClaimSuggestionLine {
    lineId:string; lineNo:number; confidence:'high'|'medium'|'low'|'none';
    candidates:ClaimSuggestionCandidate[]; warnings:string[];
    exact?: boolean;
    history:{sampleCount:number;usual:number|null;rejected:number;months:number}|null;
}
export interface ClaimSuggestionSnapshot {
    generation:number|null; generatedAt:string|null; dismissed:Record<string,number>; lines:ClaimSuggestionLine[];
    unclaimed:{orderId:string;caseId:string;date:string;cost:number|null;carriedForward?:boolean;hasCandidate?:boolean;candidateLine?:number|null;patientName?:string|null}[];
}

export async function readClaimSuggestions(claimId:string):Promise<ClaimSuggestionSnapshot|null> {
    const {data,error}=await supabase.rpc('get_lab_claim_suggestions',{p_claim:claimId});
    if(error) throw error;
    const snapshot = data as ClaimSuggestionSnapshot | null;
    if (!snapshot?.unclaimed?.length) return snapshot;
    const missingIds = Array.from(
        new Set(snapshot.unclaimed.filter((item) => item.patientName == null).map((item) => item.orderId)),
    );
    if (!missingIds.length) return snapshot;
    const patientById = new Map<string, string | null>();
    for (let i = 0; i < missingIds.length; i += 100) {
        const orders = await supabase.from('orders').select('id,patient_name').in('id', missingIds.slice(i, i + 100));
        if (orders.error || !orders.data) return snapshot;
        for (const row of orders.data) {
            patientById.set(row.id, row.patient_name ?? null);
        }
    }
    return {
        ...snapshot,
        unclaimed: snapshot.unclaimed.map((item) => ({
            ...item,
            patientName: item.patientName ?? patientById.get(item.orderId) ?? null,
        })),
    };
}

export async function writeClaimSuggestion(claimId:string,key:string,action:'generate'|'dismiss'|'restore',
    lineId:string|null,generation:number|null,reversal:number|null,reason:string) {
    const {error}=await supabase.rpc('lab_claim_suggestion_action',{
        p_claim:claimId,p_key:key,p_action:action,p_line:lineId,p_generation:generation,p_reverse:reversal,p_reason:reason,
    });
    if(error) throw error;
    return readClaimSuggestions(claimId);
}
export interface ClaimLine {
    id: string;
    claim_id: string;
    line_no: number;
    reading_revision: number;
    raw_text: ClaimLineText;
    claimed_amount: number | null;
    suggested_order_id: string | null;
    matched_order_id: string | null;
    reference_order_id: string | null;
    review_group_id: string | null;
    source_file_id: string | null;
    match_status: 'no_candidate' | 'review_required' | 'matched' | 'zero_charge';
}
export interface DecisionDetails {
    applyId?: string;
    confirmedExactMatch?: boolean;
    noCharge?: boolean;
    importedReview?: boolean;
    legacyLineId?: string;
    linkedCaseId?: string;
    legacyOrderId?: string;
    costDecision?: string;
    tryInAmount?: number;
    separateWork?: {description: string};
    reviewGroupId?: string;
}
export interface ClaimDecision {
    id: string;
    line_id: string;
    decision: DecisionType;
    decided_amount: number | null;
    reason: string;
    details: DecisionDetails;
    decided_at: string;
}

const bucket = 'lab-claim-files';

export async function loadCostPreviewOrders(keys: string[]) {
    const result = new Map<string, { id: string; case_id: string; supplier_id: string | null; status: string | null; production_status: string | null; lab_cost: number | null; cost: number | null; rejected_lab_cost: number | null; issue_state: string | null; is_deleted: boolean | null }>();
    for (let i = 0; i < keys.length; i += 100) {
        const {data, error} = await supabase.from('orders')
            .select('id,case_id,supplier_id,status,production_status,lab_cost,cost,rejected_lab_cost,issue_state,is_deleted').in('id',keys.slice(i,i+100));
        if (error) throw error;
        for (const order of data) result.set(order.id,order);
    }
    return result;
}

export async function loadCostPreviewPayables(keys: string[]) {
    const result: { order_id: string; entity_id: string; adjustment_amount: number | null; net_amount: number; allocated_amount: number; remaining_amount: number; status: string }[] = [];
    for (let i = 0; i < keys.length; i += 100) {
        const {data,error} = await supabase.from('financial_obligations')
            .select('order_id,entity_id,adjustment_amount,net_amount,allocated_amount,remaining_amount,status')
            .in('order_id',keys.slice(i,i+100)).eq('direction','payable').eq('entity_type','external_lab').not('status','in','(void,written_off)');
        if (error) throw error;
        result.push(...data);
    }
    return result;
}

export async function loadOrderPayableAdjustments(keys: string[]): Promise<Map<string, number>> {
    const map = new Map<string, number>();
    if (!keys.length) return map;
    const payables = await loadCostPreviewPayables(keys);
    for (const row of payables) {
        const key = `${row.order_id}:${row.entity_id}`;
        map.set(key, (map.get(key) ?? 0) + (row.adjustment_amount ?? 0));
    }
    return map;
}

export async function loadClaimOrderCosts(orderIds: string[]): Promise<Map<string, number | null>> {
    const [orders, adjustments] = await Promise.all([
        loadCostPreviewOrders(orderIds),
        loadOrderPayableAdjustments(orderIds),
    ]);
    return new Map(orderIds.map(id => {
        const order = orders.get(id);
        const adjustment = order?.supplier_id ? adjustments.get(`${id}:${order.supplier_id}`) ?? 0 : 0;
        return [id, effectiveOrderLabCost(order, adjustment) ?? null];
    }));
}

export async function listClaims(): Promise<Claim[]> {
    const { data, error } = await supabase.from('lab_claims').select('*').order('period', {ascending:false}).order('created_at', {ascending:false});
    if (error) throw error;
    return data;
}

export async function loadDatedClaimOrders({ lab_id, period }: Pick<Claim, 'lab_id' | 'period'>) {
    const nextMonth = new Date(period + 'T00:00:00Z');
    nextMonth.setUTCMonth(nextMonth.getUTCMonth() + 1);
    const { data, error } = await supabase.from('orders').select('id,case_id,patient_name,accounting_delivery_date,lab_cost')
        .eq('supplier_id', lab_id).eq('is_deleted', false)
        .gte('accounting_delivery_date', period).lt('accounting_delivery_date', nextMonth.toISOString().slice(0, 10))
        .order('accounting_delivery_date').order('case_id');
    if (error) throw error;
    return data;
}

async function loadClaimLinesAndDecisions(id: string) {
    const lines: ClaimLine[] = [];
    const pageSize = 500;
    for (let offset = 0; ; offset += pageSize) {
        const { data, error } = await supabase.from('lab_claim_lines').select('*').eq('claim_id', id)
            .order('line_no').order('id').range(offset, offset + pageSize - 1);
        if (error) throw error;
        lines.push(...data);
        if (data.length < pageSize) break;
    }
    const decisions: ClaimDecision[] = [];
    for (let offset = 0; offset < lines.length; offset += 400) {
        const batches = lines.slice(offset, offset + 400);
        const results = await Promise.all([0, 100, 200, 300].filter(start => start < batches.length)
            .map(start => supabase.from('lab_claim_latest_decisions').select('*')
                .in('line_id', batches.slice(start, start + 100).map(line => line.id))));
        for (const result of results) {
            if (result.error) throw result.error;
            decisions.push(...result.data);
        }
    }
    return { lines, decisions };
}

export async function loadClaimReview(id: string) {
    const [review, exceptions, equalLinks] = await Promise.all([
        loadClaimLinesAndDecisions(id),
        supabase.rpc('lab_claim_link_exceptions', {p_claim:id}),
        supabase.rpc('lab_claim_equal_cost_links', {p_claim:id}),
    ]);
    if (exceptions.error) throw exceptions.error;
    if (equalLinks.error) throw equalLinks.error;
    const linkExceptions: ClaimLinkException[] = exceptions.data;
    return { ...review, equalCostLinks: equalLinks.data as string[], linkExceptions };
}

export async function loadClaim(id: string) {
    const [review, files] = await Promise.all([
        loadClaimReview(id),
        supabase.from('lab_claim_files').select('id,storage_path,original_name,mime,sha256,draft_import_warning,draft_imported_at')
            .eq('claim_id', id).order('uploaded_at'),
    ]);
    if (files.error) throw files.error;
    return { ...review, files: files.data as ClaimFile[] };
}

export async function createClaim(labId: string, month: string, total: number | null): Promise<Claim> {
    const { data, error } = await supabase.from('lab_claims').insert({
        lab_id: labId, period: month + '-01', claimed_total: total,
    }).select().single();
    if (error) throw error;
    return data;
}

export async function updateClaimStatus(claimId: string, status: ClaimStatus) {
    const { error } = await supabase.from('lab_claims').update({status}).eq('id', claimId).select('id').single();
    if (error) throw error;
}

export async function signedClaimFile(file: ClaimFile) {
    const { data, error } = await supabase.storage.from(bucket).createSignedUrl(file.storage_path, 300);
    if (error) throw error;
    return data.signedUrl;
}

export async function claimFileHash(file: File) {
    const hash = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
    return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2,'0')).join('');
}

export async function hasClaimFileHash(sha256: string) {
    const {data,error} = await supabase.from('lab_claim_files').select('id').eq('sha256',sha256).limit(1);
    if (error) throw error;
    return data.length>0;
}

export async function uploadClaimFile(claimId: string, file: File) {
    const mime = isClaimCsv(file) ? 'text/csv' : file.type;
    if (!['application/pdf','image/jpeg','image/png','text/csv'].includes(mime) || file.size === 0 || file.size > 20 * 1024 * 1024) {
        throw new Error('استخدم PDF أو CSV أو صورة JPG أو PNG حتى 20 ميجابايت.');
    }
    const sha256 = await claimFileHash(file);
    const existing = await supabase.from('lab_claim_files').select('id').eq('claim_id', claimId).eq('sha256', sha256).maybeSingle();
    if (existing.error) throw existing.error;
    if (existing.data) return existing.data.id;
    const path = claimId + '/' + sha256;
    const upload = await supabase.storage.from(bucket).upload(path, file, {contentType:mime, upsert:false});
    if (upload.error && !('statusCode' in upload.error && String(upload.error.statusCode) === '409')) throw upload.error;
    const { error } = await supabase.from('lab_claim_files').upsert({
        claim_id:claimId, storage_path:path, original_name:file.name, mime, sha256,
    }, { onConflict:'claim_id,sha256', ignoreDuplicates:true });
    if (error) throw error;
    const saved = await supabase.from('lab_claim_files').select('id').eq('claim_id', claimId).eq('sha256', sha256).single();
    if (saved.error) throw saved.error;
    return saved.data.id;
}

export async function downloadClaimFile(file: ClaimFile): Promise<File> {
    const { data, error } = await supabase.storage.from(bucket).download(file.storage_path);
    if (error || !data) throw error ?? new Error('تعذر تنزيل المستند من التخزين.');
    return new File([data], file.original_name, { type: file.mime || data.type });
}

export async function recordClaimDraftLines(
    claim: Claim,
    fileId: string,
    draft: StatementDraft,
    useSerial: boolean,
    warning: string | null,
): Promise<number> {
    const { data, error } = await supabase.rpc('record_lab_claim_draft_document', {
        p_claim: claim.id, p_file: fileId, p_warning: warning,
        p_rows: draft.lines.map((row, index) => ({
            amount: row.charge,
            raw: {
                patientName: row.patient.trim(), service: row.service.trim(), units: row.units,
                date: claimWorkDate(row.date, claim.period), externalReference: useSerial ? row.serial.trim() || undefined : undefined,
                sourceLineNo: row.sourceRow ?? index + 1, sourceSheet: row.sheet, sourceWarning: row.notes || undefined,
                includedTryIn: row.included, voidAtSource: row.crossedOut || undefined, sourceFlag: row.flag || undefined,
                sourceAmountPiasters: row.charge, originalTranscription: row.original,
                sourceOrderReference: row.sourceOrderReference, documentDate: row.documentDate,
                writtenPriceDifference: hasWrittenPriceDifference(row),
                teeth: row.teeth || undefined, importAmounts: { unitPrice: row.unitPrice, gross: row.gross, discount: row.discount },
            },
        })),
    });
    if (error) throw error;
    return Number(data ?? 0);
}

export async function recordClaimDraftDocument(claim: Claim, file: File, draft: StatementDraft, useSerial: boolean, warning: string | null) {
    const id = await uploadClaimFile(claim.id, file);
    return recordClaimDraftLines(claim, id, draft, useSerial, warning);
}

export type ClaimReading = Pick<ClaimLineText, 'patientName' | 'service' | 'date' | 'sourceSheet' | 'externalReference' |
    'teeth' | 'units' | 'unitPricePiasters' | 'sourceWarning' | 'voidAtSource' | 'includedTryIn'>;

export async function saveClaimReading(claimId: string, line: ClaimLine | undefined, reading: ClaimReading,
    amount: number | null, fileId: string | null): Promise<string> {
    const { data, error } = await supabase.rpc('save_lab_claim_reading', {
        p_claim: claimId, p_line: line?.id ?? null, p_file: fileId, p_reading: reading,
        p_amount: amount, p_expected_revision: line?.reading_revision ?? null,
    });
    if (error) throw error;
    return data;
}

export async function linkClaimOrder(line: ClaimLine, orderId: string | null, confirmedLab?: {id: string | null}) {
    const { error } = await supabase.rpc('set_lab_claim_draft_match', {
        p_claim: line.claim_id, p_line: line.id, p_expected_order: line.matched_order_id, p_order: orderId,
        p_confirm_lab: Boolean(confirmedLab), p_confirmed_lab: confirmedLab?.id ?? null,
    });
    if (error) throw error;
}


export async function saveClaimDecision(line: ClaimLine, orderId: string | null, decision: DecisionType,
    amount: number | null, reason: string, details: DecisionDetails, expectedLatest: string | null) {
    const { error } = await supabase.rpc('save_lab_claim_decision',{
        p_line_id:line.id,p_order_id:orderId,p_decision:decision,p_amount:amount,
        p_reason:reason,p_details:details,p_expected_latest:expectedLatest,
    });
    if (error) throw error;
}

export async function groupClaimLines(claimId: string, lineIds: string[]) {
    const { error } = await supabase.from('lab_claim_lines')
        .update({review_group_id:crypto.randomUUID()}).eq('claim_id',claimId).in('id',lineIds);
    if (error) throw error;
}

export interface ExactClaimMatch {
    lineId: string;
    orderId: string | null;
    caseId: string | null;
    noCharge?: boolean;
    patient: string;
    date: string | null;
    amount: number;
    revision: number;
}

export async function previewExactClaimMatches(claimId: string, lineId: string | null): Promise<ExactClaimMatch[]> {
    const {data,error} = await supabase.rpc('preview_lab_claim_exact_matches', {p_claim: claimId, p_line: lineId});
    if (error) throw error;
    return data;
}

export async function confirmExactClaimMatches(claimId: string, lineId: string | null, preview: ExactClaimMatch[]): Promise<number> {
    const {data,error} = await supabase.rpc('confirm_lab_claim_exact_matches', {p_claim: claimId, p_line: lineId, p_preview: preview});
    if (error) throw error;
    return data;
}

export async function refreshClaimMatches(claimId: string) {
    return writeClaimSuggestion(claimId,crypto.randomUUID(),'generate',null,null,null,'مطابقة بنود المستند المستورد');
}

export async function loadClaimMonthOverview(month:string): Promise<MonthLabSummary[]> {
    const {data,error}=await supabase.rpc('lab_claim_month_overview',{p_period:month+'-01'});
    if(error) throw error;
    return data;
}

export type UnclaimedOrderDecisionAction = 'settled_earlier' | 'not_billed_keep' | 'other_month_claim';
export type ClaimOrderAction = 'next_claim'|'add_line'|'zero_preview'|UnclaimedOrderDecisionAction;

export interface ClaimOrderDisposition {
    order_id:string; action:ClaimOrderAction; reason:string; recorded_at:string; actor:string; line_id:string|null;
}
export async function listClaimOrderDispositions(claimId:string):Promise<ClaimOrderDisposition[]> {
    const {data,error}=await supabase.from('lab_claim_order_dispositions')
        .select('order_id,action,reason,recorded_at,actor,line_id').eq('claim_id',claimId).order('recorded_at');
    if(error) throw error;
    return data;
}
export async function planClaimOrder(claimId:string,orderId:string,action:ClaimOrderAction,reason:string,amountPiasters:number|null):Promise<string|null> {
    const {data,error}=await supabase.rpc('plan_unmatched_lab_order',{
        p_claim:claimId,p_order:orderId,p_action:action,p_reason:reason,p_amount_piasters:amountPiasters,
    });
    if(error) throw error;
    return data;
}

export async function decideUnclaimedOrders(
    claimId: string,
    orderIds: string[],
    action: UnclaimedOrderDecisionAction,
    reason = '',
): Promise<number> {
    const { data, error } = await supabase.rpc('decide_unclaimed_lab_orders', {
        p_claim: claimId,
        p_order_ids: orderIds,
        p_action: action,
        p_reason: reason,
    });
    if (error) throw error;
    return Number(data ?? 0);
}

export async function saveClaimNoCharge(line: ClaimLine, reference: string | null, resolve: boolean) {
    const {error} = await supabase.rpc('save_lab_claim_no_charge', {
        p_claim: line.claim_id, p_line: line.id, p_reference: reference, p_resolve: resolve,
    });
    if (error) throw error;
}

export interface OrderClaimLink {
    orderId: string;
    claimId: string;
    labId: string;
    period: string;
    claimStatus: ClaimStatus;
    lineId: string;
    lineNo: number;
    claimedAmount: number | null;
    decidedAmount: number | null;
    decision: DecisionType | null;
}

export async function loadOrderClaimLinks(orderIds: string[], excludeClaimId?: string): Promise<Map<string, OrderClaimLink[]>> {
    const uniqueIds = Array.from(new Set(orderIds.filter(Boolean)));
    const result = new Map<string, OrderClaimLink[]>();
    if (!uniqueIds.length) return result;

    const lineRows: Array<{
        id: string;
        claim_id: string;
        line_no: number;
        claimed_amount: number | null;
        matched_order_id: string | null;
        raw_text: ClaimLineText | null;
    }> = [];

    for (let i = 0; i < uniqueIds.length; i += 100) {
        const query = supabase
            .from('lab_claim_lines')
            .select('id,claim_id,line_no,claimed_amount,matched_order_id,raw_text')
            .in('matched_order_id', uniqueIds.slice(i, i + 100));
        if (excludeClaimId) query.neq('claim_id', excludeClaimId);
        const { data, error } = await query;
        if (error) throw error;
        for (const row of data ?? []) {
            if (!row.matched_order_id) continue;
            if (row.raw_text && typeof row.raw_text === 'object' && row.raw_text.voidAtSource === true) continue;
            lineRows.push(row as (typeof lineRows)[number]);
        }
    }

    if (!lineRows.length) return result;

    const claimIds = Array.from(new Set(lineRows.map((row) => row.claim_id)));
    const lineIds = lineRows.map((row) => row.id);
    const claimsById = new Map<string, { id: string; lab_id: string; period: string; status: ClaimStatus }>();
    const decisionsByLineId = new Map<string, { decision: DecisionType; decided_amount: number | null }>();

    for (let i = 0; i < claimIds.length; i += 100) {
        const { data, error } = await supabase
            .from('lab_claims')
            .select('id,lab_id,period,status')
            .in('id', claimIds.slice(i, i + 100));
        if (error) throw error;
        for (const claim of data ?? []) {
            claimsById.set(claim.id, claim as { id: string; lab_id: string; period: string; status: ClaimStatus });
        }
    }

    for (let i = 0; i < lineIds.length; i += 100) {
        const { data, error } = await supabase
            .from('lab_claim_latest_decisions')
            .select('line_id,decision,decided_amount')
            .in('line_id', lineIds.slice(i, i + 100));
        if (error) throw error;
        for (const dec of data ?? []) {
            decisionsByLineId.set(dec.line_id, {
                decision: dec.decision as DecisionType,
                decided_amount: dec.decided_amount ?? null,
            });
        }
    }

    for (const row of lineRows) {
        const orderId = row.matched_order_id;
        const claim = claimsById.get(row.claim_id);
        if (!orderId || !claim) continue;
        const dec = decisionsByLineId.get(row.id);
        if (dec?.decision === 'reject') continue;

        const entry: OrderClaimLink = {
            orderId,
            claimId: claim.id,
            labId: claim.lab_id,
            period: claim.period,
            claimStatus: claim.status,
            lineId: row.id,
            lineNo: row.line_no,
            claimedAmount: row.claimed_amount ?? null,
            decidedAmount: dec?.decided_amount ?? null,
            decision: dec?.decision ?? null,
        };
        const existing = result.get(orderId) ?? [];
        existing.push(entry);
        result.set(orderId, existing);
    }

    for (const list of result.values()) {
        list.sort((a, b) => b.period.localeCompare(a.period) || a.lineNo - b.lineNo);
    }
    return result;
}
