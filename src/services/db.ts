export interface DoctorBranch {
    id: string;
    name: string;
    address: string;
    phone: string;
    shippingArea?: string;
}

export interface Doctor {
    requiresDesignApproval?: boolean;
    id: string;
    name: string;
    phone: string;
    phone2?: string;
    address: string;
    shippingArea?: string;
    doctorCode: string; // e.g., 'DR01'
    mergedInto?: string;
    representativeName: string;
    representativeId?: string; // Link to User.id
    customPrices?: Record<string, number>; // serviceName -> special sellingPrice
    isCenter?: boolean; // True if Medical Center
    parentId?: string; // Link to parent Medical Center
    hasBranches?: boolean; // True if doctor/center has branches
    branches?: DoctorBranch[];
    labInstructions?: string;
}

export interface ServiceFamily {
    id: string;
    nameAr: string;
    nameEn?: string;
    description?: string;
    color?: string; // e.g., 'emerald', 'blue', 'indigo', 'amber', 'purple', 'rose', 'slate'
    defaultServiceId?: string | null;
    defaultRouteId?: string | null;
    sortOrder?: number;
    createdAt?: string;
}

/**
 * Family label for ANALYTICS surfaces only.
 *
 * Reports are read in English; the catalogue is maintained in Arabic. So the
 * reporting screens resolve the name through here, while order entry, the
 * route editor and the services page keep showing nameAr directly.
 *
 * nameEn is optional, so the Arabic name is the fallback — an empty label in
 * a report reads as a broken query rather than as an unfilled field. Mirrors
 * the COALESCE chain in get_top_families_privileged_20260826 exactly, so the
 * card and the tables never disagree about what a family is called.
 */
export function getFamilyAnalyticsName(
    family: ServiceFamily | undefined | null,
    fallback: string
): string {
    if (!family) return fallback;
    return family.nameEn?.trim() || family.nameAr || fallback;
}

export type CreateServiceFamilyPayload = {
    nameAr: string;
    nameEn?: string;
    description?: string;
    color?: string;
    defaultServiceId?: string | null;
    defaultRouteId?: string | null;
};

export type UpdateServiceFamilyPayload = Partial<{
    nameAr: string;
    nameEn: string | null;
    description: string | null;
    color: string;
    defaultServiceId: string | null;
    defaultRouteId: string | null;
    sortOrder: number;
}>;

export interface Service {
    id: string;
    isActive?: boolean;
    catalogRouteId?: string | null;
    catalogTryInRouteId?: string | null;
    catalogRouteKind?: 'production' | 'add_on' | 'logistics' | null;
    familyId?: string | null;
    name: string;
    sellingPrice: number;
    costPrice: number;
    designerPrice?: number; // Default designer cost per unit (0 = not billed to designer)
    millingPrice?: number; // Default milling price (can be overridden per supplier)
    sortOrder?: number; // Manual display order
    routeId?: string | null;
}

export interface AccountingOrderSnapshot {
    status: string;
    saleAmount: number;
    labCost: number;
    designCost: number;
    doctorId?: string | null;
    supplierId?: string | null;
    designerId?: string | null;
    discount: number;
}

export type AccountingReviewType = 'new' | 'change' | 'cancellation';

/** Item kinds the dashboard review centre can mark as reviewed (per user, stored in DB). */
export type DashboardReviewItemType = 'comment' | 'order_edit';

export interface Transaction {
    id: string;
    type: 'income' | 'expense';
    amount: number;
    category: string;
    date: string;
    description: string;
    entityId?: string; // Doctor or Supplier ID
    entityType?: 'doctor' | 'supplier' | 'general' | 'designer' | 'representative';
    isRegistered?: boolean; // Flag for Accountant (Bibocad)
    needsAccountingReregistration?: boolean;
    isApproved?: boolean; // Flag for individual expense approval (DEPRECATED: Use status)
    status?: 'pending' | 'approved' | 'rejected' | 'settled'; // New Status Field
    effectiveDate?: string;
    cashboxId?: string;
    linkedTransactionId?: string;
    isSystemGeneratedFee?: boolean;
    createdAt?: string;
}

export type CashboxType = 'cash' | 'bank' | 'wallet' | 'other';

export interface Cashbox {
    id: string;
    name: string;
    type: CashboxType;
    openingBalance: number;
    openingDate: string;
    isActive: boolean;
    feeEnabled: boolean;
    feePercentage: number;
    feeMinAmount: number;
    feeMaxAmount?: number | null;
    isSaving: boolean;
    createdAt?: string;
    updatedAt?: string;
}

export interface CashboxTransfer {
    id: string;
    fromCashboxId: string;
    toCashboxId: string;
    amount: number;
    date: string;
    description?: string | null;
    createdBy?: string | null;
    createdAt?: string;
}

export interface CashboxReconciliation {
    id: string;
    cashboxId: string;
    expectedBalance: number;
    actualBalance: number;
    difference: number;
    date: string;
    notes?: string | null;
    createdBy?: string | null;
    createdAt?: string;
}

export interface Supplier {
    id: string;
    name: string;
    supplierCode?: string;
    username?: string; // optional legacy login
    phone: string;
    isActive?: boolean;
    supplierType?: 'external_lab' | 'material_vendor' | 'courier';
    customPrices?: Record<string, number>; // serviceName -> costPrice
    millingPrices?: Record<string, number>; // serviceName -> millingOnlyPrice
    redoCostPercentage?: number; // 0 to 100 (Percentage of cost covered by us during redo)
}

export interface User {
    id: string;
    username: string;
    email?: string;
    // password removed - using Supabase Auth only
    role: 'admin' | 'lab' | 'technician' | 'production_manager' | 'coordinator'
        | 'representative' | 'accountant' | 'designer' | 'doctor';
    name: string;
    entityId?: string;
    // Payroll Info (for Representatives)
    baseSalary?: number;
    // For Designers
    unitRate?: number; // Global fallback rate per unit
    designerServicePrices?: Record<string, number>; // Per-service price override (serviceName -> price per unit)
    // Link to Supabase Auth (required)
    auth_id?: string;
    // Custom permissions override (set by Super Admin)
    customPermissions?: Record<string, boolean>;
    isActive?: boolean;
    deactivatedAt?: string;
    employeeType?: 'sales_rep' | 'accountant' | 'admin' | 'other';
}

export interface EmployeeAdvance {
    id: string;
    employeeId: string;
    amount: number;
    reason: string;
    date: string;
    status: 'pending' | 'settled';
    createdBy?: string | null;
    createdAt?: string;
}

export interface EmployeeCustody {
    id: string;
    employeeId: string;
    description: string;
    amount?: number | null;
    item?: string | null;
    dateGiven: string;
    dateReturned?: string | null;
    status: 'open' | 'closed';
    notes?: string | null;
    createdBy?: string | null;
    createdAt?: string;
}

export interface EmployeeCommission {
    id: string;
    employeeId: string;
    amount: number;
    date: string;
    period: string; // YYYY-MM
    note?: string | null;
    createdBy?: string | null;
    createdAt?: string;
}


export interface Expense {
    id: string;
    userId: string; // Link to Representative
    amount: number;
    description: string;
    date: string;
    status: 'Pending' | 'Approved' | 'Rejected';
    notes?: string; // Admin notes
    category?: string; // New: To match general finance categories
    isSettled?: boolean; // New: To track if it has been paid out
}

export interface OrderItem {
    serviceType: string;
    teethNumbers: string[];
    price: number;
    shade?: string;
}

