import type { Order } from '../services/db';
import { getEffectiveProductionStatus } from '../constants/orderLifecycle';

/**
 * Builds the WhatsApp message for external labs.
 * Strictly excludes doctor/center/branch info and all prices.
 */
export function buildExternalLabMessage(order: Order): string {
    const lines: string[] = [];
    const link = order.designUrl || order.stlUrl || '';
    if (link) lines.push(link);

    lines.push(order.patientName || `#${order.caseId}`);

    const prodStatus = getEffectiveProductionStatus(order);
    const isFinal =
        order.deliveryType !== 'TryIn' ||
        prodStatus === 'finalization' ||
        prodStatus === 'final_ready' ||
        prodStatus === 'final_delivered';
    lines.push(isFinal ? 'Final' : 'Try-In');

    for (const item of order.items || []) {
        lines.push(item.serviceType);
        const teeth = Array.isArray(item.teethNumbers) ? item.teethNumbers : [];
        const count = teeth.length > 0 ? teeth.length : 1;
        const unitLabel = count === 1 ? '1 unit' : `${count} units`;
        lines.push(teeth.length > 0 ? `${unitLabel} (${teeth.join(', ')})` : unitLabel);
    }

    if (order.shade) {
        lines.push(`Shade : ${order.shade}`);
    }

    return lines.join('\n');
}
