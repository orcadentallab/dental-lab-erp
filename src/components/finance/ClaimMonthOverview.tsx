import { useEffect, useState } from 'react';
import { loadClaimMonthOverview } from '../../services/supabase/labClaims';
import { claimMonthStatus, claimMonthTotals, isClaimOverdue, type MonthLabSummary } from '../../lib/claimMonthOverview';
import { ClaimsAlertBanner, ClaimsBadge, ClaimsLoadingState, ClaimsMetricTile } from './claimsUi';
import { claimsButtonSecondary, claimsCardClass, claimsFieldClass, formatEgp, type ClaimsTone } from './claimsUiTokens';

const labels: Record<ReturnType<typeof claimMonthStatus>,{label:string;tone:ClaimsTone}> = {
    missing:{label:'لم تُرفع مطالبة',tone:'slate'},
    reviewing:{label:'قيد المراجعة',tone:'amber'},
    reviewed:{label:'تمت المراجعة',tone:'blue'},
    paid:{label:'مسدد',tone:'emerald'},
    closed:{label:'مقفول',tone:'red'},
};

export default function ClaimMonthOverview({month,onMonth,onOpen,onCreate}:{
    month:string;
    onMonth:(month:string)=>void;
    onOpen:(claimId:string)=>void;
    onCreate:(labId:string)=>void;
}) {
    const [snapshot,setSnapshot] = useState<{month:string;rows:MonthLabSummary[]}>();
    const [failed,setFailed] = useState('');
    useEffect(()=>{
        let active=true;
        void loadClaimMonthOverview(month).then(rows=>{
            if (active) {
                setSnapshot({month,rows});
                setFailed('');
            }
        }).catch(()=>{
            if (active) setFailed(month);
        });
        return ()=>{active=false;};
    },[month]);
    const rows=snapshot?.month===month?snapshot.rows:undefined;
    const totals=claimMonthTotals(rows??[]);
    return <section className={claimsCardClass+' space-y-4'} aria-label="مطالبات الشهر">
        <label className="block w-fit text-sm font-semibold">شهر الشغل
            <input aria-label="شهر الشغل" type="month" value={month} className={claimsFieldClass+' mt-1'}
                onChange={event=>{if(event.target.value) onMonth(event.target.value);}} />
        </label>
        {failed===month ? <ClaimsAlertBanner tone="error" message="تعذر تحميل ملخص الشهر." />
            : !rows ? <ClaimsLoadingState message="جارٍ تحميل مطالبات الشهر…" />
            : <>
                <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                    <ClaimsMetricTile tone="primary" label="المطالبات" value={formatEgp(totals.claimed/100)} />
                    <ClaimsMetricTile tone="emerald" label="المقبول" value={formatEgp(totals.accepted/100)} />
                    <ClaimsMetricTile tone="emerald" label="المدفوع" value={formatEgp(totals.paid/100)} />
                    <ClaimsMetricTile tone="amber" label="صافي المتبقي" value={formatEgp(totals.remaining/100)} />
                </dl>
                <ul className="divide-y divide-surface-200">
                    {rows.map(row=>{
                        const meta=labels[claimMonthStatus(row)];
                        return <li key={row.lab_id} className="flex flex-wrap items-center justify-between gap-3 py-3">
                            <div>
                                <strong>{row.lab_name}</strong>
                                <div className="flex flex-wrap gap-2 mt-1">
                                    <ClaimsBadge tone={meta.tone}>{meta.label}</ClaimsBadge>
                                    {isClaimOverdue(row,month)&&<ClaimsBadge tone="amber">فات موعد المطالبة · {row.work_count} حالة</ClaimsBadge>}
                                </div>
                            </div>
                            <div className="flex flex-wrap items-center gap-2 text-sm">
                                {row.claim_id && <span>المتبقي {formatEgp(row.remaining)}</span>}
                                <button type="button" className={claimsButtonSecondary} disabled={!row.claim_id&&row.locked}
                                    onClick={()=>row.claim_id?onOpen(row.claim_id):onCreate(row.lab_id)}>
                                    {row.claim_id?'فتح المطالبة':'رفع مطالبة'}
                                </button>
                            </div>
                        </li>;
                    })}
                </ul>
                {rows.length===0&&<p>لا توجد معامل خارجية لهذا الشهر.</p>}
            </>}
    </section>;
}