export interface Order {
    quotedShippingFee?: number | null;
    id: string; // Internal ID
    caseId: string; // Generated ID
    externalSheetNumber?: string;
    externalSheetSupplierId?: string;
    doctorId: string;
    branchName?: string; // Selected branch for this order
    patientName: string;
    items: OrderItem[];
    discount: number;
    totalPrice: number;
    shade: string;
    status: 'Pending' | 'In Progress' | 'Completed' | 'Delivered' | 'New Case' | 'Under Design' | 'Waiting Dr Approval' | 'Under Production' | 'Try In' | 'Try In Approved' | 'Ready' | 'Returned for Adjustments' | 'Rejected' | 'Doctor Rejected' | 'Lab Rejected' | 'Cancelled' | 'Pending Review';
    deliveryDate: string;
    cost: number;
    manualCost?: number | null;
    // Stored components of cost since 20260907000000: cost = labCost + designerCost.
    labCost?: number;
    designerCost?: number;
    stlUrl?: string; // stlUrl / scanUrl
    imagesUrl?: string; // Photos URL
    supplierId?: string; // Optional: Assigned External Lab
    createdAt: string;

    // External Lab Fields
    external_lab_status?: string;
    external_lab_notes?: string;

    // New Fields
    instructions?: string;
    priority: 'Normal' | 'Urgent';
    deliveryType?: 'Final' | 'TryIn';
    needsDesignReview?: boolean;
    technicianStatus?: 'Pending' | 'Approved' | 'Rejected' | 'NeedDetails' | 'PMMA_First';
    comments?: {
        id: string;
        text: string;
        userId: string;
        userName: string;
        createdAt: string;
        mentionedUserIds?: string[];
    }[];
    representativeId?: string; // Linked Representative
    isRegistered?: boolean; // Flag for Accountant (Bibocad)
    needsAccountingReregistration?: boolean;
    // Historical zero-impact entries that must not appear in the accounting
    // registration queue/history. The order itself remains fully available.
    excludeFromAccountingRegistration?: boolean;
    accountingSnapshot?: AccountingOrderSnapshot | null;
    accountingPreviousSnapshot?: AccountingOrderSnapshot | null;
    accountingRegisteredAt?: string | null;
    accountingReviewedBy?: string | null;
    accountingLastReviewType?: AccountingReviewType | null;
    accountingReviewCycleId?: string | null;

    // Split Workflow Fields
    workflowType?: 'full' | 'split';
    millingOnly?: boolean; // True if order is milling only
    designerId?: string;
    designStatus?: 'pending' | 'accepted' | 'in_progress' | 'waiting_approval' | 'completed' | 'returned';
    designPrice?: number; // Snapshot of cost
    manualDesignPrice?: number | null; // Admin override for designPrice
    designUrl?: string | null; // Design Link (STL/Zip)
    designRevisionId?: string; // Current saved link/upload revision.
    doctorWaitReason?: string;
    supplierDesignInstruction?: {paragraph:string;version?:number};

    // QA & Delivery Tracking
    accountingDeliveryDate?: string;
    actualDeliveryDate?: string; // When status becomes Delivered
    designSubmittedAt?: string | null; // Internal designer -> lab handoff
    firstDeliveredAt?: string | null; // First final delivery to the doctor
    firstDeliveredSource?: 'direct_transition' | 'order_event' | 'status_history' | 'actual_delivery_date' | 'accounting_snapshot_inferred' | 'manual_review' | null;
    legacyDeliveryConfirmed?: boolean; // Reviewed historical delivery with no trustworthy exact date
    feedback?: {
        rating: number; // 1-5
        issues: string[]; // ['Shade', 'Fitting', 'Bite', 'Material', 'Late', 'Other']
        rootCause?: 'Lab' | 'Doctor' | 'Scan' | 'Communication';
        notes?: string;
        createdAt: string;
    };
    isUrgent?: boolean;
    isRedo?: boolean;
    isArchived?: boolean;
    isDeleted?: boolean;
    originalOrderId?: string; // If this is a redo of another order

    // Status History for Time Tracking
    statusHistory?: {
        status: string;
        enteredAt: string; // ISO timestamp
        exitedAt?: string; // ISO timestamp
        durationMinutes?: number;
    }[];
    rejectedLabCost?: number;
    rejectedDesignerCost?: number;
    rejectionDoctorDecision?: import('../constants/rejectionFinancialDecision').RejectionDoctorDecision;
    rejectedDoctorAmount?: number | null;
    rejectionFinancialReviewStatus?: import('../constants/rejectionFinancialDecision').RejectionFinancialReviewStatus;
    rejectedLabCostStatus?: import('../constants/rejectionFinancialDecision').RejectionPartyCostStatus;
    rejectedDesignerCostStatus?: import('../constants/rejectionFinancialDecision').RejectionPartyCostStatus;
    // WF-1: shadow workflow columns. Optional for backwards-compat with all
    // existing call sites; finance logic does not depend on these yet.
    productionStatus?: 'not_started' | 'designing' | 'in_production' | 'try_in_ready' | 'waiting_doctor' | 'finalization' | 'final_ready' | 'final_delivered';
    issueState?: 'none' | 'returned' | 'rejected' | 'cancelled' | 'redo' | 'doctor_rejected' | 'lab_rejected';
    intakeState?: 'pending_review' | 'accepted';
    routeOverrideId?: string | null;
}

export interface DoctorOrderSummary {
    id: string;
    hasTryIn?: boolean;
    doctorId?: string;
    doctorName?: string;
    stageLabel?: string;
    stlUrl?: string;
    imagesUrl?: string;
    pickupStatus?: string;
    shipmentStatus?: string;
    caseId: string;
    patientName: string;
    deliveryDate: string;
    productionStatus: NonNullable<Order['productionStatus']>;
    issueState: NonNullable<Order['issueState']>;
    totalPrice: number;
    feedback?: Order['feedback'];
    createdAt: string;
}

export interface AccountingReviewChange {
    id: string;
    orderId: string;
    reviewCycleId: string;
    sequenceNo: number;
    eventType: string;
    changedFields: Record<string, unknown>;
    createdAt: string;
    reviewedAt?: string | null;
}

export interface OrderHistoryEntry {
    id: string;
    order_id: string;
    user_id?: string | null;
    user_name: string;
    action_type: string;
    details: string;
    created_at: string;
    changes?: Record<string, { old: unknown; new: unknown }> | null;
}

export interface OrderEvent {
    id: string;
    orderId: string;
    eventType: string;
    oldValue?: string | null;
    newValue?: string | null;
    changedBy?: string | null;
    actorRole?: string | null;
    changedAt: string;
    reason?: string | null;
    notes?: string | null;
    severity: 'info' | 'warning' | 'critical';
    responsibilityParty?: string | null;
    approvalStatus: 'none' | 'pending' | 'approved' | 'rejected';
    approvedBy?: string | null;
    approvedAt?: string | null;
    financialImpact?: number | null;
    relatedTransactionId?: string | null;
    relatedAdjustmentId?: string | null;
    relatedAllocationId?: string | null;
    relatedIssueId?: string | null;
    metadata: Record<string, unknown>;
    createdAt: string;
}

