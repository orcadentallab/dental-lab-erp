import { supabase } from '../../lib/supabase';
import { previewInvoiceMatches, type InvoicePilotCandidate } from '../../lib/invoiceMatchingPreview';
import type { MonthLabSummary } from '../../lib/claimMonthOverview';
import { isClaimCsv } from '../../lib/claimImport/harmonyCsv';
import { billedImportAmount, hasWrittenPriceDifference, claimWorkDate, type ImportLine } from '../../lib/claimImport/model';
import { db } from '../db';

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
    reason: 'duplicate_serial' | 'identity_conflict' | 'equal_amount_without_verified_identity';
};

export interface ClaimSuggestionCandidate {
    orderId:string; caseId:string; score:number; sameLab:boolean; amountDifference:number|null; reasons:string[];
    patient?:string; orderDate?:string; sourceDate?:string|null; labId?:string|null; claimLabId?:string;
    sheetLabId?:string|null; status?:string; issue?:string; units?:number|null; teeth?:string[]; services?:string[]; cost?:number|null;
}
export interface ClaimSuggestionLine {
    lineId:string; lineNo:number; confidence:'high'|'medium'|'low'|'none';
    candidates:ClaimSuggestionCandidate[]; warnings:string[];
    history:{sampleCount:number;usual:number|null;rejected:number;months:number}|null;
}
export interface ClaimSuggestionSnapshot {
    generation:number; generatedAt:string; dismissed:Record<string,number>; lines:ClaimSuggestionLine[];
    unclaimed:{orderId:string;caseId:string;date:string;cost:number|null;carriedForward?:boolean;hasCandidate?:boolean}[];
}

export async function readClaimSuggestions(claimId:string):Promise<ClaimSuggestionSnapshot|null> {
    const {data,error}=await supabase.rpc('get_lab_claim_suggestions',{p_claim:claimId});
    if(error) throw error;
    return data;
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
    raw_text: ClaimLineText;
    claimed_amount: number | null;
    suggested_order_id: string | null;
    matched_order_id: string | null;
    review_group_id: string | null;
    source_file_id: string | null;
    match_status: 'no_candidate' | 'review_required' | 'matched' | 'zero_charge';
}
export interface DecisionDetails {
    applyId?: string;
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
    const result = new Map<string, { id: string; case_id: string; supplier_id: string | null; lab_cost: number | null; cost: number | null; issue_state: string | null; is_deleted: boolean | null }>();
    for (let i = 0; i < keys.length; i += 100) {
        const {data, error} = await supabase.from('orders')
            .select('id,case_id,supplier_id,lab_cost,cost,issue_state,is_deleted').in('id',keys.slice(i,i+100));
        if (error) throw error;
        for (const order of data) result.set(order.id,order);
    }
    return result;
}

export async function loadCostPreviewPayables(keys: string[]) {
    const result: { order_id: string; entity_id: string; net_amount: number; allocated_amount: number; remaining_amount: number; status: string }[] = [];
    for (let i = 0; i < keys.length; i += 100) {
        const {data,error} = await supabase.from('financial_obligations')
            .select('order_id,entity_id,net_amount,allocated_amount,remaining_amount,status')
            .in('order_id',keys.slice(i,i+100)).eq('direction','payable').eq('entity_type','external_lab').neq('status','void');
        if (error) throw error;
        result.push(...data);
    }
    return result;
}
export async function listClaims(): Promise<Claim[]> {
    const { data, error } = await supabase.from('lab_claims').select('*').order('period', {ascending:false}).order('created_at', {ascending:false});
    if (error) throw error;
    return data;
}

export async function loadClaim({ id, lab_id, period }: Pick<Claim, 'id' | 'lab_id' | 'period'>) {
    const nextMonth = new Date(period + 'T00:00:00Z');
    nextMonth.setUTCMonth(nextMonth.getUTCMonth() + 1);
    const [lines, files, datedOrders, exceptions] = await Promise.all([
        supabase.from('lab_claim_lines').select('*').eq('claim_id', id).order('line_no'),
        supabase.from('lab_claim_files').select('id,storage_path,original_name,mime,sha256').eq('claim_id', id).order('uploaded_at'),
        supabase.from('orders').select('id,case_id,patient_name,accounting_delivery_date,lab_cost')
            .eq('supplier_id', lab_id).eq('is_deleted', false)
            .gte('accounting_delivery_date', period).lt('accounting_delivery_date', nextMonth.toISOString().slice(0, 10))
            .order('accounting_delivery_date').order('case_id'),
        supabase.rpc('lab_claim_link_exceptions', {p_claim:id}),
    ]);
    if (lines.error) throw lines.error;
    if (files.error) throw files.error;
    if (datedOrders.error) throw datedOrders.error;
    if (exceptions.error) throw exceptions.error;
    const claimLines: ClaimLine[] = lines.data;
    const decisions: ClaimDecision[] = [];
    for (let i = 0; i < claimLines.length; i += 100) {
        const result = await supabase.from('lab_claim_latest_decisions').select('*').in('line_id', claimLines.slice(i, i + 100).map(line => line.id));
        if (result.error) throw result.error;
        decisions.push(...result.data);
    }
    const claimFiles: ClaimFile[] = files.data;
    const linkExceptions: ClaimLinkException[] = exceptions.data;
    return { lines: claimLines, files: claimFiles, decisions, datedOrders: datedOrders.data, linkExceptions };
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
        throw new Error('استخدم PDF أو JPG أو PNG بحجم أقل من ٢٠ ميجابايت.');
    }
    const sha256 = await claimFileHash(file);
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

