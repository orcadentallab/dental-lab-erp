begin;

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
    (b.exact_code or b.exact_ref or (b.exact_patient and b.near_date and b.same_service)) and
    (b.exact_patient or (l.patient='' and (b.exact_ref or b.exact_code))) and
    not b.has_issue and not b.redo and not b.cancelled and not b.different_patient and
    not b.different_doctor and not b.different_units and not b.different_teeth and not b.different_service and
    not b.try_in_other_stage and not b.previously_billed and not b.written_price_difference,false),
 'confidence',case when b.order_id is null then 'none'
   when not b.same_lab or b.different_patient or (b.next_same_lab is not distinct from b.same_lab and b.next_score>=b.score-12) or b.competing>1 then 'low'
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
     and not exists(select 1 from lines l where l.matched_order_id=o.id)),'[]')
) from claim;
$$;

create or replace function public.get_lab_claim_suggestions(p_claim uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare
    generation public.lab_claim_suggestion_events;
    current_suggestions jsonb;
begin
    if not public.can_manage_lab_claims() then raise exception 'Claims administrator required' using errcode='42501'; end if;
    current_suggestions := public.compute_lab_claim_suggestions(p_claim);
    if current_suggestions is null then return null; end if;
    select * into generation from public.lab_claim_suggestion_events
        where claim_id=p_claim and action='generate' order by id desc limit 1;
    return current_suggestions || jsonb_build_object('generation',generation.id,'generatedAt',generation.occurred_at,
        'dismissed',coalesce((select jsonb_object_agg(d.line_id::text,d.id) from public.lab_claim_suggestion_events d
            where d.generation_id=generation.id and d.action='dismiss'
            and not exists(select 1 from public.lab_claim_suggestion_events r where r.reversal_of=d.id)),'{}'));
end $$;

create function public.preview_lab_claim_exact_matches(p_claim uuid,p_line uuid default null) returns jsonb
language sql stable security definer set search_path='' as $$
    select coalesce(jsonb_agg(jsonb_build_object(
        'lineId',l.id,'orderId',x.candidate->>'orderId','caseId',x.candidate->>'caseId',
        'patient',x.candidate->>'patient','date',x.candidate->>'orderDate','amount',l.claimed_amount,
        'revision',l.reading_revision
    ) order by l.line_no,l.id),'[]')
    from jsonb_array_elements(public.compute_lab_claim_suggestions(p_claim)->'lines') entry
    join public.lab_claim_lines l on l.id=(entry->>'lineId')::uuid
    cross join lateral (select entry->'candidates'->0 candidate) x
    where public.can_manage_lab_claims() and (p_line is null or p_line=l.id)
      and entry->>'exact'='true' and entry->'warnings'='[]'::jsonb
      and (l.matched_order_id is null or l.matched_order_id=(x.candidate->>'orderId')::uuid)
      and not exists(select 1 from public.lab_claim_latest_decisions d where d.line_id=l.id and
        (d.decision<>'query' or d.details ? 'applyId'))
      and not exists(select 1 from public.lab_claim_link_exceptions(p_claim) e where e.line_id=l.id)
      and not exists(select 1 from public.lab_claim_lines other where other.id<>l.id
        and other.matched_order_id=(x.candidate->>'orderId')::uuid and other.raw_text->>'voidAtSource' is distinct from 'true');
$$;

create function public.confirm_lab_claim_exact_matches(p_claim uuid,p_line uuid,p_preview jsonb)
returns integer language plpgsql security definer set search_path='' as $$
declare c public.lab_claims; actual jsonb; e jsonb;
begin
    if not public.can_manage_lab_claims() then raise exception 'Forbidden' using errcode='42501'; end if;
    select * into strict c from public.lab_claims where id=p_claim;
    perform public.require_lab_month_open(c.lab_id,c.period);
    select * into strict c from public.lab_claims where id=p_claim for update;
    if c.status='reviewed' then raise exception 'أعد فتح المراجعة قبل اعتماد المطابقة'; end if;
    if jsonb_typeof(p_preview) is distinct from 'array' or jsonb_array_length(p_preview)=0 then
        raise exception 'اعرض المطابقات أولًا';
    end if;
    perform 1 from public.orders where id in (select (v->>'orderId')::uuid from jsonb_array_elements(p_preview) v)
        order by id for update;
    perform 1 from public.lab_claim_lines where claim_id=c.id order by id for update;
    actual:=public.preview_lab_claim_exact_matches(p_claim,p_line);
    if p_preview is distinct from actual then
        raise exception 'المطابقات تغيرت، افتح المعاينة مرة أخرى';
    end if;
    for e in select value from jsonb_array_elements(actual) loop
        update public.lab_claim_lines set matched_order_id=(e->>'orderId')::uuid
            where id=(e->>'lineId')::uuid and matched_order_id is distinct from (e->>'orderId')::uuid;
        insert into public.lab_claim_decisions(line_id,decision,decided_amount,reason,details)
            values((e->>'lineId')::uuid,'accept',(e->>'amount')::numeric,'تأكيد المطابقة التامة ومبلغ المطالبة',
                jsonb_build_object('linkedCaseId',e->>'caseId','confirmedExactMatch',true));
    end loop;
    return jsonb_array_length(actual);
end $$;

create function public.set_lab_claim_draft_match(p_claim uuid,p_line uuid,p_expected_order uuid,p_order uuid,
    p_confirm_lab boolean,p_confirmed_lab uuid)
returns void language plpgsql security definer set search_path='' as $$
declare c public.lab_claims; l public.lab_claim_lines; o public.orders;
begin
    if not public.can_manage_lab_claims() then raise exception 'Forbidden' using errcode='42501'; end if;
    select * into strict c from public.lab_claims where id=p_claim;
    perform public.require_lab_month_open(c.lab_id,c.period);
    select * into strict c from public.lab_claims where id=p_claim for update;
    if c.status='reviewed' then raise exception 'أعد فتح المراجعة قبل تعديل الربط'; end if;
    if p_order is not null then
        select * into strict o from public.orders where id=p_order and not coalesce(is_deleted,false) for update;
        if o.supplier_id is distinct from c.lab_id and
           (p_confirm_lab is not true or p_confirmed_lab is distinct from o.supplier_id) then
            raise exception 'أكد اختلاف معمل الأوردر عن المطالبة';
        end if;
    end if;
    select * into strict l from public.lab_claim_lines where id=p_line and claim_id=c.id for update;
    if l.matched_order_id is distinct from p_expected_order then raise exception 'الربط اتغير، أعد تحميل المطالبة'; end if;
    if l.matched_order_id is not distinct from p_order then return; end if;
    if p_order is not null and l.raw_text->>'voidAtSource'='true' then raise exception 'البند مشطوب من المستند'; end if;
    update public.lab_claim_lines set matched_order_id=p_order,match_status='review_required' where id=l.id;
    insert into public.lab_claim_decisions(line_id,decision,reason)
    select l.id,'query','تم تغيير الربط؛ راجع المبلغ المقبول مرة أخرى'
    where exists(select 1 from public.lab_claim_latest_decisions d where d.line_id=l.id and d.decision<>'query');
    if p_order is not null and o.supplier_id is distinct from c.lab_id then
        insert into public.lab_claim_audit(actor,action,entity,entity_id,before,after)
        values(auth.uid(),'confirm_other_lab','lab_claim_lines',l.id,
            jsonb_build_object('claimLab',c.lab_id,'previousOrder',l.matched_order_id),
            jsonb_build_object('orderLab',o.supplier_id,'order',o.id));
    end if;
end $$;

create or replace function public.set_lab_claim_draft_match(p_claim uuid,p_line uuid,p_expected_order uuid,p_order uuid)
returns void language sql set search_path='' as $$
    select public.set_lab_claim_draft_match(p_claim,p_line,p_expected_order,p_order,false,null);
$$;

revoke all on function public.preview_lab_claim_exact_matches(uuid,uuid),
    public.confirm_lab_claim_exact_matches(uuid,uuid,jsonb),
    public.set_lab_claim_draft_match(uuid,uuid,uuid,uuid,boolean,uuid)
    from public,anon,authenticated;
grant execute on function public.preview_lab_claim_exact_matches(uuid,uuid),
    public.confirm_lab_claim_exact_matches(uuid,uuid,jsonb),
    public.set_lab_claim_draft_match(uuid,uuid,uuid,uuid,boolean,uuid) to authenticated;

commit;
