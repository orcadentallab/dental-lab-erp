begin;
create function public.claim_arabic_given_name(p_name text) returns text
language sql immutable set search_path='' as $$
    select nullif(public.claim_match_key(case
        when first_name in ('amr','amro','amrou','omar','umar','omer') then 'عمر'
        when first_name in ('amal','aml','amaal','amall','emal') then 'أمل'
        when first_name in ('ali','aly','aaley') then 'علي'
        when first_name in ('monira','moneera','munira','mounira','monera') then 'منيرة'
        when first_name in ('samar','samaar') then 'سمر'
        when first_name in ('mahmoud','mahmood','mahmud') then 'محمود'
        when first_name in ('mohamed','mohammed','muhammad','muhammed','mohammad') then 'محمد'
        when first_name in ('ahmed','ahmad') then 'أحمد'
        when first_name in ('hossam','hosam','hussam') then 'حسام'
        when first_name in ('yasser','yaser','yasir') then 'ياسر'
        when first_name in ('fatma','fatima','fatemah') then 'فاطمة'
        when first_name in ('heba','hiba') then 'هبة'
        when first_name in ('safaa','safa') then 'صفاء'
        when first_name in ('mostafa','mustafa','moustafa') then 'مصطفى'
        when first_name in ('amira','ameera') then 'أميرة'
        when first_name in ('mona','muna') then 'منى'
        when first_name in ('sara','sarah') then 'سارة'
        when first_name in ('nour','noor','nur') then 'نور'
    end),'')
    from (select split_part(p_name,' ',1) first_name) normalized;
$$;
revoke all on function public.claim_arabic_given_name(text) from public,anon,authenticated;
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
   hint.name_alias, hint.lab_amount,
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
          left join public.lab_claim_latest_decisions od on od.line_id=old.id
          where oc.lab_id=c.lab_id and oc.id<>c.id and old.matched_order_id=o.id
            and old.raw_text->>'voidAtSource' is distinct from 'true'
            and od.decision is distinct from 'reject') previously_billed
 from claim c cross join lines l cross join eligible_orders o
 cross join lateral (
   select coalesce(public.claim_arabic_given_name(l.patient)=case split_part(o.patient,' ',1) when 'عمرو' then 'عمر' else split_part(o.patient,' ',1) end,false)
          and o.supplier_id is not distinct from c.lab_id
          and (l.work_date is null or abs(l.work_date-o.work_date)<=45) name_alias,
      l.patient ~ '^[a-z]' and o.patient ~ '[ء-ي]' and o.supplier_id is not distinct from c.lab_id
          and l.claimed_amount>0 and l.claimed_amount=o.lab_cost
          and (case when l.work_date is not null then abs(l.work_date-o.work_date)<=7
                    else o.work_date>=c.period-7 and o.work_date<(c.period+interval '1 month')::date+7 end)
          and coalesce(o.order_status::text,'') not in ('Cancelled','Canceled')
          and coalesce(o.production_status,'') not in ('cancelled','canceled') lab_amount
 ) hint
 where hint.name_alias or hint.lab_amount or l.code=o.case_id or l.matched_order_id=o.id or (l.external_ref=o.external_sheet_number and o.external_sheet_supplier_id=c.lab_id)
    or (l.patient<>'' and split_part(l.patient,' ',1)=split_part(o.patient,' ',1)
       and (l.work_date is null or abs(l.work_date-o.work_date)<=45))
), scored as (
 select e.*,
 least(100,(case when exact_code then 76 when exact_ref then 72 else 0 end)
   +(case when exact_patient then 46 when name_alias then 34 when similar_patient then 22 else 0 end)
   +case when exact_doctor then 16 else 0 end +case when near_date then 12 else 0 end
   +case when amount_diff=0 then 10 else 0 end +case when same_service then 6 else 0 end
   +case when same_units then 8 else 0 end +case when same_teeth then 10 else 0 end
   -case when not same_lab then 35 else 0 end -case when different_doctor then 10 else 0 end) score
 from evidence e where exact_code or exact_ref or exact_patient or similar_patient or name_alias or lab_amount
), candidates as (
 select s.*,bool_or(exact_ref) over(partition by line_id) has_exact_reference
 from scored s
), ranked as (
 select s.*,row_number() over claim_rank position,
 lead(score) over claim_rank next_score,
 lead(same_lab) over claim_rank next_same_lab,
 count(*) filter(where same_lab and amount_diff=0 and not has_issue and not redo and not cancelled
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
 'exact',coalesce(b.same_lab and b.amount_diff=0 and
    (b.exact_code or b.exact_ref or (b.exact_patient and b.near_date)) and
    (b.exact_patient or (l.patient='' and (b.exact_ref or b.exact_code))) and
    not b.has_issue and not b.redo and not b.cancelled and not b.different_patient and
    not b.different_doctor and not b.different_units and not b.different_teeth and
    not b.try_in_other_stage and not b.previously_billed and not b.written_price_difference,false),
 'confidence',case when b.order_id is null then 'none'
   when not b.same_lab or b.different_patient or (b.next_same_lab is not distinct from b.same_lab and b.next_score>=b.score-12) or b.competing>1 then 'low'
   when b.score>=78 and not b.has_issue and (b.exact_code or b.exact_ref or (b.exact_patient and b.near_date and (b.exact_doctor or (b.same_service and b.same_units and (b.same_teeth or b.amount_diff=0))))) then 'high'
   when b.score>=48 then 'medium' else 'low' end,
 'candidates',coalesce((select jsonb_agg(jsonb_build_object('orderId',r.order_id,'caseId',r.case_id,'score',greatest(0,r.score),'sameLab',r.same_lab,
    'serviceNameDiffers',r.different_service,'amountDifference',r.amount_diff,'patient',r.patient_name,'orderDate',r.work_date,'sourceDate',r.source_date,
    'labId',r.supplier_id,'claimLabId',r.claim_lab_id,'sheetLabId',r.external_sheet_supplier_id,
    'services',r.services,'teeth',r.teeth,'units',r.work_units,'cost',r.lab_cost,
    'status',r.production_status,'issue',r.issue_state,'reasons',to_jsonb(array_remove(array[
       case when r.exact_code then 'code' end,case when r.exact_ref then 'sheet_reference' end,
       case when r.exact_patient then 'patient' when r.name_alias then 'bilingual_name' when r.similar_patient then 'partial_patient' end,
       case when r.lab_amount then 'same_lab_amount' end,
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
commit;
