import { describe, expect, it } from 'vitest';
import { harmonyHeader, readHarmonyCsv } from '../../src/lib/claimImport/harmonyCsv';
import { billedImportAmount, hasWrittenPriceDifference, validateStatement } from '../../src/lib/claimImport/model';
import { groupClaimRepeats } from '../../src/lib/claimRepeats';

const source = harmonyHeader+'\n'+[
    '2,22/10,Example Alpha,Zircon,11,2,500,100,normal,"written, observed",check',
    '3,23/10,Example Bravo,PMMA,23,1,0,0,normal,,',
    '3,24/10,Example Charlie,Zircon,12,1,800,800,crossed_out,struck,',
    '3,24/10,Example Delta,Metal,26,1,12600,12600,normal,,',
].join('\r\n');

describe('Harmony CSV',()=>{
    it('preserves written arithmetic conflicts and excludes crossed out rows from a sheet of EGP 12,600',()=>{
        const draft=readHarmonyCsv('\uFEFF'+source);
        expect(draft.lines.map(billedImportAmount)).toEqual([10000,0,0,1260000]);
        expect(draft.lines[0].notes).toBe('written, observed');
        expect(draft.lines[2]).toMatchObject({charge:80000,crossedOut:true,original:{amount:'800'}});
        expect(hasWrittenPriceDifference(draft.lines[0])).toBe(true);
        expect(validateStatement(draft,1270000,'2026-10',{'2':10000,'3':1260000})).toEqual([]);
    });

    it('blocks wrong sheet total even if the combined total agrees',()=>{
        const result=validateStatement(readHarmonyCsv(source),1270000,'2026-10',{'2':20000,'3':1250000});
        expect(result).toHaveLength(2);
        expect(result[1]).toContain('السطور');
    });

    it('names the sheet and the one-pound difference when a written digit changes',()=>{
        const draft=readHarmonyCsv(source.replace(',12600,12600,',',12600,12601,'));
        expect(validateStatement(draft,1270000,'2026-10',{'2':10000,'3':1260000}))
            .toEqual(expect.arrayContaining(['فرق إجمالي المستند 1 ج.م.',expect.stringContaining('شيت 3: الفرق 1')]));
    });

    it('blocks dropped or shifted columns and malformed quotes',()=>{
        expect(()=>readHarmonyCsv(source.replace('23/10,Example','Example'))).toThrow();
        expect(()=>readHarmonyCsv(source.replace('"written, observed"','"written, observed'))).toThrow();
        expect(()=>readHarmonyCsv(source.replace('sheet,date','date,sheet'))).toThrow();
        const draft=readHarmonyCsv(source);
        expect(validateStatement({...draft,lines:draft.lines.slice(1)},1270000,'2026-10',{'2':10000,'3':1260000})).not.toEqual([]);
    });

    it('supports the legacy header and leaves old case numbers out of matching',()=>{
        const draft=readHarmonyCsv('sheet,case_no,patient,service,units,unit_price,amount,flag\n1,777,Example,PMMA,1,0,,');
        expect(draft.lines[0]).toMatchObject({serial:'',date:'',teeth:'',charge:0,crossedOut:false,original:{case_no:'777'}});
        const unknown=readHarmonyCsv('sheet,case_no,patient,service,units,unit_price,amount,flag\n1,777,Example,PMMA,1,,,');
        expect(unknown.lines[0].charge).toBeNull();
        expect(validateStatement(unknown,0,'2026-10',{'1':0})).not.toEqual([]);
    });
});

describe('independent repeats',()=>{
    it('groups equal normalized or similar names across services and prices before linking',()=>{
        const rows=[
            {id:'1',patientName:'إيمان عادل',candidateIds:[],service:'Final',amount:800},
            {id:'2',patientName:'ايمان عادل',candidateIds:[],service:'Try In',amount:400},
            {id:'3',patientName:'ايمان عادلي',candidateIds:[],service:'Redo',amount:0},
            {id:'4',patientName:'أمير',candidateIds:[],service:'Final',amount:800},
        ];
        expect(groupClaimRepeats(rows).map(group=>group.map(row=>row.id))).toEqual([['1','2','3']]);
    });

    it('also groups normalized serial and candidate order without blending unrelated names',()=>{
        expect(groupClaimRepeats([
            {id:'1',serial:'701',patientName:'Example',candidateIds:[]},
            {id:'2',serial:'٠٧٠١',patientName:'Another',candidateIds:['order-1']},
            {id:'3',patientName:'Different',candidateIds:['order-1']},
            {id:'4',patientName:'Separate',candidateIds:['order-2']},
        ]).map(group=>group.map(row=>row.id))).toEqual([['1','2','3']]);
    });
});
