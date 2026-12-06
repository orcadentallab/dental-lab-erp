import { supabase } from '../../lib/supabase';
import type {
    ReconciliationAdjustmentApplication,
    ReconciliationAllocation,
    ReconciliationCredit,
    ReconciliationObligation,
} from '../../lib/supplierAccountReconciliation';

export interface SupplierReconciliationRawData {
    obligations: ReconciliationObligation[];
    allocations: ReconciliationAllocation[];
    credits: ReconciliationCredit[];
    adjustmentApplications: ReconciliationAdjustmentApplication[];
}

const PAGE_SIZE = 1000;

async function fetchPaginated<T>(
    buildQuery: (from: number, to: number) => PromiseLike<{ data: unknown[] | null; error: { message?: string } | null }>
): Promise<T[]> {
    const rows: T[] = [];
    let from = 0;
    while (true) {
        const { data, error } = await buildQuery(from, from + PAGE_SIZE - 1);
        if (error) {
            throw new Error(error.message || 'تعذر تحميل بيانات المطابقة المالية');
        }
        const chunk = (data || []) as T[];
        rows.push(...chunk);
        if (chunk.length < PAGE_SIZE) break;
        from += PAGE_SIZE;
    }
    return rows;
}

export async function loadSupplierReconciliationData(
    supplierId: string
): Promise<SupplierReconciliationRawData> {
    if (!supplierId) {
        return { obligations: [], allocations: [], credits: [], adjustmentApplications: [] };
    }

    const [obligationRows, allocationRows, creditRows, adjAppRows] = await Promise.all([
        fetchPaginated<{
            id: string;
            order_id: string | null;
            adjustment_id: string | null;
            trigger_type: string;
            trigger_date: string;
            gross_amount: number;
            adjustment_amount: number;
            net_amount: number;
            allocated_amount: number;
            remaining_amount: number;
            status: string;
            source: string;
            notes: string | null;
        }>((from, to) =>
            supabase
                .from('financial_obligations')
                .select(
                    'id, order_id, adjustment_id, trigger_type, trigger_date, gross_amount, adjustment_amount, net_amount, allocated_amount, remaining_amount, status, source, notes'
                )
                .eq('entity_type', 'external_lab')
                .eq('entity_id', supplierId)
                .eq('direction', 'payable')
                .not('status', 'in', '(void,written_off)')
                .order('id')
                .range(from, to)
        ),
        fetchPaginated<{
            id: string;
            payment_transaction_id: string;
            obligation_id: string;
            allocated_amount: number;
            allocation_method: string;
            status: string;
            allocated_at: string;
            metadata: { source?: string } | null;
        }>((from, to) =>
            supabase
                .from('payment_allocations')
                .select('id, payment_transaction_id, obligation_id, allocated_amount, allocation_method, status, allocated_at, metadata')
                .eq('entity_type', 'external_lab')
                .eq('entity_id', supplierId)
                .eq('status', 'active')
                .order('id')
                .range(from, to)
        ),
        fetchPaginated<{
            id: string;
            amount: number;
            remaining_amount: number;
            source: string;
            source_transaction_id: string | null;
            source_adjustment_id: string | null;
            source_obligation_id: string | null;
            status: string;
            created_at: string;
            metadata: Record<string, unknown> | null;
        }>((from, to) =>
            supabase
                .from('account_credits')
                .select(
                    'id, amount, remaining_amount, source, source_transaction_id, source_adjustment_id, source_obligation_id, status, created_at, metadata'
                )
                .eq('entity_type', 'external_lab')
                .eq('entity_id', supplierId)
                .in('status', ['active', 'review'])
                .order('id')
                .range(from, to)
        ),
        fetchPaginated<{
            id: string;
            adjustment_id: string | null;
            source_adjustment_id_snapshot: string;
            obligation_id: string;
            applied_amount: number;
            status: string;
            created_at: string;
        }>((from, to) =>
            supabase
                .from('adjustment_obligation_applications')
                .select('id, adjustment_id, source_adjustment_id_snapshot, obligation_id, applied_amount, status, created_at')
                .eq('entity_type', 'external_lab')
                .eq('entity_id', supplierId)
                .eq('status', 'active')
                .order('id')
                .range(from, to)
        ),
    ]);

    return {
        obligations: obligationRows.map((r) => ({
            id: r.id,
            orderId: r.order_id,
            adjustmentId: r.adjustment_id,
            triggerType: r.trigger_type,
            triggerDate: r.trigger_date,
            grossAmount: Number(r.gross_amount) || 0,
            adjustmentAmount: Number(r.adjustment_amount) || 0,
            netAmount: Number(r.net_amount) || 0,
            allocatedAmount: Number(r.allocated_amount) || 0,
            remainingAmount: Number(r.remaining_amount) || 0,
            status: r.status,
            source: r.source,
            notes: r.notes,
        })),
        allocations: allocationRows.map((r) => ({
            id: r.id,
            paymentTransactionId: r.payment_transaction_id,
            obligationId: r.obligation_id,
            allocatedAmount: Number(r.allocated_amount) || 0,
            allocationMethod: r.allocation_method,
            status: r.status,
            allocatedAt: r.allocated_at,
            directed: r.metadata?.source === 'lab_directed_payment',
        })),
        credits: creditRows.map((r) => ({
            id: r.id,
            amount: Number(r.amount) || 0,
            remainingAmount: Number(r.remaining_amount) || 0,
            source: r.source,
            sourceTransactionId: r.source_transaction_id,
            sourceAdjustmentId: r.source_adjustment_id,
            sourceObligationId: r.source_obligation_id,
            status: r.status,
            createdAt: r.created_at,
            metadata: r.metadata || undefined,
        })),
        adjustmentApplications: adjAppRows.map((r) => ({
            id: r.id,
            adjustmentId: r.adjustment_id,
            sourceAdjustmentIdSnapshot: r.source_adjustment_id_snapshot,
            obligationId: r.obligation_id,
            appliedAmount: Number(r.applied_amount) || 0,
            status: r.status,
            createdAt: r.created_at,
        })),
    };
}
