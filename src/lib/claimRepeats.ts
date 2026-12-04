import type { ClaimLine, ClaimSuggestionSnapshot } from '../services/supabase/labClaims';
import { asciiDigits } from './claimImport/model';

interface RepeatIdentity {
    id: string;
    patientName?: string;
    serial?: string;
    candidateIds: string[];
}

function patientKey(value = '') {
    return value.normalize('NFKC').toLowerCase().replace(/\p{M}/gu,'')
        .replace(/[أإآٱ]/g,'ا').replace(/ى/g,'ي').replace(/ة/g,'ه').replace(/ـ/g,'')
        .replace(/[^\p{L}\p{N}]+/gu,' ').trim();
}

function similarName(a: string, b: string) {
    if (!a || !b) return false;
    if (a === b) return true;
    const left = a.split(' ');
    const right = b.split(' ');
    if (left.length !== right.length) return false;
    const different = left.flatMap((token,index)=>token===right[index]?[]:[[token,right[index]]]);
    if (different.length!==1) return false;
    const [x,y]=different[0];
    if (Math.min(x.length,y.length)<4 || Math.abs(x.length-y.length)>1) return false;
    const index=[...x].findIndex((char,i)=>char!==y[i]);
    if (index<0) return y.length-x.length===1;
    return x.slice(index+1)===y.slice(index+1) ||
        (x.length!==y.length && (x.slice(index)===y.slice(index+1) || x.slice(index+1)===y.slice(index)));
}

export function groupClaimRepeats<T extends RepeatIdentity>(lines:T[]):T[][] {
    const identities=lines.map(row=>({
        row, name:patientKey(row.patientName), serial:asciiDigits(row.serial??'').trim().replace(/^0+(?=\d)/,''),
        orders:new Set(row.candidateIds),
    }));
    const groups:T[][]=[];
    const seen=new Set<string>();
    for (const root of identities) {
        if (seen.has(root.row.id)) continue;
        const next=[root];
        seen.add(root.row.id);
        for (const entry of next) {
            for (const other of identities) {
                if (seen.has(other.row.id)) continue;
                if (similarName(entry.name,other.name) || (entry.serial && entry.serial===other.serial) ||
                    [...entry.orders].some(id=>other.orders.has(id))) {
                    next.push(other);
                    seen.add(other.row.id);
                }
            }
        }
        if (next.length>1) groups.push(next.map(item=>item.row));
    }
    return groups;
}

export function groupClaimReviewRepeats(lines: ClaimLine[], snapshot: ClaimSuggestionSnapshot|null) {
    const suggested=new Map(snapshot?.lines.map(line=>[line.lineId,line.candidates[0]]));

    return groupClaimRepeats(lines.map(line=>{
        const phase4=suggested.get(line.id);
        const legacy=line.raw_text.candidates?.[0];
        return {
            id:line.id,line,patientName:line.raw_text.patientName,serial:line.raw_text.externalReference,
            candidateIds:[line.matched_order_id,line.suggested_order_id,phase4?.orderId,legacy?.orderId].flatMap(id=>id?[id]:[]),
            candidateCode:phase4?.caseId??legacy?.caseId??line.raw_text.orderCode,
        };
    }));
}