export interface OrderIssue {
    id: string;
    orderId: string;
    issueType: 'returned' | 'rejected' | 'cancelled' | 'redo' | 'doctor_rejected' | 'lab_rejected';
    /**
     * One of the 14 codes in src/constants/issueCauses.ts. The previous 6
     * buckets (lab/doctor/scan/design/communication/other) were converted by
     * migration 20260816000000 and are now rejected by a CHECK constraint.
     */
    causeCategory: string;
    /** Production stage held responsible. Absent on rows logged before 20260816000000. */
    responsibleStage?: string | null;
    notes?: string;
    reporterId?: string;
    reporterName?: string;
    resolvedAt?: string;
    resolutionNotes?: string;
    createdAt: string;
    /** Cause before the last correction, or before the 14-code conversion. */
    previousCauseCategory?: string | null;
    correctedAt?: string | null;
    correctionReason?: string | null;
    /** Logged by mistake. Excluded from statistics; never hard-deleted. */
    isVoided?: boolean;
    order?: Order;
    /**
     * For `issueType === 'redo'` only: the replacement case actually created
     * from this rejection, if one exists yet. `order_issues.order_id` always
     * points at the original order (rule 0-C), never at this replacement, so
     * it can't be read off `order` above.
     */
    redoOrder?: { id: string; caseId: string | null } | null;
}

export interface EntityBillingSettings {
    id?: string;
    entityType: 'doctor' | 'external_lab' | 'designer';
    entityId: string;
    billingMode: 'per_order' | 'monthly_cycle';
    billingDay?: number | null;
    perOrderDueDays: number;
    paymentTermsNotes?: string | null;
    autoApplyCredit: boolean;
    /**
     * Credit ceiling in EGP. `null` means no ceiling.
     *
     * Display-only: nothing blocks order creation on this value, and nothing
     * may start doing so without an explicit owner decision. Mirrors
     * `EntityBillingSettings` in constants/billingSettings.ts — keep both in
     * step.
     */
    creditLimit?: number | null;
    /** Balance at which new work should stop. `null` means never stop. Display-only, same rule. */
    stopWorkThreshold?: number | null;
    createdAt?: string;
    updatedAt?: string;
}

export interface FinancialObligation {
    id: string;
    orderId: string | null;
    entityType: 'doctor' | 'external_lab' | 'designer';
    entityId: string;
    direction: 'receivable' | 'payable';
    triggerType:
        | 'doctor_delivered'
        | 'external_lab_ready'
        | 'external_lab_issue_settlement'
        | 'designer_approved'
        | 'designer_issue_settlement'
        | 'manual_adjustment'
        | 'external_stage_returned';
    triggerStatus?: string | null;
    triggerDate: string;
    dueDate: string;
    grossAmount: number;
    adjustmentAmount: number;
    netAmount: number;
    allocatedAmount: number;
    remainingAmount: number;
    status: 'unpaid' | 'partially_paid' | 'paid' | 'void' | 'written_off';
    source: 'order' | 'remake' | 'adjustment' | 'backfill';
    notes?: string | null;
    metadata: Record<string, unknown>;
    createdBy?: string | null;
    createdAt: string;
    updatedAt: string;
}

export interface FinancialObligationsReviewParams {
    page?: number;
    pageSize?: number;
    entityType?: 'all' | FinancialObligation['entityType'];
    direction?: 'all' | FinancialObligation['direction'];
    status?: 'all' | FinancialObligation['status'];
    triggerType?: 'all' | FinancialObligation['triggerType'];
    createdFrom?: string;
    createdTo?: string;
    search?: string;
}

export interface FinancialObligationReviewItem extends FinancialObligation {
    caseId?: string | null;
    patientName?: string | null;
    entityName?: string | null;
}

export interface FinancialObligationsReviewResult {
    data: FinancialObligationReviewItem[];
    count: number;
    page: number;
    pageSize: number;
}

export interface AllocationPreviewParams {
    entityType: 'doctor' | 'external_lab';
    entityId: string;
    direction: 'receivable' | 'payable';
    amount: number;
    paymentDate?: string;
    mode?: 'fifo';
    includeNotDue?: boolean;
    transactionId?: string;
}

export interface AllocationPreviewItem {
    obligationId: string;
    orderId: string;
    caseId?: string | null;
    patientName?: string | null;
    triggerType: FinancialObligation['triggerType'];
    dueDate: string;
    triggerDate: string;
    netAmount: number;
    alreadyAllocatedAmount: number;
    currentRemainingAmount: number;
    previewAllocatedAmount: number;
    previewRemainingAmountAfter: number;
}

export interface AllocationPreviewResult {
    entityType: AllocationPreviewParams['entityType'];
    entityId: string;
    direction: AllocationPreviewParams['direction'];
    amount: number;
    mode: 'fifo';
    transactionId?: string | null;
    allocationPlan: AllocationPreviewItem[];
    totalAllocated: number;
    unallocatedAmount: number;
    creditPreviewAmount: number;
    warnings: string[];
}

export interface HistoricalObligationsPreviewParams {
    entityType?: 'all' | 'doctor' | 'external_lab';
    rowType?: 'all' | 'missing_obligation' | 'missing_data_warning';
    dateFrom?: string;
    dateTo?: string;
    search?: string;
    page?: number;
    pageSize?: number;
}

export interface HistoricalObligationPreviewRow {
    rowType: 'missing_obligation' | 'missing_data_warning';
    entityType: 'doctor' | 'external_lab' | 'designer' | null;
    reason:
        | 'missing_doctor_receivable'
        | 'missing_external_lab_payable'
        | 'missing_external_lab_issue_settlement'
        | 'doctor_receivable_missing_doctor'
        | 'doctor_receivable_zero_or_missing_amount'
        | 'external_lab_payable_missing_supplier'
        | 'external_lab_payable_zero_or_missing_cost'
        | 'try_in_ready_excluded'
        | 'issue_settlement_missing_admin_amount'
        | 'issue_settlement_missing_supplier'
        | 'issue_status_excluded';
    orderId: string;
    caseId: string;
    patientName: string;
    status: string;
    deliveryType?: string | null;
    doctorId?: string | null;
    doctorName?: string | null;
    supplierId?: string | null;
    supplierName?: string | null;
    amount: number;
    cost?: number | null;
    manualCost?: number | null;
    defaultCost?: number | null;
    costSource?: 'manual' | 'default' | 'legacy_manual_inferred' | 'unknown';
    date: string;
    dateBasis: 'actualDeliveryDate' | 'deliveryDate' | 'createdAt';
}

export interface HistoricalObligationsPreviewResult {
    rows: HistoricalObligationPreviewRow[];
    counts: {
        missingDoctorReceivables: number;
        missingExternalLabPayables: number;
        missingIssueSettlementPayables: number;
        warnings: number;
        total: number;
    };
    page: number;
    pageSize: number;
    limitation: string;
}

export interface HistoricalObligationsBackfillBatchParams extends HistoricalObligationsPreviewParams {
    reason?: 'all' | 'missing_doctor_receivable' | 'missing_external_lab_payable' | 'missing_external_lab_issue_settlement';
    dryRun?: boolean;
    actorRole?: string | null;
    createdBy?: string | null;
}

export interface HistoricalObligationsBackfillActionRow {
    orderId: string;
    caseId: string;
    patientName: string;
    reason: HistoricalObligationPreviewRow['reason'];
    action: 'would_create' | 'created' | 'skipped_duplicate' | 'warning' | 'error';
    obligationId?: string;
    amount?: number;
    entityType?: HistoricalObligationPreviewRow['entityType'];
    entityId?: string | null;
    triggerType?: FinancialObligation['triggerType'];
    error?: string;
}

export interface HistoricalObligationsBackfillBatchResult {
    processed: number;
    createdDoctorReceivables: { count: number; total: number };
    createdExternalLabPayables: { count: number; total: number };
    createdIssueSettlementPayables: { count: number; total: number };
    skippedDuplicate: number;
    warnings: number;
    errors: HistoricalObligationsBackfillActionRow[];
    hasMore: boolean;
    nextPage: number | null;
    rows: HistoricalObligationsBackfillActionRow[];
}

