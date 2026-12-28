/* eslint-disable @typescript-eslint/consistent-type-assertions */
import { useState, useEffect, useRef } from 'react';
import { useLocation, useSearchParams } from 'react-router-dom';
import { OrderMasterListItem } from '../components/orders/OrderMasterListItem';
import { OrderInspector } from '../components/orders/OrderInspector';
import OrderBoard from '../components/orders/OrderBoard';
import OrderForm from '../components/orders/OrderForm';
import DateRangeField from '../components/ui/DateRangeField';
import { formatAppDate } from '../utils/dateFormat';

import { db } from '../services/db';
import { supabase } from '../lib/supabase';
import type { Order, Doctor, Supplier, User } from '../services/db';
import { Plus, X, Search, Send, MessageCircle, FileSpreadsheet, Printer, Filter, LayoutList, Columns } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import { refreshNavBadges } from '../hooks/useNavBadges';
import { exportToExcelWithHeaders } from '../lib/exportUtils';
import { generateDoctorInvoicePDF, generateOrdersListPDF } from '../services/pdfService';
import { calculateOpeningBalance, DEFAULT_LAB_INFO } from '../utils/finance';
import { useTranslation } from '../translations';
import { motion, AnimatePresence } from 'framer-motion';
import clsx from 'clsx';
import { Button } from '../components/ui/Button';
import { Card } from '../components/ui/Card';
import { Input } from '../components/ui/Input';
import { isDesignerUser, canBeOrderRepresentative, hasRepresentativeScope } from '../lib/userRoles';
import { CaseDoctorChatDrawer } from '../components/doctors/CaseDoctorChat';
import { useCaseChatUnread } from '../hooks/useDoctorChat';
import { filterVisibleOrderComments } from '../utils/orderDisplay';
import { cleanUrl, isValidUrl, ensureAbsoluteUrl } from '../lib/urlUtils';
import { PRODUCTION_STATUSES, ACTIVE_ISSUE_STATES, PRODUCTION_STATUS_LABELS_AR, ISSUE_STATE_LABELS_AR } from '../constants/workflow';
import { getActiveStagesForOrders, isExplicitProductionRoute, type ActiveOrderStage } from '../services/supabase/production';
import { getEffectiveIssueState, getEffectiveOrderDisplayStatus, getEffectiveProductionStatus } from '../constants/orderLifecycle';

import AcceptOrderModal from '../components/orders/AcceptOrderModal';
import RepEditModal from '../components/orders/RepEditModal';
import RedoOrderModal from '../components/orders/RedoOrderModal';
import ScannerRentDialog from '../components/orders/ScannerRentDialog';
import ExternalLabConversionForm from '../components/orders/ExternalLabConversionForm';

export default function Orders() {
    const { state } = useLocation();
    // A search selection can navigate here while this route is already mounted.
    // Reset the page's local filters/pagination for each selection. URL updates
    // from this page use replace and retain state, so typing does not remount it.
    return <OrdersPage key={state?.searchNavigationId ?? 'orders'} />;
}

