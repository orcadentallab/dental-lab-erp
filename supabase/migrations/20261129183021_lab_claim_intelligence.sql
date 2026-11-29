begin;
set local lock_timeout='5s';

create table public.lab_claim_suggestion_events (
 id bigint generated always as identity primary key,
 claim_id uuid not null references public.lab_claims(id),
 line_id uuid references public.lab_claim_lines(id),
 action text not null check(action in ('generate','dismiss','restore')),
 request_id uuid not null unique,
 generation_id bigint references public.lab_claim_suggestion_events(id),
 reversal_of bigint unique references public.lab_claim_suggestion_events(id),
 payload jsonb not null,
 actor uuid not null,
 reason text not null,
 occurred_at timestamptz not null default clock_timestamp()
);
create index on public.lab_claim_suggestion_events(claim_id,id desc);
create index on public.lab_claim_suggestion_events(generation_id,line_id,id desc);
alter table public.lab_claim_suggestion_events enable row level security;
revoke all on public.lab_claim_suggestion_events from public,anon,authenticated;
grant select on public.lab_claim_suggestion_events to authenticated;
create policy lab_suggestion_admin_select on public.lab_claim_suggestion_events for select to authenticated
 using ((select public.can_manage_lab_claims()));

create function public.claim_match_key(v text)
returns text language sql immutable set search_path='' as $$
 select btrim(regexp_replace(translate(lower(normalize(coalesce(v,''), NFKC)),
 'أإآٱىةًٌٍَُِّْـٰ','اااايه'), '[^[:alnum:]ء-ي]+',' ','g'));
$$;
create function public.claim_match_date(v text)
returns date language plpgsql immutable set search_path='' as $$
begin
 if v ~ '^\d{4}-\d{2}-\d{2}$' then return v::date; end if;
 return null;
exception when datetime_field_overflow or invalid_datetime_format then return null;
end $$;
create function public.claim_match_service(v text)
returns text language sql immutable set search_path='' as $$
 select case when public.claim_match_key(v) in ('زيركون','zirconia') or public.claim_match_key(v) ~ '^zr( |$)' then 'zirconia'
             when public.claim_match_key(v) in ('ايماكس','امكس','emax','e max') then 'emax'
             else public.claim_match_key(v) end;
$$;

