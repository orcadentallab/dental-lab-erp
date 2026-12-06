begin;
set local lock_timeout = '5s';

-- A manual accounting delivery date overrides actual delivery for claim periods.
-- Ledger dates, payment dates, and stored month locks retain their existing meaning.

create or replace function public.lab_claim_month_overview(p_period date)
returns table (
    lab_id uuid, lab_name text, claim_id uuid, claim_status text, work_count bigint, locked boolean,
    claimed numeric, accepted numeric, paid numeric, remaining numeric
)
language plpgsql stable security definer set search_path = '' as $$
begin
    if not public.can_manage_lab_claims() then raise exception 'Forbidden' using errcode='42501'; end if;
    if p_period is null or extract(day from p_period)<>1 then raise exception 'A first-of-month date is required'; end if;
    return query
    with dates as (
        select o.supplier_id,coalesce(o.accounting_delivery_date, o.actual_delivery_date) work_date
        from public.orders o where not coalesce(o.is_deleted,false) and o.supplier_id is not null
    ), work as (
        select supplier_id,count(*) total from dates
        where work_date>=p_period and work_date<(p_period+interval '1 month')::date
        group by supplier_id
    ), period_payments as (
        select t.entity_id as supplier_id, coalesce(sum(t.amount), 0) as total
        from public.transactions t
        where t.entity_type = 'supplier'
          and t.type = 'expense'
          and t.category = 'supplier_payment'
          and t.amount > 0
          and (t.status in ('approved', 'settled') or (t.status is null and t.is_approved))
          and t.date >= p_period
          and t.date < (p_period + interval '1 month')::date
        group by t.entity_id
    )
    select s.id,s.name,c.id,c.status,coalesce(w.total,0),public.lab_month_locked(s.id,p_period),
        (v.data->>'claimed')::numeric,coalesce((v.data->>'accepted')::numeric,0),
        coalesce((v.data->>'paid')::numeric, p.total, 0),coalesce((v.data->>'remainder')::numeric,0)
    from public.suppliers s
    left join work w on w.supplier_id=s.id
    left join period_payments p on p.supplier_id=s.id
    left join public.lab_claims c on c.lab_id=s.id and c.period=p_period
    left join lateral (
        select e.kind,e.snapshot from public.lab_month_events e
        where e.lab_id=s.id and e.period=p_period and e.kind in ('close','reopen')
        order by e.occurred_at desc,e.id desc limit 1
    ) last_event on true
    cross join lateral (
        select case when last_event.kind='close' then last_event.snapshot
                    when c.id is not null then public.lab_month_values(s.id,p_period)
                    else '{}'::jsonb end data
    ) v
    where coalesce(s.supplier_type,'external_lab')='external_lab'
      and (coalesce(s.is_active,true) or w.total>0 or c.id is not null)
    order by s.name,s.id;
end;
$$;

create or replace view claim_apply_private.lab_case_orders as
select o.id,o.supplier_id lab_id,o.case_id,o.patient_name,o.production_status,o.issue_state,o.lab_cost,
    coalesce(o.accounting_delivery_date, o.actual_delivery_date) work_date,
    coalesce(o.production_status not in ('canceled','cancelled') and o.issue_state not in ('canceled','cancelled','lab_rejected'),true)
        and (coalesce(public.lab_order_effective_cost(o.id),0)>0 or coalesce(f.due,0)>0) chargeable,
    coalesce(f.due,0) due,coalesce(f.paid,0) paid,
    greatest(coalesce(f.due,o.lab_cost,0)-coalesce(f.paid,0),0) remaining,
    f.target payable_id,coalesce(f.target_remaining,0) payable_remaining,
    coalesce(f.payment_ids,'{}'::uuid[]) payment_ids
from public.orders o
left join lateral (
    select sum(p.net_amount) due,sum(p.allocated_amount) paid,
        case when count(*) filter(where p.remaining_amount>0)=1
            then (array_agg(p.id) filter(where p.remaining_amount>0))[1] end target,
        max(p.remaining_amount) target_remaining,
        array(select distinct a.payment_transaction_id
            from public.financial_obligations fo join public.payment_allocations a on a.obligation_id=fo.id and a.status='active'
            where fo.order_id=o.id and fo.entity_id=o.supplier_id and fo.entity_type='external_lab' and fo.direction='payable'
                and fo.status not in ('void','written_off')) payment_ids
    from public.financial_obligations p
    where p.order_id=o.id and p.entity_id=o.supplier_id and p.entity_type='external_lab' and p.direction='payable'
        and p.status not in ('void','written_off')
) f on true
where o.supplier_id is not null and not coalesce(o.is_deleted,false);