function OrdersPage() {
    const { state: navigationState } = useLocation();
    const { user } = useAuth();
    const auditedOrderEdit = hasRepresentativeScope(user?.role);
    const { error: toastError } = useToast();
    const [searchParams, setSearchParams] = useSearchParams();
    const notificationOrder = searchParams.get('notificationOrder');
    const initialModalRef = useRef({
        modal: searchParams.get('modal'),
        orderId: searchParams.get('order')
    });
    const didRunInitialFilterLoad = useRef(false);
    const [isFormOpen, setIsFormOpen] = useState(false);
    const [isScannerRentOpen, setIsScannerRentOpen] = useState(false);
    const [isLoading, setIsLoading] = useState(true);
    const [viewMode, setViewMode] = useState<'list' | 'board'>(() => searchParams.get('view') === 'board' ? 'board' : 'list');
    const [isMobileFiltersOpen, setIsMobileFiltersOpen] = useState(false);
    const [selectedOrderId, setSelectedOrderId] = useState<string | null>(null);
    const [mobileShowDetail, setMobileShowDetail] = useState(false);
    const [listDensity, setListDensity] = useState<'comfortable' | 'compact'>('comfortable');
    const [hideFinancials, setHideFinancials] = useState(false);
    const [showAdvancedFilters, setShowAdvancedFilters] = useState(false);
    const [mentionsOnlyFilter, setMentionsOnlyFilter] = useState(false);

    const highlightedOrderId = searchParams.get('highlight');
    const initialTabParam = searchParams.get('tab') === 'comments' ? 'comments' : undefined;

    // Note: isDesigner check removed - RLS handles role-based filtering at DB level
    const isAccountant = user?.role === 'accountant';
    const canRecordScannerRent = ['admin', 'accountant', 'representative', 'coordinator'].includes(user?.role || '');
    const canExportOrders = ['admin', 'accountant', 'lab'].includes(user?.role || '');
    const { t } = useTranslation();

    // Data state
    const [orders, setOrders] = useState<Order[]>([]);
    const canChatWithDoctors = user?.role === 'admin' || user?.role === 'coordinator';
    const doctorChatCounts = useCaseChatUnread(orders.map(order => order.id), canChatWithDoctors);

    useEffect(() => {
        if (isLoading || !orders.some(order => order.id === highlightedOrderId)) return;
        const timer = setTimeout(() => {
            setSearchParams(params => {
                const nextParams = new URLSearchParams(params);
                nextParams.delete('highlight');
                return nextParams;
            }, { replace: true, state: navigationState });
        }, 5000);
        return () => clearTimeout(timer);
    }, [highlightedOrderId, isLoading, orders, setSearchParams, navigationState]);
    const [doctors, setDoctors] = useState<Doctor[]>([]);
    const [suppliers, setSuppliers] = useState<Supplier[]>([]);
    const [users, setUsers] = useState<User[]>([]);
    const [, setActiveStages] = useState<Record<string, ActiveOrderStage>>({});

    // Pagination state
    const [currentPage, setCurrentPage] = useState(() => {
        const page = Number(searchParams.get('page'));
        return Number.isFinite(page) && page > 0 ? page : 1;
    });
    const [totalCount, setTotalCount] = useState(0);
    const PAGE_SIZE = 50;
    const totalPages = Math.ceil(totalCount / PAGE_SIZE);

    // Filter state (server-side)
    const [searchQuery, setSearchQuery] = useState(() => searchParams.get('q') || '');
    const [productionStatusFilter, setProductionStatusFilter] = useState(() => searchParams.get('productionStatus') || '');
    const [issueStateFilter, setIssueStateFilter] = useState(() => searchParams.get('issueState') || '');
    const [doctorFilter, setDoctorFilter] = useState(() => searchParams.get('doctor') || '');
    const [supplierFilter, setSupplierFilter] = useState(() => searchParams.get('supplier') || '');
    const [designerFilter, setDesignerFilter] = useState(() => searchParams.get('designer') || '');
    const [representativeFilter, setRepresentativeFilter] = useState(() => searchParams.get('rep') || '');
    const [startDate, setStartDate] = useState(() => searchParams.get('start') || '');
    const [endDate, setEndDate] = useState(() => searchParams.get('end') || '');
    const [hideDelivered, setHideDelivered] = useState(() => searchParams.get('hideDelivered') !== '0');
    const [showArchived, setShowArchived] = useState(() => searchParams.get('archived') === '1');

    // Modal state
    const [fullEditingOrder, setFullEditingOrder] = useState<Order | null>(null);
    const [convertingToExternalLab, setConvertingToExternalLab] = useState(false);
    const [noteEditingOrder, setNoteEditingOrder] = useState<Order | null>(null);
    const [newComment, setNewComment] = useState('');
    const [chatFirst, setChatFirst] = useState(false);
    const [designLinkOrder, setDesignLinkOrder] = useState<Order | null>(null);
    const [designLinkUrl, setDesignLinkUrl] = useState('');
    const [designLinkTargetStatus, setDesignLinkTargetStatus] = useState<'Waiting Dr Approval' | 'Under Production'>('Waiting Dr Approval');
    const [acceptingOrder, setAcceptingOrder] = useState<Order | null>(null);
    const [repEditingOrder, setRepEditingOrder] = useState<Order | null>(null);
    const [redoOrder, setRedoOrder] = useState<Order | null>(null);

    const setOrderPageParams = (updates: Record<string, string | number | boolean | null | undefined>) => {
        const nextParams = new URLSearchParams(searchParams);

        Object.entries(updates).forEach(([key, value]) => {
            if (value === undefined || value === null || value === '' || value === false) {
                nextParams.delete(key);
            } else {
                nextParams.set(key, String(value));
            }
        });

        setSearchParams(nextParams, { replace: true, state: navigationState });
    };

    const clearOpenOrderParams = () => {
        setOrderPageParams({ modal: null, order: null, notificationOrder: null });
    };

    // Build filters object for server-side query
    const buildFilters = () => {
        const filters: {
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
            showArchived?: boolean;
        } = {};

        if (productionStatusFilter) filters.productionStatus = productionStatusFilter;
        if (issueStateFilter) filters.issueState = issueStateFilter;
        if (startDate) filters.startDate = startDate;
        if (endDate) filters.endDate = endDate;
        if (doctorFilter) filters.doctorId = doctorFilter;
        if (representativeFilter) filters.representativeId = representativeFilter;
        if (supplierFilter) filters.supplierId = supplierFilter;
        if (designerFilter) filters.designerId = designerFilter;
        if (searchQuery.trim()) {
            filters.search = searchQuery.trim();
        }
        if (hideDelivered) filters.hideDelivered = true;
        if (showArchived) filters.showArchived = true;

        return filters;
    };

    // Fetch orders with server-side pagination and filtering
    const refreshOrders = async (page: number = currentPage) => {
        setIsLoading(true);
        try {
            const filters = buildFilters();
            const ordersResult = await db.getOrders(page, PAGE_SIZE, filters);
            setOrders(ordersResult.data);
            setTotalCount(ordersResult.count);
            if (ordersResult.data.length > 0) {
                try {
                    const activeMap = await getActiveStagesForOrders(ordersResult.data.map(o => o.id));
                    setActiveStages(activeMap);
                } catch (e) {
                    console.error('Error loading active stage runs:', e);
                    setActiveStages({});
                }
            } else {
                setActiveStages({});
            }
        } catch (error) {
            console.error('Error loading data:', error);
        } finally {
            setIsLoading(false);
        }
    };

    // Initial Load of Aux Data (once on mount - fast)
    useEffect(() => {
        const loadAux = async () => {
            try {
                const [docs, sups, usrs] = await Promise.all([
                    db.getDoctors(),
                    db.getSuppliers(),
                    db.getUsers(),
                ]);
                setDoctors(docs);
                setSuppliers(sups);
                setUsers(usrs);
            } catch (err) {
                console.error('Error loading aux data in Orders:', err);
            }
        };
        loadAux();
    }, []);

    useEffect(() => {
        const nextParams = new URLSearchParams(searchParams);
        const setOrDelete = (key: string, value: string | number | boolean | null | undefined, defaultValue?: string | number | boolean) => {
            if (value === undefined || value === null || value === '' || value === defaultValue) {
                nextParams.delete(key);
            } else {
                nextParams.set(key, String(value));
            }
        };

        setOrDelete('q', searchQuery);
        setOrDelete('productionStatus', productionStatusFilter);
        setOrDelete('issueState', issueStateFilter);
        setOrDelete('doctor', doctorFilter);
        setOrDelete('supplier', supplierFilter);
        setOrDelete('designer', designerFilter);
        setOrDelete('rep', representativeFilter);
        setOrDelete('start', startDate);
        setOrDelete('end', endDate);
        setOrDelete('page', currentPage, 1);
        setOrDelete('view', viewMode, 'list');
        setOrDelete('hideDelivered', hideDelivered ? '' : '0');
        setOrDelete('archived', showArchived ? '1' : '');

        if (nextParams.toString() !== searchParams.toString()) {
            setSearchParams(nextParams, { replace: true, state: navigationState });
        }
    }, [searchQuery, productionStatusFilter, issueStateFilter, doctorFilter, supplierFilter, designerFilter, representativeFilter, startDate, endDate, currentPage, viewMode, hideDelivered, showArchived, searchParams, setSearchParams, navigationState]);

    useEffect(() => {
        const { modal, orderId } = notificationOrder
            ? { modal: 'notes', orderId: notificationOrder }
            : initialModalRef.current;
        if (modal === 'new') {
            setIsFormOpen(true);
            return;
        }
        if (!modal || !orderId) return;

        let cancelled = false;
        const restoreOpenOrder = async () => {
            try {
                const order = await db.getOrder(orderId);
                if (!order || cancelled) return;

                if (modal === 'edit') {
                    if (auditedOrderEdit) setRepEditingOrder(order);
                    else setFullEditingOrder(order);
                } else if (modal === 'notes') {
                    setNoteEditingOrder(order);
                    setNewComment('');
                } else if (modal === 'design') {
                    setDesignLinkOrder(order);
                    setDesignLinkUrl(order.designUrl || '');
                    setDesignLinkTargetStatus(getEffectiveProductionStatus(order) === 'in_production' ? 'Under Production' : 'Waiting Dr Approval');
                } else if (modal === 'accept') {
                    setAcceptingOrder(order);
                }
            } catch (error) {
                console.error('Failed to restore open order:', error);
                clearOpenOrderParams();
            }
        };

        restoreOpenOrder();
        return () => {
            cancelled = true;
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [auditedOrderEdit, notificationOrder]);

    // CONSOLIDATED: Single debounced effect for all filter and search changes
    useEffect(() => {
        const timer = setTimeout(() => {
            if (didRunInitialFilterLoad.current) {
                setCurrentPage(1);
                refreshOrders(1);
            } else {
                didRunInitialFilterLoad.current = true;
                refreshOrders(currentPage);
            }
        }, 150);
        return () => clearTimeout(timer);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [productionStatusFilter, issueStateFilter, doctorFilter, supplierFilter, designerFilter, representativeFilter, startDate, endDate, hideDelivered, showArchived]);

    // Page change handler
    const handlePageChange = (page: number) => {
        setCurrentPage(page);
        refreshOrders(page);
    };

    // NOTE: Client-side filtering REMOVED - all filtering now happens server-side
    // RLS handles role-based filtering at the database level
    // The 'orders' array already contains only filtered records from the server

    const handleSearch = () => {
        setCurrentPage(1);
        refreshOrders(1);
    };

    const handleKeyDown = (e: React.KeyboardEvent) => {
        if (e.key === 'Enter') {
            handleSearch();
        }
    };

    const handleCreateOrder = async (orderData: Omit<Order, 'id' | 'createdAt'>) => {
        try {
            const created = await db.addOrder(orderData, {
                userId: user?.id,
                actorRole: user?.role,
            });
            setIsFormOpen(false);
            clearOpenOrderParams();
            refreshNavBadges();
            await refreshOrders();
            return created;
        } catch (error) {
            console.error('Error creating order:', error);
            toastError(error instanceof Error ? error.message : 'حدث خطأ أثناء إنشاء الطلب');
            throw error;
        }
    };

    const handleUpdateOrder = async (orderData: Partial<Order>) => {
        if (auditedOrderEdit || !fullEditingOrder) return;
        try {
            const financialAdminFields: (keyof Order)[] = ['totalPrice', 'cost', 'designPrice', 'discount', 'rejectedLabCost', 'rejectedDesignerCost', 'comments', 'quotedShippingFee'];
            const workflowFields: (keyof Order)[] = ['status', 'designStatus', 'needsDesignReview', 'designerId', 'workflowType', 'technicianStatus'];
            const changedFields = (Object.keys(orderData) as (keyof Order)[]).filter(field => {
                const nextValue = orderData[field];
                const previousValue = fullEditingOrder[field];
                return JSON.stringify(nextValue ?? null) !== JSON.stringify(previousValue ?? null);
            });
            const changedBusinessFields = changedFields.filter(field => !workflowFields.includes(field));
            const isFinancialAdminOnly = changedBusinessFields.length > 0
                && changedBusinessFields.every(field => financialAdminFields.includes(field));

            const safeUpdates = isFinancialAdminOnly
                ? financialAdminFields.reduce<Partial<Order>>((updates, field) => {
                    if (orderData[field] !== undefined) {
                        (updates as Record<keyof Order, unknown>)[field] = orderData[field];
                    }
                    return updates;
                }, {})
                : orderData;

            const restOfUpdates = Object.fromEntries(
                Object.entries(safeUpdates).filter(([field]) => field !== 'status')
            ) as Partial<Order>;

            // 1. Update non-status fields
            await db.updateOrder(fullEditingOrder.id, restOfUpdates, {
                userId: user?.id,
                actorRole: user?.role,
                deliveryDateChangeSource: 'orders_page',
                deliveryDateResponsibilityParty: 'unknown',
            });

            setFullEditingOrder(null);
            clearOpenOrderParams();
            await refreshOrders();
        } catch (error) {
            console.error('Error updating order:', error);
            toastError(error instanceof Error ? error.message : 'حدث خطأ أثناء تعديل الطلب');
        }
    };

    // CENTRALIZED STATUS UPDATE - ensures status/designStatus sync for Split Workflows
    const handleStatusUpdate = async (
        id: string,
        status: Order['status'] | 'same',
        context?: import('../constants/rejectionFinancialDecision').RejectionFinancialContext
    ) => {
        if (status === 'same' && !context) {
            await refreshOrders();
            return;
        }
        try {
            // Use centralized status update to ensure designStatus sync
            // If status is same, we might need a specific updateOrder call or make updateOrderStatus handle it.
            // Let's check db.updateOrderStatus in db.ts
            if (status === 'same' && context) {
                await db.updateOrder(id, context as Partial<Order>);
            } else if (status !== 'same') {
                await db.updateOrderStatus(id, status, {
                    ...context,
                    userId: user?.id,
                    userName: user?.name || user?.role || 'User',
                    actorRole: user?.role,
                });
            }
            refreshNavBadges();
            await refreshOrders();
        } catch (error) {
            alert(`فشل تحديث الحالة: ${error instanceof Error ? error.message : 'حدث خطأ غير متوقع'}`);
        }
    };

    const handleDeleteOrder = async (order: Order, reason?: string) => {
        await db.deleteOrder(order.id, reason);
        await refreshOrders();
    };

    const openNewOrder = () => {
        setIsFormOpen(true);
        setOrderPageParams({ modal: 'new', order: null });
    };

    const closeNewOrder = () => {
        setIsFormOpen(false);
        clearOpenOrderParams();
    };

    const openOrderEdit = (order: Order) => {
        if (auditedOrderEdit) setRepEditingOrder(order);
        else setFullEditingOrder(order);
        setOrderPageParams({ modal: 'edit', order: order.id });
    };

    const closeFullEdit = () => {
        setConvertingToExternalLab(false);
        setFullEditingOrder(null);
        clearOpenOrderParams();
    };

    const openAddNote = (order: Order, openChat = false) => {
        setChatFirst(openChat);
        setNoteEditingOrder(order);
        setNewComment('');
        setOrderPageParams({ modal: 'notes', order: order.id });
    };

    const closeAddNote = () => {
        setChatFirst(false);
        setNoteEditingOrder(null);
        clearOpenOrderParams();
    };

    const handleAddComment = async () => {
        if (!noteEditingOrder || !newComment.trim()) return;
        const timestamp = new Date().toISOString();
        const commentObj = {
            id: Math.random().toString(36).substr(2, 9),
            text: newComment,
            userId: user?.id || 'unknown',
            userName: user?.name || user?.role || 'مستخدم',
            createdAt: timestamp
        };
        const updatedComments = [...(noteEditingOrder.comments || []), commentObj];
        try {
            await db.updateOrder(noteEditingOrder.id, { comments: updatedComments });
            setNoteEditingOrder((prev) => prev ? ({ ...prev, comments: updatedComments }) : null);
            setNewComment('');
            await refreshOrders();
        } catch (error) {
            console.error('Error adding comment:', error);
        }
    };

    const openDesignLinkModal = (order: Order) => {
        setDesignLinkOrder(order);
        setDesignLinkUrl(order.designUrl || '');
        setDesignLinkTargetStatus(getEffectiveProductionStatus(order) === 'in_production' ? 'Under Production' : 'Waiting Dr Approval');
        setOrderPageParams({ modal: 'design', order: order.id });
    };

    const closeDesignLinkModal = () => {
        setDesignLinkOrder(null);
        clearOpenOrderParams();
    };

    const openAcceptOrder = (order: Order) => {
        setAcceptingOrder(order);
        setOrderPageParams({ modal: 'accept', order: order.id });
    };

    const closeAcceptOrder = () => {
        setAcceptingOrder(null);
        clearOpenOrderParams();
    };

    const handleUpdateDesignUrl = async () => {
        if (!designLinkOrder) return;
        const cleanedUrl = cleanUrl(designLinkUrl);
        if (!cleanedUrl) {
            toastError('يرجى إدخال رابط التصميم');
            return;
        }
        if (!isValidUrl(cleanedUrl)) {
            toastError('رابط التصميم غير صالح. يرجى التأكد من إدخال رابط صحيح (مثال: drive.google.com)');
            return;
        }
        const absoluteUrl = ensureAbsoluteUrl(cleanedUrl);

        try {
            const isUnderProduction = designLinkTargetStatus === 'Under Production';
            const comment = isUnderProduction
                ? `🔗 تم تسليم التصميم وإرساله للمعمل:\n${absoluteUrl}`
                : `🔗 تم رفع التصميم وبانتظار موافقة الطبيب:\n${absoluteUrl}`;

            await db.updateOrderStatus(designLinkOrder.id, designLinkTargetStatus, {
                designUrl: absoluteUrl,
                comment,
                userId: user?.id || 'system',
                userName: user?.name || 'System',
                actorRole: user?.role
            });

            await db.updateOrder(designLinkOrder.id, {
                designSubmittedAt: new Date().toISOString(),
                ...(isUnderProduction ? { technicianStatus: 'Pending' } : {}),
            });

            setDesignLinkOrder(null);
            clearOpenOrderParams();
            setDesignLinkUrl('');
            setDesignLinkTargetStatus('Waiting Dr Approval');
            await refreshOrders();
        } catch {
            alert('Failed to update design link');
        }
    };

    const handleAcceptOrder = async (data: {
        caseId: string;
        workflowType: 'full' | 'split';
        supplierId: string;
        designerId?: string;
        receivedDate: string;
        deliveryDate: string;
    }) => {
        if (!acceptingOrder) return;

        try {
            if (user?.role === 'coordinator') {
                const { error } = await supabase.rpc('accept_coordinator_order', {
                    p_order_id: acceptingOrder.id,
                    p_case_id: data.caseId,
                    p_workflow_type: data.workflowType,
                    p_supplier_id: data.supplierId || null,
                    p_designer_id: data.designerId || null,
                    p_received_at: new Date(data.receivedDate).toISOString(),
                    p_delivery_date: data.deliveryDate,
                });
                if (error) throw new Error(error.message);
                closeAcceptOrder();
                await refreshOrders();
                return;
            }

            // 1. Update Order with new details
            const orderUpdate = {
                caseId: data.caseId,
                workflowType: data.workflowType,
                supplierId: data.supplierId,
                designerId: data.workflowType === 'split' ? (data.designerId || undefined) : undefined,
                createdAt: new Date(data.receivedDate).toISOString(),
                deliveryDate: data.deliveryDate,
                productionStatus: 'not_started' as const,
                issueState: 'none' as const,
                intakeState: 'accepted' as const,
                designStatus: (data.workflowType === 'split' ? 'pending' : undefined) as Order['designStatus'],
                technicianStatus: 'Pending' as 'Pending' | 'Approved' | 'Rejected' | 'NeedDetails' | 'PMMA_First',
            };

            await db.updateOrder(acceptingOrder.id, orderUpdate, {
                userId: user?.id,
                actorRole: user?.role,
                deliveryDateChangeSource: 'orders_page',
                deliveryDateResponsibilityParty: 'unknown',
            });

            // 2. Add System Comment
            const supplierName = suppliers.find(s => s.id === data.supplierId)?.name;
            const designerName = users.find(u => u.id === data.designerId)?.name;

            let commentText = `Starting ${data.workflowType === 'full' ? 'Full Lab' : 'Split'} Workflow.`;
            commentText += `\nLab: ${supplierName}`;
            if (data.workflowType === 'split') commentText += `\nDesigner: ${designerName}`;

            // Create system comment object
            const systemComment = {
                id: Math.random().toString(36).substr(2, 9),
                text: commentText,
                userId: user?.id || 'system',
                userName: user?.name || 'System',
                createdAt: new Date().toISOString()
            };

            // Use updateOrder to append comment
            // We need to fetch current comments first to append, but updateOrder handles full replacement.
            // Ideally we'd use a specific updateComments method or db.updateOrder support.
            // Since we just updated order above, we can assume we need to fetch fresh or just append.
            // Actually, updateOrder in db.ts supports partial updates.
            // Let's refetch or just push.
            // Better yet, use the centralized status update function which SUPPORTS comments!
            // Wait, we need to update multiple fields (status, designStatus, dates, supplier etc).
            // db.updateOrder is best here.

            // To be safe, let's fetch the latest order state to append comments correctly
            const freshOrder = await db.getOrder(acceptingOrder.id);
            if (freshOrder) {
                const updatedComments = [...(freshOrder.comments || []), systemComment];
                await db.updateOrder(acceptingOrder.id, { comments: updatedComments });
            }

            setAcceptingOrder(null);
            clearOpenOrderParams();
            await refreshOrders(); // Refresh dashboard
        } catch (error) {
            console.error('Failed to accept order:', error);
            alert('Failed to accept order. Please try again.');
        }
    };

    const canFilterByDoctorAndSupplier = user?.role === 'admin' || auditedOrderEdit;
    const activeMobileFilterCount = [
        productionStatusFilter,
        issueStateFilter,
        doctorFilter,
        supplierFilter,
        designerFilter,
        representativeFilter,
        startDate,
        endDate,
        showArchived ? 'archived' : ''
    ].filter(Boolean).length;
    const mobileFilterControlClass = 'w-full rounded-xl border border-surface-200 bg-surface-50 px-3 py-3 text-sm font-semibold text-surface-700 outline-none focus:border-primary-400 focus:ring-2 focus:ring-primary-500/20';
    const resetMobileFilters = () => {
        setProductionStatusFilter('');
        setIssueStateFilter('');
        setDoctorFilter('');
        setSupplierFilter('');
        setDesignerFilter('');
        setRepresentativeFilter('');
        setStartDate('');
        setEndDate('');
        setHideDelivered(true);
        setShowArchived(false);
    };

    // Print Logic Removed

    const handleExportInvoice = async (order: Order) => {
        const doctor = doctors.find(d => d.id === order.doctorId);
        let previousBalance: number | undefined;

        try {
            const { orders: allOrders, transactions } = await db.fetchFullEntityStatement(order.doctorId, 'doctor');
            const orderDate = order.deliveryDate || order.createdAt.split('T')[0];
            previousBalance = calculateOpeningBalance(allOrders, transactions, order.doctorId, orderDate);
        } catch {
            console.warn('Could not calculate previous balance for invoice');
        }

        try {
            await generateDoctorInvoicePDF(order, doctor, DEFAULT_LAB_INFO, previousBalance);
        } catch (error) {
            toastError(error instanceof Error ? error.message : 'تعذر تصدير الفاتورة');
        }
    };

    if (isLoading) {
        return (
            <div className="flex items-center justify-center h-screen w-full">
                <div className="text-center">
                    <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-primary-600 mx-auto mb-4"></div>
                    <p className="text-surface-600 animate-pulse">{t.common.loading}</p>
                </div>
            </div>
        );
    }

    const noteContent = noteEditingOrder && <>
        <div className="max-h-[52vh] overflow-y-auto p-4 space-y-4 bg-white">
            {noteEditingOrder.instructions && (
                <div className="bg-amber-50 border border-amber-100 rounded-2xl p-4 shadow-sm relative overflow-hidden">
                    <div className="absolute top-0 right-0 w-1.5 h-full bg-amber-400"></div>
                    <p className="text-xs font-bold text-amber-800 mb-2 flex items-center gap-1"><span className="text-lg">📝</span> التعليمات الأساسية</p>
                    <p className="text-sm text-surface-800 leading-relaxed font-medium">{noteEditingOrder.instructions}</p>
                </div>
            )}
            <div className="space-y-3">
                {filterVisibleOrderComments(noteEditingOrder.comments).map((comment) => (
                    <div key={comment.id} className={`flex flex-col ${comment.userId === user?.id ? 'items-start' : 'items-end'}`}>
                        <div className="flex items-center gap-2 mb-1 px-1">
                            <span className="text-xs font-bold text-surface-700">{comment.userName}</span>
                            <span className="text-[10px] text-surface-400">{new Date(comment.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
                        </div>
                        <div className={`p-3 max-w-[85%] rounded-2xl text-sm leading-relaxed shadow-sm ${comment.userId === user?.id
                            ? 'bg-primary-50 text-primary-900 rounded-tr-none'
                            : 'bg-surface-100 text-surface-900 rounded-tl-none'
                            }`}>
                            {comment.text}
                        </div>
                    </div>
                ))}
            </div>
        </div>
        <div className="p-4 bg-white border-t border-surface-100">
            <div className="flex gap-2 items-end">
                <textarea
                    className="flex-1 p-3 bg-surface-50 border border-surface-200 rounded-xl focus:ring-2 focus:ring-primary-100 focus:border-primary-400 outline-none resize-none text-sm transition-all"
                    value={newComment}
                    onChange={e => setNewComment(e.target.value)}
                    placeholder="اكتب ملاحظة داخلية..."
                    rows={2}
                />
                <Button onClick={handleAddComment} disabled={!newComment.trim()} aria-label="Send Comment" className="h-[46px] w-[46px] rounded-xl p-0 flex items-center justify-center shadow-lg shadow-primary-500/20">
                    <Send size={18} className={newComment.trim() ? 'ml-0.5' : ''} />
                </Button>
            </div>
        </div>
    </>;

    return (
        <motion.div
            initial={{ opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            className="space-y-3 lg:h-full lg:flex lg:flex-col lg:space-y-0 lg:gap-2.5 lg:min-h-0"
        >

            {/* Mobile compact toolbar */}
            <div className="sticky top-2 z-20 mb-4 lg:hidden">
                <Card className="border-none bg-white/95 p-2 shadow-lg ring-1 ring-surface-950/5 backdrop-blur-md">
                    <div className="flex items-center gap-2">
                        {(user?.role === 'admin' || auditedOrderEdit) && !isAccountant && (
                            <Button
                                onClick={openNewOrder}
                                aria-label={t.orders.newOrder}
                                className="h-10 w-10 shrink-0 rounded-xl bg-primary-600 p-0 text-white shadow-sm hover:bg-primary-700"
                            >
                                <Plus size={18} />
                            </Button>
                        )}

                        {canRecordScannerRent && (
                            <button
                                type="button"
                                onClick={() => setIsScannerRentOpen(true)}
                                className="h-10 shrink-0 rounded-xl border border-[#dce1e6] bg-[#f8fafc] px-2.5 text-xs font-bold text-[#1f2e3c]"
                            >
                                إيجار السكانر
                            </button>
                        )}
                        <div className="flex h-10 shrink-0 rounded-xl border border-[#dce1e6] bg-[#eef3f7] p-0.5">
                            <button
                                onClick={() => setViewMode('list')}
                                aria-label="عرض القائمة"
                                aria-pressed={viewMode === 'list'}
                                className={clsx('min-h-10 min-w-10 rounded-lg grid place-items-center', viewMode === 'list' ? 'bg-white text-primary-700 shadow-sm' : 'text-surface-400')}
                            >
                                <LayoutList size={17} />
                            </button>
                            <button
                                onClick={() => setViewMode('board')}
                                aria-label="عرض اللوحة"
                                aria-pressed={viewMode === 'board'}
                                className={clsx('min-h-10 min-w-10 rounded-lg grid place-items-center', viewMode === 'board' ? 'bg-white text-primary-700 shadow-sm' : 'text-surface-400')}
                            >
                                <Columns size={17} />
                            </button>
                        </div>

                        <div className="relative min-w-0 flex-1">
                            <Search className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-surface-400" />
                            <input
                                type="search"
                                aria-label="بحث في الأوردرات"
                                placeholder="بحث..."
                                value={searchQuery}
                                onChange={(e) => setSearchQuery(e.target.value)}
                                onKeyDown={handleKeyDown}
                                className="h-10 w-full rounded-xl border border-surface-200 bg-surface-50 pr-9 pl-2 text-sm outline-none focus:border-primary-400 focus:ring-2 focus:ring-primary-500/20"
                            />
                        </div>

                        <button
                            onClick={() => setIsMobileFiltersOpen(true)}
                            aria-label="فتح الفلاتر"
                            aria-expanded={isMobileFiltersOpen}
                            className="relative grid h-10 w-10 shrink-0 place-items-center rounded-xl border border-surface-200 bg-white text-surface-600 shadow-sm"
                        >
                            <Filter size={18} />
                            {activeMobileFilterCount > 0 && (
                                <span className="absolute -top-1.5 -left-1.5 grid h-5 min-w-5 place-items-center rounded-full bg-primary-600 px-1 text-[10px] font-black text-white ring-2 ring-white">
                                    {activeMobileFilterCount}
                                </span>
                            )}
                        </button>
                    </div>
                </Card>
            </div>

            <AnimatePresence>
                {isMobileFiltersOpen && (
                    <div className="fixed inset-0 z-[90] lg:hidden" role="dialog" aria-modal="true" aria-label="فلاتر الأوردرات">
                        <motion.button
                            type="button"
                            aria-label="إغلاق الفلاتر"
                            initial={{ opacity: 0 }}
                            animate={{ opacity: 1 }}
                            exit={{ opacity: 0 }}
                            className="absolute inset-0 h-full w-full bg-surface-950/45 backdrop-blur-sm"
                            onClick={() => setIsMobileFiltersOpen(false)}
                        />
                        <motion.div
                            initial={{ y: '100%' }}
                            animate={{ y: 0 }}
                            exit={{ y: '100%' }}
                            transition={{ type: 'spring', damping: 28, stiffness: 300 }}
                            className="absolute inset-x-0 bottom-0 max-h-[88dvh] overflow-y-auto rounded-t-3xl bg-white shadow-2xl"
                        >
                            <div className="sticky top-0 z-10 flex items-center justify-between border-b border-surface-100 bg-white/95 px-4 py-3 backdrop-blur-md">
                                <div>
                                    <h2 className="font-black text-surface-900">تصفية الأوردرات</h2>
                                    <p className="text-xs text-surface-500">{activeMobileFilterCount || 'لا توجد'} فلاتر إضافية نشطة</p>
                                </div>
                                <button onClick={() => setIsMobileFiltersOpen(false)} aria-label="إغلاق" className="grid h-10 w-10 place-items-center rounded-xl bg-surface-100 text-surface-600">
                                    <X size={20} />
                                </button>
                            </div>

                            <div className="space-y-3 p-4 pb-6">
                                <DateRangeField
                                    start={startDate}
                                    end={endDate}
                                    onChange={({ start, end }) => { setStartDate(start); setEndDate(end); }}
                                />
                                <select aria-label="مرحلة الإنتاج" value={productionStatusFilter} onChange={(e) => setProductionStatusFilter(e.target.value)} className={mobileFilterControlClass}>
                                    <option value="">كل مراحل الإنتاج</option>
                                    {PRODUCTION_STATUSES.map(s => <option key={s} value={s}>{PRODUCTION_STATUS_LABELS_AR[s]}</option>)}
                                </select>
                                <select aria-label="حالة المشكلة" value={issueStateFilter} onChange={(e) => setIssueStateFilter(e.target.value)} className={mobileFilterControlClass}>
                                    <option value="">كل حالات المشكلة</option>
                                    {ACTIVE_ISSUE_STATES.filter(s => s !== 'none').map(s => <option key={s} value={s}>{ISSUE_STATE_LABELS_AR[s]}</option>)}
                                </select>

                                {canFilterByDoctorAndSupplier && (
                                    <>
                                        <select aria-label="الطبيب" value={doctorFilter} onChange={(e) => setDoctorFilter(e.target.value)} className={mobileFilterControlClass}>
                                            <option value="">كل الأطباء</option>
                                            {doctors.map(doc => <option key={doc.id} value={doc.id}>{doc.name}</option>)}
                                        </select>
                                        <select aria-label="المعمل" value={supplierFilter} onChange={(e) => setSupplierFilter(e.target.value)} className={mobileFilterControlClass}>
                                            <option value="">كل المعامل</option>
                                            <option value="internal">{t.orders.internalLab}</option>
                                            {suppliers.map(sup => <option key={sup.id} value={sup.id}>{sup.name}</option>)}
                                        </select>
                                        <select aria-label="المصمم" value={designerFilter} onChange={(e) => setDesignerFilter(e.target.value)} className={mobileFilterControlClass}>
                                            <option value="">كل المصممين</option>
                                            {users.filter(u => isDesignerUser(u)).map(des => <option key={des.id} value={des.id}>{des.name}</option>)}
                                        </select>
                                        <select aria-label="المندوب" value={representativeFilter} onChange={(e) => setRepresentativeFilter(e.target.value)} className={mobileFilterControlClass}>
                                            <option value="">كل المناديب</option>
                                            {users.filter(u => canBeOrderRepresentative(u)).map(rep => <option key={rep.id} value={rep.id}>{rep.name}</option>)}
                                        </select>
                                    </>
                                )}

                                <div className="grid grid-cols-2 gap-2 rounded-2xl bg-surface-50 p-3">
                                    <label className="flex items-center gap-2 text-sm font-semibold text-surface-700">
                                        <input type="checkbox" checked={hideDelivered} onChange={(e) => setHideDelivered(e.target.checked)} className="h-4 w-4 rounded text-primary-600" />
                                        إخفاء المنتهية
                                    </label>
                                    <label className="flex items-center gap-2 text-sm font-semibold text-surface-700">
                                        <input type="checkbox" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} className="h-4 w-4 rounded text-amber-500" />
                                        عرض المؤرشفة
                                    </label>
                                </div>

                                <div className="sticky bottom-0 flex gap-2 bg-white pt-2">
                                    <Button variant="outline" onClick={resetMobileFilters} className="h-11 flex-1">إعادة ضبط</Button>
                                    <Button onClick={() => setIsMobileFiltersOpen(false)} className="h-11 flex-[2] bg-primary-600 text-white">عرض النتائج</Button>
                                </div>
                            </div>
                        </motion.div>
                    </div>
                )}
            </AnimatePresence>

            {/* Desktop Compact ORCA Toolbar */}
            <div className="hidden lg:block z-20 shrink-0">
                <div className="bg-white border border-[#dce1e6] rounded-2xl p-2.5 lg:p-3 shadow-xs space-y-2.5">
                    {/* Row 1 */}
                    <div className="flex items-center gap-2 flex-wrap">
                        {(user?.role === 'admin' || auditedOrderEdit) && !isAccountant && (
                            <button
                                type="button"
                                onClick={openNewOrder}
                                className="px-3 py-1.5 rounded-xl bg-[#2a70ab] hover:bg-[#255989] text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer shrink-0 transition-colors"
                            >
                                <Plus size={15} />
                                <span>أوردر جديد</span>
                            </button>
                        )}
                        {canRecordScannerRent && (
                            <button
                                type="button"
                                onClick={() => setIsScannerRentOpen(true)}
                                className="px-3 py-1.5 rounded-xl border border-[#dce1e6] bg-[#f8fafc] hover:bg-[#eef3f7] text-[#1f2e3c] text-xs font-bold cursor-pointer shrink-0 transition-colors"
                            >
                                إيجار السكانر
                            </button>
                        )}

                        {/* Search Input */}
                        <div className="relative flex-1 min-w-[200px]">
                            <Search className="h-4 w-4 text-[#78a0a5] absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                            <input
                                type="text"
                                placeholder="ابحث برقم الحالة، المريض، الطبيب..."
                                className="w-full pr-9 pl-8 py-1.5 bg-[#f8fafc] border border-[#dce1e6] rounded-xl text-xs text-[#1f2e3c] focus:outline-none focus:border-[#2a70ab] focus:bg-white transition-colors"
                                value={searchQuery}
                                onChange={(e) => setSearchQuery(e.target.value)}
                                onKeyDown={handleKeyDown}
                            />
                            {searchQuery && (
                                <button
                                    type="button"
                                    onClick={() => setSearchQuery('')}
                                    aria-label="مسح البحث"
                                    className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-[#1f2e3c] cursor-pointer"
                                >
                                    <X size={14} />
                                </button>
                            )}
                        </div>

                        {/* إخفاء المنتهية (checked by default, NO count beside it) */}
                        <label className="flex items-center gap-1.5 cursor-pointer select-none px-2 py-1 rounded-xl hover:bg-[#f8fafc]">
                            <input
                                type="checkbox"
                                checked={hideDelivered}
                                onChange={(e) => setHideDelivered(e.target.checked)}
                                className="h-3.5 w-3.5 rounded accent-[#2a70ab]"
                            />
                            <span className={`text-xs font-bold ${hideDelivered ? 'text-[#2a70ab]' : 'text-[#42565a]'}`}>
                                إخفاء المنتهية
                            </span>
                        </label>

                        {/* عرض المؤرشفة */}
                        <label className="flex items-center gap-1.5 cursor-pointer select-none px-2 py-1 rounded-xl hover:bg-[#f8fafc]">
                            <input
                                type="checkbox"
                                checked={showArchived}
                                onChange={(e) => setShowArchived(e.target.checked)}
                                className="h-3.5 w-3.5 rounded accent-amber-500"
                            />
                            <span className={`text-xs font-bold ${showArchived ? 'text-amber-700' : 'text-[#42565a]'}`}>
                                عرض المؤرشفة
                            </span>
                        </label>

                        {/* فلاتر متقدمة */}
                        {(() => {
                            const advCount = [
                                Boolean(startDate || endDate),
                                Boolean(productionStatusFilter),
                                Boolean(issueStateFilter),
                                Boolean(doctorFilter),
                                Boolean(supplierFilter),
                                Boolean(designerFilter),
                                Boolean(representativeFilter),
                            ].filter(Boolean).length;
                            return (
                                <button
                                    type="button"
                                    onClick={() => setShowAdvancedFilters(v => !v)}
                                    className={`px-2.5 py-1.5 rounded-xl border text-xs font-bold flex items-center gap-1.5 cursor-pointer shrink-0 transition-colors ${
                                        showAdvancedFilters || advCount > 0
                                            ? 'bg-[#eef3f7] border-[#2a70ab] text-[#2a70ab]'
                                            : 'bg-white border-[#dce1e6] text-[#42565a] hover:text-[#1f2e3c]'
                                    }`}
                                >
                                    <Filter size={13} />
                                    <span>فلاتر متقدمة</span>
                                    {advCount > 0 && (
                                        <span className="px-1.5 py-0.2 rounded-full bg-[#2a70ab] text-white text-[10px] font-mono">
                                            {advCount}
                                        </span>
                                    )}
                                </button>
                            );
                        })()}

                        {/* Compact Export Icons */}
                        {canExportOrders && (
                            <div className="flex items-center gap-1 shrink-0">
                                <button
                                    type="button"
                                    title="تصدير Excel"
                                    aria-label="تصدير الأوردرات إلى Excel"
                                    onClick={() => {
                                        const exportData = orders.map((order: Order) => {
                                            const doctor = doctors.find(d => d.id === order.doctorId);
                                            const supplier = suppliers.find(s => s.id === order.supplierId);
                                            const servicesText = (order.items || []).map(i => `${i.serviceType} (${i.teethNumbers?.length || 0})`).join(' | ');
                                            const servicesPrices = (order.items || []).map(i => `${i.price || 0}`).join(' | ');
                                            const issueState = getEffectiveIssueState(order);
                                            const displayStatus = getEffectiveOrderDisplayStatus(order) || 'New Case';
                                            const isReturned = ['returned', 'doctor_rejected', 'lab_rejected', 'cancelled'].includes(issueState);
                                            return {
                                                'رقم الحالة': order.caseId,
                                                'الطبيب': doctor?.name || '-',
                                                'المريض': order.patientName,
                                                'الخدمات (عدد)': servicesText,
                                                'أسعار الخدمات': servicesPrices,
                                                'إجمالي الفاتورة': order.totalPrice,
                                                'الخصم': order.discount || 0,
                                                'الحالة': displayStatus,
                                                'مرتجع': isReturned ? 'نعم' : 'لا',
                                                'المعمل': supplier?.name || 'داخلي',
                                                'تاريخ الاستلام': formatAppDate(order.createdAt, { fallback: '-' }),
                                                'تاريخ التسليم': order.deliveryDate || '-',
                                            };
                                        });
                                        const headers = {
                                            'رقم الحالة': 'رقم الحالة', 'الطبيب': 'الطبيب', 'المريض': 'المريض',
                                            'الخدمات (عدد)': 'الخدمات (عدد)', 'أسعار الخدمات': 'أسعار الخدمات',
                                            'إجمالي الفاتورة': 'إجمالي الفاتورة', 'الخصم': 'الخصم',
                                            'الحالة': 'الحالة', 'مرتجع': 'مرتجع', 'المعمل': 'المعمل',
                                            'تاريخ الاستلام': 'تاريخ الاستلام', 'تاريخ التسليم': 'تاريخ التسليم'
                                        };
                                        exportToExcelWithHeaders(exportData, headers, `orders_${new Date().toISOString().split('T')[0]}`);
                                    }}
                                    className="p-1.5 rounded-xl border border-[#dce1e6] bg-white hover:bg-emerald-50 text-emerald-700 cursor-pointer"
                                >
                                    <FileSpreadsheet size={16} />
                                </button>
                                <button
                                    type="button"
                                    title="طباعة قائمة الأوردرات"
                                    aria-label="طباعة قائمة الأوردرات"
                                    onClick={() => {
                                        generateOrdersListPDF(
                                            orders.map((order: Order) => ({
                                                caseId: order.caseId,
                                                doctor: doctors.find(d => d.id === order.doctorId)?.name || '-',
                                                patient: order.patientName,
                                                status: getEffectiveOrderDisplayStatus(order) || 'New Case',
                                                price: order.totalPrice,
                                                date: order.deliveryDate
                                            })),
                                            DEFAULT_LAB_INFO
                                        );
                                    }}
                                    className="p-1.5 rounded-xl border border-[#dce1e6] bg-white hover:bg-slate-50 text-[#42565a] cursor-pointer"
                                >
                                    <Printer size={16} />
                                </button>
                            </div>
                        )}

                        {/* View Mode Toggle */}
                        <div className="flex bg-[#eef3f7] p-0.5 rounded-xl border border-[#dce1e6] shrink-0">
                            <button
                                type="button"
                                onClick={() => setViewMode('list')}
                                className={`p-1.5 rounded-lg cursor-pointer transition-all ${viewMode === 'list' ? 'bg-white shadow-xs text-[#2a70ab]' : 'text-[#42565a] hover:text-[#1f2e3c]'}`}
                                title="قائمة (List)"
                            >
                                <LayoutList size={15} />
                            </button>
                            <button
                                type="button"
                                onClick={() => setViewMode('board')}
                                className={`p-1.5 rounded-lg cursor-pointer transition-all ${viewMode === 'board' ? 'bg-white shadow-xs text-[#2a70ab]' : 'text-[#42565a] hover:text-[#1f2e3c]'}`}
                                title="لوحة (Board)"
                            >
                                <Columns size={15} />
                            </button>
                        </div>
                    </div>

                    {/* Collapsible Advanced Filters Panel */}
                    {showAdvancedFilters && (
                        <div className="pt-2.5 border-t border-[#dce1e6] bg-[#f8fafc] -mx-2.5 lg:-mx-3 px-2.5 lg:px-3 pb-2.5 rounded-b-xl">
                            <div className="grid grid-cols-2 md:grid-cols-4 xl:grid-cols-8 gap-2.5 items-end text-xs">
                                <div className="col-span-2">
                                    <label className="block text-[10.5px] font-bold text-[#42565a] mb-1">الفترة الزمنية</label>
                                    <DateRangeField
                                        start={startDate}
                                        end={endDate}
                                        onChange={({ start, end }) => { setStartDate(start); setEndDate(end); }}
                                        size="sm"
                                        className="w-full bg-white"
                                    />
                                </div>
                                <div>
                                    <label className="block text-[10.5px] font-bold text-[#42565a] mb-1">سير العمل</label>
                                    <select
                                        aria-label="حالة سير العمل"
                                        value={productionStatusFilter}
                                        onChange={(e) => setProductionStatusFilter(e.target.value)}
                                        className="w-full h-9 rounded-xl border border-[#dce1e6] bg-white px-2.5 text-xs font-semibold text-[#1f2e3c] focus:outline-none focus:border-[#2a70ab]"
                                    >
                                        <option value="">الكل</option>
                                        {PRODUCTION_STATUSES.map(s => (
                                            <option key={s} value={s}>{PRODUCTION_STATUS_LABELS_AR[s]}</option>
                                        ))}
                                    </select>
                                </div>
                                <div>
                                    <label className="block text-[10.5px] font-bold text-[#42565a] mb-1">المشكلة</label>
                                    <select
                                        aria-label="حالة المشكلة"
                                        value={issueStateFilter}
                                        onChange={(e) => setIssueStateFilter(e.target.value)}
                                        className="w-full h-9 rounded-xl border border-[#dce1e6] bg-white px-2.5 text-xs font-semibold text-[#1f2e3c] focus:outline-none focus:border-[#2a70ab]"
                                    >
                                        <option value="">الكل</option>
                                        {ACTIVE_ISSUE_STATES.filter(s => s !== 'none').map(s => (
                                            <option key={s} value={s}>{ISSUE_STATE_LABELS_AR[s]}</option>
                                        ))}
                                    </select>
                                </div>
                                {canFilterByDoctorAndSupplier && (
                                    <>
                                        <div>
                                            <label className="block text-[10.5px] font-bold text-[#42565a] mb-1">الطبيب</label>
                                            <select
                                                aria-label="الطبيب"
                                                value={doctorFilter}
                                                onChange={(e) => setDoctorFilter(e.target.value)}
                                                className="w-full h-9 rounded-xl border border-[#dce1e6] bg-white px-2.5 text-xs font-semibold text-[#1f2e3c] focus:outline-none focus:border-[#2a70ab]"
                                            >
                                                <option value="">كل الأطباء</option>
                                                {doctors.map(doc => <option key={doc.id} value={doc.id}>{doc.name}</option>)}
                                            </select>
                                        </div>
                                        <div>
                                            <label className="block text-[10.5px] font-bold text-[#42565a] mb-1">المعمل</label>
                                            <select
                                                aria-label="المعمل"
                                                value={supplierFilter}
                                                onChange={(e) => setSupplierFilter(e.target.value)}
                                                className="w-full h-9 rounded-xl border border-[#dce1e6] bg-white px-2.5 text-xs font-semibold text-[#1f2e3c] focus:outline-none focus:border-[#2a70ab]"
                                            >
                                                <option value="">كل المعامل</option>
                                                <option value="internal">{t.orders.internalLab}</option>
                                                {suppliers.map(sup => <option key={sup.id} value={sup.id}>{sup.name}</option>)}
                                            </select>
                                        </div>
                                        <div>
                                            <label className="block text-[10.5px] font-bold text-[#42565a] mb-1">المصمم</label>
                                            <select
                                                aria-label="المصمم"
                                                value={designerFilter}
                                                onChange={(e) => setDesignerFilter(e.target.value)}
                                                className="w-full h-9 rounded-xl border border-[#dce1e6] bg-white px-2.5 text-xs font-semibold text-[#1f2e3c] focus:outline-none focus:border-[#2a70ab]"
                                            >
                                                <option value="">كل المصممين</option>
                                                {users.filter(u => isDesignerUser(u)).map(des => <option key={des.id} value={des.id}>{des.name}</option>)}
                                            </select>
                                        </div>
                                        <div>
                                            <label className="block text-[10.5px] font-bold text-[#42565a] mb-1">المندوب</label>
                                            <select
                                                aria-label="المندوب"
                                                value={representativeFilter}
                                                onChange={(e) => setRepresentativeFilter(e.target.value)}
                                                className="w-full h-9 rounded-xl border border-[#dce1e6] bg-white px-2.5 text-xs font-semibold text-[#1f2e3c] focus:outline-none focus:border-[#2a70ab]"
                                            >
                                                <option value="">كل المناديب</option>
                                                {users.filter(u => canBeOrderRepresentative(u)).map(rep => <option key={rep.id} value={rep.id}>{rep.name}</option>)}
                                            </select>
                                        </div>
                                    </>
                                )}
                            </div>
                        </div>
                    )}

                    {/* Applied Filters Strip */}
                    {(() => {
                        const appliedChips: { key: string; label: string; onClear: () => void }[] = [];
                        if (startDate || endDate) {
                            appliedChips.push({
                                key: 'date',
                                label: `التاريخ: ${startDate || '...'} ← ${endDate || '...'}`,
                                onClear: () => { setStartDate(''); setEndDate(''); },
                            });
                        }
                        if (productionStatusFilter) {
                            appliedChips.push({
                                key: 'prod',
                                label: `السير: ${PRODUCTION_STATUS_LABELS_AR[productionStatusFilter as keyof typeof PRODUCTION_STATUS_LABELS_AR] || productionStatusFilter}`,
                                onClear: () => setProductionStatusFilter(''),
                            });
                        }
                        if (issueStateFilter) {
                            appliedChips.push({
                                key: 'issue',
                                label: `المشكلة: ${ISSUE_STATE_LABELS_AR[issueStateFilter as keyof typeof ISSUE_STATE_LABELS_AR] || issueStateFilter}`,
                                onClear: () => setIssueStateFilter(''),
                            });
                        }
                        if (doctorFilter) {
                            const docName = doctors.find(d => d.id === doctorFilter)?.name || 'طبيب';
                            appliedChips.push({ key: 'doc', label: `الطبيب: ${docName}`, onClear: () => setDoctorFilter('') });
                        }
                        if (supplierFilter) {
                            const supName = supplierFilter === 'internal' ? t.orders.internalLab : (suppliers.find(s => s.id === supplierFilter)?.name || 'معمل');
                            appliedChips.push({ key: 'sup', label: `المعمل: ${supName}`, onClear: () => setSupplierFilter('') });
                        }
                        if (designerFilter) {
                            const desName = users.find(u => u.id === designerFilter)?.name || 'مصمم';
                            appliedChips.push({ key: 'des', label: `المصمم: ${desName}`, onClear: () => setDesignerFilter('') });
                        }
                        if (representativeFilter) {
                            const repName = users.find(u => u.id === representativeFilter)?.name || 'مندوب';
                            appliedChips.push({ key: 'rep', label: `المندوب: ${repName}`, onClear: () => setRepresentativeFilter('') });
                        }
                        if (showArchived) {
                            appliedChips.push({ key: 'arch', label: 'المؤرشفة فقط', onClear: () => setShowArchived(false) });
                        }
                        if (mentionsOnlyFilter) {
                            appliedChips.push({ key: 'mentions', label: 'إشارات إليّ (@)', onClear: () => setMentionsOnlyFilter(false) });
                        }
                        if (appliedChips.length === 0) return null;
                        return (
                            <div className="flex items-center gap-1.5 flex-wrap pt-1.5 border-t border-[#dce1e6]/70 text-[11px]">
                                <span className="font-bold text-[#42565a]">الفلاتر المفعلة:</span>
                                {appliedChips.map(chip => (
                                    <button
                                        key={chip.key}
                                        type="button"
                                        onClick={chip.onClear}
                                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#eef3f7] border border-[#2a70ab]/30 text-[#2a70ab] font-bold hover:bg-[#dce1e6] cursor-pointer"
                                    >
                                        <span>{chip.label}</span>
                                        <X size={11} />
                                    </button>
                                ))}
                                <button
                                    type="button"
                                    onClick={() => { resetMobileFilters(); setMentionsOnlyFilter(false); }}
                                    className="px-2 py-0.5 rounded-full bg-red-50 border border-red-200 text-red-700 font-bold hover:bg-red-100 cursor-pointer"
                                >
                                    مسح كل الفلاتر
                                </button>
                            </div>
                        );
                    })()}

                    {/* Quick Status Pills Strip */}
                    <div className="flex items-center gap-1.5 overflow-x-auto scrollbar-hide pt-0.5">
                        {[
                            { key: 'all', label: 'الكل', active: !productionStatusFilter && !issueStateFilter && !mentionsOnlyFilter, onClick: () => { setProductionStatusFilter(''); setIssueStateFilter(''); setMentionsOnlyFilter(false); } },
                            { key: 'designing', label: 'قيد التصميم', active: productionStatusFilter === 'designing', onClick: () => { setIssueStateFilter(''); setMentionsOnlyFilter(false); setProductionStatusFilter('designing'); } },
                            { key: 'in_production', label: 'قيد التنفيذ', active: productionStatusFilter === 'in_production', onClick: () => { setIssueStateFilter(''); setMentionsOnlyFilter(false); setProductionStatusFilter('in_production'); } },
                            { key: 'waiting_doctor', label: 'بانتظار الطبيب', active: productionStatusFilter === 'waiting_doctor', onClick: () => { setIssueStateFilter(''); setMentionsOnlyFilter(false); setProductionStatusFilter('waiting_doctor'); } },
                            { key: 'final_ready', label: 'جاهز نهائي', active: productionStatusFilter === 'final_ready', onClick: () => { setIssueStateFilter(''); setMentionsOnlyFilter(false); setProductionStatusFilter('final_ready'); } },
                            { key: 'final_delivered', label: 'تم التسليم', active: productionStatusFilter === 'final_delivered', onClick: () => { setIssueStateFilter(''); setMentionsOnlyFilter(false); setProductionStatusFilter('final_delivered'); setHideDelivered(false); } },
                            { key: 'returned', label: 'مشاكل', active: issueStateFilter === 'returned', onClick: () => { setProductionStatusFilter(''); setMentionsOnlyFilter(false); setIssueStateFilter('returned'); } },
                            { key: 'mentions', label: 'إشارات إليّ (@)', active: mentionsOnlyFilter, onClick: () => setMentionsOnlyFilter(v => !v) },
                        ].map(pill => (
                            <button
                                key={pill.key}
                                type="button"
                                onClick={pill.onClick}
                                className={`shrink-0 px-2.5 py-1 rounded-full text-[11.5px] font-bold transition cursor-pointer ${
                                    pill.active
                                        ? 'bg-[#1f2e3c] text-white'
                                        : 'bg-[#eef3f7] text-[#42565a] hover:bg-[#dce1e6]'
                                }`}
                            >
                                {pill.label}
                            </button>
                        ))}
                    </div>
                </div>
            </div>

            {/* Order Content based on View Mode */}
            {viewMode === 'list' ? (() => {
                const displayedOrders = mentionsOnlyFilter && user?.id
                    ? orders.filter(o =>
                        (o.comments || []).some(
                            c =>
                                (Array.isArray(c.mentionedUserIds) && c.mentionedUserIds.includes(user.id)) ||
                                (user.name && c.text?.includes(`@${user.name}`))
                        )
                    )
                    : orders;
                const activeSelectedOrder =
                    displayedOrders.find(o => o.id === (highlightedOrderId || selectedOrderId)) || displayedOrders[0] || null;
                const relatedOrders = activeSelectedOrder
                    ? orders.filter(
                        o =>
                            o.id !== activeSelectedOrder.id &&
                            (o.originalOrderId === activeSelectedOrder.id || o.id === activeSelectedOrder.originalOrderId)
                    )
                    : [];

                const handleInspectorAddComment = async (orderId: string, text: string, mentionedUserIds: string[] = []) => {
                    const savedComment = await db.addOrderComment(orderId, text, mentionedUserIds);
                    setOrders(prev =>
                        prev.map(o =>
                            o.id === orderId
                                ? { ...o, comments: [...(o.comments || []), savedComment] }
                                : o
                        )
                    );
                };

                if (mobileShowDetail && activeSelectedOrder) {
                    return (
                        <div className="lg:hidden h-[calc(100dvh-5rem)] flex flex-col">
                            <OrderInspector
                                order={activeSelectedOrder}
                                filteredOrders={displayedOrders}
                                doctors={doctors}
                                suppliers={suppliers}
                                users={users}
                                userRole={user?.role}
                                initialTab={initialTabParam}
                                unreadChatCount={doctorChatCounts[activeSelectedOrder.id] || 0}
                                relatedOrders={relatedOrders}
                                onSelectOrder={(id) => setSelectedOrderId(id)}
                                onMobileBack={() => setMobileShowDetail(false)}
                                onEdit={openOrderEdit}
                                onDelete={handleDeleteOrder}
                                onExportInvoice={handleExportInvoice}
                                onStatusChange={handleStatusUpdate}
                                onRedo={(order) => setRedoOrder(order)}
                                onOpenDesignLink={openDesignLinkModal}
                                onOpenAccept={openAcceptOrder}
                                onArchiveToggle={async (ord) => {
                                    await db.updateOrder(ord.id, { isArchived: !ord.isArchived });
                                    await refreshOrders(currentPage);
                                }}
                                onAddComment={handleInspectorAddComment}
                            />
                        </div>
                    );
                }

                return (
                    <div className="flex flex-col lg:flex-row gap-4 lg:flex-1 lg:min-h-0">
                        <div className="w-full lg:w-[400px] xl:w-[430px] shrink-0 lg:overflow-y-auto lg:pl-3 space-y-2.5">
                            <div className="hidden lg:flex items-center justify-between px-1 pb-1 text-xs text-[#42565a]">
                                <span className="font-bold">القائمة ({displayedOrders.length})</span>
                                <div className="flex items-center gap-1 bg-white border border-[#dce1e6] rounded-lg p-0.5">
                                    <button
                                        type="button"
                                        onClick={() => setListDensity('comfortable')}
                                        className={`px-2 py-0.5 rounded-md font-bold cursor-pointer ${listDensity === 'comfortable' ? 'bg-[#2a70ab] text-white' : 'text-[#42565a]'}`}
                                    >
                                        مريح
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() => setListDensity('compact')}
                                        className={`px-2 py-0.5 rounded-md font-bold cursor-pointer ${listDensity === 'compact' ? 'bg-[#2a70ab] text-white' : 'text-[#42565a]'}`}
                                    >
                                        مكثف
                                    </button>
                                </div>
                            </div>
                            {displayedOrders.length === 0 ? (
                                <div className="p-8 text-center bg-white rounded-2xl border border-[#dce1e6] text-xs text-[#78a0a5]">
                                    لا توجد أوردرات مطابقة للفلاتر الحالية
                                </div>
                            ) : (
                                displayedOrders.map(order => (
                                    <OrderMasterListItem
                                        key={order.id}
                                        order={order}
                                        doctors={doctors}
                                        suppliers={suppliers}
                                        users={users}
                                        isSelected={activeSelectedOrder?.id === order.id}
                                        density={listDensity}
                                        isAdmin={user?.role === 'admin'}
                                        hideFinancials={hideFinancials}
                                        unreadChatCount={doctorChatCounts[order.id] || 0}
                                        userRole={user?.role}
                                        currentUserId={user?.id}
                                        currentUserName={user?.name}
                                        onSelect={selected => {
                                            setSelectedOrderId(selected.id);
                                            if (window.innerWidth < 1024) {
                                                setMobileShowDetail(true);
                                            }
                                        }}
                                        onQuickForward={(ord) => {
                                            setSelectedOrderId(ord.id);
                                            setMobileShowDetail(true);
                                        }}
                                    />
                                ))
                            )}
                        </div>
                        <div className="hidden lg:flex flex-1 min-w-0 h-full">
                            <OrderInspector
                                order={activeSelectedOrder}
                                filteredOrders={displayedOrders}
                                doctors={doctors}
                                suppliers={suppliers}
                                users={users}
                                userRole={user?.role}
                                initialTab={initialTabParam}
                                unreadChatCount={activeSelectedOrder ? (doctorChatCounts[activeSelectedOrder.id] || 0) : 0}
                                relatedOrders={relatedOrders}
                                onSelectOrder={(id) => setSelectedOrderId(id)}
                                onEdit={openOrderEdit}
                                onDelete={handleDeleteOrder}
                                onExportInvoice={handleExportInvoice}
                                onStatusChange={handleStatusUpdate}
                                onRedo={(order) => setRedoOrder(order)}
                                onOpenDesignLink={openDesignLinkModal}
                                onOpenAccept={openAcceptOrder}
                                hideFinancials={hideFinancials}
                                onToggleHideFinancials={() => setHideFinancials(v => !v)}
                                onAddComment={handleInspectorAddComment}
                            />
                        </div>
                    </div>
                );
            })() : (
                <OrderBoard
                    orders={orders}
                    onStatusChange={handleStatusUpdate}
                    userRole={user?.role}
                    onEdit={openOrderEdit}
                    onAddNote={openAddNote}
                    onDoctorChat={canChatWithDoctors ? order => openAddNote(order, true) : undefined}
                    doctorChatCounts={doctorChatCounts}
                    onRedo={(order) => setRedoOrder(order)}
                />
            )}


            {/* Pagination */}
            {totalPages > 1 && (
                <div className="flex justify-center items-center gap-2 mt-6">
                    <Button
                        variant="outline"
                        onClick={() => handlePageChange(currentPage - 1)}
                        disabled={currentPage <= 1}
                        className="min-h-10 px-3 py-1.5 text-sm sm:min-h-0"
                    >
                        السابق
                    </Button>
                    <div className="flex items-center gap-1">
                        {Array.from({ length: Math.min(5, totalPages) }, (_, i) => {
                            let pageNum: number;
                            if (totalPages <= 5) {
                                pageNum = i + 1;
                            } else if (currentPage <= 3) {
                                pageNum = i + 1;
                            } else if (currentPage >= totalPages - 2) {
                                pageNum = totalPages - 4 + i;
                            } else {
                                pageNum = currentPage - 2 + i;
                            }
                            return (
                                <Button
                                    key={pageNum}
                                    variant={currentPage === pageNum ? 'primary' : 'outline'}
                                    onClick={() => handlePageChange(pageNum)}
                                    className="min-h-10 px-3 py-1.5 text-sm min-w-[40px] sm:min-h-0"
                                >
                                    {pageNum}
                                </Button>
                            );
                        })}
                    </div>
                    <Button
                        variant="outline"
                        onClick={() => handlePageChange(currentPage + 1)}
                        disabled={currentPage >= totalPages}
                        className="min-h-10 px-3 py-1.5 text-sm sm:min-h-0"
                    >
                        التالي
                    </Button>
                    <span className="text-sm text-surface-500 mr-4">
                        {totalCount} طلب
                    </span>
                </div>
            )}

            {isScannerRentOpen && <ScannerRentDialog onClose={() => setIsScannerRentOpen(false)} />}

            {/* Modals - Wrapped with AnimatePresence for transitions */}
            <AnimatePresence>
                {isFormOpen && (
                    <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="fixed inset-0 z-50 flex items-stretch justify-center bg-black/60 p-0 backdrop-blur-sm sm:items-center sm:p-4">
                        <motion.div initial={{ scale: 0.95, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} exit={{ scale: 0.95, opacity: 0 }} className="h-[100dvh] w-full max-w-4xl overflow-y-auto bg-white shadow-2xl sm:h-auto sm:max-h-[90vh] sm:rounded-3xl">
                            <div className="p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:p-6">
                                <OrderForm onSubmit={handleCreateOrder} onCancel={closeNewOrder} />
                            </div>
                        </motion.div>
                    </motion.div>
                )}

                {!auditedOrderEdit && fullEditingOrder && (
                    <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="fixed inset-0 z-50 flex items-stretch justify-center bg-black/60 p-0 backdrop-blur-sm sm:items-center sm:p-4">
                        <motion.div initial={{ scale: 0.95, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} exit={{ scale: 0.95, opacity: 0 }} className="h-[100dvh] w-full max-w-4xl overflow-y-auto bg-white shadow-2xl sm:h-auto sm:max-h-[90vh] sm:rounded-3xl">
                            <div className="p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:p-6">
                                {convertingToExternalLab ? (
                                    <ExternalLabConversionForm order={fullEditingOrder} suppliers={suppliers}
                                        onCancel={() => setConvertingToExternalLab(false)}
                                        onSuccess={() => {
                                            closeFullEdit();
                                            void refreshOrders();
                                        }} />
                                ) : (
                                    <OrderForm onSubmit={handleUpdateOrder} onCancel={closeFullEdit} initialData={fullEditingOrder}
                                        onAccountingDateSaved={date => {
                                            const accountingDeliveryDate = date ?? undefined;
                                            setFullEditingOrder({ ...fullEditingOrder, accountingDeliveryDate });
                                            setOrders(current => current.map(order => order.id === fullEditingOrder.id
                                                ? { ...order, accountingDeliveryDate }
                                                : order));
                                        }}
                                        onExternalLabConversion={user?.role === 'admin' && !fullEditingOrder.supplierId
                                            && isExplicitProductionRoute(fullEditingOrder.routeOverrideId)
                                            ? () => setConvertingToExternalLab(true)
                                            : undefined} />
                                )}
                            </div>
                        </motion.div>
                    </motion.div>
                )}

                {noteEditingOrder && canChatWithDoctors && <CaseDoctorChatDrawer key={noteEditingOrder.id}
                    orderId={noteEditingOrder.id} caseNumber={noteEditingOrder.caseId}
                    notes={noteContent} onClose={closeAddNote} startInNotes={!chatFirst} />}
                {noteEditingOrder && !canChatWithDoctors && (
                    <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="fixed inset-0 bg-black/60 z-50 flex items-center justify-center p-4 backdrop-blur-sm">
                        <motion.div initial={{ y: 20, opacity: 0 }} animate={{ y: 0, opacity: 1 }} exit={{ y: 20, opacity: 0 }} className="bg-white w-full max-w-lg rounded-3xl shadow-2xl overflow-hidden flex flex-col max-h-[85vh]">
                            <div className="p-4 border-b flex justify-between items-center bg-surface-50">
                                <div>
                                    <h3 className="font-bold text-lg text-surface-900 flex items-center gap-2"><MessageCircle size={20} className="text-primary-600" /> التواصل والملاحظات</h3>
                                    <p className="text-xs text-surface-500 mt-0.5">الحالة #{noteEditingOrder.caseId}</p>
                                </div>
                                <button onClick={closeAddNote} aria-label="Close" className="p-1 hover:bg-surface-200 rounded-full transition-colors"><X className="text-surface-400" size={20} /></button>
                            </div>
                            {noteContent}
                        </motion.div>
                    </motion.div>
                )}

                {designLinkOrder && (
                    <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="fixed inset-0 bg-black/60 z-50 flex items-center justify-center p-4 backdrop-blur-sm">
                        <motion.div initial={{ scale: 0.95, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} exit={{ scale: 0.95, opacity: 0 }} className="bg-white w-full max-w-md rounded-3xl shadow-xl overflow-hidden">
                            <div className="p-4 bg-surface-50 border-b flex justify-between items-center">
                                <h3 className="font-bold text-surface-800 flex items-center gap-2">🔗 إضافة رابط التصميم</h3>
                                <button onClick={closeDesignLinkModal} aria-label="Close"><X size={20} className="text-surface-400 hover:text-red-500" /></button>
                            </div>
                            <div className="p-6">
                                <Input
                                    label="رابط الملف"
                                    placeholder="https://drive.google.com/..."
                                    value={designLinkUrl}
                                    onChange={e => setDesignLinkUrl(e.target.value)}
                                    className="font-mono text-sm"
                                />
                                <div className="bg-blue-50 p-4 rounded-xl text-xs text-blue-800 mb-6 mt-4 flex gap-2">
                                    <span className="text-lg">ℹ️</span>
                                    <p className="mt-0.5 leading-relaxed">اختر هل التصميم ينتظر موافقة الطبيب أو ينتقل مباشرة إلى المعمل.</p>
                                </div>
                                <div className="space-y-2 mb-6">
                                    <label className="flex cursor-pointer items-start gap-3 rounded-xl border border-surface-200 px-4 py-3">
                                        <input
                                            type="radio"
                                            name="design-link-target-status"
                                            checked={designLinkTargetStatus === 'Waiting Dr Approval'}
                                            onChange={() => setDesignLinkTargetStatus('Waiting Dr Approval')}
                                            className="mt-1"
                                        />
                                        <div>
                                            <p className="text-sm font-bold text-surface-900">فى انتظار موافقة الطبيب</p>
                                            <p className="text-xs text-surface-500 mt-1">يحفظ الرابط وتظل الحالة في مرحلة المراجعة الطبية.</p>
                                        </div>
                                    </label>
                                    <label className="flex cursor-pointer items-start gap-3 rounded-xl border border-surface-200 px-4 py-3">
                                        <input
                                            type="radio"
                                            name="design-link-target-status"
                                            checked={designLinkTargetStatus === 'Under Production'}
                                            onChange={() => setDesignLinkTargetStatus('Under Production')}
                                            className="mt-1"
                                        />
                                        <div>
                                            <p className="text-sm font-bold text-surface-900">تم الارسال للمعمل للتنفيذ</p>
                                            <p className="text-xs text-surface-500 mt-1">يحفظ الرابط وتتحول الحالة مباشرة إلى تحت التصنيع.</p>
                                        </div>
                                    </label>
                                </div>
                                <div className="flex gap-3">
                                    <Button onClick={handleUpdateDesignUrl} className="flex-1 shadow-lg shadow-primary-500/20">حفظ وإرسال</Button>
                                    <Button variant="secondary" onClick={closeDesignLinkModal} className="flex-1">إلغاء</Button>
                                </div>
                            </div>
                        </motion.div>
                    </motion.div>
                )}
                {auditedOrderEdit && repEditingOrder && (
                    <RepEditModal
                        order={repEditingOrder}
                        isOpen={!!repEditingOrder}
                        onClose={() => {
                            setRepEditingOrder(null);
                            clearOpenOrderParams();
                        }}
                        onSuccess={refreshOrders}
                        suppliers={suppliers}
                        designers={users.filter(u => isDesignerUser(u))}
                    />
                )}
                {redoOrder && (
                    <RedoOrderModal
                        order={redoOrder}
                        userRole={user?.role}
                        isOpen={!!redoOrder}
                        onClose={() => setRedoOrder(null)}
                        onSuccess={refreshOrders}
                    />
                )}
                {acceptingOrder && (
                    <AcceptOrderModal
                        isOpen={!!acceptingOrder}
                        order={acceptingOrder}
                        doctors={doctors}
                        suppliers={suppliers}
                        designers={users.filter(u => isDesignerUser(u))}
                        existingOrders={orders}
                        onClose={closeAcceptOrder}
                        onConfirm={handleAcceptOrder}
                    />
                )}
            </AnimatePresence>
        </motion.div>
    );
}
