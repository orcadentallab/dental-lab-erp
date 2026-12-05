begin;
set local lock_timeout = '5s';

create or replace function public.lab_claim_link_exceptions(p_claim uuid)
returns table(line_id uuid, reason text)
language sql stable security definer set search_path='' as $$
with rows as (
    select l.id, c.lab_id, l.claimed_amount,
        nullif(ltrim(translate(btrim(l.raw_text->>'externalReference'),'٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹','01234567890123456789'),'0'),'') serial,
        public.claim_match_key(l.raw_text->>'patientName') patient,
        nullif(btrim(l.raw_text->>'orderCode'),'') code
    from public.lab_claim_lines l join public.lab_claims c on c.id=l.claim_id
    where c.id=p_claim and public.can_manage_lab_claims()
      and l.raw_text->>'voidAtSource' is distinct from 'true'
), evidence as (
    select r.*,o.id verified_order,
        public.claim_match_key(o.patient_name) verified_patient
    from rows r left join public.orders o on o.supplier_id=r.lab_id
       and not coalesce(o.is_deleted,false)
       and ((r.serial is not null and o.external_sheet_supplier_id=r.lab_id and o.external_sheet_number=r.serial)
           or (r.serial is null and o.case_id=r.code))
)
select r.id,'duplicate_serial' from rows r
where r.serial is not null and exists(select 1 from rows x where x.id<>r.id and x.serial=r.serial)
union
select e.id,'identity_conflict' from evidence e
where e.verified_order is not null and e.verified_patient<>e.patient
union
select e.id,'equal_amount_without_verified_identity' from evidence e
where e.claimed_amount>0 and (e.verified_order is null or e.patient='' or e.verified_patient<>e.patient)
  and exists(select 1 from rows x where x.id<>e.id and x.claimed_amount=e.claimed_amount)
union
select r.id, 'order_not_delivered'
from rows r
join public.lab_claim_lines l on l.id=r.id
join public.orders o on o.id=coalesce(l.matched_order_id,
    case when l.match_status='matched' then l.suggested_order_id end)
where o.production_status is distinct from 'final_delivered';
$$;