export interface FinancialReconciliationPreviewParams {
    entityType?: 'all' | 'doctor' | 'external_lab' | 'designer';
    search?: string;
    page?: number;
    pageSize?: number;
    dateFrom?: string;
    dateTo?: string;
}

export interface FinancialReconciliationPreviewRow {
    entityType: 'doctor' | 'external_lab' | 'designer';
    entityId: string;
    entityName: string;
    officialBalance: number;
    obligationTotal: number;
    transactionPaymentTotal: number;
    adjustmentDebitTotal: number;
    adjustmentCreditTotal: number;
    obligationBasedBalance: number;
    difference: number;
    flags: (
        | 'difference_zero'
        | 'difference_nonzero'
        | 'missing_transactions'
        | 'obligations_without_transactions'
        | 'payments_without_obligations'
        | 'issue_settlement_present'
        | 'possible_date_range_mismatch'
        | 'data_missing'
        | 'account_closing_or_dispute_settlement_needed'
        | 'stale_doctor_receivable_after_rejection'
        | 'doctor_payment_missing'
        | 'obligations_include_item_not_in_official_logic'
    )[];
    notes: string[];
    totalDoctorReceivableObligations?: number;
    totalExternalLabReadyPayables?: number;
    totalExternalLabIssueSettlementPayables?: number;
    orderDifferences: Array<{
        orderId: string;
        caseId: string;
        status: string;
        officialAmount: number;
        activeObligationAmount: number;
        voidObligationAmount: number;
        difference: number;
        classification: 'missing_obligation' | 'orphan_obligation' | 'amount_mismatch' | 'date_range_mismatch';
        triggerTypes: string[];
        triggerDates: string[];
        activeComponents: Array<{
            triggerType: string;
            source: string;
            amount: number;
            date: string;
        }>;
        voidComponents: Array<{
            triggerType: string;
            source: string;
            amount: number;
            date: string;
        }>;
    }>;
}

export interface FinancialReconciliationPreviewResult {
    rows: FinancialReconciliationPreviewRow[];
    summary: {
        doctorCount: number;
        supplierCount: number;
        designerCount: number;
        totalOfficialBalance: number;
        totalObligationBasedBalance: number;
        totalDifference: number;
        entitiesWithDifference: number;
    };
    page: number;
    pageSize: number;
}

export type AgingBucketKey = 'current' | '1_30' | '31_60' | '61_90' | 'over_90';

export interface AgingBuckets {
    current: number;
    days1to30: number;
    days31to60: number;
    days61to90: number;
    over90Days: number;
    total: number;
}

export interface AgingObligationDetail {
    obligationId: string;
    orderId: string;
    caseId?: string | null;
    patientName?: string | null;
    triggerDate: string;
    dueDate: string;
    remainingAmount: number;
    daysPastDue: number;
    bucket: AgingBucketKey;
}

export interface EntityAgingReport {
    entityType: 'doctor' | 'external_lab' | 'designer';
    entityId: string;
    entityName?: string | null;
    aging: AgingBuckets;
    obligations: AgingObligationDetail[];
    asOfDate: string;
    generatedAt: string;
}

export interface AgingReportResult {
    rows: EntityAgingReport[];
    summary: {
        totalEntities: number;
        totalCurrent: number;
        total1to30: number;
        total31to60: number;
        total61to90: number;
        totalOver90: number;
        grandTotal: number;
    };
    asOfDate: string;
    generatedAt: string;
    page: number;
    pageSize: number;
}

export interface AgingReportParams {
    entityType?: 'doctor' | 'external_lab' | 'designer';
    entityId?: string;
    direction?: 'receivable' | 'payable';
    asOfDate?: string;
    minRemainingAmount?: number;
    page?: number;
    pageSize?: number;
}

class MockDB {
    constructor() {
        console.log('Database service initialized with Supabase backend.');
    }

    // --- USERS ---
    async getUsers(): Promise<User[]> {
        const { getUsers } = await import('./supabase/users');
        return getUsers();
    }
    async addUser(user: User & { password?: string }): Promise<void> {
        const { addUser } = await import('./supabase/users');
        return addUser(user);
    }
    async updateUser(user: User): Promise<void> {
        const { updateUser } = await import('./supabase/users');
        return updateUser(user);
    }
    async deleteUser(id: string): Promise<void> {
        const { deleteUser } = await import('./supabase/users');
        return deleteUser(id);
    }
    async resetUserPassword(userId: string, newPassword: string): Promise<void> {
        const { resetUserPassword } = await import('./supabase/users');
        return resetUserPassword(userId, newPassword);
    }

    // --- HISTORY ---
    async getOrderHistory(orderId: string): Promise<OrderHistoryEntry[]> {
        const { getOrderHistory } = await import('./supabase/orders');
        return getOrderHistory(orderId);
    }

    async getRecentOrderHistory(limit: number = 200): Promise<OrderHistoryEntry[]> {
        const { getRecentOrderHistory } = await import('./supabase/orders');
        return getRecentOrderHistory(limit);
    }

    async getOrderTimeline(orderId: string): Promise<OrderEvent[]> {
        const { getOrderTimeline } = await import('./supabase/orderEvents');
        return getOrderTimeline(orderId);
    }

    async getEntityBillingSettings(
        entityType: EntityBillingSettings['entityType'],
        entityId: string
    ): Promise<EntityBillingSettings> {
        const { getEntityBillingSettings } = await import('./supabase/billingSettings');
        return getEntityBillingSettings(entityType, entityId);
    }

    async upsertEntityBillingSettings(
        settings: Omit<EntityBillingSettings, 'id' | 'createdAt' | 'updatedAt'>
    ): Promise<EntityBillingSettings> {
        const { upsertEntityBillingSettings } = await import('./supabase/billingSettings');
        return upsertEntityBillingSettings(settings);
    }

    async createFinancialObligation(
        input: Omit<FinancialObligation, 'id' | 'orderId' | 'netAmount' | 'remainingAmount' | 'createdAt' | 'updatedAt'> & { orderId: string; dueDate: string }
    ): Promise<FinancialObligation> {
        const { createFinancialObligation } = await import('./supabase/financialObligations');
        return createFinancialObligation(input);
    }

    async getFinancialObligationsForOrder(orderId: string): Promise<FinancialObligation[]> {
        const { getFinancialObligationsForOrder } = await import('./supabase/financialObligations');
        return getFinancialObligationsForOrder(orderId);
    }

    async getFinancialObligationsForEntity(
        entityType: FinancialObligation['entityType'],
        entityId: string
    ): Promise<FinancialObligation[]> {
        const { getFinancialObligationsForEntity } = await import('./supabase/financialObligations');
        return getFinancialObligationsForEntity(entityType, entityId);
    }

    async getFinancialObligationsReview(
        params: FinancialObligationsReviewParams = {}
    ): Promise<FinancialObligationsReviewResult> {
        const { getFinancialObligationsReview } = await import('./supabase/financialObligations');
        return getFinancialObligationsReview(params);
    }

    async previewPaymentAllocation(params: AllocationPreviewParams): Promise<AllocationPreviewResult> {
        const { previewPaymentAllocation } = await import('./supabase/allocationPreview');
        return previewPaymentAllocation(params);
    }

    async previewHistoricalObligationsBackfill(
        params: HistoricalObligationsPreviewParams = {}
    ): Promise<HistoricalObligationsPreviewResult> {
        const { previewHistoricalObligationsBackfill } = await import('./supabase/historicalObligationsPreview');
        return previewHistoricalObligationsBackfill(params);
    }