create or replace function public.preview_lab_case_action(p_lab uuid,p_period date,p_history boolean,p_order uuid,
    p_kind text,p_payment uuid,p_amount numeric) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare o claim_apply_private.lab_case_orders; t public.transactions;
    state jsonb; payable jsonb; due numeric; projected_total numeric; payment_available numeric;
begin
    if not public.can_manage_lab_claims() then raise exception 'Forbidden' using errcode='42501'; end if;
    select * into strict o from claim_apply_private.lab_case_orders where id=p_order and lab_id=p_lab;
    if o.work_date is null or p_history is null or (p_history and o.work_date>=claim_apply_private.first_claim_period())
      or (not p_history and (p_period is null or p_period<claim_apply_private.first_claim_period()
          or date_trunc('month',o.work_date)::date<>p_period)) then raise exception 'الأوردر خارج فترة المراجعة'; end if;
    if not p_history and exists(select 1 from public.lab_claims c where c.lab_id=p_lab and c.period=p_period
        and claim_apply_private.case_claim_in_use(c.id)) then raise exception 'راجع الأوردر من المطالبة المرفوعة'; end if;
    if public.lab_month_locked(p_lab,date_trunc('month',o.work_date)::date) then raise exception 'شهر الأوردر مقفول'; end if;
    if p_kind not in ('flag_unpaid','allocate','cost') or p_kind is null then raise exception 'الإجراء غير متاح'; end if;
    if p_kind<>'flag_unpaid' and (p_amount is null or p_amount<0 or p_amount<>round(p_amount,2) or p_amount>=10000000000)
        then raise exception 'أدخل مبلغًا صالحًا'; end if;
    if p_kind<>'allocate' and p_payment is not null then raise exception 'الدفعة تُستخدم مع الربط فقط'; end if;
    if p_kind in ('flag_unpaid','allocate') and (not o.chargeable or o.remaining<=0)
        then raise exception 'الأوردر ليس عليه مبلغ مفتوح'; end if;
    state:=claim_apply_private.order_state(o.id,p_lab);
    if p_kind='allocate' then
        if o.payable_id is null then raise exception 'اختر المستحق من الحسابات؛ يوجد أكثر من مستحق أو لا يوجد مستحق مفتوح'; end if;
        if p_amount<=0 or p_amount>o.payable_remaining then raise exception 'المبلغ أعلى من المستحق المفتوح أو يساوي صفر'; end if;
        select * into strict t from public.transactions
            where id=p_payment and entity_id=p_lab and entity_type='supplier' and type='expense'
                and category='supplier_payment' and status='approved' and amount>0;
        payment_available:=claim_apply_private.lab_payment_available(t.id,t.amount);
        if p_amount>payment_available then raise exception 'المتاح من الدفعة اتغير أو الدفعة مرتبطة بحساب آخر'; end if;
        select j into strict payable from jsonb_array_elements(state->'payables') j where (j->>'id')::uuid=o.payable_id;
    elsif p_kind='cost' then
        if coalesce(o.issue_state,'none')<>'none' or coalesce(o.production_status,'') in ('cancelled','canceled')
            then raise exception 'التصحيح هنا للحالات العادية؛ راجع المرتجع أو الحالة الملغاة من الأوردر'; end if;
        if (state->>'manual')::numeric is not null and (state->>'manual')::numeric is distinct from o.lab_cost
            then raise exception 'قيمة التكلفة اليدوية تختلف عن تكلفة المعمل'; end if;
        if (select count(*) from jsonb_array_elements(state->'payables') j where j->>'trigger'='external_lab_ready')>1
            then raise exception 'للأوردر أكثر من مستحق للتسليم'; end if;
        select j into payable from jsonb_array_elements(state->'payables') j where j->>'trigger'='external_lab_ready';
        if payable is not null and (payable->>'source'<>'order' or (payable->>'gross')::numeric<>(payable->>'net')::numeric)
            then raise exception 'المستحق فيه تسوية مستقلة؛ راجعها من الحسابات'; end if;
        if p_amount<coalesce((payable->>'allocated')::numeric,0)
            then raise exception 'التكلفة الجديدة أقل من المبلغ المخصص؛ راجع التخصيص من الحسابات أولًا'; end if;
        if coalesce(o.production_status,'') in ('final_ready','final_delivered') then
            due:=o.due-coalesce((payable->>'net')::numeric,0)+p_amount;
        elsif payable is not null then
            raise exception 'راجع مستحق التسليم الموجود قبل تصحيح تكلفة هذا الأوردر';
        else
            due:=o.due;
        end if;
        projected_total:=p_amount+coalesce((state->>'designer')::numeric,0);
    end if;
    if payable is not null and public.lab_month_locked(p_lab,date_trunc('month',(payable->>'date')::date)::date)
        then raise exception 'شهر المستحق مقفول'; end if;
    return jsonb_build_object('order',o.id,'caseId',o.case_id,'state',state,'targetPayable',payable,
        'oldLab',o.lab_cost,'newLab',case when p_kind='cost' then p_amount else o.lab_cost end,
        'oldCost',(state->>'cost')::numeric,'newCost',coalesce(projected_total,(state->>'cost')::numeric),
        'oldDue',o.due,'newDue',coalesce(due,o.due),
        'paid',o.paid,'remaining',o.remaining,'payment',t.id,'paymentDate',t.date,'paymentAvailable',payment_available,
        'newPaid',case when p_kind='allocate' then o.paid+p_amount else o.paid end);
