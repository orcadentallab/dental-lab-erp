// Database types matching Supabase schema (snake_case)
// These represent the actual database column names

export interface DbDoctor {
    requires_design_approval?: boolean;
    id: string;
    name: string;
    phone: string;
    phone2?: string | null;
    contact_phones?: import('../../lib/doctorContacts').DoctorContactPhone[];
    address: string;
    shipping_area?: string | null;
    doctor_code: string;
    merged_into?: string | null;
    representative_name: string;
    representative_id?: string | null;
    custom_prices?: Record<string, number> | null; // JSONB
    is_center?: boolean;
    parent_id?: string | null;
    has_branches?: boolean;
    branches?: { id: string; name: string; address: string; phone: string; shippingArea?: string }[] | null;
    lab_instructions?: string | null;
    created_at: string;
    updated_at: string;
}

export interface DbOrderItem {
    serviceType: string;
    teethNumbers: string[];
    price: number;
    shade?: string;
}

export interface DbOrderComment {
    id: string;
    text: string;
    userId: string;
    userName: string;
    createdAt: string;
}

export interface DbOrderFeedback {
    rating: number;
    issues: string[];
    rootCause?: 'Lab' | 'Doctor' | 'Scan' | 'Communication';
    notes?: string;
    createdAt: string;
}

export interface DbOrder {
    quoted_shipping_fee?: number | null;
    id: string;
    case_id: string;
    external_sheet_number?: string | null;
    external_sheet_supplier_id?: string | null;
    doctor_id: string;
    branch_name?: string | null;
    delivery_address?: string | null;
    patient_name: string;
    items: DbOrderItem[];
    discount: number;
    total_price: number;
    shade: string;
    status: 'Pending' | 'In Progress' | 'Completed' | 'Delivered' | 'New Case' | 'Under Design' | 'Waiting Dr Approval' | 'Under Production' | 'Try In' | 'Try In Approved' | 'Ready' | 'Returned for Adjustments' | 'Rejected' | 'Doctor Rejected' | 'Lab Rejected' | 'Cancelled' | 'Pending Review';
    delivery_date: string;
    cost: number;
    manual_cost?: number | null;
    lab_cost?: number;
    designer_cost?: number;
    stl_url?: string | null;
    images_url?: string | null;
    supplier_id?: string | null;
    instructions?: string | null;
    priority: 'Normal' | 'Urgent';
    delivery_type?: 'Final' | 'TryIn' | null;
    needs_design_review: boolean;
    technician_status?: 'Pending' | 'Approved' | 'Rejected' | 'NeedDetails' | 'PMMA_First' | null;
    is_urgent?: boolean;
    comments: DbOrderComment[];
    representative_id?: string | null;
    is_registered: boolean;
    workflow_type?: 'full' | 'split' | null;
    designer_id?: string | null;
    design_url?: string | null;
    design_status?: 'pending' | 'accepted' | 'in_progress' | 'waiting_approval' | 'completed' | 'returned' | null;
    design_price?: number | null;
    manual_design_price?: number | null;
    accounting_delivery_date?: string | null;
    actual_delivery_date?: string | null;
    design_submitted_at?: string | null;
    first_delivered_at?: string | null;
    first_delivered_source?: 'direct_transition' | 'order_event' | 'status_history' | 'actual_delivery_date' | 'accounting_snapshot_inferred' | 'manual_review' | null;
    legacy_delivery_confirmed?: boolean;
    accounting_review_cycle_id?: string | null;
    feedback?: DbOrderFeedback | null;
    is_redo: boolean;
    original_order_id?: string | null;
    status_history?: {
        status: string;
        enteredAt: string;
        exitedAt?: string;
        durationMinutes?: number;
    }[] | null;
    created_at: string;
    updated_at: string;
    is_archived?: boolean;
    is_deleted?: boolean;
    rejected_lab_cost?: number | null;
    rejected_designer_cost?: number | null;
    rejection_doctor_decision?: 'decide_later' | 'full_price' | 'zero' | 'custom_amount' | null;
    rejected_doctor_amount?: number | null;
    rejection_financial_review_status?: 'pending' | 'resolved' | null;
    rejected_lab_cost_status?: 'pending' | 'resolved' | 'not_applicable' | null;
    rejected_designer_cost_status?: 'pending' | 'resolved' | 'not_applicable' | null;
    // WF-1: shadow workflow columns (added by migration 086).
    production_status?: 'not_started' | 'designing' | 'in_production' | 'try_in_ready' | 'waiting_doctor' | 'finalization' | 'final_ready' | 'final_delivered';
    issue_state?: 'none' | 'returned' | 'rejected' | 'cancelled' | 'redo' | 'doctor_rejected' | 'lab_rejected';
    intake_state?: 'pending_review' | 'accepted';
    route_override_id?: string | null;
}

export interface DbTransaction {
    id: string;
    type: 'income' | 'expense';
    amount: number;
    category: string;
    date: string;
    description: string;
    entity_id?: string | null;
    entity_type?: 'doctor' | 'supplier' | 'general' | 'designer' | 'representative' | null;
    is_registered: boolean;
    is_approved?: boolean;
    status?: 'pending' | 'approved' | 'rejected' | 'settled';
    effective_date?: string | null;
    cashbox_id?: string | null;
    linked_transaction_id?: string | null;
    is_system_generated_fee?: boolean;
    created_at: string;
    updated_at: string;
}

