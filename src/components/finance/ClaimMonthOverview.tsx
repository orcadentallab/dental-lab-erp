import { useEffect, useState } from 'react';
import { CheckCircle2 } from 'lucide-react';
import { loadClaimMonthOverview } from '../../services/supabase/labClaims';
import { loadClaimUploads, loadReconciliationAlerts, type LabReconciliationAlert } from '../../services/supabase/labCaseReconciliation';
import { claimMonthStatus, claimMonthTotals, firstClaimMonth, isClaimOverdue, isNoActivityMonth, type MonthLabSummary } from '../../lib/claimMonthOverview';
import LabCaseReconciliation from './LabCaseReconciliation';
import { ClaimsAlertBanner, ClaimsBadge, ClaimsLoadingState, ClaimsMetricTile } from './claimsUi';
import { claimsButtonSecondary, claimsCardClass, claimsFieldClass, formatEgp, formatMonthAr, type ClaimsTone } from './claimsUiTokens';

const labels: Record<ReturnType<typeof claimMonthStatus>,{label:string;tone:ClaimsTone}> = {
    no_activity:{label:'لا توجد حركة — لا حاجة لمطالبة',tone:'emerald'},
    missing:{label:'لم تُرفع مطالبة',tone:'slate'},
    reviewing:{label:'قيد المراجعة',tone:'amber'},
    reviewed:{label:'تمت المراجعة',tone:'blue'},
    paid:{label:'مسدد',tone:'emerald'},
    closed:{label:'مقفول',tone:'red'},
};

const formatMonth = (period: string) => formatMonthAr(period);