    async createHistoricalObligationsBackfillBatch(
        params: HistoricalObligationsBackfillBatchParams = {}
    ): Promise<HistoricalObligationsBackfillBatchResult> {
        const { createHistoricalObligationsBackfillBatch } = await import('./supabase/historicalObligationsBackfill');
        return createHistoricalObligationsBackfillBatch(params);
    }

    async previewFinancialReconciliation(
        params: FinancialReconciliationPreviewParams = {}
    ): Promise<FinancialReconciliationPreviewResult> {
        const { previewFinancialReconciliation } = await import('./supabase/financialReconciliationPreview');
        return previewFinancialReconciliation(params);
    }

    async voidFinancialObligation(id: string, notes?: string): Promise<FinancialObligation | null> {
        const { voidFinancialObligation } = await import('./supabase/financialObligations');
        return voidFinancialObligation(id, notes);
    }

    // --- DOCTORS ---
    async getDoctors(search?: string): Promise<Doctor[]> {
        const { getDoctors } = await import('./supabase/doctors');
        return getDoctors(search);
    }

    async getDoctor(id: string): Promise<Doctor | null> {
        const { getDoctor } = await import('./supabase/doctors');
        return getDoctor(id);
    }

    async addDoctor(doc: Omit<Doctor, 'id'>): Promise<Doctor> {
        const { addDoctor } = await import('./supabase/doctors');
        return addDoctor(doc);
    }

    async updateDoctor(id: string, updates: Partial<Doctor>): Promise<Doctor | null> {
        const { updateDoctor } = await import('./supabase/doctors');
        return updateDoctor(id, updates);
    }

    // --- ORDERS ---
    async getOrders(
        page: number = 1,
        limit: number = 50,
        filters: {
            status?: string;
            productionStatus?: string;
            productionStageId?: string;
            issueState?: string;
            startDate?: string;
            endDate?: string;
            doctorId?: string;
            representativeId?: string;
            supplierId?: string;
            designerId?: string;
            search?: string;
            hideDelivered?: boolean;
            hideRejected?: boolean;
            showArchived?: boolean;
            includeArchived?: boolean;
        } = {}
    ): Promise<{ data: Order[]; count: number }> {
        const { getOrders } = await import('./supabase/orders');
        return getOrders(page, limit, filters);
    }

    /**
     * What a person sold in a month ('YYYY-MM'): how many cases carry their
     * name and what those cases are worth. Reported figure only -- commission
     * is no longer part of salaryDue, and this is what the employee screens
     * show in its place.
     */
    /** Same figures as getRepresentativeMonthlySales, for every person at once. */
    async getMonthlySalesByRepresentative(period: string): Promise<Record<string, { count: number; value: number }>> {
        const { getMonthlySalesByRepresentative } = await import('./supabase/orders');
        return getMonthlySalesByRepresentative(period);
    }

    async getRepresentativeMonthlySales(
        representativeId: string,
        period: string
    ): Promise<{ count: number; value: number }> {
        const { getRepresentativeMonthlySales } = await import('./supabase/orders');
        return getRepresentativeMonthlySales(representativeId, period);
    }

    /**
     * @deprecated Use getOrders() with pagination instead.
     * Only use for exports or legacy code that needs all orders.
     */
    /**
     * @deprecated Use getOrders() with pagination instead.
     * Only use for exports or legacy code that needs all orders.
     */
    async getAllOrdersUnpaginated(): Promise<Order[]> {
        const { getAllOrdersUnpaginated } = await import('./supabase/orders');
        return getAllOrdersUnpaginated();
    }

    async getOrdersForAccountingRegistration(): Promise<Order[]> {
        const { getOrdersForAccountingRegistration } = await import('./supabase/orders');
        return getOrdersForAccountingRegistration();
    }

    async getUnregisteredCasesCount(): Promise<number> {
        const { getUnregisteredCasesCount } = await import('./supabase/orders');
        return getUnregisteredCasesCount();
    }

    /**
     * Dedicated heavy fetch for Full Exports.
     * Fetches virtually unlimited orders (up to 20,000 safety limit).
     */
    async fetchAllOrdersForExport(): Promise<Order[]> {
        const { fetchAllOrdersForExport } = await import('./supabase/orders');
        return fetchAllOrdersForExport();
    }

    /**
     * LIGHTWEIGHT fetch for Finance Summary (Accounts Page)
     */
    async getOrdersForFinanceSummary(): Promise<Partial<Order>[]> {
        const { getOrdersForFinanceSummary } = await import('./supabase/orders');
        return getOrdersForFinanceSummary();
    }

    /**
     * Dedicated fetch for Individual Account Statements.
     * Fetches all orders for a specific entity ID without truncation.
     */
    async fetchFullEntityStatement(entityId: string, entityType: 'doctor' | 'supplier' | 'designer'): Promise<{ orders: Order[], transactions: Transaction[] }> {
        const { fetchFullEntityStatement } = await import('./supabase/orders');
        return fetchFullEntityStatement(entityId, entityType);
    }

    async getDashboardActiveOrders(): Promise<Order[]> {
        const { getDashboardActiveOrders } = await import('./supabase/orders');
        return getDashboardActiveOrders();
    }

    async getOrdersWithComments(): Promise<Order[]> {
        const { getOrdersWithComments } = await import('./supabase/orders');
        return getOrdersWithComments();
    }

    async getDesignerDashboardOrders(designerId?: string): Promise<Order[]> {
        const { getDesignerDashboardOrders } = await import('./supabase/orders');
        return getDesignerDashboardOrders(designerId);
    }

    async getOrder(id: string): Promise<Order | null> {
        const { getOrder } = await import('./supabase/orders');
        return getOrder(id);
    }

    async getOrdersByIds(ids: string[]): Promise<Order[]> {
        const { getOrdersByIds } = await import('./supabase/orders');
        return getOrdersByIds(ids);
    }

    async getRedoOrdersByOriginalIds(originalOrderIds: string[]): Promise<Order[]> {
        const { getRedoOrdersByOriginalIds } = await import('./supabase/orders');
        return getRedoOrdersByOriginalIds(originalOrderIds);
    }

    async addOrder(order: Omit<Order, 'id' | 'createdAt'>, context?: { userId?: string; actorRole?: string }): Promise<Order> {
        const { addOrder } = await import('./supabase/orders');
        return addOrder(order, context);
    }

    async getMyDoctorOrders(): Promise<DoctorOrderSummary[]> {
        const { getMyDoctorOrders } = await import('./supabase/orders');
        return getMyDoctorOrders();
    }

    async getAccountingReviewChanges(orderId: string): Promise<AccountingReviewChange[]> {
        const { getAccountingReviewChanges } = await import('./supabase/orders');
        return getAccountingReviewChanges(orderId);
    }

    async submitMyOrderFeedback(orderId: string, rating: number, notes?: string): Promise<void> {
        const { submitMyOrderFeedback } = await import('./supabase/orders');
        return submitMyOrderFeedback(orderId, rating, notes);
    }

    async createMyDoctorOrderRequest(input: {
        patientName: string;
        items: OrderItem[];
        shade: string;
        instructions?: string;
        stlUrl?: string;
        imagesUrl?: string;
        deliveryDate: string;
        totalPrice: number;
    }): Promise<string> {
        const { createMyDoctorOrderRequest } = await import('./supabase/orders');
        return createMyDoctorOrderRequest(input);
    }

