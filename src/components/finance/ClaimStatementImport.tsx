import { useEffect, useRef, useState } from 'react';
import { claimFileHash, hasClaimFileHash } from '../../services/supabase/labClaims';
import { extractClaimStatement } from '../../lib/claimImport/extract';
import { isClaimCsv } from '../../lib/claimImport/harmonyCsv';
import { readHarmonyPilot } from '../../lib/claimImport/harmony';
import { billedImportAmount, hasWrittenPriceDifference, claimLabPolicy, emptyImportLine, piasters, validateStatement, type ImportLine, type StatementDraft } from '../../lib/claimImport/model';
import { ClaimsAlertBanner } from './claimsUi';
import { claimsButtonPrimary, claimsButtonSecondary, claimsCardClass, claimsFieldClass, formatEgp } from './claimsUiTokens';

const textColumns = [['patient','الحالة'],['serial','رقم الشيت'],['date','التاريخ'],['service','الخدمة'],['teeth','الأسنان'],['notes','ملاحظات']] as const;
const numberColumns = [['units','عدد'],['unitPrice','سعر الوحدة'],['gross','الإجمالي'],['discount','الخصم'],['charge','المبلغ']] as const;

export default function ClaimStatementImport({lab, period, busy, typedTotal, knownHashes = [], onSave}: {
    lab: string;
    period: string;
    busy: boolean;
    typedTotal?: number;
    knownHashes?: string[];
    onSave: (file:File, total:number, lines:ImportLine[], serial:boolean, sheetTotals?: Record<string,number|null>) => Promise<void>;
}) {
    const policy = claimLabPolicy(lab);
    const [file,setFile] = useState<File>();
    const [draft,setDraft] = useState<StatementDraft>();
    const [sheetTotal,setSheetTotal] = useState('');
    const [writtenTotals,setWrittenTotals] = useState<Record<string,string>>({});
    const [sheet,setSheet] = useState(1);
    const fileInput = useRef<HTMLInputElement>(null);
    const [reading,setReading] = useState(false);
    const [saving,setSaving] = useState(false);
    const saveLock = useRef(false);
    const [message,setMessage] = useState('');
    const [hash,setHash] = useState('');
    const [savedHash,setSavedHash] = useState('');
    const [preview,setPreview] = useState('');
    const [rotation,setRotation] = useState(0);
    const [photoRatio,setPhotoRatio] = useState(1);
    const sideways = rotation % 180 !== 0;
    const [zoom,setZoom] = useState(100);
    const [contrast,setContrast] = useState(false);
    const [currentRow,setCurrentRow] = useState(0);
    const [revision,setRevision] = useState(0);
    const [verified,setVerified] = useState(false);
    const request = useRef(0);
    const imageScroller = useRef<HTMLDivElement>(null);
    const duplicate = knownHashes.includes(hash);
    const total = typedTotal ?? piasters(sheetTotal);
    const sheetControls=Object.fromEntries(Object.entries(writtenTotals).map(([key,value])=>[key,piasters(value)]));
    const sheetNumbers=[...new Set(draft?.lines.flatMap(line=>line.sheet?[line.sheet]:[])??[])];
    const harmonyDraft=draft?.kind==='harmony-photo'||draft?.kind==='harmony-csv';
    const issues = draft ? validateStatement(draft,total,period,sheetControls) : [];

    useEffect(() => {
        if (!file) return;
        const url = URL.createObjectURL(file);
        setPreview(url);
        return () => URL.revokeObjectURL(url);
    }, [file]);

    async function selectFile(selected?: File) {
        const generation = ++request.current;
        setFile(selected);
        setDraft(undefined);
        setHash('');
        setWrittenTotals({});
        setSavedHash('');
        setMessage('');
        setVerified(false);
        setRotation(0);
        setZoom(100);
        setPhotoRatio(1);
        setReading(Boolean(selected));
        if (!selected) return;
        if ((!['application/pdf','image/jpeg','image/png'].includes(selected.type) && !(policy.kind==='harmony-photo' && isClaimCsv(selected))) || !selected.size || selected.size > 20*1024*1024) {
            setFile(undefined);
            setMessage('اختر نوع ملف المعمل بحجم أقل من ٢٠ ميجابايت.');
            setReading(false);
            return;
        }
        const pageNumber = /^(1|2|3)\.[^.]+$/.exec(selected.name);
        if (pageNumber) setSheet(Number(pageNumber[1]));
        try {
            const nextHash = await claimFileHash(selected);
            if (generation !== request.current) return;
            setHash(nextHash);
            void hasClaimFileHash(nextHash).then(found=>{
                if (found && generation === request.current) setSavedHash(nextHash);
            }).catch(()=>{});
            const result = await extractClaimStatement(policy.kind, selected);
            if (generation !== request.current) return;
            setDraft(result);
        } catch (error) {
            if (generation !== request.current) return;
            if (isClaimCsv(selected)) {
                setMessage(error instanceof Error ? error.message : 'تعذرت قراءة CSV.');
                return;
            }
            setDraft({kind:policy.kind === 'harmony-photo' ? 'harmony-photo' : 'manual',lines:[emptyImportLine()],sourceTotal:null});
            setMessage('تعذرت القراءة التلقائية. يمكنك إدخال البنود من المستند.');
        } finally {
            if (generation === request.current) setReading(false);
        }
    }

    function patchRow(index:number, patch:Partial<ImportLine>) {
        setDraft(current => current && ({...current,lines:current.lines.map((row,i) => i===index ? {
            ...row,...patch,
            original:row.original ?? (row.aiFields ? {
                patient:row.patient,date:row.date,service:row.service,tooth_numbers:row.teeth,
                units:row.units,unit_price_piasters:row.unitPrice,amount_piasters:row.charge,note:row.notes,
            } : undefined),
        } : row)}));
        setVerified(false);
    }

    async function readPrefill(source?:File) {
        if (!source || !draft) return;
        try {
            const value:unknown = JSON.parse(await source.text());
            const lines = readHarmonyPilot(value,sheet);
            if (!lines.length) throw new Error('Missing sheet');
            setDraft({...draft,lines});
            setRevision(n => n+1);
            setVerified(false);
            setMessage('تم تحميل قراءة أولية. راجع كل القيم المعلّمة في الصورة.');
        } catch {
            setMessage('ملف القراءة لا يحتوي على بنود هذا الشيت.');
        }
    }

    async function save() {
        if (saveLock.current || !verified || !file || !draft || total === null || duplicate || issues.length) return;
        saveLock.current = true;
        setSaving(true);
        try {
            setMessage('');
            const lines=draft.lines.map(row=>({...row,documentDate:draft.invoiceDate,
                sheet:draft.kind==='harmony-photo'?row.sheet??String(sheet):row.sheet}));
            await onSave(file,total,lines,policy.serial,draft.kind==='harmony-csv'?sheetControls:undefined);
            setFile(undefined);
            setDraft(undefined);
            setSheetTotal('');
            if (fileInput.current) fileInput.current.value='';
        } catch (error) {
            const detail = typeof error === 'object' && error && 'message' in error ? String(error.message) : '';
            setMessage(detail || 'تعذر حفظ البنود. أعِد فتح المطالبة للتحقق قبل المحاولة.');
        } finally {
            saveLock.current = false;
            setSaving(false);
        }
    }

    return (
        <section className={claimsCardClass + ' space-y-3'} aria-label="استيراد بنود المطالبة">
            <label className="block text-sm font-semibold">
                مستند المطالبة
                <input ref={fileInput} type="file" disabled={saving} accept={policy.kind==='harmony-photo'?'.csv,text/csv,image/jpeg,image/png':'application/pdf,image/jpeg,image/png'} className={claimsFieldClass + ' mt-1'}
                    onChange={event => void selectFile(event.target.files?.[0])} />
            </label>
            {typedTotal === undefined && <label className="block text-sm font-semibold">
                إجمالي المستند المكتوب
                <input className={claimsFieldClass} inputMode="decimal" value={sheetTotal} onChange={e=>setSheetTotal(e.target.value)} />
            </label>}
            {file && <p className="text-xs">{file.name}</p>}
            {reading && <p role="status">جارٍ قراءة المستند…</p>}
            {message && <ClaimsAlertBanner tone="warning" message={message} />}
            {duplicate && <ClaimsAlertBanner tone="warning" message="سبق تسجيل بنود هذا المستند في المطالبة." />}
            {file && !duplicate && savedHash && savedHash===hash &&
                <ClaimsAlertBanner tone="warning" message="توجد نسخة محفوظة من هذا الملف. راجع المطالبة قبل إضافة البنود." />}
            {draft && file && (
                <>
                    {draft.kind === 'harmony-csv' && <div className="flex flex-wrap gap-3">
                        {sheetNumbers.map(number=><label key={number} className="text-sm">
                            الإجمالي المكتوب لشيت {number}
                            <input className={claimsFieldClass} inputMode="decimal" value={writtenTotals[number]??''}
                                onChange={event=>{setWrittenTotals({...writtenTotals,[number]:event.target.value});setVerified(false);}} />
                        </label>)}
                    </div>}
                    {draft.kind === 'harmony-photo' && (
                        <div className="flex flex-wrap gap-3">
                            <label>رقم الشيت <select value={sheet} onChange={e=>setSheet(Number(e.target.value))}>
                                <option>1</option><option>2</option><option>3</option>
                            </select></label>
                            <label>تحميل القراءة الأولية للشيت <input type="file" accept=".json" onChange={e=>void readPrefill(e.target.files?.[0])} /></label>
                        </div>
                    )}
                    <div className={draft.kind==='harmony-csv'?'':'grid gap-4 xl:grid-cols-[minmax(250px,1fr)_minmax(0,2fr)]'}>
                        {draft.kind!=='harmony-csv'&&<div>
                            {file.type.startsWith('image/') ? (
                                <>
                                    <div className="flex flex-wrap gap-2 pb-2">
                                        <button type="button" className={claimsButtonSecondary} onClick={()=>setRotation(n=>(n+90)%360)}>تدوير</button>
                                        <button type="button" className={claimsButtonSecondary} onClick={()=>setZoom(n=>n===200?100:n+50)}>تكبير {zoom}%</button>
                                        <button type="button" className={claimsButtonSecondary} onClick={()=>{setContrast(!contrast);}}>تباين</button>
                                    </div>
                                    <div className="max-h-[32rem] overflow-auto" ref={imageScroller}>
                                        <div className="relative mx-auto" style={{width:zoom+'%',aspectRatio:sideways?1/photoRatio:photoRatio}}>
                                            <img alt="صورة الشيت" src={preview} className="absolute left-1/2 top-1/2 max-w-none"
                                                onLoad={event=>setPhotoRatio(event.currentTarget.naturalWidth/event.currentTarget.naturalHeight)}
                                                style={{width:(sideways?100*photoRatio:100)+'%',
                                                    transform:`translate(-50%, -50%) rotate(${rotation}deg)`,
                                                    filter:contrast?'grayscale(1) contrast(1.65)':undefined}} />
                                        </div>
                                    </div>
                                    <p className="text-xs">السطر المحدد {currentRow+1}</p>
                                </>
                            ) : <iframe className="h-80 w-full rounded-lg" src={preview} title="ملف المطالبة" />}
                        </div>}
                        <div className="overflow-x-auto">
                            <table className="w-full text-sm" key={revision}>
                                <thead><tr><th>السطر</th>{textColumns.filter(([key])=>key!=='serial'||policy.serial).map(([key,label])=><th key={key}>{label}</th>)}
                                {numberColumns.map(([key,label])=><th key={key}>{label}</th>)}
                                {draft.kind === 'harmony-photo' && <th>مجاني مؤكد</th>}{harmonyDraft&&<th>المصدر والمراجعة</th>}<th>إجراء</th></tr></thead>
                                <tbody>{draft.lines.map((row,index)=><tr key={index} className="border-t border-surface-200" onFocus={()=>{
                                    setCurrentRow(index);
                                    const viewport=imageScroller.current;
                                    if (viewport && zoom>100 && rotation===0) viewport.scrollTop=(index+1)/(draft.lines.length+1)*(viewport.scrollHeight-viewport.clientHeight);
                                }}>
                                    <th>{row.sheet ? `${row.sheet} / ${row.sourceRow??'إضافي'}` : index+1}</th>
                                    {textColumns.filter(([key])=>key!=='serial'||policy.serial).map(([key,label])=><td key={key} className={row.aiFields?.[key] ? 'bg-amber-50' : ''}>
                                        <input className="min-w-24 w-full border p-1" aria-label={`${label} ${index+1}`} title={row.aiFields?.[key]?'قراءة أولية تحتاج مراجعة':undefined}
                                            placeholder={key==='date'?'يوم/شهر':undefined}
                                            value={row[key]} onChange={e=>patchRow(index,{[key]:e.target.value})} />
                                    </td>)}
                                    {numberColumns.map(([key,label])=><td key={key} className={row.aiFields?.[key] ? 'bg-amber-50' : ''}>
                                        <input className="w-20 border p-1" inputMode="decimal" aria-label={`${label} ${index+1}`}
                                            key={key+(row.included?'included':'regular')}
                                            defaultValue={row[key]===null?'':key==='units'?row[key]:row[key]/100}
                                            onBlur={e=>{
                                                const value=piasters(e.target.value);
                                                patchRow(index,{[key]:value===null?null:key==='units'?value/100:value});
                                            }} />
                                    </td>)}
                                    {draft.kind === 'harmony-photo' && <td><input type="checkbox" aria-label={`مجاني ${index+1}`} checked={row.included??false}
                                        onChange={e=>patchRow(index,e.target.checked?{included:true,charge:0,gross:0,discount:0}:{included:false,charge:null,gross:null,discount:null})} /></td>}
                                    {harmonyDraft&&<td className="min-w-28">
                                        {draft.kind==='harmony-photo'&&<label><input type="checkbox" checked={row.crossedOut??false}
                                            onChange={event=>patchRow(index,{crossedOut:event.target.checked})} /> مشطوب</label>}
                                        {row.crossedOut&&<p>مشطوب · خارج الإجمالي</p>}
                                        {hasWrittenPriceDifference(row)&&<p className="font-semibold text-amber-800">فرق السعر</p>}
                                        {row.flag&&<p>{row.flag}</p>}
                                        {row.late&&<label>رقم الشيت <input className="w-12 border" value={row.sheet??''}
                                            onChange={event=>patchRow(index,{sheet:event.target.value.trim()})}/></label>}
                                    </td>}
                                    <td><button type="button" disabled={draft.kind==='harmony-csv'&&!row.late} className={claimsButtonSecondary} onClick={()=>{
                                        setDraft({...draft,lines:draft.lines.filter((_,i)=>i!==index)});
                                        setRevision(n=>n+1);
                                        setVerified(false);
                                    }}>حذف</button></td>
                                </tr>)}</tbody>
                            </table>
                        </div>
                    </div>
                    <details><summary>خيارات البنود</summary><button type="button" className={claimsButtonSecondary}
                        onClick={()=>{setDraft({...draft,lines:[...draft.lines,{...emptyImportLine(),...(harmonyDraft?{late:true,sheet:draft.kind==='harmony-photo'?String(sheet):sheetNumbers[0]}:{})}]});setVerified(false);}}>إضافة سطر</button></details>
                    <p>مجموع البنود {formatEgp(draft.lines.reduce((sum,row)=>sum+billedImportAmount(row),0)/100)}</p>
                    {issues.length>0 && <ul className="text-sm text-red-800">{issues.map(issue=><li key={issue}>{issue}</li>)}</ul>}
                    <label className="flex gap-2 text-sm"><input type="checkbox" checked={verified} onChange={e=>setVerified(e.target.checked)} /> راجعت البنود والإجمالي مع المستند</label>
                    <button type="button" className={claimsButtonPrimary} disabled={busy||saving||duplicate||issues.length>0||!verified} onClick={()=>void save()}>حفظ البنود للمراجعة</button>
                </>
            )}
        </section>
    );
}
