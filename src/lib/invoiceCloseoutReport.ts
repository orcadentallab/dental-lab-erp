const escapeHtml = (text: string | number | null) => String(text ?? '—')
    .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;').replaceAll("'", '&#39;');

export function renderInvoiceCloseoutReport(title: string, summary: string[], headers: string[], rows: (string | number | null)[][]) {
    return `<!doctype html><html lang="ar" dir="rtl"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
    <title>${escapeHtml(title)}</title><style>body{font:16px/1.65 Tahoma,Arial;color:#182a39;margin:24px auto;padding:0 16px;max-width:1000px}table{border-collapse:collapse;width:100%}th,td{border-bottom:1px solid #d8e1e7;padding:10px;text-align:start}thead{background:#eaf5f3}h1{font-size:24px}ul{background:#f4f7fa;padding:12px 34px}@media print{body{margin:0;padding:0}}</style>
    <h1>${escapeHtml(title)}</h1><ul>${summary.map(text => `<li>${escapeHtml(text)}</li>`).join('')}</ul>
    <table><thead><tr>${headers.map(text => `<th>${escapeHtml(text)}</th>`).join('')}</tr></thead>
    <tbody>${rows.map(row => `<tr>${row.map(text => `<td>${escapeHtml(text)}</td>`).join('')}</tr>`).join('')}</tbody></table></html>`;
}