    async createRedoOrderAtomic(input: {
        originalOrderId: string;
        reasonCode: string;
        notes: string;
        doctorDecision: import('../constants/rejectionFinancialDecision').RejectionDoctorDecision;
        customDoctorAmount?: number | null;
        idempotencyKey?: string;
        causeCategory?: string | null;
        responsibleStage?: string | null;
    }): Promise<{
        originalOrderId: string;
        originalCaseId: string;
        newOrderId: string;
        newCaseId: string;
    }> {
        const { createRedoOrderAtomic } = await import('./supabase/orders');
        return createRedoOrderAtomic(input);
    }

    async updateOrder(id: string, updates: Partial<Order>, context?: {
        userId?: string;
        actorRole?: string;
        deliveryDateChangeReason?: string | null;
        deliveryDateChangeReasonCode?: string | null;
        deliveryDateChangeNotes?: string | null;
        deliveryDateResponsibilityParty?: 'doctor' | 'internal' | 'external_lab' | 'designer' | 'unknown';
        deliveryDateChangeSource?: string | null;
        skipDeliveryDateEvent?: boolean;
    }): Promise<Order | null> {
        const { updateOrder } = await import('./supabase/orders');
        return updateOrder(id, updates, context);
    }

    /**
     * WF-1: Audit-gated representative edit pathway. The single entry point for
     * all rep mutations once `app.workflow_strict_rep` is flipped on. Backed by
     * the `rep_update_order_fields_with_audit` SECURITY DEFINER RPC.
     *
     * Reason code is required; reason note is required when reasonCode === 'other'.
     * See docs/orders-field-permissions.md §5 for the allow-list and state guards.
     */
    async repUpdateOrderWithAudit(
        orderId: string,
        changes: Partial<Order>,
        reasonCode: string,
        reasonNote?: string | null
    ): Promise<Order | null> {
        const { repUpdateOrderWithAudit } = await import('./supabase/orderWorkflow');
        return repUpdateOrderWithAudit(orderId, changes, reasonCode, reasonNote);
    }

    async adminReviewOrderEdit(
        eventId: string,
        action: 'approve' | 'reject',
        adminNotes?: string | null
    ): Promise<void> {
        const { adminReviewOrderEdit } = await import('./supabase/orderWorkflow');
        return adminReviewOrderEdit(eventId, action, adminNotes);
    }

    /**
     * Admin-only repair of an issue state recorded by mistake (for example a
     * case marked «مرتجع طبيب» in error). Not part of the workflow: the normal
     * issue actions cannot leave a terminal state, deliberately.
     *
     * The obligations are rebuilt by the database from the corrected order row
     * — this never adjusts an amount directly.
     */
    async adminCorrectOrderIssueState(
        orderId: string,
        targetIssueState: string,
        reason: string,
        options?: {
            doctorDecision?: string | null;
            customDoctorAmount?: number | null;
            causeCategory?: string | null;
            responsibleStage?: string | null;
        }
    ): Promise<Order | null> {
        const { adminCorrectOrderIssueState } = await import('./supabase/orderWorkflow');
        return adminCorrectOrderIssueState(orderId, targetIssueState, reason, options);
    }

    /**
     * CENTRALIZED STATUS UPDATE - Use this for all status changes.
     * Ensures status/designStatus synchronization for Split Workflows.
     */
    async updateOrderStatus(
        orderId: string,
        newStatus: Order['status'],
        context?: {
            designUrl?: string | null;
            comment?: string;
            userId?: string;
            userName?: string;
            actorRole?: string;
            rejectedLabCost?: number;
            rejectedDesignerCost?: number;
            rejectionDoctorDecision?: import('../constants/rejectionFinancialDecision').RejectionDoctorDecision;
            rejectedDoctorAmount?: number | null;
            rejectionFinancialReviewStatus?: import('../constants/rejectionFinancialDecision').RejectionFinancialReviewStatus;
            rejectedLabCostStatus?: import('../constants/rejectionFinancialDecision').RejectionPartyCostStatus;
            rejectedDesignerCostStatus?: import('../constants/rejectionFinancialDecision').RejectionPartyCostStatus;
            issueState?: Order['issueState'];
            idempotencyKey?: string;
            causeCategory?: string | null;
            responsibleStage?: string | null;
        }
    ): Promise<Order | null> {
        const { updateOrderStatus } = await import('./supabase/orders');
        return updateOrderStatus(orderId, newStatus, context);
    }

    async requestDesignerRejection(
        orderId: string,
        reason: string,
        idempotencyKey?: string,
        causeCategory?: string,
        responsibleStage?: string,
    ): Promise<void> {
        const { requestDesignerRejection } = await import('./supabase/orders');
        return requestDesignerRejection(orderId, reason, idempotencyKey, causeCategory, responsibleStage);
    }

    async getPendingDesignerRejectionCause(
        orderId: string,
    ): Promise<{ causeCategory: string | null; responsibleStage: string | null; reason?: string | null } | null> {
        const { getPendingDesignerRejectionCause } = await import('./supabase/orders');
        return getPendingDesignerRejectionCause(orderId);
    }

    async getDesignerFeedbackDetails(
        orderIds: string[],
    ): Promise<Record<string, { orderId: string; reason: string; causeCategory?: string | null; responsibleStage?: string | null }>> {
        const { getDesignerFeedbackDetails } = await import('./supabase/orders');
        return getDesignerFeedbackDetails(orderIds);
    }

    async reviewDesignerRejection(
        orderId: string,
        action: 'approve' | 'reject' | 'request_details',
        notes?: string,
        idempotencyKey?: string,
        causeCategory?: string,
        responsibleStage?: string,
    ): Promise<void> {
        const { reviewDesignerRejection } = await import('./supabase/orders');
        return reviewDesignerRejection(orderId, action, notes, idempotencyKey, causeCategory, responsibleStage);
    }

    async rejectOrderFromTechStatus(
        orderId: string,
        reason: string,
        idempotencyKey?: string,
        causeCategory?: string,
        responsibleStage?: string,
    ): Promise<void> {
        const { rejectOrderFromTechStatus } = await import('./supabase/orders');
        return rejectOrderFromTechStatus(orderId, reason, idempotencyKey, causeCategory, responsibleStage);
    }

    async updateRejectedOrderFinancials(
        orderId: string,
        input: {
            doctorAmount: number;
            labCost?: number | null;
            labCostStatus: 'pending' | 'resolved' | 'not_applicable';
            designerCost?: number | null;
            designerCostStatus: 'pending' | 'resolved' | 'not_applicable';
            reason: string;
        }
    ): Promise<Order | null> {
        const { updateRejectedOrderFinancials } = await import('./supabase/orders');
        return updateRejectedOrderFinancials(orderId, input);
    }

    /**
     * Designer convenience function for submitting designs.
     */
    async submitDesignForApproval(
        orderId: string,
        designUrl: string,
        userId: string,
        userName: string
    ): Promise<Order | null> {
        const { submitDesignForApproval } = await import('./supabase/orders');
        return submitDesignForApproval(orderId, designUrl, userId, userName);
    }

    async deleteOrder(id: string, reason?: string): Promise<void> {
        const { deleteOrder } = await import('./supabase/orders');
        return deleteOrder(id, reason);
    }

    async bulkUpsertOrders(newOrders: Order[]): Promise<number> {
        const { bulkUpsertOrders } = await import('./supabase/orders');
        return bulkUpsertOrders(newOrders);
    }

    // --- SERVICES ---
    async getServices(): Promise<Service[]> {
        const { getServices } = await import('./supabase/services');
        return getServices();
    }
    async addService(service: Omit<Service, 'id'>): Promise<Service> {
        const { addService } = await import('./supabase/services');
        return addService(service);
    }
    async updateService(id: string, updates: Partial<Omit<Service, 'id'>>): Promise<Service | null> {
        const { updateService } = await import('./supabase/services');
        return updateService(id, updates);
    }
    async deleteService(id: string): Promise<void> {
        const { deleteService } = await import('./supabase/services');
        return deleteService(id);
    }
    async reorderServices(orderedIds: string[]): Promise<void> {
        const { reorderServices } = await import('./supabase/services');
        return reorderServices(orderedIds);
    }

