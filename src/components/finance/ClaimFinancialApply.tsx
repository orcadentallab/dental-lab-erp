import { useEffect, useState } from 'react';
import { supabase } from '../../lib/supabase';

type ApplyKind = 'cost' | 'rejection' | 'try_in' | 'zero';
type Preview = {
    caseId:string; mode:string; oldPayable:number; newPayable:number; paid:number; remaining:number; held:number;
    newLab:number|null; newCost:number|null; locked:boolean;
    state:{lab:number|null;cost:number|null;designer:number|null;rejected:number|null};
};
type Outcome = {id:string;caseId:string;remaining:number;orderRemaining?:number;held:number;reversalOf?:string};
type Entry = {id:string;lineId:string;kind:ApplyKind|'reverse';reason:string;occurredAt:string;active:boolean;result:Outcome};
type Confirmation = {
    key:string; orderId:string; kind:ApplyKind; amount:number; reason:string; preview:Preview;
};
type Reversal = {key:string; original:string; reason:string};
const kinds = {cost:'تعديل تكلفة المعمل',rejection:'تكلفة رفض أو إعادة',try_in:'تراي إن',zero:'استبعاد السطر بصفر',reverse:'عكس التنفيذ'};
const button='rounded-lg border border-slate-300 px-3 py-2 text-sm font-semibold disabled:opacity-50';
const primary='rounded-lg bg-teal-800 px-3 py-2 text-sm font-semibold text-white disabled:opacity-50';
const money=(value?:number|null)=>value==null?'—':value.toLocaleString('ar-EG')+' ج.م';

