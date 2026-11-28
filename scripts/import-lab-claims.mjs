import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { createClient } from '@supabase/supabase-js';

const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: { period: { type: 'string' }, 'dry-run': { type: 'boolean' } },
});
const labs = new Map([['allstars', 'Allstars'], ['drm', 'Dr.M Lab'], ['harmony', 'Harmony Lab']]);
const readJson = async (directory, file) => JSON.parse((await readFile(join(directory, file), 'utf8')).replace(/^\uFEFF/, ''));
const counts = { claims: 0, files: 0, lines: 0, decisions: 0 };
const fileMime = file => /\.pdf$/i.test(file) ? 'application/pdf' : /\.png$/i.test(file) ? 'image/png' : 'image/jpeg';
const firstOfMonth = /^\d{4}-(0[1-9]|1[0-2])-01$/;

function requireData(result, context) {
    if (result.error) throw new Error(context + ' failed (' + (result.error.code ?? result.error.statusCode ?? 'unknown') + ')');
    return result.data;
}

function originalFile(manifest, lab, line) {
    const entries = manifest.filter(file => file.path.replaceAll('\\', '/').toLowerCase().includes('/' + (lab === 'drm' ? 'dr.m' : lab) + '/'));
    const page = line.source.match(/^(?:Harmony)\s+(\d+\.jpeg)/i)?.[1];
    const file = page ? entries.find(item => basename(item.path).toLowerCase() === page.toLowerCase()) : entries[0];
    if (!file) throw new Error('Source file is missing from the manifest');
    return file;
}

async function readOriginal(file, period) {
    let bytes;
    try {
        bytes = await readFile(file.path);
    } catch {
        // The Harmony images were moved from “New folder” to the statement month.
        const [year, month] = period.split('-');
        bytes = await readFile(join(dirname(dirname(file.path)), Number(month) + '-' + year, basename(file.path)));
    }
    const sha = createHash('sha256').update(bytes).digest('hex');
    if (sha !== file.sha256.toLowerCase()) throw new Error('Source file hash does not match manifest');
    return bytes;
}

