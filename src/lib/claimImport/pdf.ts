import { asciiDigits, emptyImportLine, piasters, type StatementDraft } from './model';

export interface WordBox { text: string; x: number; y: number }
const monthNames = ['jan','feb','mar','apr','may','jun','jul','aug','sep','oct','nov','dec'];

export function normalizePatient(text: string, visualOrder = false) {
    const logical = text.normalize('NFKC').replace(/[\u200e\u200f\u202a-\u202e]/g, '').trim();
    if (!visualOrder || !/[\u0600-\u06ff]/.test(logical)) return logical;
    return logical.split(/\s+/).reverse().map(word =>
        /[\u0600-\u06ff]/.test(word) ? Array.from(word).reverse().join('') : word,
    ).join(' ');
}

const amount = (value: string) => /^[—–-]$/.test(value.trim()) ? 0 : piasters(value);
const join = (items: WordBox[]) => items.map(item => item.text).join(' ').trim();
const groupY = (boxes: WordBox[]) => {
    const rows: WordBox[][] = [];
    for (const box of [...boxes].sort((a,b) => b.y-a.y || a.x-b.x)) {
        const row = rows.at(-1);
        if (row && Math.abs(row[0].y-box.y) <= 2) row.push(box);
        else rows.push([box]);
    }
    return rows.map(row => row.sort((a,b) => a.x-b.x));
};

export function readDrM(pages: WordBox[][]): StatementDraft {
    const rows = pages.flatMap(groupY).map(row => asciiDigits(join(row)));
    const date = rows.map(row => /\bDate:\s*(\d{1,2})[./-](\d{1,2})[./-](\d{4})/i.exec(row)).find(Boolean);
    const total = rows.map(row => /^Total\s*:?\s*(.+)$/i.exec(row)).find(Boolean);
    const sourceTotal = total ? piasters(total[1]) : null;
    if (sourceTotal === null) throw new Error('إجمالي فاتورة Dr.M غير واضح.');
    const lines = rows.flatMap((row, index) => {
        const match = /^(.*?)\s+(\d+)\s+(\d+)\s+(Zirconia|Try\s*In)\s+(.+)$/i.exec(row);
        if (!match) return [];
        const [, patient, serial, units, service, expression] = match;
        const calculation = /^(\d+)\s*[*×x]\s*([\d.,]+)\s*=\s*([\d.,]+)$/i.exec(expression);
        const charge = piasters(calculation ? calculation[3] : expression);
        const unitPrice = calculation ? piasters(calculation[2]) : charge !== null && charge % Number(units) === 0 ? charge / Number(units) : null;
        const valid = !calculation || (Number(calculation[1]) === Number(units) && unitPrice !== null && unitPrice * Number(units) === charge);
        return [{ ...emptyImportLine(), patient, serial, units: Number(units), service, unitPrice, gross: charge, discount: 0, charge: valid ? charge : null, sourceRow:index+1 }];
    });
    return {kind:'text-pdf',lines,sourceTotal,invoiceDate:date ? `${date[3]}-${date[2].padStart(2,'0')}-${date[1].padStart(2,'0')}` : undefined};
}

const headers = ['DATE','ORDER','PATIENT','TEETH','MATERIAL','UNITS','UNIT','TRY-IN','TRY-IN','GROSS','DISCOUNT','CHARGE','PAID','BALANCE'];
export function readAllStars(pages: WordBox[][], visualOrder = false): StatementDraft {
    const draft: StatementDraft = {kind:'table-pdf', lines:[], sourceTotal:null};
    for (const page of pages) {
        const header = groupY(page).find(row => headers.every((word, index) => row[index]?.text.trim().startsWith(word)));
        if (!header) continue;
        const bounds = header.map(box => box.x - 3);
        const column = (x: number) => bounds.findIndex((left,index) => x >= left && x < (bounds[index+1] ?? Infinity));
        const body = page.filter(box => box.y < header[0].y - 9);
        const anchors = groupY(body).filter(row => row.some(box => column(box.x) === 0 && /^(\d{1,2} [A-Za-z]{3} \d{4}|\d+ case\(s\))$/.test(box.text.trim())));
        for (const [index, row] of anchors.entries()) {
            const anchor = row.find(box => column(box.x) === 0);
            if (!anchor) continue;
            const control = /^(\d+) case\(s\)$/.exec(anchor.text);
            const cell = (col: number) => join(row.filter(box => column(box.x) === col));
            if (control) {
                draft.sourceCount = Number(control[1]);
                draft.sourceUnits = Number(cell(5));
                draft.sourceTotal = amount(cell(11));
                continue;
            }
            const [day, month, year] = anchor.text.split(/\s+/);
            const monthNo = monthNames.indexOf(month.toLowerCase()) + 1;
            const rowBoxes = body.filter(box => box.y <= anchor.y+2 && box.y > (anchors[index+1]?.[0].y ?? anchor.y-30)+2);
            const wrapped = (col: number) => join(groupY(rowBoxes.filter(box => column(box.x) === col)).flat());
            const patientCell = asciiDigits(wrapped(2));
            const serial = /\d+/.exec(patientCell)?.[0] ?? '';
            const modify = /\bmodify\b/i.test(patientCell);
            draft.lines.push({
                ...emptyImportLine(), patient: normalizePatient(patientCell.replace(/\(modify\)/ig,'').replace(/\d+/g,'').trim(), visualOrder),
                serial, sourceOrderReference:cell(1), service: wrapped(4), date: monthNo ? `${year}-${String(monthNo).padStart(2,'0')}-${day.padStart(2,'0')}` : '',
                units: /^\d+$/.test(cell(5)) ? Number(cell(5)) : null, unitPrice: amount(cell(6)),
                gross: amount(cell(9)), discount: amount(cell(10)), charge: amount(cell(11)), modify,
                notes: modify ? 'Modify · بند بلا مقابل' : '', sourceRow:draft.lines.length+1,
            });
        }
    }
    if (draft.sourceTotal === null || !draft.sourceCount || !draft.sourceUnits) throw new Error('جدول All Stars أو إجمالياته غير واضحة.');
    return draft;
}