create function public.compute_lab_claim_suggestions(p_claim uuid) returns jsonb
language sql stable security definer set search_path='' as $$
with claim as (select * from public.lab_claims where id=p_claim and public.can_manage_lab_claims()),
lines as (
 select l.*, public.claim_match_key(l.raw_text->>'patientName') patient,
   public.claim_match_key(l.raw_text->>'doctorName') doctor,
   public.claim_match_service(l.raw_text->>'service') service,
   nullif(btrim(l.raw_text->>'orderCode'),'') code,
   nullif(btrim(l.raw_text->>'externalReference'),'') external_ref,
   public.claim_match_date(l.raw_text->>'date') work_date,
   nullif(l.raw_text->>'units','') units
 from claim c join public.lab_claim_lines l on l.claim_id=c.id
 where l.raw_text->>'voidAtSource' is distinct from 'true'
   and not (l.raw_text->>'includedTryIn' is not distinct from 'true' and coalesce(l.claimed_amount,0)=0)
), eligible_orders as (
 select o.id,o.case_id,o.supplier_id,o.lab_cost,o.issue_state,o.original_order_id,o.is_redo,o.production_status,o.delivery_type,
   o.external_sheet_number,o.external_sheet_supplier_id,
   public.claim_match_key(o.patient_name) patient,public.claim_match_key(d.name) doctor,
   coalesce(o.accounting_delivery_date,o.actual_delivery_date,o.delivery_date,o.created_at::date) work_date,
   (o.original_order_id is not null and exists(select 1 from public.orders original
       where original.id=o.original_order_id and not coalesce(original.is_deleted,false))) original_exists,
   array(select distinct public.claim_match_service(i.product_type) from public.order_items i where i.order_id=o.id) services
 from claim c join public.orders o on (
    (o.supplier_id=c.lab_id and coalesce(o.accounting_delivery_date,o.actual_delivery_date,o.delivery_date,o.created_at::date)
       between c.period-45 and (c.period+interval '1 month')::date+45)
    or exists(select 1 from lines l where l.code=o.case_id or l.matched_order_id=o.id
       or (l.external_ref=o.external_sheet_number and o.external_sheet_supplier_id=c.lab_id))
 )
 left join public.doctors d on d.id=o.doctor_id
 where not coalesce(o.is_deleted,false)
), evidence as (
 select l.id line_id,o.id order_id,o.case_id,o.work_date,
   coalesce(o.supplier_id=c.lab_id,false) same_lab,
   coalesce(l.code=o.case_id,false) exact_code,
   coalesce(l.external_ref=o.external_sheet_number and o.external_sheet_supplier_id=c.lab_id,false) exact_ref,
   l.patient<>'' and l.patient=o.patient exact_patient,
   l.patient<>'' and o.patient<>'' and l.patient<>o.patient
     and split_part(l.patient,' ',1)<>split_part(o.patient,' ',1) different_patient,
   l.patient<>'' and o.patient<>'' and split_part(l.patient,' ',1)=split_part(o.patient,' ',1)
     and (strpos(' '||o.patient||' ',' '||l.patient||' ')>0 or strpos(' '||l.patient||' ',' '||o.patient||' ')>0) similar_patient,
   l.doctor<>'' and l.doctor=o.doctor exact_doctor,
   l.doctor<>'' and o.doctor<>'' and l.doctor<>o.doctor different_doctor,
   coalesce(abs(l.work_date-o.work_date)<=7,false) near_date,
   l.service<>'' and l.service=any(o.services) same_service,
   l.claimed_amount-o.lab_cost amount_diff,
   coalesce(o.is_redo,false) or o.issue_state='redo' or o.delivery_type='try_in' requires_original,
   o.original_exists,
   (o.issue_state is not null and o.issue_state<>'none') has_issue,
   exists(select 1 from public.lab_claim_lines old join public.lab_claims oc on oc.id=old.claim_id
          join public.lab_claim_latest_decisions od on od.line_id=old.id
          where oc.lab_id=c.lab_id and oc.period<c.period and old.matched_order_id=o.id and od.decided_amount>0
           and public.claim_match_service(old.raw_text->>'service')=l.service and l.service<>'') previously_billed
 from claim c cross join lines l cross join eligible_orders o
 where l.code=o.case_id or l.matched_order_id=o.id or (l.external_ref=o.external_sheet_number and o.external_sheet_supplier_id=c.lab_id)
    or (o.supplier_id=c.lab_id and l.patient<>'' and split_part(l.patient,' ',1)=split_part(o.patient,' ',1)
       and (l.work_date is null or abs(l.work_date-o.work_date)<=45))
), scored as (
 select e.*,
 least(100,(case when exact_code then 76 when exact_ref then 72 else 0 end)
   +(case when exact_patient then 46 when similar_patient then 22 else 0 end)
   +case when exact_doctor then 16 else 0 end +case when near_date then 12 else 0 end
   +case when amount_diff=0 then 10 else 0 end +case when same_service then 6 else 0 end
   -case when not same_lab then 35 else 0 end -case when different_doctor then 10 else 0 end) score
 from evidence e where exact_code or exact_ref or exact_patient or similar_patient
), ranked as (
 select s.*,row_number() over(partition by line_id order by score desc,case_id,order_id) position,
 lead(score) over(partition by line_id order by score desc,case_id,order_id) next_score
 from scored s
), best as (
 select *,count(*) over(partition by order_id) competing from ranked where position=1
), history as (
 select public.claim_match_service(p.raw_text->>'service') service,nullif(p.raw_text->>'units','') units,
   count(*) filter(where d.decided_amount>0) samples,
   percentile_disc(0.5) within group(order by d.decided_amount) filter(where d.decided_amount>0) usual,
   count(*) filter(where d.decision='reject') rejected
 from claim c join public.lab_claims old on old.lab_id=c.lab_id and old.period<c.period
    and old.period>= (c.period-interval '12 months')::date and old.status='reviewed'
 join public.lab_claim_lines p on p.claim_id=old.id join public.lab_claim_latest_decisions d on d.line_id=p.id
 group by 1,2
), summaries as (
 select l.id,l.line_no,jsonb_build_object('lineId',l.id,'lineNo',l.line_no,
 'confidence',case when b.order_id is null then 'none'
   when not b.same_lab or b.different_patient or b.next_score>=b.score-12 or b.competing>1 then 'low'
   when b.score>=78 and not b.has_issue and (b.exact_code or b.exact_ref or (b.exact_patient and b.exact_doctor and b.near_date)) then 'high'
   when b.score>=48 then 'medium' else 'low' end,
 'candidates',coalesce((select jsonb_agg(jsonb_build_object('orderId',r.order_id,'caseId',r.case_id,'score',greatest(0,r.score),'sameLab',r.same_lab,
    'amountDifference',r.amount_diff,'reasons',to_jsonb(array_remove(array[
       case when r.exact_code then 'code' end,case when r.exact_ref then 'sheet_reference' end,
       case when r.exact_patient then 'patient' when r.similar_patient then 'partial_patient' end,
       case when r.exact_doctor then 'doctor' end,case when r.near_date then 'date' end,
       case when r.amount_diff=0 then 'amount' end,case when r.same_service then 'service' end],null::text))) order by r.position)
    from ranked r where r.line_id=l.id and r.position<=3),'[]'),
 'warnings',to_jsonb(array_remove(array[
    case when b.order_id is null then 'missing_order' end,
    case when not b.same_lab then 'different_lab' end,
    case when b.different_patient then 'different_patient' end,
    case when b.different_doctor then 'different_doctor' end,
    case when b.amount_diff<>0 then 'amount_difference' end,
    case when b.next_score>=b.score-12 then 'ambiguous' end,
    case when b.has_issue then 'order_issue' end,
    case when (b.requires_original and not b.original_exists) or (l.service ~ '(try in|تراي ان|redo|اعاده)' and b.order_id is null) then 'missing_original' end,
    case when b.previously_billed then 'previously_billed' end,
    case when b.competing>1 or exists(select 1 from lines d where d.id<>l.id and l.patient<>'' and d.patient=l.patient
      and l.service<>'' and d.service=l.service and d.work_date=l.work_date and d.claimed_amount=l.claimed_amount
      and d.units is not distinct from l.units) then 'possible_duplicate' end,
    case when h.samples>=3 and l.claimed_amount>0 and abs(l.claimed_amount-h.usual)>=greatest(50,h.usual*.35) then 'unusual_price' end
 ],null::text)),
 'history',case when h.samples>=3 or h.rejected>=2 then jsonb_build_object('sampleCount',h.samples,'usual',case when h.samples>=3 then h.usual end,
    'rejected',h.rejected,'months',12) end) row
 from lines l left join best b on b.line_id=l.id left join history h on h.service=l.service and h.units is not distinct from l.units and l.service<>''
)
select jsonb_build_object(
 'lines',coalesce((select jsonb_agg(row order by line_no,id) from summaries),'[]'),
 'unclaimed',coalesce((select jsonb_agg(jsonb_build_object('orderId',o.id,'caseId',o.case_id,'date',o.work_date,'cost',o.lab_cost) order by o.work_date,o.case_id)
    from eligible_orders o cross join claim c where o.supplier_id=c.lab_id and o.production_status='final_delivered'
     and o.work_date>=c.period and o.work_date<(c.period+interval '1 month')::date
     and not exists(select 1 from lines l where l.matched_order_id=o.id)
     and not exists(select 1 from ranked r where r.order_id=o.id and r.position<=3 and r.score>=48)),'[]')
) from claim;
$$;

