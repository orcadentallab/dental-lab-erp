import { asciiDigits, emptyImportLine, piasters, type StatementDraft } from './model';

export const harmonyHeader = 'sheet,date,patient,service,tooth_numbers,units,unit_price,amount,status,note,flag';
const legacyHeader = 'sheet,case_no,patient,service,units,unit_price,amount,flag';

export function isClaimCsv(file: Pick<File, 'name'>) {
    return /\.csv$/i.test(file.name);
}

function csvRecords(text: string) {
    const rows: string[][] = [];
    let row: string[] = [];
    let field = '';
    let state: 'plain' | 'quoted' | 'closed' = 'plain';
    const endField = () => {
        row.push(field);
        field = '';
        state = 'plain';
    };
    for (let index = 0; index < text.length; index++) {
        const char = text[index];
        if (state === 'quoted') {
            if (char !== '"') field += char;
            else if (text[index+1] === '"') {
                field += char;
                index++;
            } else state = 'closed';
        } else if (char === ',') endField();
        else if (char === '\n' || char === '\r') {
            endField();
            rows.push(row);
            row = [];
            if (char === '\r' && text[index+1] === '\n') index++;
        } else if (state === 'closed' || (char === '"' && field)) {
            throw new Error(`صيغة CSV غير صحيحة عند السجل ${rows.length+1}.`);
        } else if (char === '"') state = 'quoted';
        else field += char;
    }
    if (state === 'quoted') throw new Error('علامة اقتباس غير مغلقة في CSV.');
    if (row.length || field || state === 'closed') {
        endField();
        rows.push(row);
    }
    return rows;
}

export function readHarmonyCsv(text: string): StatementDraft {
    const rows = csvRecords(text.replace(/^\uFEFF/, ''));
    const header = rows.shift();
    const legacy = header?.join(',') === legacyHeader;
    if (!legacy && header?.join(',') !== harmonyHeader) throw new Error('عناوين أعمدة CSV لا تطابق صيغة Harmony.');
    const lines = rows.flatMap((row, index) => {
        if (row.length === 1 && !row[0].trim()) return [];
        const sourceRow = index+2;
        if (row.length !== header?.length) throw new Error(`عدد الأعمدة غير صحيح في سجل CSV رقم ${sourceRow}.`);
        const source = Object.fromEntries(header.map((key,i)=>[key,row[i]]));
        const sheet = asciiDigits(source.sheet.trim());
        const status = legacy ? 'normal' : source.status.trim();
        if (!/^[1-9]\d{0,2}$/.test(sheet) || !['normal','crossed_out'].includes(status)) {
            throw new Error(`رقم الشيت أو الحالة غير صالح في سجل CSV رقم ${sourceRow}.`);
        }
        const unitPrice = piasters(source.unit_price);
        const written = piasters(source.amount);
        const unitsText = asciiDigits(source.units.trim());
        const units = /^\d+$/.test(unitsText) ? Number(unitsText) : null;
        const crossedOut = status === 'crossed_out';
        const charge = written ?? (!source.amount.trim() && unitPrice === 0 ? 0 : null);
        return [{
            ...emptyImportLine(), sheet, sourceRow, crossedOut, original:source,
            patient:source.patient, date:source.date ?? '', service:source.service,
            teeth:source.tooth_numbers ?? '', notes:source.note ?? '', flag:source.flag,
            units, unitPrice, gross:charge, discount:0, charge,
        }];
    });
    return {kind:'harmony-csv', lines, sourceTotal:null, sourceCount:lines.length};
}
