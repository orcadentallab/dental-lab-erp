import { supabase } from '../../lib/supabase';

export interface SupplierPaymentTarget {
    mode: 'general' | 'claim' | 'orders';
    claimId: string;
    orderIds: string[];
    sourceKey: string;
    reuse: number;
}

export interface SupplierPaymentSource {
    payment_id: string;
    credit_id: string | null;
    paid_on: string;
    available: number;
}

export interface SupplierPaymentOptions {
    sources: SupplierPaymentSource[];
    claims: {id: string; period: string; locked: boolean; remaining: number}[];
    orders: {id: string; case_id: string; patient_name: string; work_date: string; remaining: number}[];
}

export interface SupplierPaymentPreview {
    allocations: {id: string; orderId: string | null; label: string; date: string; amount: number; remaining: number}[];
    applied: number;
    reused: number;
    unallocated: number;
    blocked: {label: string; date: string | null; reason: 'locked' | 'missing_delivery'} | null;
}

export function emptySupplierPaymentTarget(claimId = ''): SupplierPaymentTarget {
    return {mode: claimId ? 'claim' : 'general',claimId,orderIds:[],sourceKey:'',reuse:0};
}

export function supplierPaymentSourceKey(source: SupplierPaymentSource) {
    return source.credit_id ?? source.payment_id;
}

export async function loadLabSupplierPaymentOptions(labId: string, sourcesOnly = false): Promise<SupplierPaymentOptions> {
    const {data,error} = await supabase.rpc('lab_supplier_payment_options',{p_lab:labId,p_sources_only:sourcesOnly});
    if (error) throw new Error(error.message);
    return data;
}

export function supplierPaymentArgs(labId: string, cash: number, target: SupplierPaymentTarget, sources: SupplierPaymentSource[]) {
    const source = sources.find(item => supplierPaymentSourceKey(item) === target.sourceKey);
    return {
        p_lab:labId, p_mode:target.mode, p_claim:target.mode==='claim'?target.claimId||null:null,
        p_orders:target.mode==='orders'?target.orderIds:[], p_cash:cash,
        p_source:target.reuse>0?source?.payment_id??null:null,
        p_credit:target.reuse>0?source?.credit_id??null:null, p_reuse:target.reuse,
    };
}

export type SupplierPaymentInput = ReturnType<typeof supplierPaymentArgs> & {
    p_date: string;
    p_cashbox: string | null;
    p_description: string;
    p_fee: number;
};

export async function previewLabSupplierPayment({
    p_lab,p_mode,p_claim,p_orders,p_cash,p_source,p_credit,p_reuse,
}: SupplierPaymentInput): Promise<SupplierPaymentPreview> {
    const {data,error}=await supabase.rpc('preview_lab_supplier_payment',{
        p_lab,p_mode,p_claim,p_orders,p_cash,p_source,p_credit,p_reuse,
    });
    if (error) throw new Error(error.message);
    return data;
}

export async function recordLabSupplierPayment(key: string, input: SupplierPaymentInput, preview: SupplierPaymentPreview) {
    const {error}=await supabase.rpc('record_lab_supplier_payment',{p_key:key,...input,p_preview:preview});
    if (error) throw new Error(error.message);
}