create function public.get_lab_claim_suggestions(p_claim uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare e public.lab_claim_suggestion_events%rowtype;
begin
 if not public.can_manage_lab_claims() then raise exception 'Claims administrator required' using errcode='42501'; end if;
 select * into e from public.lab_claim_suggestion_events where claim_id=p_claim and action='generate' order by id desc limit 1;
 if not found then return null; end if;
 return e.payload||jsonb_build_object('generation',e.id,'generatedAt',e.occurred_at,
  'dismissed',coalesce((select jsonb_object_agg(d.line_id::text,d.id) from public.lab_claim_suggestion_events d
    where d.generation_id=e.id and d.action='dismiss' and not exists(select 1 from public.lab_claim_suggestion_events r where r.reversal_of=d.id)),'{}'));
end $$;

create function public.lab_claim_suggestion_action(p_claim uuid,p_key uuid,p_action text,p_line uuid,p_generation bigint,p_reverse bigint,p_reason text)
returns bigint language plpgsql security definer set search_path='' as $$
declare e public.lab_claim_suggestion_events%rowtype; g public.lab_claim_suggestion_events%rowtype;
 prior public.lab_claim_suggestion_events%rowtype; result jsonb; row_id bigint;
begin
 if not public.can_manage_lab_claims() then raise exception 'Claims administrator required' using errcode='42501'; end if;
 if p_key is null or nullif(btrim(p_reason),'') is null then raise exception 'Request and reason required'; end if;
 perform pg_advisory_xact_lock(hashtextextended(p_key::text,43));
 perform 1 from public.lab_claims where id=p_claim for update;
 if not found then raise exception 'Claim not found'; end if;
 select * into e from public.lab_claim_suggestion_events where request_id=p_key;
 if found then
    if (e.claim_id,e.action,e.line_id,e.generation_id,e.reversal_of,e.reason)
       is distinct from (p_claim,p_action,p_line,p_generation,p_reverse,btrim(p_reason)) then raise exception 'Request key reused'; end if;
    return e.id;
 end if;
 select * into g from public.lab_claim_suggestion_events where claim_id=p_claim and action='generate' order by id desc limit 1;
 if p_action='generate' then
   if p_line is not null or p_generation is not null or p_reverse is not null then raise exception 'Invalid refresh'; end if;
   result:=public.compute_lab_claim_suggestions(p_claim);
   if g.id is not null and result=g.payload then return g.id; end if;
 elsif p_action in ('dismiss','restore') then
   if p_generation is null or p_generation is distinct from g.id then raise exception 'Suggestion changed. Refresh the claim.'; end if;
   if not exists(select 1 from public.lab_claim_lines where id=p_line and claim_id=p_claim)
      or not exists(select 1 from jsonb_array_elements(g.payload->'lines') j where j->>'lineId'=p_line::text) then raise exception 'Invalid suggestion line'; end if;
   if p_action='dismiss' then
     if p_reverse is not null then raise exception 'Invalid dismissal'; end if;
     select * into prior from public.lab_claim_suggestion_events d where d.generation_id=g.id and d.line_id=p_line and d.action='dismiss'
       and not exists(select 1 from public.lab_claim_suggestion_events r where r.reversal_of=d.id) order by d.id desc limit 1;
     if found then return prior.id; end if;
   else
     select * into strict prior from public.lab_claim_suggestion_events d where d.id=p_reverse and d.generation_id=g.id
       and d.line_id=p_line and d.claim_id=p_claim and d.action='dismiss';
     select id into row_id from public.lab_claim_suggestion_events where reversal_of=prior.id;
     if found then return row_id; end if;
   end if;
   result:='{}';
 else raise exception 'Unknown suggestion action';
 end if;
 insert into public.lab_claim_suggestion_events(claim_id,line_id,action,request_id,generation_id,reversal_of,payload,actor,reason)
 values(p_claim,p_line,p_action,p_key,p_generation,p_reverse,result,auth.uid(),btrim(p_reason)) returning id into row_id;
 return row_id;
end $$;

revoke all on function public.compute_lab_claim_suggestions(uuid),public.get_lab_claim_suggestions(uuid),
 public.lab_claim_suggestion_action(uuid,uuid,text,uuid,bigint,bigint,text) from public,anon,authenticated;
grant execute on function public.get_lab_claim_suggestions(uuid),
 public.lab_claim_suggestion_action(uuid,uuid,text,uuid,bigint,bigint,text) to authenticated;
commit;