end $$;

create or replace function public.plan_unmatched_lab_order(p_claim uuid,p_order uuid,p_action text,p_reason text,p_amount_piasters bigint)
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
    work_date:=coalesce(o.accounting_delivery_date, o.actual_delivery_date);
    if work_date is null or work_date>=(c.period+interval '1 month')::date or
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

create or replace function public.decide_unclaimed_lab_orders(
    p_claim uuid,
    p_order_ids uuid[],
    p_action text,
    p_reason text default ''
) returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
    c public.lab_claims%rowtype;
    o public.orders%rowtype;
    v_reason text;
    v_oid uuid;
    v_work_date date;
    v_count integer := 0;
begin
    if not public.can_manage_lab_claims() then
        raise exception 'Forbidden' using errcode = '42501';
    end if;
    if p_action is null or p_action not in ('settled_earlier', 'not_billed_keep', 'other_month_claim') then
        raise exception 'إجراء غير صالح للأوردرات غير الواردة في المطالبة';
    end if;
    if coalesce(array_length(p_order_ids, 1), 0) = 0 then
        raise exception 'اختر أوردرًا واحدًا على الأقل';
    end if;
    if exists (select 1 from unnest(p_order_ids) as u(oid) where u.oid is null) then
        raise exception 'معرف الأوردر غير صالح';
    end if;

    select * into strict c from public.lab_claims where id = p_claim;
    perform public.require_lab_month_open(c.lab_id, c.period);
    select * into strict c from public.lab_claims where id = p_claim for update;

    v_reason := nullif(btrim(coalesce(p_reason, '')), '');
    if v_reason is null then
        v_reason := case p_action
            when 'settled_earlier' then 'تم سداده أو تسويته في شهر سابق خارج هذه المطالبة'
            when 'not_billed_keep' then 'المعمل لم يطالب به — نُبقيه كما هو'
            when 'other_month_claim' then 'يخص مطالبة شهر آخر'
        end;
    end if;

    -- Validate every order in the batch before writing anything (atomic batch).
    for v_oid in
        select distinct u.oid
        from unnest(p_order_ids) as u(oid)
        order by u.oid
    loop
        select * into o
        from public.orders
        where id = v_oid and not coalesce(is_deleted, false);

        if not found or o.supplier_id is distinct from c.lab_id then
            raise exception 'الأوردر غير موجود أو لا يخص هذا المعمل';
        end if;

        v_work_date := coalesce(o.accounting_delivery_date, o.actual_delivery_date);
        if v_work_date is null or not (
            (v_work_date >= c.period and v_work_date < (c.period + interval '1 month')::date)
            or exists (
                select 1
                from public.lab_claim_order_dispositions d
                join public.lab_claims prev on prev.id = d.claim_id
                where d.order_id = o.id
                  and d.action = 'next_claim'
                  and prev.lab_id = c.lab_id
                  and prev.period = (c.period - interval '1 month')::date
                  and not exists (
                      select 1
                      from public.lab_claim_lines handled
                      where handled.claim_id = prev.id
                        and handled.matched_order_id = o.id
                        and handled.raw_text->>'voidAtSource' is distinct from 'true'
                  )
            )
        ) then
            raise exception 'الأوردر خارج فترة المطالبة';
        end if;
    end loop;

    for v_oid in
        select distinct u.oid
        from unnest(p_order_ids) as u(oid)
        order by u.oid
    loop
        if exists (
            select 1 from public.lab_claim_lines l
            where l.claim_id = p_claim
              and l.matched_order_id = v_oid
              and l.raw_text->>'voidAtSource' is distinct from 'true'
        ) then
            continue;
        end if;

        insert into public.lab_claim_order_dispositions (
            claim_id, order_id, action, line_id, amount_piasters, reason, actor, recorded_at
        )
        values (
            p_claim, v_oid, p_action, null, null, v_reason, auth.uid(), clock_timestamp()
        )
        on conflict (claim_id, order_id, action) do update
        set reason = excluded.reason,
            actor = auth.uid(),
            recorded_at = clock_timestamp();

        insert into public.lab_claim_audit (actor, action, entity, entity_id, after)
        values (
            auth.uid(),
            p_action,
            'lab_claim_order_dispositions',
            v_oid,
            jsonb_build_object('claim_id', p_claim, 'order_id', v_oid, 'action', p_action, 'reason', v_reason)
        );

        v_count := v_count + 1;
    end loop;

    return v_count;
