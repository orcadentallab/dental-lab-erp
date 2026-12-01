import { describe, expect, it } from 'vitest';
import { normalizePatient, readAllStars, readDrM, type WordBox } from '../../src/lib/claimImport/pdf';
import { claimWorkDate, piasters, validateStatement } from '../../src/lib/claimImport/model';
import { readHarmonyPilot } from '../../src/lib/claimImport/harmony';

const header = ['DATE','ORDER','PATIENT /','TEETH','MATERIAL','UNITS','UNIT','TRY-IN','TRY-IN','GROSS','DISCOUNT','CHARGE','PAID','BALANCE'];
const col = [20,70,125,200,320,370,400,445,480,525,580,630,670,720];
const at = (y:number, cells: Array<[number,string]>):WordBox[] => cells.map(([i,text])=>({x:col[i],y,text}));
const invoice = [
    ...at(200,header.map((text,index)=>[index,text])),
    ...at(170,[[0,'07 Oct 2026'],[1,'#B-0001'],[2,'كريم'],[3,'17'],[4,'E-max'],[5,'1'],[6,'300.00'],[9,'300.00'],[10,'—'],[11,'300.00']]),
    ...at(160,[[2,'609'],[4,'Press']]),
    ...at(135,[[0,'08 Oct 2026'],[1,'#B-0002'],[2,'Sample'],[4,'Zirconia'],[5,'2'],[6,'500.00'],[9,'1,000.00'],[10,'—'],[11,'1,000.00']]),
    ...at(125,[[2,'610']]),
    ...at(100,[[0,'2 case(s)'],[5,'3'],[11,'1,300.00']]),
];

describe('claim statement extraction',()=>{
    it('reads row extents and control totals from an offset table, ignoring the teeth and payments',()=>{
        const moved = invoice.map(box=>({...box,x:box.x+30}));
        const draft=readAllStars([moved,at(20,[[11,'90,000.00']])]);
        expect(draft.lines.map(({charge,service,serial})=>({charge,service,serial}))).toEqual([
            {charge:30000,service:'E-max Press',serial:'609'},{charge:100000,service:'Zirconia',serial:'610'},
        ]);
        expect(validateStatement(draft,130000)).toEqual([]);
        expect(normalizePatient('ميرك',true)).toBe('كريم');
        expect(normalizePatient('كريم')).toBe('كريم');
    });

    it.each(['changed digit','dropped row','shifted column'])('blocks a %s',mutation=>{
        const page = mutation==='dropped row' ? invoice.filter(box=>box.y!==135 && box.y!==125)
            : invoice.map(box=>box.y===170&&box.x===col[11]
                ? {...box,...(mutation==='changed digit'?{text:'301.00'}:{x:col[12]})}:box);
        expect(validateStatement(readAllStars([page]),130000).length).toBeGreaterThan(0);
    });

    it('reads Dr.M arithmetic without executing text and does not assign the invoice date to cases',()=>{
        const source = [
            ...at(210,[[0,'Date: 11.11.2026']]),...at(190,[[0,'Example 51'],[4,'2 Zirconia'],[11,'2*480=960']]),
            ...at(160,[[0,'Second 52'],[4,'1 Try In'],[11,'50']]),...at(100,[[0,'Total'],[11,'1010']]),
        ];
        const draft=readDrM([source]);
        expect(draft.lines.map(row=>row.date)).toEqual(['','']);
        expect(draft.invoiceDate).toBe('2026-11-11');
        expect(validateStatement(draft,101000)).toEqual([]);
        expect(validateStatement(readDrM([source.map(box=>box.text==='2*480=960'?{...box,text:'2*470=960'}:box)]),101000)).not.toEqual([]);
    });

    it('normalizes handwritten dates and rejects invalid calendar days',()=>{
        expect(claimWorkDate('٢٢/١٠','2026-10')).toBe('2026-10-22');
        expect(claimWorkDate('03/01','2026-12')).toBe('2027-01-03');
        expect(claimWorkDate('31/02','2026-02')).toBeUndefined();
    });

    it('reads Arabic amounts in piasters and preserves uncertainty in pilot photos',()=>{
        expect(piasters('١٬٢٠٥٫٠٢')).toBe(120502);
        expect(piasters('۱٬۲۰۵٫۰۲')).toBe(120502);
        expect(piasters('12,06')).toBeNull();
        expect(readHarmonyPilot({lines:[{id:'harmony-2-1',patientName:'Sample',amount:400,uncertainFields:['handwritten_amount']}]},2))
            .toMatchObject([{patient:'Sample',charge:null,aiFields:{patient:'low'}}]);
    });
});