export async function importClaimLines(claim: Claim, file: File, total: number, lines: ImportLine[], useSerial: boolean,
    sheetTotals?: Record<string,number|null>) {
    const id = await uploadClaimFile(claim.id, file);
    const args = {p_claim:claim.id, p_file:id, p_total:total, p_rows:lines.map((row,index) => ({
        amount:billedImportAmount(row),
        raw:{
            patientName:row.patient.trim(), service:row.service.trim(), units:row.units,
            date:claimWorkDate(row.date,claim.period), externalReference:useSerial ? row.serial.trim() || undefined : undefined,
            sourceLineNo:row.sourceRow ?? index+1, sourceSheet:row.sheet, sourceWarning:row.notes || undefined,
            includedTryIn:row.included, voidAtSource:row.crossedOut || undefined, sourceFlag:row.flag || undefined,
            sourceAmountPiasters:row.charge, originalTranscription:row.original, lateLine:row.late,
            sourceOrderReference:row.sourceOrderReference, documentDate:row.documentDate,
            writtenPriceDifference:hasWrittenPriceDifference(row),
            teeth:row.teeth || undefined, importAmounts:{unitPrice:row.unitPrice,gross:row.gross,discount:row.discount},
        },
    }))};
    const {error} = await (sheetTotals
        ? supabase.rpc('import_harmony_claim_lines', {...args,p_sheet_totals:sheetTotals})
        : supabase.rpc('import_lab_claim_lines', args));
    if(error) throw error;
}

async function suggest(claim: Claim, raw: ClaimLineText, amount: number | null) {
    const search = raw.patientName?.trim() || '';
    const reference = raw.externalReference?.trim();
    const referenced = reference ? await supabase.from('orders').select('id')
        .eq('external_sheet_supplier_id', claim.lab_id).eq('external_sheet_number', reference) : null;
    if (referenced?.error) throw referenced.error;
    const referenceIds = new Set(referenced?.data?.map(item => item.id) ?? []);
    const [searched, exactOrders] = await Promise.all([
        search.length >= 2 ? db.getOrders(1, 50, {search, supplierId:claim.lab_id, includeArchived:true}) : {data:[]},
        Promise.all([...referenceIds].map(id => db.getOrder(id))),
    ]);
    const candidates = new Map([...searched.data, ...exactOrders].flatMap(order => order ? [[order.id, order] as const] : []));
    const result = previewInvoiceMatches([{
        id:'new',supplierId:claim.lab_id,patientName:raw.patientName ?? null,service:raw.service ?? null,
        units:raw.units ?? null,date:raw.date ?? null,amount,externalReference: reference,includedTryIn: raw.includedTryIn,
    }], Array.from(candidates.values(), order => ({
        id: order.id, caseId: order.caseId, supplierId:order.supplierId ?? '', patientName:order.patientName,
        date:order.accountingDeliveryDate ?? order.actualDeliveryDate ?? order.deliveryDate ?? null, amount:order.labCost ?? null,
        services:order.items.map(item => item.serviceType),
        units:order.items.length === 1 ? order.items[0].teethNumbers.length || null : null,
        deleted:order.isDeleted, issueState:order.issueState, verifiedExternalReferences: reference && referenceIds.has(order.id) ? [reference] : [],
    }))).results[0];
    return { candidates:result.candidates as InvoicePilotCandidate[], status: result.status };
}

export async function addClaimLine(claim: Claim, lineNo: number, raw: ClaimLineText, amount: number | null, fileId: string | null) {
    const result = await suggest(claim, raw, amount);
    const { error } = await supabase.from('lab_claim_lines').insert({
        claim_id:claim.id,line_no:lineNo,raw_text:{...raw,candidates:result.candidates},
        claimed_amount:amount,source_file_id:fileId,suggested_order_id: result.candidates[0]?.orderId ?? null,match_status:result.status,
    });
    if (error) throw error;
}

export async function linkClaimOrder(line: ClaimLine, orderId: string) {
    let mutation=supabase.from('lab_claim_lines').update({matched_order_id:orderId}).eq('id',line.id);
    mutation=line.matched_order_id ? mutation.eq('matched_order_id',line.matched_order_id) : mutation.is('matched_order_id',null);
    const {error}=await mutation.select('id').single();
    if(error) throw error;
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

export async function acceptHighConfidenceMatches(claimId: string): Promise<number> {
    const {data,error} = await supabase.rpc('accept_lab_claim_high_matches',{p_claim:claimId});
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

export type ClaimOrderAction = 'next_claim'|'add_line'|'zero_preview';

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
