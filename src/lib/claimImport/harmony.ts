import { emptyImportLine, type ImportLine } from './model';

// Reads the pilot's private transcription format. A separate descriptor ties
// each row to its sheet; values requiring human confirmation stay unconfirmed.
export function readHarmonyPilot(value: unknown, sheet: number): ImportLine[] {
    if (typeof value !== 'object' || value === null || !('lines' in value) || !Array.isArray(value.lines)) return [];
    return value.lines.flatMap((row:unknown) => {
        if (typeof row !== 'object' || row === null || !('id' in row) || typeof row.id !== 'string') return [];
        const source = new RegExp('^harmony-' + sheet + '-(\\d+)$').exec(row.id);
        if (!source) return [];
        const patient = 'patientName' in row && typeof row.patientName === 'string' ? row.patientName : '';
        const date = 'date' in row && typeof row.date === 'string' ? row.date : '';
        const service = 'service' in row && typeof row.service === 'string' ? row.service : '';
        const units = 'units' in row && typeof row.units === 'number' && Number.isInteger(row.units) ? row.units : null;
        const included = 'includedTryIn' in row && row.includedTryIn === true;
        const uncertain = 'uncertainFields' in row && Array.isArray(row.uncertainFields) ? row.uncertainFields : [];
        const charge = 'amount' in row && typeof row.amount === 'number' && !uncertain.includes('handwritten_amount')
            ? Math.round(row.amount * 100) : null;
        return [{
            ...emptyImportLine(), patient,date,service,units,included,charge,gross:charge,discount:0,
            sourceRow:Number(source[1]), notes:'راجع قراءة الشيت والصورة.',
            aiFields:{patient:'low',date:'low',service:'review',units:'review',...(charge !== null ? {charge:'low',gross:'low'} : {})},
        }];
    });
}