async function main() {
    if (positionals.length !== 1 || !firstOfMonth.test(values.period ?? '')) {
        throw new Error('Usage: node scripts/import-lab-claims.mjs <private-folder> --period YYYY-MM-01 [--dry-run]');
    }
    const directory = resolve(positionals[0]);
    const [documentData, matches, decisions, manifest] = await Promise.all([
        readJson(directory, 'documents.json'), readJson(directory, 'matching-results.json'),
        readJson(directory, 'review-state.json'), readJson(directory, 'source-manifest.json'),
    ]);
    const groups = documentData.documents.map(document => {
        const lines = documentData.lines.filter(line => line.id.startsWith(document.id + '-'));
        if (!labs.has(document.id) || !lines.length || lines.length !== document.lineCount) throw new Error('Unsupported or incomplete claim');
        const filesForLines = lines.map(line => originalFile(manifest, document.id, line));
        return { document, lines, filesForLines, files: [...new Map(filesForLines.map(file => [file.sha256, file])).values()] };
    });
    const knownLines = new Set(groups.flatMap(group => group.lines.map(line => line.id)));
    if (knownLines.size !== documentData.lines.length || Object.keys(decisions).some(id => !knownLines.has(id))) {
        throw new Error('Saved decisions include unknown or duplicated claim lines');
    }
    counts.claims = groups.length;
    counts.files = groups.reduce((n, group) => n + group.files.length, 0);
    counts.lines = knownLines.size;
    counts.decisions = Object.keys(decisions).length;
    if (values['dry-run']) return console.log(JSON.stringify(counts));

    const local = new URL(process.env.CLAIMS_QA_URL ?? 'http://127.0.0.1:56701');
    if (local.protocol !== 'http:' || local.hostname !== '127.0.0.1'
        || !['56601', '56701', '54321'].includes(local.port) || local.pathname !== '/' || local.username || local.password || local.search || local.hash) {
        throw new Error('Import is restricted to loopback Supabase QA');
    }
    const client = createClient(local.origin, process.env.CLAIMS_QA_ANON_KEY ?? '', {
        auth: { persistSession: false, autoRefreshToken: false },
        global: { fetch: (url, init) => fetch(url, { ...init, redirect: 'error' }) },
    });
    requireData(await client.auth.signInWithPassword({
        email: process.env.CLAIMS_QA_EMAIL ?? '', password: process.env.CLAIMS_QA_PASSWORD ?? '',
    }), 'QA login');
    if (!requireData(await client.rpc('can_manage_lab_claims'), 'Check admin access')) throw new Error('QA admin access required');
    const matchById = new Map(matches.results.map(result => [result.lineId, result]));
    const candidateIds = [...new Set([
        ...matches.results.flatMap(result => result.candidates.map(candidate => candidate.orderId)),
        ...Object.values(decisions).map(saved => saved.candidate).filter(Boolean),
    ])];
    const existingOrders = new Set();
    for (let i = 0; i < candidateIds.length; i += 100) {
        const rows = requireData(await client.from('orders').select('id').in('id', candidateIds.slice(i, i + 100)), 'Read QA cases');
        for (const row of rows) existingOrders.add(row.id);
    }
    for (const group of groups) {
        const { document, lines, filesForLines, files } = group;
        const supplier = requireData(await client.from('suppliers').select('id').eq('name', labs.get(document.id)).single(), 'Find QA lab');
        requireData(await client.from('lab_claims').upsert({
            lab_id: supplier.id, period: values.period, status: 'in_review', claimed_total: document.statedTotal,
        }, { onConflict: 'lab_id,period', ignoreDuplicates: true }), 'Insert claim');
        const claim = requireData(await client.from('lab_claims').select('id').eq('lab_id', supplier.id).eq('period', values.period).single(), 'Read claim');
        const fileIds = new Map();
        for (const file of files) {
            const sha256 = file.sha256.toLowerCase();
            const storage_path = claim.id + '/' + sha256;
            const existing = requireData(await client.from('lab_claim_files').select('id').eq('storage_path', storage_path).maybeSingle(), 'Read file metadata');
            if (existing) {
                fileIds.set(file.sha256, existing.id);
                continue;
            }
            const body = await readOriginal(file, values.period);
            const mime = fileMime(file.path);
            const upload = await client.storage.from('lab-claim-files').upload(storage_path, body, { contentType: mime, upsert: false });
            if (upload.error && !['409', 'Duplicate'].includes(String(upload.error.statusCode ?? upload.error.error))) requireData(upload, 'Upload source');
            requireData(await client.from('lab_claim_files').upsert({
                claim_id: claim.id, storage_path, original_name: basename(file.path), mime, sha256,
            }, { onConflict: 'claim_id,sha256', ignoreDuplicates: true }), 'Insert source metadata');
            fileIds.set(file.sha256, requireData(await client.from('lab_claim_files').select('id').eq('storage_path', storage_path).single(), 'Read source metadata').id);
        }
        const rows = lines.map((line, index) => {
            const result = matchById.get(line.id);
            const saved = decisions[line.id];
            const candidates = result?.candidates ?? [];
            const suggested = candidates.find(candidate => existingOrders.has(candidate.orderId));
            const matched = existingOrders.has(saved?.candidate) ? saved.candidate : null;
            return {
                claim_id: claim.id, line_no: index + 1, claimed_amount: line.amount,
                source_file_id: fileIds.get(filesForLines[index].sha256),
                suggested_order_id: suggested?.orderId ?? null, matched_order_id: matched,
                match_status: result?.status === 'zero_charge' ? 'zero_charge' : suggested ? result.status : 'no_candidate',
                raw_text: {
                    patientName: line.patientName, service: line.service, units: line.units, date: line.date,
                    externalReference: line.externalReference, source: line.source, sourceWarning: line.sourceWarning,
                    includedTryIn: line.includedTryIn,
                    candidates: candidates.map(candidate => ({
                        orderId: existingOrders.has(candidate.orderId) ? candidate.orderId : null,
                        caseId: candidate.caseId, reasons: candidate.reasons, warnings: candidate.warnings,
                    })),
                },
            };
        });
        requireData(await client.from('lab_claim_lines').upsert(rows, { onConflict: 'claim_id,line_no', ignoreDuplicates: true }), 'Insert lines');
        const stored = requireData(await client.from('lab_claim_lines').select('id,line_no').eq('claim_id', claim.id), 'Read lines');
        const lineIds = new Map(stored.map(line => [line.line_no, line.id]));
        const imported = lines.flatMap((line, index) => {
            const saved = decisions[line.id];
            if (!saved) return [];
            const supplied = saved.acceptedAmount ?? saved.tryIn?.amount
                ?? (saved.costDecision === 'correct_order' ? line.amount : null);
            const held = saved.state === 'معلّق للمراجعة' || saved.costDecision === 'pending';
            const amount = held || !Number.isFinite(supplied) ? null : supplied;
            const decision = amount === null ? 'query' : amount === 0 ? 'reject' : amount === line.amount ? 'accept' : 'adjust';
            return [{
                line_id: lineIds.get(index + 1), decision, decided_amount: amount, reason: saved.note ?? '',
                // Stable import key. Legacy files did not record the review timestamp.
                decided_at: values.period + 'T00:00:00Z',
                details: {
                    importedReview: true, legacyLineId: line.id, legacyState: saved.state,
                    linkedCaseId: saved.linkedCase?.caseId ?? matchById.get(line.id)?.candidates.find(candidate => candidate.orderId === saved.candidate)?.caseId,
                    legacyOrderId: saved.candidate || undefined, costDecision: saved.costDecision,
                    tryInAmount: saved.tryIn?.amount, separateWork: saved.separateWork, reviewGroupId: saved.reviewGroupId,
                },
            }];
        });
        requireData(await client.from('lab_claim_decisions').upsert(imported, { onConflict: 'line_id,decided_at', ignoreDuplicates: true }), 'Append imported decisions');
    }
    console.log(JSON.stringify(counts));
}

main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
});
