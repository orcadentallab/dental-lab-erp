import { claimsButtonPrimary, claimsButtonSecondary } from './claimsUiTokens';

const sections = [
    {id:'lines', label:'المطالبة والبنود'},
    {id:'accounts', label:'الحسابات والدفعات'},
    {id:'month', label:'الإقفال والسجل'},
] as const;

export type ClaimReviewTab = typeof sections[number]['id'];

export function ClaimReviewTabs({current,onChange}:{current:ClaimReviewTab;onChange:(tab:ClaimReviewTab)=>void}) {
    return <div role="tablist" aria-label="أقسام المطالبة" className="flex flex-wrap gap-2">
        {sections.map(({id,label},index)=><button key={id} type="button" role="tab" id={'claim-tab-'+id}
            aria-controls={'claim-panel-'+id} aria-selected={id===current} tabIndex={id===current?0:-1}
            className={id===current?claimsButtonPrimary:claimsButtonSecondary}
            onClick={()=>onChange(id)} onKeyDown={event=>{
                const offset=event.key==='ArrowRight'?-1:event.key==='ArrowLeft'?1:0;
                if (!offset) return;
                event.preventDefault();
                const next=sections[(index+offset+sections.length)%sections.length].id;
                onChange(next);
                document.getElementById('claim-tab-'+next)?.focus();
            }}>{label}</button>)}
    </div>;
}
