import { useCallback, useEffect, useState } from 'react';
import { supabase } from '../lib/supabase';
import { doctorPortalService, type SupportThread } from '../services/doctorPortalService';
import { notifyNotificationStateChange } from '../services/supabase/notificationService';

export const DOCTOR_CHAT_CHANGED = 'doctor-chat-changed';
const DOCTOR_CHAT_CHANNEL = 'orca-doctor-chat-rt';

export function refreshDoctorChat() {
    window.dispatchEvent(new Event(DOCTOR_CHAT_CHANGED));
}

export async function broadcastDoctorChatUpdate(payload: {
    threadId?: string;
    orderId?: string;
    doctorId?: string;
}) {
    try {
        const channel = supabase.channel(DOCTOR_CHAT_CHANNEL);
        await channel.send({
            type: 'broadcast',
            event: 'chat_update',
            payload: { ...payload, ts: Date.now() },
        });
    } catch {
        // Non-blocking: local refresh and postgres_changes still deliver updates
    }
}

export function useDoctorChatPolling(refresh: () => Promise<void>, enabled = true) {
    useEffect(() => {
        if (!enabled) return;
        const update = () => { void refresh(); };
        update();

        const channel = supabase
            .channel(`${DOCTOR_CHAT_CHANNEL}-${Math.random().toString(36).slice(2, 8)}`)
            .on('broadcast', { event: 'chat_update' }, () => {
                update();
                notifyNotificationStateChange();
            })
            .on(
                'postgres_changes',
                { event: 'INSERT', schema: 'public', table: 'in_app_notifications' },
                (payload) => {
                    const row = payload.new as { event_type?: string } | undefined;
                    if (!row || row.event_type === 'doctor_chat_message') {
                        update();
                        notifyNotificationStateChange();
                    }
                }
            )
            .subscribe();

        window.addEventListener('focus', update);
        window.addEventListener(DOCTOR_CHAT_CHANGED, update);
        return () => {
            void supabase.removeChannel(channel);
            window.removeEventListener('focus', update);
            window.removeEventListener(DOCTOR_CHAT_CHANGED, update);
        };
    }, [refresh, enabled]);
}

export function useDoctorChat(orderId?: string, threadId?: string) {
    const [threads, setThreads] = useState<SupportThread[]>([]);
    const [loading, setLoading] = useState(true);
    const [failed, setFailed] = useState(false);
    const refresh = useCallback(async () => {
        try {
            setThreads(await doctorPortalService.chat(orderId, threadId));
            setFailed(false);
        } catch {
            setFailed(true);
        } finally {
            setLoading(false);
        }
    }, [orderId, threadId]);
    useDoctorChatPolling(refresh);
    return { threads, loading, failed, refresh };
}

export function useCaseChatUnread(orderIds: string[], enabled: boolean) {
    const key = orderIds.join(',');
    const [counts, setCounts] = useState<Record<string, number>>({});
    const refresh = useCallback(async () => {
        if (!key) return;
        try {
            const rows = await doctorPortalService.caseChatUnread(key.split(','));
            setCounts(Object.fromEntries(rows.map(row => [row.order_id, row.unread])));
        } catch {
            // Missing counts leave the case chat available.
        }
    }, [key]);
    useDoctorChatPolling(refresh, enabled);
    return counts;
}
