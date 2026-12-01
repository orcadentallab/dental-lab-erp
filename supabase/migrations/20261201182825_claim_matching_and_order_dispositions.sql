begin;

create table public.lab_claim_order_dispositions (
    claim_id uuid not null references public.lab_claims(id),
    order_id uuid not null references public.orders(id),
    action text not null check(action in ('next_claim','add_line','zero_preview')),
    line_id uuid references public.lab_claim_lines(id),
    amount_piasters bigint check(amount_piasters>=0),
    reason text not null check(btrim(reason)<>''),
    actor uuid not null default auth.uid(),
    recorded_at timestamptz not null default clock_timestamp(),
    primary key(claim_id,order_id,action)
);
alter table public.lab_claim_order_dispositions enable row level security;
revoke all on public.lab_claim_order_dispositions from public,anon,authenticated;
grant select on public.lab_claim_order_dispositions to authenticated;
create policy claim_order_dispositions_admin_read on public.lab_claim_order_dispositions
    for select to authenticated using ((select public.can_manage_lab_claims()));

create function public.plan_unmatched_lab_order(p_claim uuid,p_order uuid,p_action text,p_reason text,p_amount_piasters bigint)
returns uuid language plpgsql security definer set search_path='' as $$
declare
    c public.lab_claims;
    o public.orders;
    existing public.lab_claim_order_dispositions;
    line uuid;
    next_no integer;
    work_date date;
begin
    if not public.can_manage_lab_claims() then raise exception 'Forbidden' using errcode='42501'; end if;
    if p_action is null or p_action not in ('next_claim','add_line','zero_preview')
       or coalesce(btrim(p_reason),'')='' or (p_action<>'add_line' and p_amount_piasters is not null)
       or p_amount_piasters not between 0 and 999999999999 then raise exception 'راجع القرار والمبلغ والسبب'; end if;
    select * into strict c from public.lab_claims where id=p_claim;
    perform public.require_lab_month_open(c.lab_id,c.period);
    select * into strict c from public.lab_claims where id=p_claim for update;
    if c.status='reviewed' then raise exception 'المطالبة تمت مراجعتها'; end if;
    select * into existing from public.lab_claim_order_dispositions
      where claim_id=p_claim and order_id=p_order and action=p_action;
    if found then
        if existing.reason<>btrim(p_reason) or existing.amount_piasters is distinct from p_amount_piasters then
            raise exception 'تم حفظ قرار مختلف بالفعل. افتح البند والسجل للمراجعة';
        end if;
        return existing.line_id;
    end if;
    select * into strict o from public.orders where id=p_order and supplier_id=c.lab_id and not coalesce(is_deleted,false);
    work_date:=coalesce(o.accounting_delivery_date,o.actual_delivery_date,o.delivery_date,o.created_at::date);
    if work_date>=(c.period+interval '1 month')::date or
        (work_date<c.period and not exists(select 1 from public.lab_claim_order_dispositions d
          join public.lab_claims previous on previous.id=d.claim_id
          where d.order_id=p_order and d.action='next_claim' and previous.lab_id=c.lab_id
          and previous.period=(c.period-interval '1 month')::date))
    then raise exception 'الأوردر خارج فترة المراجعة'; end if;
    if exists(select 1 from public.lab_claim_lines l where l.claim_id=p_claim
        and l.raw_text->>'voidAtSource' is distinct from 'true' and l.matched_order_id=p_order) then
        raise exception 'الأوردر مرتبط بالفعل ببند في المطالبة';
    end if;
    if p_action<>'next_claim' then
        select coalesce(max(l.line_no),0)+1 into next_no from public.lab_claim_lines l where l.claim_id=p_claim;
        insert into public.lab_claim_lines(claim_id,line_no,raw_text,claimed_amount,matched_order_id,match_status)
        values(p_claim,next_no,jsonb_build_object('patientName',o.patient_name,'orderCode',o.case_id,'date',work_date,
            'unmatchedDraftAction',p_action,'sourceWarning',btrim(p_reason)),p_amount_piasters::numeric/100,p_order,'review_required')
        returning id into line;
    end if;
    insert into public.lab_claim_order_dispositions(claim_id,order_id,action,line_id,amount_piasters,reason)
    values(p_claim,p_order,p_action,line,p_amount_piasters,btrim(p_reason));
    return line;
