import type { groupClaimReviewRepeats } from '../../lib/claimRepeats';
import type { ClaimDecision } from '../../services/supabase/labClaims';
import { ClaimsBadge } from './claimsUi';
import { claimsButtonSecondary, claimsCardClass, formatEgp } from './claimsUiTokens';

export function ClaimRepeatList({groups, decisions, onShow, onGroup, locked}: {
    groups: ReturnType<typeof groupClaimReviewRepeats>;
    decisions:ClaimDecision[];
    onShow:(ids:string[])=>void;
    onGroup:(ids:string[])=>void;
    locked:boolean;
}) {
    const decisionsByLine=new Map(decisions.map(decision=>[decision.line_id,decision]));
    if (!groups.length) return null;
    return <section className={claimsCardClass+' space-y-3'} aria-label="الحالات المتكررة">
        <h3 className="font-bold">الحالات المتكررة <ClaimsBadge tone="amber">{groups.length} مجموعة</ClaimsBadge></h3>
        {groups.map(group=>{
            const ids=group.map(({id})=>id);
            const savedGroup=group[0].line.review_group_id;
            const grouped=savedGroup&&group.every(({line})=>line.review_group_id===savedGroup);
            return <details key={ids[0]} className="rounded-lg border border-surface-200 p-3">
                <summary className="cursor-pointer font-semibold">{[...new Set(group.map(row=>row.patientName).filter(Boolean))].join('، ')||'رقم أو أوردر مكرر'} · {group.length} بنود</summary>
                <ul className="divide-y divide-surface-100">
                    {group.map(({line,candidateCode,id})=>{
                        const raw=line.raw_text;
                        const decision=decisionsByLine.get(id);
                        const accepted=decision?.decided_amount;
                        const resolved=accepted!=null;
                        const claimed=raw.voidAtSource&&raw.sourceAmountPiasters!=null?raw.sourceAmountPiasters/100:line.claimed_amount;
                        return <li key={id} className="flex flex-wrap items-center gap-2 py-2 text-sm">
                            <span>{raw.sourceSheet?`شيت ${raw.sourceSheet} · `:''}سطر {raw.sourceLineNo??line.line_no}</span>
                            <bdi>{raw.date??'—'}</bdi><span>{raw.service??'—'}</span><span>الأسنان {raw.teeth??'—'}</span>
                            <span>العدد {raw.units??'—'}</span><span>{formatEgp(claimed)}</span>
                            <span>رقم الشيت {raw.externalReference??'—'}</span><bdi>{candidateCode??decision?.details.linkedCaseId??'—'}</bdi>
                            <ClaimsBadge tone={resolved?'emerald':'amber'}>{raw.voidAtSource?'مشطوب · خارج الإجمالي':resolved?`المقبول ${formatEgp(accepted)}`:'بانتظار القرار'}</ClaimsBadge>
                            {resolved&&line.claimed_amount!==null&&line.claimed_amount!==accepted&&
                                <span>الفرق {formatEgp(line.claimed_amount-accepted)}</span>}
                        </li>;
                    })}
                </ul>
                <div className="flex flex-wrap gap-2">
                    <button type="button" className={claimsButtonSecondary} onClick={()=>onShow(ids)}>مراجعة البنود</button>
                    {!locked&&!grouped&&<button type="button" className={claimsButtonSecondary} onClick={()=>onGroup(ids)}>حفظ المجموعة</button>}
                </div>
            </details>;
        })}
    </section>;
}