    // --- SERVICE FAMILIES ---
    async getServiceFamilies(): Promise<ServiceFamily[]> {
        // No swallow-and-return-[] here: callers need to tell a failed fetch
        // apart from a lab that has not set up families yet, and the two
        // render very differently.
        const { serviceFamilyService } = await import('./supabase/serviceFamilyService');
        return serviceFamilyService.getFamilies();
    }
    async createServiceFamily(payload: CreateServiceFamilyPayload): Promise<ServiceFamily> {
        const { serviceFamilyService } = await import('./supabase/serviceFamilyService');
        return serviceFamilyService.createFamily(payload);
    }
    async updateServiceFamily(id: string, updates: UpdateServiceFamilyPayload): Promise<void> {
        const { serviceFamilyService } = await import('./supabase/serviceFamilyService');
        return serviceFamilyService.updateFamily(id, updates);
    }
    async deleteServiceFamily(id: string): Promise<void> {
        const { serviceFamilyService } = await import('./supabase/serviceFamilyService');
        return serviceFamilyService.deleteFamily(id);
    }
    async assignServiceToFamily(serviceId: string, familyId: string | null): Promise<void> {
        const { serviceFamilyService } = await import('./supabase/serviceFamilyService');
        return serviceFamilyService.assignServiceToFamily(serviceId, familyId);
    }
    async bulkAdjustFamilyPrices(
        familyId: string,
        adjustmentType: 'percentage' | 'fixed',
        adjustmentValue: number,
        targetField: 'sellingPrice' | 'costPrice' | 'both',
        dryRun = false
    ): Promise<import('./supabase/serviceFamilyService').FamilyPriceAdjustment> {
        const { serviceFamilyService } = await import('./supabase/serviceFamilyService');
        return serviceFamilyService.bulkAdjustPrices(familyId, adjustmentType, adjustmentValue, targetField, dryRun);
    }

    // --- TRANSACTIONS ---
    async getTransactions(): Promise<Transaction[]> {
        const { getTransactions } = await import('./supabase/transactions');
        return getTransactions();
    }

    async getTransactionsForFinanceSummary(): Promise<Partial<Transaction>[]> {
        const { getTransactionsForFinanceSummary } = await import('./supabase/transactions');
        return getTransactionsForFinanceSummary();
    }

    async addTransaction(tx: Omit<Transaction, 'id'>): Promise<Transaction> {
        const { addTransaction } = await import('./supabase/transactions');
        return addTransaction(tx);
    }

    async addTransactionWithTransferFee(
        tx: Omit<Transaction, 'id'>,
        transferFeeAmount: number,
        transferFeeEffectiveDate?: string
    ): Promise<Transaction> {
        const { addTransactionWithTransferFee } = await import('./supabase/transactions');
        return addTransactionWithTransferFee(tx, transferFeeAmount, transferFeeEffectiveDate);
    }

    async updateTransaction(id: string, updates: Partial<Transaction>): Promise<Transaction | null> {
        const { updateTransaction } = await import('./supabase/transactions');
        return updateTransaction(id, updates);
    }

    async deleteTransaction(id: string): Promise<void> {
        const { deleteTransaction } = await import('./supabase/transactions');
        return deleteTransaction(id);
    }

    async settleEmployeeExpenses(params: {
        expenseIds: string[];
        settledAmount: number;
        cashboxId?: string;
        settlementDate: string;
        effectiveDate: string;
    }) {
        const { settleEmployeeExpenses } = await import('./supabase/transactions');
        return settleEmployeeExpenses(params);
    }

    async bulkUpsertTransactions(newTxs: Transaction[]): Promise<number> {
        const { bulkUpsertTransactions } = await import('./supabase/transactions');
        return bulkUpsertTransactions(newTxs);
    }

    async bulkUpsertDoctors(doctors: Doctor[]): Promise<number> {
        const { bulkUpsertDoctors } = await import('./supabase/doctors');
        return bulkUpsertDoctors(doctors);
    }

    async bulkUpsertServices(services: Service[]): Promise<number> {
        const { bulkUpsertServices } = await import('./supabase/services');
        return bulkUpsertServices(services);
    }

    async getDoctorTotalCost(doctorId: string): Promise<number> {
        const { getDoctorTotalCost } = await import('./supabase/orders');
        return getDoctorTotalCost(doctorId);
    }

    // --- SUPPLIERS ---
    async getSuppliers(): Promise<Supplier[]> {
        const { getSuppliers } = await import('./supabase/suppliers');
        return getSuppliers();
    }
    async addSupplier(sup: Omit<Supplier, 'id'>): Promise<Supplier> {
        const { addSupplier } = await import('./supabase/suppliers');
        return addSupplier(sup);
    }
    async updateSupplier(id: string, updates: Partial<Supplier>): Promise<Supplier | null> {
        const { updateSupplier } = await import('./supabase/suppliers');
        return updateSupplier(id, updates);
    }

    async getOrderIssues(filters?: { issueType?: string; startDate?: string; endDate?: string }): Promise<OrderIssue[]> {
        const { getOrderIssues } = await import('./supabase/orders');
        return getOrderIssues(filters);
    }

    async getOrderIssuesByOrder(orderId: string): Promise<OrderIssue[]> {
        const { getOrderIssuesByOrder } = await import('./supabase/orders');
        return getOrderIssuesByOrder(orderId);
    }

    async getOrderDesignRevisions(orderId: string): Promise<{
        id: string;
        orderId: string;
        revisionNo: number;
        submittedBy: string | null;
        submittedAt: string | null;
        createdAt: string;
    }[]> {
        if (!orderId) return [];
        const { supabase } = await import('../lib/supabase');
        const { data, error } = await supabase
            .from('design_revisions')
            .select('id, order_id, revision_no, submitted_by, submitted_at, created_at')
            .eq('order_id', orderId)
            .order('revision_no', { ascending: true });
        if (error || !data) return [];
        return data.map(row => ({
            id: String(row.id),
            orderId: String(row.order_id),
            revisionNo: Number(row.revision_no || 1),
            submittedBy: row.submitted_by ? String(row.submitted_by) : null,
            submittedAt: row.submitted_at ? String(row.submitted_at) : null,
            createdAt: String(row.created_at),
        }));
    }

    async addOrderComment(
        orderId: string,
        text: string,
        mentionedUserIds: string[] = []
    ): Promise<{
        id: string;
        text: string;
        userId: string;
        userName: string;
        createdAt: string;
        mentionedUserIds?: string[];
    }> {
        const { supabase } = await import('../lib/supabase');
        const { data, error } = await supabase.rpc('add_order_comment', {
            p_order_id: orderId,
            p_text: text,
            p_mentioned_user_ids: mentionedUserIds,
        });
        if (!error && data && typeof data === 'object' && 'id' in data) {
            return {
                id: String(data.id),
                text: 'text' in data ? String(data.text) : text.trim(),
                userId: 'userId' in data ? String(data.userId) : 'unknown',
                userName: 'userName' in data ? String(data.userName) : 'مستخدم',
                createdAt: 'createdAt' in data ? String(data.createdAt) : new Date().toISOString(),
                mentionedUserIds: 'mentionedUserIds' in data && Array.isArray(data.mentionedUserIds)
                    ? data.mentionedUserIds.map(String)
                    : mentionedUserIds,
            };
        }
        // Fallback if RPC is not yet deployed in unit test / local mock
        const existing = await this.getOrder(orderId);
        const comment = {
            id: crypto.randomUUID(),
            text: text.trim(),
            userId: 'unknown',
            userName: 'مستخدم',
            createdAt: new Date().toISOString(),
            mentionedUserIds,
        };
        await this.updateOrder(orderId, {
            comments: [...(existing?.comments || []), comment],
        });
        return comment;
    }