end;
$$;

create or replace function public.compute_lab_claim_unclaimed(p_claim uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
with claim as (
    select * from public.lab_claims where id = p_claim and public.can_manage_lab_claims()
),
latest_gen as (
    select e.payload
    from public.lab_claim_suggestion_events e
    where e.claim_id = p_claim and e.action = 'generate'
    order by e.id desc
    limit 1
),
eligible as (
    select
        o.id as order_id,
        o.case_id,
        o.patient_name,
        coalesce(o.accounting_delivery_date, o.actual_delivery_date) as work_date,
        public.lab_order_effective_cost(o.id) as effective_cost,
        exists (
            select 1
            from public.lab_claim_order_dispositions d
            join public.lab_claims p on p.id = d.claim_id
            where d.order_id = o.id
              and d.action = 'next_claim'
              and p.period = (c.period - interval '1 month')::date
              and p.lab_id = c.lab_id
              and not exists (
                  select 1 from public.lab_claim_lines handled
                  where handled.claim_id = p.id
                    and handled.matched_order_id = o.id
                    and handled.raw_text->>'voidAtSource' is distinct from 'true'
              )
        ) as carried_forward
    from claim c
    join public.orders o on o.supplier_id = c.lab_id
    where not coalesce(o.is_deleted, false)
      and o.production_status = 'final_delivered'
      and coalesce(o.accounting_delivery_date, o.actual_delivery_date) is not null
      and (
          (coalesce(o.accounting_delivery_date, o.actual_delivery_date) >= c.period
           and coalesce(o.accounting_delivery_date, o.actual_delivery_date) < (c.period + interval '1 month')::date)
          or exists (
              select 1
              from public.lab_claim_order_dispositions d
              join public.lab_claims p on p.id = d.claim_id
              where d.order_id = o.id
                and d.action = 'next_claim'
                and p.period = (c.period - interval '1 month')::date
                and p.lab_id = c.lab_id
          )
      )
      and coalesce(public.lab_order_effective_cost(o.id), 0) > 0
      -- Exclude ANY order linked to a non-void line of THIS claim (regardless of decision).
      and not exists (
          select 1 from public.lab_claim_lines ol
          where ol.claim_id = c.id
            and ol.matched_order_id = o.id
            and ol.raw_text->>'voidAtSource' is distinct from 'true'
      )
      -- Exclude any order linked to a non-void, non-rejected line of ANOTHER claim of the same lab.
      and not exists (
          select 1 from public.lab_claim_lines ol
          join public.lab_claims oc on oc.id = ol.claim_id
          left join public.lab_claim_latest_decisions od on od.line_id = ol.id
          where oc.lab_id = c.lab_id
            and oc.id <> c.id
            and ol.matched_order_id = o.id
            and ol.raw_text->>'voidAtSource' is distinct from 'true'
            and od.decision is distinct from 'reject'
      )
      -- Exclude orders already decided in lab_claim_order_dispositions for this claim.
      and not exists (
          select 1 from public.lab_claim_order_dispositions d
          where d.claim_id = c.id
            and d.order_id = o.id
            and d.action in ('next_claim', 'settled_earlier', 'not_billed_keep', 'other_month_claim')
      )
),
with_candidate as (
    select
        e.*,
        (
            select min(l.line_no)
            from public.lab_claim_lines l
            where l.claim_id = p_claim
              and l.matched_order_id is null
              and l.raw_text->>'voidAtSource' is distinct from 'true'
              and (
                  l.suggested_order_id = e.order_id
                  or nullif(public.claim_match_key(l.raw_text->>'patientName'), '') = public.claim_match_key(e.patient_name)
                  or exists (
                      select 1
                      from latest_gen g,
                           jsonb_array_elements(coalesce(g.payload->'lines', '[]'::jsonb)) gl,
                           jsonb_array_elements(coalesce(gl->'candidates', '[]'::jsonb)) gc
                      where (gl->>'lineId')::uuid = l.id
                        and (gc->>'orderId')::uuid = e.order_id
                        and coalesce((gc->>'score')::numeric, 0) >= 48
                  )
              )
        ) as candidate_line
    from eligible e
)
select coalesce(
    jsonb_agg(
        jsonb_build_object(
            'orderId', w.order_id,
            'caseId', w.case_id,
            'patientName', w.patient_name,
            'date', w.work_date,
            'cost', w.effective_cost,
            'carriedForward', w.carried_forward,
            'hasCandidate', w.candidate_line is not null,
            'candidateLine', w.candidate_line
        )
        order by w.work_date, w.case_id
    ),
    '[]'::jsonb
)
from with_candidate w;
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
   public.claim_match_key(o.patient_name) patient,public.claim_match_key(d.name) doctor,
   coalesce(o.accounting_delivery_date, o.actual_delivery_date) work_date,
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
    (coalesce(o.accounting_delivery_date, o.actual_delivery_date)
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
    'serviceNameDiffers',r.different_service,'amountDifference',r.amount_diff,'patient',r.patient_name,'orderDate',case when r.delivered then r.work_date end,'sourceDate',r.source_date,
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
     and o.work_date is not null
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

CREATE OR REPLACE FUNCTION public.lab_month_statement(p_lab UUID, p_period DATE)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    e public.lab_month_events%ROWTYPE;
    v_opening_date DATE;
    v_cutoff_days INTEGER;
    v_pending JSONB;
    v_settlement JSONB;
    v_reconciliation JSONB;
BEGIN
    IF NOT public.can_manage_lab_claims() THEN
        RAISE EXCEPTION 'Claims administrator required' USING ERRCODE = '42501';
    END IF;

    SELECT coalesce(opening_date, date '2026-10-31'), coalesce(days, 0)
    INTO v_opening_date, v_cutoff_days
    FROM public.lab_month_cutoffs
    WHERE lab_id = p_lab;

    v_opening_date := coalesce(v_opening_date, date '2026-10-31');
    v_cutoff_days := coalesce(v_cutoff_days, 0);

    SELECT coalesce(jsonb_agg(
        to_jsonb(u) || jsonb_build_object(
            'doctor_name', coalesce(d.name, ''),
            'service_name', coalesce((
                SELECT string_agg(DISTINCT i.product_type, '، ' ORDER BY i.product_type)
                FROM public.order_items i
                WHERE i.order_id = u.order_id
            ), ''),
            'candidateLine', CASE WHEN u.order_id IS NULL THEN NULL ELSE (
                SELECT min(l.line_no)
                FROM public.lab_claim_lines l
                JOIN public.lab_claims c ON c.id = l.claim_id
                WHERE c.lab_id = p_lab
                  AND c.period = p_period
                  AND (l.suggested_order_id = u.order_id OR nullif(btrim(l.raw_text->>'patientName'), '') = btrim(u.patient_name))
            ) END
        )
        ORDER BY u.accounting_date, u.case_id
    ), '[]'::jsonb)
    INTO v_pending
    FROM public.lab_month_unmatched(p_lab, p_period) u
    LEFT JOIN public.orders o ON o.id = u.order_id
    LEFT JOIN public.doctors d ON d.id = o.doctor_id
    WHERE u.bucket = 'pending_next';

    SELECT coalesce(jsonb_agg(
        to_jsonb(u) || jsonb_build_object(
            'doctor_name', coalesce(d.name, ''),
            'service_name', coalesce((
                SELECT string_agg(DISTINCT i.product_type, '، ' ORDER BY i.product_type)
                FROM public.order_items i
                WHERE i.order_id = u.order_id
            ), ''),
            'monthLocked', public.lab_month_locked(p_lab, date_trunc('month', obligation.trigger_date)::date)
        )
        ORDER BY u.accounting_date, u.case_id
    ), '[]'::jsonb)
    INTO v_settlement
    FROM public.lab_month_unmatched(p_lab, p_period) u
    LEFT JOIN public.orders o ON o.id = u.order_id
    LEFT JOIN public.doctors d ON d.id = o.doctor_id
    JOIN public.financial_obligations obligation ON obligation.id = u.obligation_id
    WHERE u.bucket = 'settlement';

    -- Work dates classify orders in claims. Orderless entries have only a posting date.
    WITH obligations AS (
        SELECT f.id, f.order_id, f.adjustment_id, f.notes, f.status, f.net_amount, f.allocated_amount, f.remaining_amount,
               CASE WHEN f.order_id IS NULL THEN f.trigger_date
                    ELSE coalesce(o.accounting_delivery_date, o.actual_delivery_date) END AS work_date
        FROM public.financial_obligations f
        LEFT JOIN public.orders o ON o.id = f.order_id
        WHERE f.entity_type = 'external_lab'
          AND f.direction = 'payable'
          AND f.entity_id = p_lab
    ),
    open_payables AS (
        SELECT
            f.id AS obligation_id,
            f.order_id,
            coalesce(o.case_id, 'تسوية') AS case_id,
            coalesce(o.patient_name, adj.reason, f.notes, 'قيد تسوية') AS patient_name,
            coalesce(d.name, '') AS doctor_name,
            coalesce((
                SELECT string_agg(DISTINCT i.product_type, '، ' ORDER BY i.product_type)
                FROM public.order_items i
                WHERE i.order_id = o.id
            ), '') AS service_name,
            f.work_date AS accounting_date,
            f.net_amount,
            f.allocated_amount,
            f.remaining_amount AS remaining,
            (
                f.order_id IS NOT NULL
                AND EXISTS (
                    SELECT 1
                    FROM public.lab_claim_lines l
                    JOIN public.lab_claims c ON c.id = l.claim_id
                    WHERE c.lab_id = p_lab
                      AND (c.period <= p_period OR (c.status = 'reviewed' AND l.matched_order_id = o.id))
                      AND l.raw_text->>'voidAtSource' IS DISTINCT FROM 'true'
                      AND (l.matched_order_id = o.id OR (l.match_status = 'matched' AND l.suggested_order_id = o.id))
                )
            ) AS in_claim
        FROM obligations f
        LEFT JOIN public.orders o ON o.id = f.order_id
        LEFT JOIN public.adjustments adj ON adj.id = f.adjustment_id
        LEFT JOIN public.doctors d ON d.id = o.doctor_id
        WHERE f.status IN ('unpaid', 'partially_paid')
          AND f.remaining_amount > 0
    ),
    pay_rows AS (
        SELECT
            t.id,
            t.date,
            t.amount,
            coalesce(t.description, '') AS description,
            coalesce(sum(a.allocated_amount) FILTER (WHERE a.status = 'active' AND f.work_date > v_opening_date), 0) AS allocated_after,
            coalesce(sum(a.allocated_amount) FILTER (WHERE a.status = 'active' AND f.work_date <= v_opening_date), 0) AS allocated_older,
            coalesce(sum(a.allocated_amount) FILTER (WHERE a.status = 'active' AND f.id IS NOT NULL AND f.work_date IS NULL), 0) AS allocated_undated,
            t.amount - coalesce(sum(a.allocated_amount) FILTER (WHERE a.status = 'active'), 0) AS unallocated
        FROM public.transactions t
        LEFT JOIN public.payment_allocations a ON a.payment_transaction_id = t.id
        LEFT JOIN obligations f ON f.id = a.obligation_id
        WHERE t.entity_id = p_lab
          AND t.entity_type = 'supplier'
          AND t.type = 'expense'
          AND t.category = 'supplier_payment'
          AND t.status = 'approved'
        GROUP BY t.id, t.date, t.amount, t.description
        HAVING t.date > v_opening_date
            OR coalesce(sum(a.allocated_amount) FILTER (WHERE a.status = 'active' AND f.work_date > v_opening_date), 0) > 0
            OR coalesce(sum(a.allocated_amount) FILTER (WHERE a.status = 'active' AND f.id IS NOT NULL AND f.work_date IS NULL), 0) > 0
            OR (t.amount - coalesce(sum(a.allocated_amount) FILTER (WHERE a.status = 'active'), 0)) > 0
        ORDER BY t.date DESC, t.id
    )
    SELECT jsonb_build_object(
        'ourBalance', coalesce(sum(u.remaining) FILTER (WHERE u.accounting_date > v_opening_date), 0),
        'olderBalance', coalesce(sum(u.remaining) FILTER (WHERE u.accounting_date <= v_opening_date), 0),
        'undatedBalance', coalesce(sum(u.remaining) FILTER (WHERE u.accounting_date IS NULL), 0),
        'unpaidAfterOpening', coalesce(
            jsonb_agg(to_jsonb(u) ORDER BY u.accounting_date, u.case_id, u.obligation_id)
                FILTER (WHERE u.accounting_date > v_opening_date), '[]'::jsonb),
        'payments', coalesce((SELECT jsonb_agg(to_jsonb(p)) FROM pay_rows p), '[]'::jsonb)
    ) INTO v_reconciliation
    FROM open_payables u;

    SELECT * INTO e
    FROM public.lab_month_events
    WHERE lab_id = p_lab AND period = p_period AND kind IN ('close', 'reopen')
    ORDER BY occurred_at DESC, id DESC
    LIMIT 1;

    IF e.kind = 'close' THEN
        RETURN e.snapshot || jsonb_build_object(
            'locked', true,
            'closeId', e.id,
            'openingDate', v_opening_date,
            'cutoffDays', v_cutoff_days,
            'pending', v_pending,
            'settlementCandidates', v_settlement,
            'reconciliation', v_reconciliation
        );
    END IF;

    RETURN public.lab_month_values(p_lab, p_period)
        || jsonb_build_object(
            'locked', public.lab_month_locked(p_lab, p_period),
            'closeId', CASE WHEN e.kind = 'close' THEN e.id END,
            'openingDate', v_opening_date,
            'cutoffDays', v_cutoff_days,
            'pending', v_pending,
            'settlementCandidates', v_settlement,
            'reconciliation', v_reconciliation
        );
END;
$$;

create or replace function public.get_lab_claim_payment_conflicts(p_claim uuid)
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
    select a.payment_transaction_id,dates.period,sum(a.allocated_amount),'obligation'::text
    from relevant r join public.payment_allocations a on a.payment_transaction_id=r.payment_id and a.status='active'
    join public.financial_obligations f on f.id=a.obligation_id
    left join public.orders o on o.id=f.order_id
    cross join lateral (
        select date_trunc('month', case when f.order_id is null then f.trigger_date
                                       else coalesce(o.accounting_delivery_date, o.actual_delivery_date) end)::date as period
    ) dates
    cross join c
    where f.entity_id=c.lab_id and f.entity_type='external_lab'
      and dates.period<>c.period
    group by a.payment_transaction_id,dates.period
)
select op.payment_id,t.date,op.period,op.amount,op.basis
from other_periods op join public.transactions t on t.id=op.payment_id
order by t.date,op.payment_id,op.period,op.basis;
$$;

commit;
