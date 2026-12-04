begin;
alter table public.lab_claim_lines add column reference_order_id uuid references public.orders(id);

create function public.lab_claim_is_free_modify(p_line public.lab_claim_lines) returns boolean
language sql immutable set search_path='' as $$
    select coalesce(p_line.claimed_amount=0 and p_line.raw_text->>'voidAtSource' is distinct from 'true'
        and concat_ws(' ',p_line.raw_text->>'service',p_line.raw_text->>'sourceWarning',p_line.raw_text->>'sourceFlag')
            ~* '(^|[^a-z])modify([^a-z]|$)|بلا مقابل',false);
$$;

create function public.save_lab_claim_no_charge(p_claim uuid,p_line uuid,p_reference uuid,p_resolve boolean)
returns void language plpgsql security definer set search_path='' as $$
declare c public.lab_claims; l public.lab_claim_lines;
begin
    if not public.can_manage_lab_claims() then raise exception 'Forbidden' using errcode='42501'; end if;
    select * into strict c from public.lab_claims where id=p_claim;
    perform public.require_lab_month_open(c.lab_id,c.period);
    select * into strict c from public.lab_claims where id=p_claim for update;
    if c.status='reviewed' then raise exception 'أعد فتح المراجعة أولًا'; end if;
    select * into strict l from public.lab_claim_lines where id=p_line and claim_id=c.id for update;
    if not public.lab_claim_is_free_modify(l) then raise exception 'البند غير مؤهل كعمل بلا مقابل'; end if;
    if p_reference is not null and not exists(select 1 from public.orders where id=p_reference and not coalesce(is_deleted,false))
        then raise exception 'الأوردر غير متاح'; end if;
    if p_resolve then
        if exists(select 1 from public.lab_claim_allocation_entries where line_id=l.id having sum(amount)<>0) then
            raise exception 'راجع التخصيص الحالي قبل استبعاد الأثر المالي';
        end if;
        update public.lab_claim_lines set reference_order_id=coalesce(reference_order_id,matched_order_id),
            matched_order_id=null,suggested_order_id=null,match_status='zero_charge'
        where id=l.id and (match_status<>'zero_charge' or matched_order_id is not null or suggested_order_id is not null);
        insert into public.lab_claim_decisions(line_id,decision,decided_amount,reason,details)
        select l.id,'reject',0,'',jsonb_build_object('noCharge',true)
        where not exists(select 1 from public.lab_claim_latest_decisions where line_id=l.id and details->>'noCharge'='true');
    else
        update public.lab_claim_lines set reference_order_id=p_reference
        where id=l.id and reference_order_id is distinct from p_reference;
    end if;
end $$;
revoke all on function public.save_lab_claim_no_charge(uuid,uuid,uuid,boolean) from public,anon,authenticated;
grant execute on function public.save_lab_claim_no_charge(uuid,uuid,uuid,boolean) to authenticated;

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

create or replace function public.preview_lab_claim_exact_matches(p_claim uuid,p_line uuid default null) returns jsonb
language sql stable security definer set search_path='' as $$
    with paid as (select coalesce(jsonb_agg(jsonb_build_object(
        'lineId',l.id,'orderId',x.candidate->>'orderId','caseId',x.candidate->>'caseId',
        'patient',x.candidate->>'patient','date',x.candidate->>'orderDate','amount',l.claimed_amount,
        'revision',l.reading_revision
    ) order by l.line_no,l.id),'[]') items
    from jsonb_array_elements(public.compute_lab_claim_suggestions(p_claim)->'lines') entry
    join public.lab_claim_lines l on l.id=(entry->>'lineId')::uuid
    cross join lateral (select case when public.lab_claim_link_has_equal_cost(l.id) then
        (select j from jsonb_array_elements(entry->'candidates') j where j->>'orderId'=l.matched_order_id::text)
        else entry->'candidates'->0 end candidate) x
    where public.can_manage_lab_claims() and (p_line is null or p_line=l.id)
      and (public.lab_claim_link_has_equal_cost(l.id) or (entry->>'exact'='true' and entry->'warnings'='[]'::jsonb))
      and (l.matched_order_id is null or l.matched_order_id=(x.candidate->>'orderId')::uuid)
      and not exists(select 1 from public.lab_claim_latest_decisions d where d.line_id=l.id and
        (d.decision<>'query' or d.details ? 'applyId'))
      and not exists(select 1 from public.lab_claim_link_exceptions(p_claim) e where e.line_id=l.id)
      and not exists(select 1 from public.lab_claim_lines other where other.id<>l.id
        and other.matched_order_id=(x.candidate->>'orderId')::uuid and other.raw_text->>'voidAtSource' is distinct from 'true')
    ) select paid.items || coalesce((select jsonb_agg(jsonb_build_object(
       'lineId',l.id,'orderId',null,'caseId',null,'patient',l.raw_text->>'patientName',
       'date',l.raw_text->>'date','amount',0,'revision',l.reading_revision,'noCharge',true) order by l.line_no)
       from public.lab_claim_lines l where l.claim_id=p_claim and public.can_manage_lab_claims()
       and (p_line is null or l.id=p_line) and public.lab_claim_is_free_modify(l)
       and not exists(select 1 from public.lab_claim_latest_decisions d where d.line_id=l.id and d.details->>'noCharge'='true')
    ),'[]') from paid;
$$;

create or replace function public.confirm_lab_claim_exact_matches(p_claim uuid,p_line uuid,p_preview jsonb)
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
        if e->>'noCharge'='true' then
            perform public.save_lab_claim_no_charge(p_claim,(e->>'lineId')::uuid,null,true);
            continue;
        end if;
        update public.lab_claim_lines set matched_order_id=(e->>'orderId')::uuid
            where id=(e->>'lineId')::uuid and matched_order_id is distinct from (e->>'orderId')::uuid;
        insert into public.lab_claim_decisions(line_id,decision,decided_amount,reason,details)
            values((e->>'lineId')::uuid,'accept',(e->>'amount')::numeric,'تأكيد المطابقة التامة ومبلغ المطالبة',
                jsonb_build_object('linkedCaseId',e->>'caseId','confirmedExactMatch',true));
    end loop;
    return jsonb_array_length(actual);
end $$;

create or replace function public.set_lab_claim_draft_match(p_claim uuid,p_line uuid,p_expected_order uuid,p_order uuid,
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
    if public.lab_claim_is_free_modify(l) then raise exception 'استخدم الربط للإشارة فقط'; end if;
    if l.matched_order_id is distinct from p_expected_order then raise exception 'الربط اتغير، أعد تحميل المطالبة'; end if;
    if l.matched_order_id is not distinct from p_order then return; end if;
    if p_order is not null and l.raw_text->>'voidAtSource'='true' then raise exception 'البند مشطوب من المستند'; end if;
    update public.lab_claim_lines set matched_order_id=p_order,match_status='review_required' where id=l.id;
    if public.lab_claim_link_has_equal_cost(l.id) then
        insert into public.lab_claim_decisions(line_id,decision,decided_amount,reason,details)
        values(l.id,'accept',l.claimed_amount,'المبلغ مطابق لتكلفة المعمل',jsonb_build_object('linkedCaseId',o.case_id,'confirmedExactMatch',true));
        return;
    end if;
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


commit;