create or replace function public.lab_claim_link_has_equal_cost(p_line uuid) returns boolean
language sql stable security definer set search_path='' as $$
    select exists (
        select 1 from public.lab_claim_lines l join public.lab_claims c on c.id=l.claim_id
        join public.orders o on o.id=l.matched_order_id and o.supplier_id=c.lab_id
        where public.can_manage_lab_claims() and l.id=p_line and l.claimed_amount=o.lab_cost
            and not coalesce(o.is_deleted,false) and coalesce(o.issue_state,'none')='none' and not coalesce(o.is_redo,false)
            and o.production_status='final_delivered'
            and l.raw_text->>'voidAtSource' is distinct from 'true'
            and not exists(select 1 from public.lab_claim_link_exceptions(c.id) e where e.line_id=l.id
                and e.reason <> 'equal_amount_without_verified_identity')
            and not exists(select 1 from public.lab_claim_lines other where other.matched_order_id=o.id
                and other.id<>l.id and other.raw_text->>'voidAtSource' is distinct from 'true')
    );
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
 where not public.lab_claim_is_free_modify(l) and l.raw_text->>'voidAtSource' is distinct from 'true'
   and not (l.raw_text->>'includedTryIn' is not distinct from 'true' and coalesce(l.claimed_amount,0)=0)
   and not public.lab_claim_included_harmony_try_in(l)
), eligible_orders as (
 select o.id,o.case_id,o.patient_name,o.supplier_id,o.status order_status,o.lab_cost,o.issue_state,o.original_order_id,o.is_redo,o.production_status,o.delivery_type,
   o.external_sheet_number,o.external_sheet_supplier_id,
   coalesce(o.accounting_delivery_date,o.actual_delivery_date) delivery_date,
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
 select l.id line_id,o.id order_id,o.case_id,o.work_date,o.delivery_date,o.supplier_id,o.external_sheet_supplier_id,
   o.patient_name,o.work_units,o.teeth,o.services,o.lab_cost,o.issue_state,o.production_status,o.delivery_type,
   c.lab_id claim_lab_id,
   o.production_status is not distinct from 'final_delivered' delivered,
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
   l.patient<>'' and (l.patient=o.patient or hint.same_harmony_name) exact_patient,
   hint.name_alias, hint.lab_amount, fallback.date_mismatch_candidate,
   l.patient<>'' and o.patient<>'' and l.patient<>o.patient
     and not hint.same_harmony_name and split_part(l.patient,' ',1)<>split_part(o.patient,' ',1) different_patient,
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
          left join public.lab_claim_latest_decisions od on od.line_id=old.id
          where oc.lab_id=c.lab_id and oc.id<>c.id and old.matched_order_id=o.id
            and old.raw_text->>'voidAtSource' is distinct from 'true'
            and od.decision is distinct from 'reject') previously_billed
 from claim c join public.suppliers supplier on supplier.id=c.lab_id cross join lines l cross join eligible_orders o
 cross join lateral (
   select coalesce(l.patient<>'' and l.patient ~ '[ء-ي]' and
          regexp_replace(l.patient,'(^| )عبد +','\1عبد','g') =
          regexp_replace(o.patient,'(^| )عبد +','\1عبد','g')
          and regexp_replace(lower(supplier.name),'[^a-z]','','g') in ('harmony','harmonylab'),false) same_harmony_name,
      coalesce(public.claim_arabic_given_name(l.patient)=case split_part(o.patient,' ',1) when 'عمرو' then 'عمر' else split_part(o.patient,' ',1) end,false)
          and o.supplier_id is not distinct from c.lab_id
          and (l.work_date is null or abs(l.work_date-o.work_date)<=45) name_alias,
      l.patient ~ '^[a-z]' and o.patient ~ '[ء-ي]' and o.supplier_id is not distinct from c.lab_id
          and l.claimed_amount>0 and l.claimed_amount=o.lab_cost
          and (case when l.work_date is not null then abs(l.work_date-o.work_date)<=7
                    else o.work_date>=c.period-7 and o.work_date<(c.period+interval '1 month')::date+7 end)
          and coalesce(o.order_status::text,'') not in ('Cancelled','Canceled')
          and coalesce(o.production_status,'') not in ('cancelled','canceled') lab_amount
 ) hint
 cross join lateral (
   select hint.same_harmony_name and o.supplier_id=c.lab_id
       and l.claimed_amount>0 and l.claimed_amount=o.lab_cost
       and l.work_date is not null and abs(l.work_date-o.work_date)>7
       and o.work_date>=c.period-7 and o.work_date<(c.period+interval '1 month')::date+7
       and (l.service=any(o.services) or
            (public.claim_match_service(regexp_replace(l.service,' زراعه$',''))='zirconia' and 'zirconia'=any(o.services)))
       as date_mismatch_candidate
 ) fallback
 where fallback.date_mismatch_candidate or hint.name_alias or hint.lab_amount or l.code=o.case_id or l.matched_order_id=o.id or (l.external_ref=o.external_sheet_number and o.external_sheet_supplier_id=c.lab_id)
    or (l.patient<>'' and (hint.same_harmony_name or split_part(l.patient,' ',1)=split_part(o.patient,' ',1))
       and (l.work_date is null or abs(l.work_date-o.work_date)<=45))
), scored as (
 select e.*,
 least(100,(case when exact_code then 76 when exact_ref then 72 else 0 end)
   +(case when exact_patient then 46 when name_alias then 34 when similar_patient then 22 else 0 end)
   +case when exact_doctor then 16 else 0 end +case when near_date then 12 else 0 end
   +case when amount_diff=0 then 10 else 0 end +case when same_service then 6 else 0 end
   +case when same_units then 8 else 0 end +case when same_teeth then 10 else 0 end
   -case when not same_lab then 35 else 0 end -case when different_doctor then 10 else 0 end) score
 from evidence e where exact_code or exact_ref or exact_patient or similar_patient or name_alias or lab_amount or date_mismatch_candidate
), candidates as (
 select s.*,bool_or(exact_ref) over(partition by line_id) has_exact_reference
 from scored s
), ranked as (
 select s.*,row_number() over claim_rank position,
 lead(score) over claim_rank next_score,
 lead(same_lab) over claim_rank next_same_lab,
 count(*) filter(where same_lab and delivered and amount_diff=0 and not has_issue and not redo and not cancelled
      and not different_patient and not different_doctor and not different_units and not different_teeth and not different_service
      and not try_in_other_stage and not previously_billed and not written_price_difference
      and score>=78 and (exact_ref or (not has_exact_reference and
          (exact_code or (exact_patient and near_date and (exact_doctor or
              (same_service and same_units and (same_teeth or amount_diff=0)))))))) over(partition by line_id) eligible_count
 from candidates s
 window claim_rank as (partition by line_id order by same_lab desc,exact_ref desc,score desc,case_id,order_id)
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
 'exact',coalesce(b.same_lab and b.delivered and b.amount_diff=0 and
    (b.exact_code or b.exact_ref or (b.exact_patient and b.near_date)) and
    (b.exact_patient or (l.patient='' and (b.exact_ref or b.exact_code))) and
    not b.has_issue and not b.redo and not b.cancelled and not b.different_patient and
    not b.different_doctor and not b.different_units and not b.different_teeth and
    not b.try_in_other_stage and not b.previously_billed and not b.written_price_difference and not b.date_mismatch_candidate,false),
 'confidence',case when b.order_id is null then 'none'
   when not b.same_lab or b.different_patient or (b.next_same_lab is not distinct from b.same_lab and b.next_score>=b.score-12) or b.competing>1 then 'low'
   when b.score>=78 and b.delivered and not b.has_issue and (b.exact_code or b.exact_ref or (b.exact_patient and b.near_date and (b.exact_doctor or (b.same_service and b.same_units and (b.same_teeth or b.amount_diff=0))))) then 'high'
   when b.score>=48 then 'medium' else 'low' end,
 'candidates',coalesce((select jsonb_agg(jsonb_build_object('orderId',r.order_id,'caseId',r.case_id,'score',greatest(0,r.score),'sameLab',r.same_lab,
    'serviceNameDiffers',r.different_service,'amountDifference',r.amount_diff,'patient',r.patient_name,'orderDate',case when r.delivered then r.delivery_date end,'sourceDate',r.source_date,
    'labId',r.supplier_id,'claimLabId',r.claim_lab_id,'sheetLabId',r.external_sheet_supplier_id,
    'services',r.services,'teeth',r.teeth,'units',r.work_units,'cost',r.lab_cost,
    'status',r.production_status,'delivered',r.delivered,'issue',r.issue_state,'reasons',to_jsonb(array_remove(array[
       case when r.exact_code then 'code' end,case when r.exact_ref then 'sheet_reference' end,
       case when r.exact_patient then 'patient' when r.name_alias then 'bilingual_name' when r.similar_patient then 'partial_patient' end,
       case when r.lab_amount then 'same_lab_amount' end,
       case when r.exact_doctor then 'doctor' end,case when r.near_date then 'date' end,
       case when r.amount_diff=0 then 'amount' end,case when r.same_service then 'service' when r.date_mismatch_candidate then 'same_service_family' end,
       case when r.same_units then 'units' end,case when r.same_teeth then 'teeth' end],null::text))) order by r.position)
    from ranked r where r.line_id=l.id and r.position<=3),'[]'),
 'warnings',to_jsonb(array_remove(array[
    case when b.order_id is null then 'missing_order' end,
    case when b.missing_lab then 'missing_lab' when not b.same_lab then 'different_lab' end,
    case when b.redo then 'redo' end,
    case when b.cancelled then 'cancelled' end,
    case when b.order_id is not null and not b.delivered then 'order_not_delivered' end,
    case when l.raw_text->>'writtenPriceDifference'='true' then 'written_price_difference' end,
    case when b.different_units then 'different_units' end,
    case when b.date_mismatch_candidate then 'source_date_needs_review' end,
    case when b.different_teeth then 'different_teeth' end,
    case when b.try_in_other_stage then 'try_in_other_stage' end,
    case when b.source_date is not null and b.near_date and date_trunc('month',b.source_date)<>date_trunc('month',b.work_date)
      then case when b.work_date<b.period then 'previous_month' when b.work_date>=b.period+interval '1 month' then 'next_month' end end,
    case when b.different_patient and not b.name_alias then 'different_patient' end,
    case when b.name_alias and not b.exact_patient then 'bilingual_identity_review' end,
    case when b.different_doctor then 'different_doctor' end,
    case when b.amount_diff<>0 then 'amount_difference' end,
    case when (b.next_same_lab is not distinct from b.same_lab and b.next_score>=b.score-12) then 'ambiguous' end,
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
     and not exists(
         select 1 from public.lab_claim_lines ol
         join public.lab_claims oc on oc.id=ol.claim_id
         left join public.lab_claim_latest_decisions od on od.line_id=ol.id
         where oc.lab_id=c.lab_id
           and ol.matched_order_id=o.id
           and ol.raw_text->>'voidAtSource' is distinct from 'true'
           and od.decision is distinct from 'reject'
     )),'[]')
) from claim;
$$;

create or replace function public.get_lab_claim_suggestions(p_claim uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare e public.lab_claim_suggestion_events%rowtype; live_lines jsonb;
begin
 if not public.can_manage_lab_claims() then raise exception 'Claims administrator required' using errcode='42501'; end if;
 if not exists (select 1 from public.lab_claims where id=p_claim) then return null; end if;
 select * into e from public.lab_claim_suggestion_events where claim_id=p_claim and action='generate' order by id desc limit 1;
 if not found then
  return jsonb_build_object(
   'lines', '[]'::jsonb,
   'unclaimed', public.compute_lab_claim_unclaimed(p_claim),
   'generation', null,
   'generatedAt', null,
   'dismissed', '{}'::jsonb
  );
 end if;
 -- Refresh delivery flags even for snapshots generated before this migration.
 select coalesce(jsonb_agg(updated.line order by item.position), '[]'::jsonb)
 into live_lines
 from jsonb_array_elements(e.payload->'lines') with ordinality item(line, position)
 cross join lateral (
   select coalesce(jsonb_agg(candidate.value || jsonb_build_object('delivered',
       o.production_status is not distinct from 'final_delivered' and not coalesce(o.is_deleted,false),
       'orderDate', case when o.production_status='final_delivered' and not coalesce(o.is_deleted,false)
         then coalesce(o.accounting_delivery_date,o.actual_delivery_date) end)
       order by candidate.position), '[]'::jsonb) orders
   from jsonb_array_elements(item.line->'candidates') with ordinality candidate(value, position)
   left join public.orders o on o.id=(candidate.value->>'orderId')::uuid
 ) live
 cross join lateral (
   select item.line || jsonb_build_object('candidates',live.orders,
     'exact', coalesce(item.line->>'exact'='true' and live.orders->0->>'delivered'='true', false),
     'confidence', case when live.orders->0->>'delivered'='false' and item.line->>'confidence'='high'
       then 'medium' else item.line->>'confidence' end,
     'warnings', (coalesce(item.line->'warnings','[]'::jsonb) - 'order_not_delivered')
       || case when live.orders->0->>'delivered'='false' then '["order_not_delivered"]'::jsonb else '[]'::jsonb end
   ) line
 ) updated;
 return e.payload||jsonb_build_object(
  'lines', live_lines,
  'unclaimed', public.compute_lab_claim_unclaimed(p_claim),
  'generation',e.id,'generatedAt',e.occurred_at,
  'dismissed',coalesce((select jsonb_object_agg(d.line_id::text,d.id) from public.lab_claim_suggestion_events d
    where d.generation_id=e.id and d.action='dismiss' and not exists(select 1 from public.lab_claim_suggestion_events r where r.reversal_of=d.id)),'{}'));
end $$;

-- Linkage stays available for review. Positive reviews and claim allocations
-- must agree with the current production status, even for older claim lines.
create function claim_apply_private.guard_claim_delivery() returns trigger
language plpgsql security definer set search_path='' as $$
declare
    order_status text;
    order_found boolean;
    decision_amount numeric;
begin
    if tg_table_name='lab_claim_decisions' then
        if new.decision not in ('accept','adjust') then return new; end if;
        select coalesce(new.decided_amount, l.claimed_amount, 0)
        into decision_amount from public.lab_claim_lines l where l.id=new.line_id;
        if decision_amount<=0 then return new; end if;
        -- A protected reversal restores the audit history without making
        -- the prior decision eligible for new payment.
        if exists (
            select 1 from claim_apply_private.guard g
            join public.lab_claim_apply_events e on e.target_order_id=g.order_id and e.lab_id=g.lab_id
            where g.xid=pg_current_xact_id_if_assigned() and e.line_id=new.line_id
              and e.id::text=new.details->>'reversalOf'
        ) then return new; end if;
    else
        if new.amount<=0 or exists (
            select 1 from public.lab_claim_money_events e where e.id=new.event_id and e.kind='reverse'
        ) then return new; end if;
    end if;

    select o.production_status, true into order_status, order_found
    from public.lab_claim_lines l
    join public.orders o on o.id=coalesce(l.matched_order_id,
        case when l.match_status='matched' then l.suggested_order_id end)
    where l.id=new.line_id and not coalesce(o.is_deleted,false)
    for share of o;
    if order_found and order_status is distinct from 'final_delivered' then
        raise exception 'سجل تسليم الأوردر قبل اعتماد أو تخصيص أي مبلغ';
    end if;
    return new;
end;
$$;

revoke all on function claim_apply_private.guard_claim_delivery() from public, anon, authenticated;

create trigger guard_claim_delivery_decision
before insert on public.lab_claim_decisions
for each row execute function claim_apply_private.guard_claim_delivery();

create trigger guard_claim_delivery_allocation
before insert on public.lab_claim_allocation_entries
for each row execute function claim_apply_private.guard_claim_delivery();

create or replace function public.preview_lab_claim_apply(p_line uuid,p_order uuid,p_kind text,p_amount numeric) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare c public.lab_claims%rowtype; l public.lab_claim_lines%rowtype;
 selected public.orders%rowtype; target public.orders%rowtype; d public.lab_claim_decisions%rowtype;
 state jsonb; mode text; old_pay jsonb; trigger_name text; gross numeric; paid numeric; future numeric; work text;
begin
 if not public.can_manage_lab_claims() then raise exception 'Claims administrator required' using errcode='42501'; end if;
 select * into strict l from public.lab_claim_lines where id=p_line;
 if public.lab_claim_is_free_modify(l) then raise exception 'بند بلا مقابل، بدون أثر مالي'; end if;
 select * into strict c from public.lab_claims where id=l.claim_id;
 select * into d from public.lab_claim_latest_decisions where line_id=p_line;
 if p_kind not in ('cost','rejection','try_in','zero') or p_kind is null
    or p_amount is null or p_amount<0 or p_amount<>round(p_amount,2) or p_amount>=10000000000
    or (p_kind='zero' and p_amount<>0) or (p_kind='try_in' and p_amount<=0) then raise exception 'Invalid decision amount'; end if;
 select * into strict selected from public.orders where id=p_order and not coalesce(is_deleted,false);
 target:=selected;
 mode:=p_kind;
 if p_kind='rejection' and selected.original_order_id is not null then
   select * into strict target from public.orders where id=selected.original_order_id and not coalesce(is_deleted,false);
 elsif p_kind='try_in' and lower(replace(selected.delivery_type,'_',''))='tryin' and selected.supplier_id=c.lab_id and selected.original_order_id is not null then
   if not exists(select 1 from public.orders where id=selected.original_order_id and not coalesce(is_deleted,false)) then raise exception 'Try-in original missing'; end if;
   if exists(select 1 from public.financial_obligations f where f.order_id=selected.original_order_id and f.entity_id=c.lab_id
     and f.entity_type='external_lab' and f.trigger_type='manual_adjustment' and f.source='adjustment'
     and f.status not in ('void','written_off')) then raise exception 'Review the existing independent component before changing this try-in'; end if;
   mode:='try_in_order';
 end if;
 if p_amount>0 and (selected.production_status is distinct from 'final_delivered'
    or target.production_status is distinct from 'final_delivered') then
   raise exception 'سجل تسليم الأوردر قبل اعتماد أي مبلغ';
 end if;
 if mode in ('cost','rejection','try_in_order') and target.supplier_id is distinct from c.lab_id then raise exception 'Order belongs to another lab'; end if;
 if mode='cost' and (coalesce(target.issue_state,'none')<>'none' or target.production_status is distinct from 'final_delivered') then
   raise exception 'Use the rejection decision for returned work, or finish delivery first';
 end if;
 if mode='try_in_order' and target.production_status is distinct from 'final_delivered' then raise exception 'Finish try-in delivery first'; end if;
 if mode='rejection' and coalesce(target.issue_state,'none') not in ('redo','doctor_rejected') then raise exception 'Select the original rejected or redo order'; end if;
 if mode='try_in' then
   if selected.original_order_id is not null and lower(replace(selected.delivery_type,'_',''))='tryin' then raise exception 'Select the correct try-in supplier'; end if;
   if exists(select 1 from public.orders o where o.original_order_id=target.id and o.supplier_id=c.lab_id
     and lower(replace(o.delivery_type,'_',''))='tryin' and not coalesce(o.is_deleted,false)) then raise exception 'Select the existing separate try-in order first'; end if;
 end if;
 state:=claim_apply_private.order_state(target.id,c.lab_id);
 trigger_name:=case when mode in ('cost','try_in_order') then 'external_lab_ready'
    when mode='rejection' then 'external_lab_issue_settlement'
    when mode='try_in' then 'manual_adjustment' end;
 if (select count(*) from jsonb_array_elements(state->'payables') j where j->>'trigger'=trigger_name)>1 then raise exception 'More than one matching payable'; end if;
 select j into old_pay from jsonb_array_elements(state->'payables') j where j->>'trigger'=trigger_name;
 if mode='try_in' and old_pay is not null then raise exception 'An independent amount already exists on this order and lab'; end if;
 if mode in ('cost','rejection','try_in_order') and old_pay is not null and
   (old_pay->>'source'<>'order' or (old_pay->>'gross')::numeric<>(old_pay->>'net')::numeric) then
   raise exception 'Existing payable has a separate adjustment. Review it first';
 end if;
 if mode in ('cost','try_in_order') and target.manual_cost is not null and target.manual_cost is distinct from target.lab_cost then
   raise exception 'Existing manual cost differs from stored lab cost';
 end if;
 gross:=coalesce((old_pay->>'net')::numeric,0); paid:=coalesce((old_pay->>'allocated')::numeric,0);
 if mode='zero' then
   select coalesce(sum((j->>'net')::numeric),0),coalesce(sum((j->>'allocated')::numeric),0)
     into gross,paid from jsonb_array_elements(state->'payables') j;
   future:=gross;
 else
   future:=p_amount;
 end if;
 work:=case mode when 'zero' then null when 'try_in_order' then 'try_in' else mode end;
 if work is not null then
   work:=coalesce(case when mode='try_in_order' then target.original_order_id end,target.id)::text||':'||c.lab_id::text||':'||work;
 end if;
 return jsonb_build_object('claimId',c.id,'lineId',l.id,'targetOrderId',target.id,'caseId',target.case_id,'labId',c.lab_id,'period',c.period,
   'mode',mode,'effectKey',work,'amount',p_amount,'state',state,'latestDecision',d.id,
   'oldPayable',gross,'newPayable',future,'paid',paid,'remaining',greatest(0,future-paid),'held',greatest(0,paid-future),
   'newLab',case when mode in ('cost','try_in_order') then p_amount else target.lab_cost end,
   'newCost',case when mode in ('cost','try_in_order') then p_amount+coalesce(target.designer_cost,0) else target.cost end,
   'locked',public.lab_month_locked(c.lab_id,c.period) or (mode<>'zero' and public.lab_month_locked(c.lab_id,date_trunc('month',(state->>'date')::date)::date))
   or (old_pay is not null and public.lab_month_locked(c.lab_id,date_trunc('month',(old_pay->>'date')::date)::date)));
end $$;

create or replace function public.lab_month_values(p_lab uuid,p_period date) returns jsonb
language sql stable security definer set search_path='' as $$
 with claims as (
  select c.*,coalesce((select sum(case
      when l.raw_text->>'voidAtSource'='true' then null
      when o.id is not null and o.production_status is distinct from 'final_delivered'
        and coalesce(d.decided_amount, l.claimed_amount, 0)>0
        and not public.lab_month_locked(c.lab_id,c.period) then null
      when d.decided_amount is not null then d.decided_amount
      when (d.id is null or (d.decision='query' and d.reason='تم تغيير الربط؛ راجع المبلغ المقبول مرة أخرى'))
        and public.lab_claim_link_has_equal_cost(l.id) then l.claimed_amount
      when d.id is null and l.match_status='matched' and l.suggested_order_id is not null then l.claimed_amount
    end)
    from public.lab_claim_lines l
    left join public.lab_claim_latest_decisions d on d.line_id=l.id
    left join public.orders o on o.id=coalesce(l.matched_order_id,
      case when l.match_status='matched' then l.suggested_order_id end)
    where l.claim_id=c.id),0) as accepted,
    coalesce((select sum(amount) from public.lab_claim_payment_links p where p.claim_id=c.id),0) as paid
  from public.lab_claims c where c.lab_id=p_lab and c.period<=p_period
 ), totals as (
  select coalesce(sum(accepted-paid) filter(where period<p_period),0) as opening,
    max(claimed_total) filter(where period=p_period) as claimed,
    coalesce(sum(accepted) filter(where period=p_period),0) as accepted,
    coalesce(sum(paid) filter(where period=p_period),0) as paid
  from claims
 ), settlements as (
  select coalesce(sum(s.amount),0) amount from public.lab_month_settlement_entries s join public.lab_month_events e on e.id=s.event_id
  where e.lab_id=p_lab and e.period=p_period
 )
 select jsonb_build_object('opening',t.opening,'claimed',t.claimed,'accepted',t.accepted,'paid',t.paid,
  'closing',t.opening+t.accepted-t.paid,'remainder',t.accepted-t.paid,'settlements',s.amount,
  'allocated',coalesce((select sum(a.amount) from public.lab_claim_allocation_entries a join claims c on c.id=(select claim_id from public.lab_claim_lines where id=a.line_id) where c.period=p_period),0),
  'payments',coalesce((select jsonb_agg(jsonb_build_object('id',p.payment_id,'date',x.date,'amount',p.amount) order by x.date,p.payment_id)
    from public.lab_claim_payment_links p join claims c on c.id=p.claim_id join public.transactions x on x.id=p.payment_id where c.period=p_period),'[]'),
  'decisions',coalesce((select jsonb_agg(jsonb_build_object('line',l.line_no,'patient',l.raw_text->>'patientName','decision',d.decision,
    'amount',d.decided_amount,'reason',d.reason) order by l.line_no)
    from claims c join public.lab_claim_lines l on l.claim_id=c.id join public.lab_claim_latest_decisions d on d.line_id=l.id where c.period=p_period),'[]'),
  'settlementEntries',coalesce((select jsonb_agg(jsonb_build_object('id',s.obligation_id,'eventId',e.id,'amount',s.amount,'reason',e.reason,
    'reversed',exists(select 1 from public.lab_month_events r where r.reversal_of=e.id)) order by e.occurred_at,s.obligation_id)
    from public.lab_month_settlement_entries s join public.lab_month_events e on e.id=s.event_id where e.lab_id=p_lab and e.period=p_period),'[]')
 ) from totals t cross join settlements s;
$$;

create or replace function public.lab_claim_cost_mismatches(p_lab uuid, p_period date)
returns jsonb language sql stable security definer set search_path='' as $$
with undelivered as (
    select l.id as "lineId", l.line_no as "lineNo", 1::bigint as "lineCount",
        l.raw_text->>'patientName' as patient, o.case_id as "caseId",
        d.decided_amount as decided, null::numeric as system, 'order_not_delivered'::text as reason
    from public.lab_claims c
    join public.lab_claim_lines l on l.claim_id=c.id
    join public.orders o on o.id=coalesce(l.matched_order_id,
        case when l.match_status='matched' then l.suggested_order_id end)
    left join public.lab_claim_latest_decisions d on d.line_id=l.id
    where public.can_manage_lab_claims() and c.lab_id=p_lab and c.period=p_period
      and l.raw_text->>'voidAtSource' is distinct from 'true'
      and o.production_status is distinct from 'final_delivered'
      and d.decision is distinct from 'reject'
      and d.decided_amount is distinct from 0
      and coalesce(d.decided_amount, l.claimed_amount, 0)>0
), eligible as (
    select
        l.id as line_id,
        l.line_no,
        l.raw_text->>'patientName' as patient,
        l.matched_order_id as order_id,
        d.decision,
        case
            when d.decision = 'reject' then 0::numeric
            when d.decision = 'accept' then coalesce(d.decided_amount, l.claimed_amount)
            else d.decided_amount
        end as decided
    from public.lab_claims c
    join public.lab_claim_lines l on l.claim_id = c.id
    join public.lab_claim_latest_decisions d on d.line_id = l.id
    where public.can_manage_lab_claims()
      and c.lab_id = p_lab
      and c.period = p_period
      and d.decision in ('accept', 'adjust', 'reject')
      and not exists (select 1 from undelivered u where u."lineId"=l.id)
      and coalesce((l.raw_text->>'voidAtSource')::boolean, false) = false
      and (d.details->>'tryInAmount') is null
      and coalesce(d.details->>'costDecision', '') not in ('try_in')
      and d.details->'separateWork' is null
      and coalesce((d.details->>'noCharge')::boolean, false) = false
),
unlinked_mismatches as (
    select
        e.line_id as "lineId",
        e.line_no as "lineNo",
        1::bigint as "lineCount",
        e.patient,
        null::text as "caseId",
        e.decided,
        null::numeric as system,
        'unlinked'::text as reason
    from eligible e
    where e.order_id is null
      and e.decision in ('accept', 'adjust')
      and e.decided is not null
),
linked_grouped as (
    select
        e.order_id,
        (array_agg(e.line_id order by e.line_no))[1] as line_id,
        min(e.line_no) as line_no,
        count(*) as line_count,
        max(e.patient) as patient,
        sum(e.decided) as decided_sum
    from eligible e
    where e.order_id is not null
    group by e.order_id
    having bool_or(e.decision in ('accept', 'adjust') and e.decided is not null)
),
linked_mismatches as (
    select
        g.line_id as "lineId",
        g.line_no as "lineNo",
        g.line_count as "lineCount",
        g.patient,
        o.case_id as "caseId",
        g.decided_sum as decided,
        x.eff as system,
        case when o.id is null then 'unlinked' else 'cost_differs' end as reason
    from linked_grouped g
    left join public.orders o on o.id = g.order_id
    left join lateral (select public.lab_order_effective_cost(o.id) as eff) x on true
    where o.id is null or x.eff is distinct from g.decided_sum
),
all_mismatches as (
    select * from undelivered
    union all
    select * from unlinked_mismatches
    union all
    select * from linked_mismatches
)
select coalesce(
    jsonb_agg(
        jsonb_build_object(
            'lineId', m."lineId",
            'lineNo', m."lineNo",
            'lineCount', m."lineCount",
            'patient', m.patient,
            'caseId', m."caseId",
            'decided', m.decided,
            'system', m.system,
            'reason', m.reason
        )
        order by m."lineNo"
    ),
    '[]'::jsonb
)
from all_mismatches m;
$$;

commit;