export default function ClaimMonthOverview({month,onMonth,onOpen,onCreate,labs}:{
    month:string;
    onMonth:(month:string)=>void;
    onOpen:(claimId:string)=>void;
    onCreate:(labId:string)=>void;
    labs:{id:string;name:string}[];
}) {
    const [snapshot,setSnapshot] = useState<{
        month:string;rows:MonthLabSummary[];alerts:LabReconciliationAlert[];uploads:string[];
    }>();
    const [failed,setFailed] = useState('');
    const [revision,setRevision] = useState(0);
    const [selected,setSelected] = useState<{labId:string;month:string}>();
    const [historyLab,setHistoryLab] = useState('');
    const activeHistory = labs.find(lab=>lab.id===historyLab);

    useEffect(()=>{
        if (month<firstClaimMonth) return;
        let active=true;
        void Promise.all([loadClaimMonthOverview(month),loadReconciliationAlerts(month),loadClaimUploads(month)])
            .then(([rows,alerts,uploads])=>{
                if (active) {
                    setSnapshot({month,rows,alerts,uploads});
                    setFailed('');
                }
            }).catch(()=>{ if (active) setFailed(month); });
        return ()=>{active=false;};
    },[month,revision]);

    const data=snapshot?.month===month?snapshot:undefined;
    const rows=data?.rows;
    const uploads=new Set(data?.uploads);
    const totals=claimMonthTotals(rows??[],uploads);
    const refresh=()=>setRevision(value=>value+1);
    function jump(alert:LabReconciliationAlert) {
        const target=alert.period.slice(0,7);
        onMonth(target);
        setHistoryLab('');
        if (alert.uploaded&&alert.claim_id) onOpen(alert.claim_id);
        else setSelected({labId:alert.lab_id,month:target});
    }

    return <section className={claimsCardClass+' space-y-4'} aria-label="مطالبات الشهر">
        <label className="block w-fit text-sm font-semibold">شهر الشغل
            <input aria-label="شهر الشغل" type="month" min={firstClaimMonth} value={month} className={claimsFieldClass+' mt-1'}
                onChange={event=>{
                    if(event.target.value) {
                        setSelected(undefined);
                        onMonth(event.target.value);
                    }
                }} />
        </label>
        {month<firstClaimMonth ? <ClaimsAlertBanner tone="warning" message="المراجعة الشهرية تبدأ من أكتوبر 2026. افتح عرض التسوية المجمعة للحسابات الأقدم." />
            : failed===month ? <ClaimsAlertBanner tone="error" message="تعذر تحميل ملخص الشهر." />
            : !rows ? <ClaimsLoadingState message="جارٍ تحميل مطالبات الشهر…" />
            : <>
                {!!data?.alerts.length&&<section aria-label="معامل وشهور تحتاج مطابقة"
                    className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-amber-950">
                    <h3 className="font-bold">معامل وشهور تحتاج مطابقة</h3>
                    <ul className="mt-2 divide-y divide-amber-200">
                        {data.alerts.map(alert=><li key={alert.lab_id+alert.period} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
                            <div>
                                <strong>{alert.lab_name} · {formatMonth(alert.period)}</strong>
                                <p>{alert.unmatched_lines>0&&`${alert.unmatched_lines} بند بدون مطابقة · `}{alert.unmatched_orders} {alert.uploaded?'أوردر لم يرد في المطالبة':'أوردر يحتاج مطابقة'}</p>
                            </div>
                            <button type="button" className={claimsButtonSecondary} onClick={()=>jump(alert)}>افتح المراجعة</button>
                        </li>)}
                    </ul>
                </section>}
                <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                    <ClaimsMetricTile tone="primary" label="المطالبات والحالات المطابقة" value={formatEgp((totals.claimed+totals.reconciled)/100)}
                        hint={totals.reconciled > 0 ? `مطالبات ${formatEgp(totals.claimed/100)} · حالات مطابقة ${formatEgp(totals.reconciled/100)}` : undefined} />
                    <ClaimsMetricTile tone="emerald" label="المقبول والمطابق" value={formatEgp(totals.accepted/100)} />
                    <ClaimsMetricTile tone="emerald" label="المدفوع" value={formatEgp(totals.paid/100)} hint="للمطالبات والحالات المطابقة في الشهر" />
                    <ClaimsMetricTile tone="amber" label="صافي المتبقي" value={formatEgp(totals.remaining/100)} />
                </dl>
                <ul className="divide-y divide-surface-200">
                    {rows.map(row=>{
                        const hasClaim=Boolean(row.claim_id&&uploads.has(row.claim_id));
                        const noActivity=isNoActivityMonth(row);
                        const completed=!hasClaim && row.work_count>0 && !data?.alerts.some(alert=>alert.lab_id===row.lab_id&&alert.period.slice(0,7)===month);
                        const meta=row.locked
                            ? {label:!hasClaim?'تمت المطابقة والإقفال':'مكتمل ومقفول',tone:'emerald' as const}
                            : completed
                              ? {label:'متطابق مع الدفعات · بانتظار الاعتماد',tone:'blue' as const}
                              : labels[claimMonthStatus(row)];
                        const open=selected?.labId===row.lab_id&&selected.month===month;
                        return <li key={row.lab_id} className="space-y-3 py-3">
                            <div className="flex flex-wrap items-center justify-between gap-3">
                                <div>
                                    <div className="flex items-center gap-1.5">
                                        {(row.locked || noActivity) && <CheckCircle2 className="h-4 w-4 text-emerald-600" aria-hidden="true" />}
                                        <strong>{row.lab_name}</strong>
                                    </div>
                                    <div className="mt-1 flex flex-wrap gap-2">
                                        <ClaimsBadge tone={meta.tone} icon={row.locked || noActivity ? <CheckCircle2 className="h-3.5 w-3.5" /> : undefined}>{meta.label}</ClaimsBadge>
                                        {!completed&&isClaimOverdue(row,month)&&<ClaimsBadge tone="amber">فات موعد المطالبة · {row.work_count} حالة</ClaimsBadge>}
                                    </div>
                                </div>
                                {!noActivity && (
                                    <div className="flex flex-wrap items-center gap-2 text-sm">
                                        {hasClaim && <span>المتبقي {formatEgp(row.remaining)}</span>}
                                        {!hasClaim&&<button type="button" className={claimsButtonSecondary} aria-expanded={open}
                                            onClick={()=>setSelected(open?undefined:{labId:row.lab_id,month})}>{row.locked?'عرض الحالات':'مطابقة الحالات'}</button>}
                                        <button type="button" className={claimsButtonSecondary} disabled={!row.claim_id&&row.locked}
                                            onClick={()=>row.claim_id?onOpen(row.claim_id):onCreate(row.lab_id)}>
                                            {hasClaim?'فتح المطالبة':row.claim_id?'متابعة رفع المطالبة':'رفع مطالبة'}
                                        </button>
                                    </div>
                                )}
                            </div>
                            {open&&!hasClaim&&!noActivity&&<LabCaseReconciliation key={row.lab_id+month}
                                scope={{labId:row.lab_id,month,history:false}} lab={row.lab_name} locked={row.locked} onChanged={refresh}/>}
                        </li>;
                    })}
                </ul>
                {rows.length===0&&<p>لا توجد معامل خارجية لهذا الشهر.</p>}
            </>}
        <section aria-label="تسوية ما قبل أكتوبر 2026" className="space-y-3 border-t border-surface-200 pt-4">
            <label className="block w-fit text-sm font-semibold">تسوية كل الحسابات قبل أكتوبر 2026
                <select className={claimsFieldClass+' mt-1'} value={historyLab} onChange={event=>setHistoryLab(event.target.value)}>
                    <option value="">اختر المعمل لعرض الحسابات القديمة</option>
                    {labs.map(lab=><option key={lab.id} value={lab.id}>{lab.name}</option>)}
                </select>
            </label>
            {activeHistory&&<LabCaseReconciliation key={activeHistory.id} scope={{labId:activeHistory.id,month,history:true}}
                lab={activeHistory.name} onChanged={refresh}/>}
        </section>
    </section>;
}