export default function ClaimFinancialApply({claimId,lineId,orderId,kind,amount,reason,disabled,conflict,onChanged}:{
    claimId:string;lineId:string;orderId:string;kind:ApplyKind|null;amount:number|null;reason:string;
    disabled:boolean;conflict:boolean;onChanged:()=>Promise<void>;
}) {
    const [entries,setEntries]=useState<Entry[]>([]);
    const [revision,setRevision]=useState(0);
    const [confirmation,setConfirmation]=useState<Confirmation>();
    const [reversal,setReversal]=useState<Reversal>();
    const [undoReason,setUndoReason]=useState('');
    const [result,setResult]=useState<Outcome>();
    const [error,setError]=useState('');
    const [busy,setBusy]=useState(false);
    useEffect(()=>{
        let active=true;
        void supabase.rpc('get_lab_claim_applies',{p_claim:claimId}).then(({data,error:failure})=>{
            if (!active) return;
            if (failure) setError('تعذر تحميل سجل التنفيذ.');
            else setEntries(Array.isArray(data)?data:[]);
        });
        return ()=>{active=false;};
    },[claimId,revision]);
    const active=entries.find(entry=>entry.lineId===lineId&&entry.active);
    const lineEntries=entries.filter(entry=>entry.lineId===lineId);
    const invalid=disabled||busy||!kind||!orderId||amount===null||!Number.isFinite(amount)||!reason.trim()||(kind==='cost'&&conflict);

    async function preview() {
        if (invalid || !kind || amount===null) return;
        setBusy(true);
        setError('');
        try {
            const {data,error:failure}=await supabase.rpc('preview_lab_claim_apply',{
                p_line:lineId,p_order:orderId,p_kind:kind,p_amount:amount,
            });
            if(failure)throw new Error(failure.message);
            setConfirmation({key:crypto.randomUUID(),orderId,kind,amount,reason:reason.trim(),preview:data});
        } catch(failure) {
            setError(failure instanceof Error?failure.message:'تعذرت معاينة التنفيذ.');
        } finally {setBusy(false);}
    }
    async function execute(reverseRequest?:Reversal) {
        if (busy||disabled) return;
        if (!reverseRequest && (!confirmation || confirmation.preview.locked)) return;
        if(reverseRequest)setReversal(reverseRequest);
        setBusy(true);setError('');
        try {
            const response = reverseRequest ? await supabase.rpc('reverse_lab_claim_apply',{
                p_key:reverseRequest.key,p_original:reverseRequest.original,p_reason:reverseRequest.reason,
            }) : confirmation && await supabase.rpc('apply_lab_claim_decision',{
                p_key:confirmation.key,p_line:lineId,p_order:confirmation.orderId,p_kind:confirmation.kind,
                p_amount:confirmation.amount,p_preview:confirmation.preview,p_reason:confirmation.reason,
            });
            if (!response) return;
            if(response.error)throw new Error(response.error.message);
            setResult(response.data);setReversal(undefined);setConfirmation(undefined);setUndoReason('');
            setRevision(previous=>previous+1);
            await onChanged();
        } catch(failure) {
            setError(failure instanceof Error?failure.message:'تعذر التنفيذ. تقدر تعيد نفس الطلب.');
        } finally {setBusy(false);}
    }
    const item=confirmation?.preview;
    return <section className="space-y-3 rounded-xl border border-slate-200 bg-white p-4" aria-label="تنفيذ قرار المطالبة">
        <header className="flex flex-wrap items-center justify-between gap-2"><h3 className="font-bold">تنفيذ قرار البند</h3>
            {!active && <button type="button" disabled={invalid} className={primary} onClick={()=>void preview()}>معاينة التطبيق</button>}
        </header>
        {active && <div className="flex flex-wrap items-end gap-2">
            <label className="min-w-36 flex-1 text-sm">ملاحظة العكس (اختياري)<input value={undoReason}
                disabled={busy||Boolean(reversal)} onChange={event=>setUndoReason(event.target.value)} className="block w-full rounded border border-slate-300 p-2"/></label>
            <button type="button" disabled={disabled||busy} className={button} onClick={()=>{
                setConfirmation(undefined);
                void execute(reversal ?? {key:crypto.randomUUID(),original:active.id,reason:undoReason.trim() || 'عكس قرار التطبيق بطلب المراجع'});
            }}>{reversal?'إعادة محاولة العكس':'عكس القرار'}</button>
        </div>}
        {!active && !reason.trim() && <p className="text-sm text-slate-600">اكتب السبب في قرار المراجعة قبل التطبيق.</p>}
        {item && confirmation && <div role="alertdialog" aria-label="تأكيد تطبيق القرار" className="space-y-3 rounded-lg border border-amber-300 bg-amber-50 p-3">
            <h4 className="font-bold">{kinds[confirmation.kind]} · <bdi>{item.caseId}</bdi></h4>
            <dl className="grid grid-cols-2 gap-2 text-sm">
                <div><dt>المعمل قبل ← بعد</dt><dd>{money(item.state.lab)} ← {money(item.newLab)}</dd></div>
                <div><dt>الأوردر قبل ← بعد</dt><dd>{money(item.state.cost)} ← {money(item.newCost)}</dd></div>
                <div><dt>المستحق قبل ← بعد</dt><dd>{money(item.oldPayable)} ← {money(item.newPayable)}</dd></div>
                <div><dt>المخصص حاليًا</dt><dd>{money(item.paid)}</dd></div>
            </dl>
            {item.held>0 && <p className="text-sm">فرق {money(item.held)} يبقى للمراجعة بدون توزيع تلقائي.</p>}
            {item.mode==='zero' && <p className="text-sm">صفر على بند المطالبة فقط. الأوردر ومستحقه الحالي محفوظان.</p>}
            {item.mode==='rejection' && <p className="text-sm">المبلغ {money(confirmation.amount)} على تكلفة الرفض في الأوردر الأصلي.</p>}
            {item.mode==='try_in' && <p className="text-sm">مستحق تراي إن مستقل بقيمة {money(confirmation.amount)}. تكلفة الفاينال محفوظة.</p>}
            {item.locked && <p className="font-semibold text-red-800">الشهر المحاسبي مقفول.</p>}
            <p className="text-sm">{confirmation.reason}</p>
            <div className="flex gap-2"><button type="button" className={primary} disabled={busy||disabled||item.locked} onClick={()=>void execute()}>تطبيق القرار</button>
                <button type="button" className={button} disabled={busy} onClick={()=>setConfirmation(undefined)}>إلغاء</button></div>
        </div>}
        {result && <p role="status" className="rounded bg-emerald-50 p-2 text-sm text-emerald-900">
            {result.reversalOf?'تم عكس القرار':'تم تطبيق القرار'} · متبقي مستحقات الأوردر {money(result.orderRemaining)}
            {' · '}{result.remaining<0?'رصيد غير مستهلك في المطالبة':'متبقي المطالبة'} {money(Math.abs(result.remaining))}
        </p>}
        {lineEntries.length>0 && <details><summary className="cursor-pointer text-sm">سجل التنفيذ · {lineEntries.length}</summary>
            <ul className="mt-2 space-y-2 text-sm">{lineEntries.map(entry=><li key={entry.id} className="border-t pt-2">
                {kinds[entry.kind]} · {entry.reason} · <bdi>{new Date(entry.occurredAt).toLocaleString('ar-EG')}</bdi>
            </li>)}</ul>
        </details>}
        {error && <p role="alert" className="text-sm text-red-800">{error}</p>}
    </section>;
}
