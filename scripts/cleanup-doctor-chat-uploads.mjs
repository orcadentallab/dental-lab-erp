import { createClient } from '@supabase/supabase-js';

async function cleanup() {
    if (process.argv.length !== 3 || process.argv[2] !== '--apply') {
        throw new Error('Usage: node scripts/cleanup-doctor-chat-uploads.mjs --apply');
    }

    const url = process.env.DOCTOR_CHAT_CLEANUP_SUPABASE_URL;
    const key = process.env.DOCTOR_CHAT_CLEANUP_SERVICE_KEY;
    if (!url || !key) throw new Error('Set the Supabase URL and service key for the intended environment.');

    const client = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
    const { data: paths, error: claimError } = await client.rpc('claim_orphan_doctor_chat_uploads');
    if (claimError) throw new Error(`Could not reserve cleanup candidates (${claimError.code || 'RPC error'}).`);
    if (!paths.length) {
        console.log('No eligible doctor chat uploads.');
        return;
    }

    const { data: removed, error } = await client.storage.from('doctor-chat-files').remove(paths);
    if (error) throw new Error('Storage deletion failed. Reserved uploads can be retried with the same command.');
    console.log(`Removed ${removed.length} of ${paths.length} reserved uploads.`);
    if (removed.length !== paths.length) process.exitCode = 1;
}

cleanup().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
});