end;
$$;
revoke all on function public.plan_unmatched_lab_order(uuid,uuid,text,text,bigint) from public,anon;
grant execute on function public.plan_unmatched_lab_order(uuid,uuid,text,text,bigint) to authenticated;

create function public.claim_tooth_keys(v text) returns text[]
language sql immutable set search_path='' as $$
    select coalesce(array_agg(distinct token order by token),'{}')
    from regexp_split_to_table(translate(lower(coalesce(v,'')),'٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹','01234567890123456789'),
        '[^a-z0-9]+') as token
    where token ~ '[0-9]';
$$;

create or replace function public.compute_lab_claim_suggestions(p_claim uuid) returns jsonb
language sql stable security definer set search_path='' as $$
with claim as (select * from public.lab_claims where id=p_claim and public.can_manage_lab_claims()),
lines as (
 select l.*, public.claim_match_key(l.raw_text->>'patientName') patient,
   public.claim_match_key(l.raw_text->>'doctorName') doctor,
   public.claim_match_service(l.raw_text->>'service') service,
   nullif(btrim(l.raw_text->>'orderCode'),'') code,
   nullif(ltrim(translate(btrim(l.raw_text->>'externalReference'),'٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹','01234567890123456789'),'0'),'') external_ref,
   public.claim_tooth_keys(l.raw_text->>'teeth') teeth,
   public.claim_match_date(l.raw_text->>'date') work_date,
   nullif(l.raw_text->>'units','') units
 from claim c join public.lab_claim_lines l on l.claim_id=c.id
 where l.raw_text->>'voidAtSource' is distinct from 'true'
   and not (l.raw_text->>'includedTryIn' is not distinct from 'true' and coalesce(l.claimed_amount,0)=0)
), eligible_orders as (
 select o.id,o.case_id,o.patient_name,o.supplier_id,o.status order_status,o.lab_cost,o.issue_state,o.original_order_id,o.is_redo,o.production_status,o.delivery_type,
   o.external_sheet_number,o.external_sheet_supplier_id,
   public.claim_match_key(o.patient_name) patient,public.claim_match_key(d.name) doctor,
   coalesce(o.accounting_delivery_date,o.actual_delivery_date,o.delivery_date,o.created_at::date) work_date,
   (o.original_order_id is not null and exists(select 1 from public.orders original
       where original.id=o.original_order_id and not coalesce(original.is_deleted,false))) original_exists,
   array(select distinct public.claim_match_service(i.product_type) from public.order_items i where i.order_id=o.id) services,
   (select sum(i.count) from public.order_items i where i.order_id=o.id) work_units,
   public.claim_tooth_keys((select string_agg(i.teeth_numbers::text,' ') from public.order_items i where i.order_id=o.id)) teeth,
   exists(select 1 from public.lab_claim_order_dispositions d join public.lab_claims p on p.id=d.claim_id
     where d.order_id=o.id and d.action='next_claim' and p.period=(c.period-interval '1 month')::date and p.lab_id=c.lab_id
     and not exists(select 1 from public.lab_claim_lines handled where handled.claim_id=p.id and handled.matched_order_id=o.id
       and handled.raw_text->>'voidAtSource' is distinct from 'true')) carried_forward
 from claim c join public.orders o on (
    (coalesce(o.accounting_delivery_date,o.actual_delivery_date,o.delivery_date,o.created_at::date)
       between c.period-45 and (c.period+interval '1 month')::date+45)
    or exists(select 1 from public.lab_claim_order_dispositions d join public.lab_claims p on p.id=d.claim_id
      where d.order_id=o.id and d.action='next_claim' and p.period=(c.period-interval '1 month')::date and p.lab_id=c.lab_id)
    or exists(select 1 from lines l where l.code=o.case_id or l.matched_order_id=o.id
       or (l.external_ref=o.external_sheet_number and o.external_sheet_supplier_id=c.lab_id))
 )
 left join public.doctors d on d.id=o.doctor_id
 where not coalesce(o.is_deleted,false)
), evidence as (
 select l.id line_id,o.id order_id,o.case_id,o.work_date,o.supplier_id,o.external_sheet_supplier_id,
   o.patient_name,o.work_units,o.teeth,o.services,o.lab_cost,o.issue_state,o.production_status,o.delivery_type,
   c.lab_id claim_lab_id,
   (l.raw_text->>'writtenPriceDifference' is not distinct from 'true') written_price_difference,
   l.work_date source_date, c.period,
   o.supplier_id is null missing_lab,
   coalesce(o.is_redo,false) or coalesce(o.issue_state='redo',false) redo,
   lower(coalesce(o.order_status::text,'')) in ('canceled','cancelled') or
     lower(coalesce(o.production_status::text,'')) in ('canceled','cancelled') or coalesce(o.issue_state,'') in ('cancelled','canceled') cancelled,
   l.units is not null and o.work_units is not null and l.units<>o.work_units::text different_units,
   l.units is not null and l.units=o.work_units::text same_units,
   cardinality(l.teeth)>0 and cardinality(o.teeth)>0 and l.teeth=o.teeth same_teeth,
   cardinality(l.teeth)>0 and cardinality(o.teeth)>0 and l.teeth<>o.teeth different_teeth,
   l.service<>'' and cardinality(o.services)>0 and not (l.service=any(o.services)) different_service,
   l.service ~ '(try in|تراي ان|بروفه)' and lower(replace(coalesce(o.delivery_type,''),'_',''))<>'tryin' try_in_other_stage,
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
    or (l.patient<>'' and split_part(l.patient,' ',1)=split_part(o.patient,' ',1)
       and (l.work_date is null or abs(l.work_date-o.work_date)<=45))
), scored as (
 select e.*,
 least(100,(case when exact_code then 76 when exact_ref then 72 else 0 end)
   +(case when exact_patient then 46 when similar_patient then 22 else 0 end)
   +case when exact_doctor then 16 else 0 end +case when near_date then 12 else 0 end
   +case when amount_diff=0 then 10 else 0 end +case when same_service then 6 else 0 end
   +case when same_units then 8 else 0 end +case when same_teeth then 10 else 0 end
   -case when not same_lab then 35 else 0 end -case when different_doctor then 10 else 0 end) score
 from evidence e where exact_code or exact_ref or exact_patient or similar_patient
), candidates as (
 select s.*,bool_or(exact_ref) over(partition by line_id) has_exact_reference
 from scored s
), ranked as (
 select s.*,row_number() over claim_rank position,
 lead(score) over claim_rank next_score,
 count(*) filter(where same_lab and amount_diff=0 and not has_issue and not redo and not cancelled
      and not different_patient and not different_doctor and not different_units and not different_teeth and not different_service
      and not try_in_other_stage and not previously_billed and not written_price_difference
      and score>=78 and (exact_ref or (not has_exact_reference and
          (exact_code or (exact_patient and near_date and (exact_doctor or
              (same_service and same_units and (same_teeth or amount_diff=0)))))))) over(partition by line_id) eligible_count
 from candidates s
 window claim_rank as (partition by line_id order by exact_ref desc,score desc,case_id,order_id)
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
 'eligibleOrderCount',coalesce(b.eligible_count,0),
 'confidence',case when b.order_id is null then 'none'
   when not b.same_lab or b.different_patient or b.next_score>=b.score-12 or b.competing>1 then 'low'
   when b.score>=78 and not b.has_issue and (b.exact_code or b.exact_ref or (b.exact_patient and b.near_date and (b.exact_doctor or (b.same_service and b.same_units and (b.same_teeth or b.amount_diff=0))))) then 'high'
   when b.score>=48 then 'medium' else 'low' end,
 'candidates',coalesce((select jsonb_agg(jsonb_build_object('orderId',r.order_id,'caseId',r.case_id,'score',greatest(0,r.score),'sameLab',r.same_lab,
    'amountDifference',r.amount_diff,'patient',r.patient_name,'orderDate',r.work_date,'sourceDate',r.source_date,
    'labId',r.supplier_id,'claimLabId',r.claim_lab_id,'sheetLabId',r.external_sheet_supplier_id,
    'services',r.services,'teeth',r.teeth,'units',r.work_units,'cost',r.lab_cost,
    'status',r.production_status,'issue',r.issue_state,'reasons',to_jsonb(array_remove(array[
       case when r.exact_code then 'code' end,case when r.exact_ref then 'sheet_reference' end,
       case when r.exact_patient then 'patient' when r.similar_patient then 'partial_patient' end,
       case when r.exact_doctor then 'doctor' end,case when r.near_date then 'date' end,
       case when r.amount_diff=0 then 'amount' end,case when r.same_service then 'service' end,
       case when r.same_units then 'units' end,case when r.same_teeth then 'teeth' end],null::text))) order by r.position)
    from ranked r where r.line_id=l.id and r.position<=3),'[]'),
 'warnings',to_jsonb(array_remove(array[
    case when b.order_id is null then 'missing_order' end,
    case when b.missing_lab then 'missing_lab' when not b.same_lab then 'different_lab' end,
    case when b.redo then 'redo' end,
    case when b.cancelled then 'cancelled' end,
    case when l.raw_text->>'writtenPriceDifference'='true' then 'written_price_difference' end,
    case when b.different_units then 'different_units' end,
    case when b.different_teeth then 'different_teeth' end,
    case when b.different_service then 'different_service' end,
    case when b.try_in_other_stage then 'try_in_other_stage' end,
    case when b.source_date is not null and b.near_date and date_trunc('month',b.source_date)<>date_trunc('month',b.work_date)
      then case when b.work_date<b.period then 'previous_month' when b.work_date>=b.period+interval '1 month' then 'next_month' end end,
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
 'unclaimed',coalesce((select jsonb_agg(jsonb_build_object('orderId',o.id,'caseId',o.case_id,'date',o.work_date,'cost',o.lab_cost,'carriedForward',o.carried_forward,
      'hasCandidate',exists(select 1 from ranked r where r.order_id=o.id and r.position<=3 and r.score>=48)) order by o.work_date,o.case_id)
    from eligible_orders o cross join claim c where o.supplier_id=c.lab_id and o.production_status='final_delivered'
     and ((o.work_date>=c.period and o.work_date<(c.period+interval '1 month')::date) or o.carried_forward)
     and not exists(select 1 from lines l where l.matched_order_id=o.id)),'[]')
) from claim;
$$;


create function public.get_lab_claim_payment_conflicts(p_claim uuid)
returns table(payment_id uuid, payment_date date, allocated_period date, allocated_amount numeric, basis text)
language sql stable security definer set search_path='' as $$
with c as (
    select id,lab_id,period from public.lab_claims where id=p_claim and public.can_manage_lab_claims()
), relevant as (
    select p.payment_id from c join public.lab_claim_payment_links p on p.claim_id=c.id
    union
    select a.payment_transaction_id from c join public.lab_claim_lines l on l.claim_id=c.id
    join public.financial_obligations f on f.order_id=l.matched_order_id
        and f.entity_id=c.lab_id and f.entity_type='external_lab'
    join public.payment_allocations a on a.obligation_id=f.id and a.status='active'
), other_periods as (
    select p.payment_id,other.period,p.amount,'claim'::text basis
    from relevant r join public.lab_claim_payment_links p on p.payment_id=r.payment_id
    join public.lab_claims other on other.id=p.claim_id cross join c
    where other.lab_id=c.lab_id and other.period<>c.period
    union all
    select a.payment_transaction_id,date_trunc('month',f.trigger_date)::date,sum(a.allocated_amount),'obligation'::text
    from relevant r join public.payment_allocations a on a.payment_transaction_id=r.payment_id and a.status='active'
    join public.financial_obligations f on f.id=a.obligation_id cross join c
    where f.entity_id=c.lab_id and f.entity_type='external_lab'
      and date_trunc('month',f.trigger_date)::date<>c.period
    group by a.payment_transaction_id,date_trunc('month',f.trigger_date)::date
)
select op.payment_id,t.date,op.period,op.amount,op.basis
from other_periods op join public.transactions t on t.id=op.payment_id
order by t.date,op.payment_id,op.period,op.basis;
$$;
revoke all on function public.get_lab_claim_payment_conflicts(uuid) from public,anon;
grant execute on function public.get_lab_claim_payment_conflicts(uuid) to authenticated;

create or replace function public.accept_lab_claim_high_matches(p_claim uuid)
returns integer
language plpgsql security definer set search_path = '' as $$
declare
    claim public.lab_claims;
    affected integer;
begin
    if not public.can_manage_lab_claims() then raise exception 'Forbidden' using errcode='42501'; end if;
    select * into strict claim from public.lab_claims where id=p_claim;
    perform public.require_lab_month_open(claim.lab_id,claim.period);
    select * into strict claim from public.lab_claims where id=p_claim for update;
    if claim.status='reviewed' then raise exception 'المطالبة تمت مراجعتها'; end if;

    with eligible as (
        select (v->>'lineId')::uuid line_id,(v->'candidates'->0->>'orderId')::uuid order_id
        from jsonb_array_elements(public.compute_lab_claim_suggestions(p_claim)->'lines') v
        where v->>'confidence'='high' and v->>'eligibleOrderCount'='1' and v->'warnings'='[]'::jsonb
          and v->'candidates'->0->>'sameLab'='true'
          and (v->'candidates'->0->>'amountDifference')::numeric=0
    ), unique_orders as (
        select e.*,count(*) over(partition by e.order_id) as competing
        from eligible e
    )
    update public.lab_claim_lines l
    set matched_order_id=e.order_id
    from unique_orders e
    where e.line_id=l.id and l.claim_id=p_claim and l.matched_order_id is null and e.competing=1
      and not exists(select 1 from public.lab_claim_link_exceptions(p_claim) x where x.line_id=l.id)
      and not exists(select 1 from public.lab_claim_decisions d where d.line_id=l.id)
      and not exists(select 1 from public.lab_claim_lines other where other.matched_order_id=e.order_id);
    get diagnostics affected = row_count;
    return affected;
end;
$$;

create or replace function public.save_lab_claim_decision(
    p_line_id uuid, p_order_id uuid, p_decision text, p_amount numeric, p_reason text,
    p_details jsonb, p_expected_latest uuid
) returns uuid language plpgsql security invoker set search_path = '' as $$
declare saved_id uuid; latest_id uuid; linked uuid;
begin
    if not public.can_manage_lab_claims() then raise exception 'Claim review requires admin access' using errcode='42501'; end if;
    select matched_order_id into linked from public.lab_claim_lines where id=p_line_id for update;
    if not found then raise exception 'Claim line not found'; end if;
    select id into latest_id from public.lab_claim_latest_decisions where line_id=p_line_id;
    if latest_id is distinct from p_expected_latest then
        raise exception 'This line changed. Reload it before saving.';
    end if;
    if p_order_id is null and p_decision in ('accept','adjust') then
        raise exception 'Choose an order before accepting an amount';
    end if;
    if linked is distinct from p_order_id then
        raise exception 'Confirm the order link before saving the amount decision';
    end if;
    if coalesce(btrim(p_reason),'')='' then
        raise exception 'A review decision reason is required';
    end if;
    insert into public.lab_claim_decisions(line_id,decision,decided_amount,reason,details)
    values(p_line_id,p_decision,p_amount,coalesce(p_reason,''),coalesce(p_details,'{}'))
    returning id into saved_id;
    return saved_id;
end;
$$;
commit;
