import { supabase } from '../../lib/supabase';

export interface LabReconciliationAlert {
    lab_id: string;
    lab_name: string;
    period: string;
    claim_id: string | null;
    uploaded: boolean;
    unmatched_orders: number;
    unmatched_lines: number;
}

export interface CaseOrder {
    id: string;
    case_id: string;
    patient_name: string;
    work_date: string;
    production_status: string | null;
    lab_cost: number | null;
    chargeable: boolean;
    due: number;
    paid: number;
    remaining: number;
    payable_id: string | null;
    payable_remaining: number;
    payment_allocations: { payment_id: string; amount: number }[];
    locked: boolean;
    flagged: boolean | null;
    note: string | null;
}

export interface CasePayment {
    id: string;
    date: string;
    amount: number;
    description: string | null;
    in_period: boolean;
    available: number;
}

export interface CaseReconciliation {
    useClaim: boolean;
    orders: CaseOrder[];
    payments: CasePayment[];
    orderTotal: number;
    paymentTotal: number;
    allocatedTotal: number;
    remainingTotal: number;
}

export type CaseAction = 'flag_unpaid' | 'allocate' | 'cost';
export type CaseScope = { labId: string; month: string; history: boolean };
export type CaseRequest = { order: string; kind: CaseAction; payment: string | null; amount: number | null };
export type LabPaymentReconciliationItem = {
    paymentId: string;
    paymentDate: string;
    obligationId: string;
    orderId: string;
    caseId: string;
    amount: number;
    creditId: string | null;
};

export async function previewLabPaymentReconciliation(labId: string): Promise<LabPaymentReconciliationItem[]> {
    const { data, error } = await supabase.rpc('preview_lab_payment_reconciliation', { p_lab: labId });
    if (error) throw error;
    return data;
}

export async function applyLabPaymentReconciliation(labId: string, plan: LabPaymentReconciliationItem[]) {
    const { error } = await supabase.rpc('apply_lab_payment_reconciliation', { p_lab: labId, p_expected: plan });
    if (error) throw error;
}
export interface CaseActionPreview {
    caseId: string;
    oldLab: number | null;
    newLab: number | null;
    oldCost: number | null;
    newCost: number | null;
    oldDue: number;
    newDue: number;
    paid: number;
    newPaid: number;
    paymentDate: string | null;
    paymentAvailable: number | null;
}

export async function loadReconciliationAlerts(month: string): Promise<LabReconciliationAlert[]> {
    const {data,error} = await supabase.rpc('lab_claim_reconciliation_alerts', {p_through: month + '-01'});
    if (error) throw error;
    return data;
}

export async function loadClaimUploads(month: string): Promise<string[]> {
    const {data,error} = await supabase.rpc('lab_claim_month_uploads', {p_period: month + '-01'});
    if (error) throw error;
    return data;
}

function scopeArgs(scope: CaseScope) {
    return {p_lab: scope.labId, p_period: scope.history ? null : scope.month + '-01', p_history: scope.history};
}

export async function loadCaseReconciliation(scope: CaseScope): Promise<CaseReconciliation> {
    const {data,error} = await supabase.rpc('lab_case_reconciliation', scopeArgs(scope));
    if (error) throw error;
    return data;
}

function actionArgs(scope: CaseScope, request: CaseRequest) {
    return {...scopeArgs(scope), p_order: request.order, p_kind: request.kind, p_payment: request.payment, p_amount: request.amount};
}

export async function previewCaseAction(scope: CaseScope, request: CaseRequest): Promise<CaseActionPreview> {
    const {data,error} = await supabase.rpc('preview_lab_case_action', actionArgs(scope, request));
    if (error) throw error;
    return data;
}

export async function applyCaseAction(scope: CaseScope, request: CaseRequest, preview: CaseActionPreview, key: string, reason: string) {
    const {error} = await supabase.rpc('apply_lab_case_action', {
        ...actionArgs(scope, request), p_preview: preview, p_key: key, p_reason: reason,
    });
    if (error) throw error;
}

export type LabMonthCloseEvent = {
    id: string;
    kind: 'close' | 'reopen';
    reason: string;
    occurred_at: string;
};

export async function loadLabMonthCloseEvent(labId: string, month: string): Promise<LabMonthCloseEvent | null> {
    const { data, error } = await supabase
        .from('lab_month_events')
        .select('id,kind,reason,occurred_at')
        .eq('lab_id', labId)
        .eq('period', month + '-01')
        .in('kind', ['close', 'reopen'])
        .order('occurred_at', { ascending: false })
        .order('id', { ascending: false })
        .limit(1)
        .maybeSingle();
    if (error) throw error;
    return data && data.kind === 'close' ? (data as LabMonthCloseEvent) : null;
}

export async function closeLabReconciliationMonth(labId: string, month: string, key: string, reason: string): Promise<string> {
    const { data, error } = await supabase.rpc('lab_month_action', {
        p_lab: labId,
        p_period: month + '-01',
        p_key: key,
        p_action: 'close',
        p_reason: reason,
        p_data: {},
    });
    if (error) throw error;
    return String(data ?? key);
}

export async function reopenLabReconciliationMonth(
    labId: string,
    month: string,
    key: string,
    closeId: string,
    reason: string,
): Promise<string> {
    const { data, error } = await supabase.rpc('lab_month_action', {
        p_lab: labId,
        p_period: month + '-01',
        p_key: key,
        p_action: 'reopen',
        p_reason: reason,
        p_data: { closeId },
    });
    if (error) throw error;
    return String(data ?? key);
}