    async getPendingOrderEditProposals(): Promise<OrderEvent[]> {
        const { supabase } = await import('../lib/supabase');
        const { dbToOrderEvent } = await import('./supabase/orderEvents');
        const { data, error } = await supabase
            .from('order_events')
            .select('*')
            .eq('event_type', 'order_edit_proposed')
            .eq('approval_status', 'pending')
            .order('created_at', { ascending: false });
        if (error) throw error;
        type RowType = Parameters<typeof dbToOrderEvent>[0];
        return (data || []).map((row: RowType) => dbToOrderEvent(row));
    }

    /**
     * Applied/rejected order edits the current user has not acknowledged yet.
     * Filtered server-side so the list is not silently capped at the newest N
     * events — older unreviewed edits used to be unreachable behind a limit(50).
     */
    async getUnreviewedOrderEdits(limit = 500): Promise<OrderEvent[]> {
        const { supabase } = await import('../lib/supabase');
        const { dbToOrderEvent } = await import('./supabase/orderEvents');
        const { data, error } = await supabase.rpc('get_unreviewed_order_edits', { p_limit: limit });
        if (error) throw error;
        type RowType = Parameters<typeof dbToOrderEvent>[0];
        return (data || []).map((row: RowType) => dbToOrderEvent(row));
    }

    /**
     * Marks every applied/rejected order edit visible to the current user as
     * reviewed, in one server-side statement — the list is paged, so acknowledging
     * only the loaded rows would leave the rest silently queued.
     * Returns how many new marks were written.
     */
    async markAllOrderEditsReviewed(): Promise<number> {
        const { supabase } = await import('../lib/supabase');
        const { data, error } = await supabase.rpc('mark_all_order_edits_reviewed');
        if (error) throw error;
        return typeof data === 'number' ? data : 0;
    }

    /** Ids of dashboard items the current user has already marked as reviewed. */
    async getDashboardReviewMarks(itemType: DashboardReviewItemType): Promise<string[]> {
        const { supabase } = await import('../lib/supabase');
        const { data, error } = await supabase
            .from('dashboard_review_marks')
            .select('item_id')
            .eq('item_type', itemType);
        if (error) throw error;
        return (data || []).map((row: { item_id: string }) => row.item_id);
    }

    /**
     * Marks dashboard items as reviewed for the current user. Idempotent — an
     * item already marked is left as-is instead of failing the whole batch.
     */
    async markDashboardItemsReviewed(itemType: DashboardReviewItemType, itemIds: string[]): Promise<void> {
        if (itemIds.length === 0) return;
        const { supabase } = await import('../lib/supabase');
        const { data: userRow, error: userError } = await supabase.auth.getUser();
        if (userError) throw userError;
        const authId = userRow?.user?.id;
        if (!authId) throw new Error('لا توجد جلسة مستخدم صالحة');

        const { data: appUser, error: appUserError } = await supabase
            .from('users')
            .select('id')
            .eq('auth_id', authId)
            .maybeSingle();
        if (appUserError) throw appUserError;
        if (!appUser?.id) throw new Error('تعذر تحديد المستخدم الحالي');

        const rows = [...new Set(itemIds)].map(itemId => ({
            user_id: appUser.id,
            item_type: itemType,
            item_id: itemId,
        }));
        const { error } = await supabase
            .from('dashboard_review_marks')
            .upsert(rows, { onConflict: 'user_id,item_type,item_id', ignoreDuplicates: true });
        if (error) throw error;
    }

    async computeAgingReport(params?: AgingReportParams): Promise<AgingReportResult> {
        const { computeAgingReport } = await import('./supabase/collections');
        return computeAgingReport(params);
    }

    async getEntityAgingSummary(
        entityType: 'doctor' | 'external_lab' | 'designer',
        entityId: string,
        direction?: 'receivable' | 'payable',
        asOfDate?: string
    ): Promise<AgingBuckets> {
        const { getEntityAgingSummary } = await import('./supabase/collections');
        return getEntityAgingSummary(entityType, entityId, direction, asOfDate);
    }

    // --- EMPLOYEE AFFAIRS ---
    async getEmployeeAdvances(employeeId?: string): Promise<EmployeeAdvance[]> {
        const { getEmployeeAdvances } = await import('./supabase/employees');
        return getEmployeeAdvances(employeeId);
    }
    async addEmployeeAdvance(advance: Omit<EmployeeAdvance, 'id' | 'createdAt'>): Promise<void> {
        const { addEmployeeAdvance } = await import('./supabase/employees');
        return addEmployeeAdvance(advance);
    }
    async updateEmployeeAdvance(id: string, updates: Partial<EmployeeAdvance>): Promise<void> {
        const { updateEmployeeAdvance } = await import('./supabase/employees');
        return updateEmployeeAdvance(id, updates);
    }

    async getEmployeeCustodies(employeeId?: string): Promise<EmployeeCustody[]> {
        const { getEmployeeCustodies } = await import('./supabase/employees');
        return getEmployeeCustodies(employeeId);
    }
    async addEmployeeCustody(custody: Omit<EmployeeCustody, 'id' | 'createdAt'>): Promise<void> {
        const { addEmployeeCustody } = await import('./supabase/employees');
        return addEmployeeCustody(custody);
    }
    async updateEmployeeCustody(id: string, updates: Partial<EmployeeCustody>): Promise<void> {
        const { updateEmployeeCustody } = await import('./supabase/employees');
        return updateEmployeeCustody(id, updates);
    }

    async getEmployeeCommissions(employeeId?: string, period?: string): Promise<EmployeeCommission[]> {
        const { getEmployeeCommissions } = await import('./supabase/employees');
        return getEmployeeCommissions(employeeId, period);
    }
    async addEmployeeCommission(commission: Omit<EmployeeCommission, 'id' | 'createdAt'>): Promise<void> {
        const { addEmployeeCommission } = await import('./supabase/employees');
        return addEmployeeCommission(commission);
    }
    async deleteEmployeeCommission(id: string): Promise<void> {
        const { deleteEmployeeCommission } = await import('./supabase/employees');
        return deleteEmployeeCommission(id);
    }

    exportData() { return '{}'; }
    async importData(jsonString: string): Promise<{ success: boolean; error?: string }> {
        try {
            // eslint-disable-next-line @typescript-eslint/consistent-type-assertions
            const data = JSON.parse(jsonString) as { orders?: Order[]; transactions?: Transaction[] };

            // Import Orders
            if (data.orders && Array.isArray(data.orders)) {
                await this.bulkUpsertOrders(data.orders);
            }

            // Import Transactions
            if (data.transactions && Array.isArray(data.transactions)) {
                await this.bulkUpsertTransactions(data.transactions);
            }

            // Note: Doctors and Suppliers might be created via specific migration logic if needed,
            // but usually they are small enough to re-enter or bulk insert manually.
            // For now, we support the bulk bulkUpsert of main transaction data.

            return { success: true };
        } catch (e: unknown) {
            console.error("Import failed:", e);
            const errorMessage = e instanceof Error ? e.message : 'Legacy import failed';
            return { success: false, error: errorMessage };
        }
    }
}

export const db = new MockDB();