// Insert types (without generated fields)
export type DbDoctorInsert = Omit<DbDoctor, 'id' | 'created_at' | 'updated_at'>;
export type DbOrderInsert = Omit<DbOrder, 'id' | 'created_at' | 'updated_at'>;
export type DbTransactionInsert = Omit<DbTransaction, 'id' | 'created_at' | 'updated_at'>;

// Update types (all fields optional except id)
export type DbDoctorUpdate = Partial<Omit<DbDoctor, 'id' | 'created_at' | 'updated_at'>>;
export type DbOrderUpdate = Partial<Omit<DbOrder, 'id' | 'created_at' | 'updated_at'>>;
export type DbTransactionUpdate = Partial<Omit<DbTransaction, 'id' | 'created_at' | 'updated_at'>>;

export interface DbService {
    id: string;
    is_active?: boolean;
    catalog_route_id?: string | null;
    catalog_try_in_route_id?: string | null;
    catalog_route_kind?: 'production' | 'add_on' | 'logistics' | null;
    name: string;
    selling_price: number;
    cost_price: number;
    designer_price?: number | null; // Default designer cost per unit (0 = not billed to designer)
    milling_price?: number | null;
    created_at: string;
    updated_at: string;
}

export interface DbSupplier {
    id: string;
    name: string;
    supplier_code?: string | null;
    username?: string | null;
    phone: string;
    is_active?: boolean | null;
    supplier_type?: 'external_lab' | 'material_vendor' | 'courier' | null;
    custom_prices?: Record<string, number> | null; // JSONB
    milling_prices?: Record<string, number> | null; // JSONB
    redo_cost_percentage?: number | null;
    created_at: string;
    updated_at: string;
}

export interface DbUser {
    id: string;
    auth_id?: string | null;
    username: string;
    email: string | null;
    // password removed - using Supabase Auth only
    role: 'admin' | 'lab' | 'technician' | 'production_manager' | 'coordinator'
        | 'representative' | 'accountant' | 'designer' | 'doctor';
    name: string;
    entity_id?: string | null;
    base_salary?: number | null;
    unit_rate?: number | null;
    designer_service_prices?: Record<string, number> | null; // JSONB: serviceName -> price per unit override
    custom_permissions?: Record<string, boolean> | null; // JSONB
    is_active?: boolean | null;
    deactivated_at?: string | null;
    created_at: string;
    updated_at: string;
    employee_type?: 'sales_rep' | 'accountant' | 'admin' | 'other' | null;
}

export type DbServiceInsert = Omit<DbService, 'id' | 'created_at' | 'updated_at'>;
export type DbServiceUpdate = Partial<Omit<DbService, 'id' | 'created_at' | 'updated_at'>>;

export type DbSupplierInsert = Omit<DbSupplier, 'id' | 'created_at' | 'updated_at'>;
export type DbSupplierUpdate = Partial<Omit<DbSupplier, 'id' | 'created_at' | 'updated_at'>>;

// Normalized Tables
export interface DbOrderItemRow {
    id: string;
    order_id: string;
    product_type: string;
    teeth_numbers: string[]; // JSONB in DB
    shade?: string | null;
    price: number;
    count: number;
    created_at: string;
}

export interface DbOrderCommentRow {
    id: string;
    order_id: string;
    user_id?: string | null;
    user_name?: string | null;
    content: string;
    created_at: string;
}

export type DbOrderItemRowInsert = Omit<DbOrderItemRow, 'id' | 'created_at'>;
export type DbOrderCommentRowInsert = Omit<DbOrderCommentRow, 'id' | 'created_at'>;

export type DbUserInsert = Omit<DbUser, 'id' | 'created_at' | 'updated_at'>;
export type DbUserUpdate = Partial<Omit<DbUser, 'id' | 'created_at' | 'updated_at'>>;

export interface DbEmployeeAdvance {
    id: string;
    employee_id: string;
    amount: number;
    reason: string;
    date: string;
    status: 'pending' | 'settled';
    created_by?: string | null;
    created_at: string;
}

export type DbEmployeeAdvanceInsert = Omit<DbEmployeeAdvance, 'id' | 'created_at'>;
export type DbEmployeeAdvanceUpdate = Partial<Omit<DbEmployeeAdvance, 'id' | 'created_at'>>;

export interface DbEmployeeCustody {
    id: string;
    employee_id: string;
    description: string;
    amount?: number | null;
    item?: string | null;
    date_given: string;
    date_returned?: string | null;
    status: 'open' | 'closed';
    notes?: string | null;
    created_by?: string | null;
    created_at: string;
}

export type DbEmployeeCustodyInsert = Omit<DbEmployeeCustody, 'id' | 'created_at'>;
export type DbEmployeeCustodyUpdate = Partial<Omit<DbEmployeeCustody, 'id' | 'created_at'>>;

export interface DbEmployeeCommission {
    id: string;
    employee_id: string;
    amount: number;
    date: string;
    period: string; // YYYY-MM
    note?: string | null;
    created_by?: string | null;
    created_at: string;
}

export type DbEmployeeCommissionInsert = Omit<DbEmployeeCommission, 'id' | 'created_at'>;
export type DbEmployeeCommissionUpdate = Partial<Omit<DbEmployeeCommission, 'id' | 'created_at'>>;
