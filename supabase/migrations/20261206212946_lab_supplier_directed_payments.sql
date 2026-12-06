begin;
set local lock_timeout = '5s';

create table claim_apply_private.lab_directed_payment_requests (
    id uuid primary key,
    actor uuid not null references public.users(id),
    transaction_id uuid references public.transactions(id),
    request jsonb not null,
    result jsonb not null
);
revoke all on claim_apply_private.lab_directed_payment_requests from public, anon, authenticated;
create index lab_directed_payment_requests_transaction_idx
    on claim_apply_private.lab_directed_payment_requests(transaction_id);
create index lab_directed_claim_payment_idx
    on public.payment_allocations ((metadata->>'claimId'), payment_transaction_id)
    where status='active' and metadata->>'source'='lab_directed_payment';

create function claim_apply_private.lab_directed_sources(p_lab uuid)
returns table (payment_id uuid, credit_id uuid, paid_on date, available numeric)
language sql stable set search_path='' as $$
    with payments as (
        select t.id,t.date,t.amount
        from public.transactions t
        where t.entity_id=p_lab and t.entity_type='supplier' and t.type='expense'
          and t.category='supplier_payment' and t.amount>0
          and (t.status in ('approved','settled') or (t.status is null and t.is_approved))
          and not exists (select 1 from public.lab_claim_payment_links l where l.payment_id=t.id)
          and not exists (
              select 1 from public.financial_exception_reviews r
              where r.transaction_id=t.id and (
                  r.status='in_review' or (r.status='open' and (
                      r.review_type<>'supplier_overpayment' or r.metadata->>'automaticFifo' is distinct from 'true'
                  ))
              )
          )
    )
    select t.id,null::uuid,t.date,s.amount
    from payments t
    cross join lateral (select claim_apply_private.lab_payment_available(t.id,t.amount) amount) s
    where s.amount>0
    union all
    select t.id,c.id,t.date,least(c.remaining_amount,cash.available)
    from payments t
    join public.account_credits c on c.source_transaction_id=t.id
    cross join lateral (
        select t.amount
            - coalesce((select sum(a.allocated_amount) from public.payment_allocations a
                where a.payment_transaction_id=t.id and a.status='active'),0)
            - coalesce((select sum(r.amount) from public.account_credits r
                where r.source_transaction_id=t.id and r.status='refunded'),0) as available
    ) cash
    where c.entity_type='external_lab' and c.entity_id=p_lab and c.remaining_amount>0
      and cash.available>0
      and (c.status='active' or (c.status='review' and c.metadata->>'source'='lab_directed_payment'));
$$;
revoke all on function claim_apply_private.lab_directed_sources(uuid) from public, anon, authenticated;

create function claim_apply_private.lab_directed_claim_payments(p_claim uuid)
returns table (id uuid, date date, amount numeric, description text)
language sql stable security definer set search_path='' as $$
    select t.id,t.date,sum(a.allocated_amount),t.description
    from public.payment_allocations a
    join public.transactions t on t.id=a.payment_transaction_id
    where a.status='active' and a.entity_type='external_lab' and a.direction='payable'
      and a.metadata->>'source'='lab_directed_payment' and a.metadata->>'claimId'=p_claim::text
    group by t.id;
$$;
revoke all on function claim_apply_private.lab_directed_claim_payments(uuid) from public, anon, authenticated;
grant execute on function claim_apply_private.lab_directed_claim_payments(uuid) to postgres;

create function claim_apply_private.lab_directed_claim_remaining(p_lab uuid,p_period date)
returns numeric language sql stable set search_path='' as $$
    select greatest(
        coalesce((case when e.kind='close' then e.snapshot->>'accepted' end)::numeric,(v.data->>'accepted')::numeric,0)
            - coalesce((v.data->>'paid')::numeric,0),0)
    from (select public.lab_month_values(p_lab,p_period) as data) v
    left join lateral (
        select m.kind,m.snapshot from public.lab_month_events m
        where m.lab_id=p_lab and m.period=p_period and m.kind in ('close','reopen')
        order by m.occurred_at desc,m.id desc limit 1
    ) e on true;
$$;
revoke all on function claim_apply_private.lab_directed_claim_remaining(uuid,date) from public, anon, authenticated;

create function public.lab_supplier_payment_options(p_lab uuid, p_sources_only boolean default false)
returns jsonb language plpgsql stable security definer set search_path='' as $$
begin
    if not public.can_manage_lab_claims() then raise exception 'Claims administrator required' using errcode='42501'; end if;
    if not exists (select 1 from public.suppliers s where s.id=p_lab and coalesce(s.supplier_type,'external_lab')='external_lab') then
        raise exception 'المعمل غير متاح';
    end if;
    return jsonb_build_object(
        'sources', coalesce((
            select jsonb_agg(to_jsonb(s) order by s.paid_on,s.payment_id,s.credit_id)
            from claim_apply_private.lab_directed_sources(p_lab) s
        ),'[]'::jsonb),
        'claims', case when p_sources_only then '[]'::jsonb else coalesce((
            select jsonb_agg(jsonb_build_object('id',c.id,'period',c.period,
                'locked',public.lab_month_locked(p_lab,c.period),'remaining',v.remaining)
                order by c.period desc)
            from public.lab_claims c
            cross join lateral (select claim_apply_private.lab_directed_claim_remaining(p_lab,c.period) as remaining) v
            where c.lab_id=p_lab and c.status='reviewed' and claim_apply_private.case_claim_in_use(c.id)
              and v.remaining>0
        ),'[]'::jsonb) end,
        'orders', case when p_sources_only then '[]'::jsonb else coalesce((
            select jsonb_agg(to_jsonb(o) order by o.work_date,o.case_id,o.id)
            from (
                select c.id,c.case_id,c.patient_name,d.work_date,sum(f.remaining_amount) as remaining
                from public.orders c
                join public.financial_obligations f on f.order_id=c.id and f.entity_id=p_lab
                cross join lateral (select coalesce(c.accounting_delivery_date,c.actual_delivery_date) as work_date) d
                where c.supplier_id=p_lab and not coalesce(c.is_deleted,false)
                  and c.production_status='final_delivered' and d.work_date is not null
                  and f.entity_type='external_lab' and f.direction='payable'
                  and f.status in ('unpaid','partially_paid') and f.remaining_amount>0
                group by c.id,d.work_date
            ) o
        ),'[]'::jsonb) end
    );
end;
$$;

create function public.preview_lab_supplier_payment(
    p_lab uuid, p_mode text, p_claim uuid, p_orders uuid[], p_cash numeric,
    p_source uuid, p_credit uuid, p_reuse numeric
) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
    v_claim public.lab_claims%rowtype;
    v_limit numeric;
    v_amount numeric;
    v_applied numeric;
    v_source_amount numeric;
    v_lines jsonb;
    v_blocked jsonb;
begin
    if not public.can_manage_lab_claims() then raise exception 'Claims administrator required' using errcode='42501'; end if;
    if not exists (select 1 from public.suppliers s where s.id=p_lab and coalesce(s.supplier_type,'external_lab')='external_lab') then
        raise exception 'المعمل غير متاح';
    end if;
    if p_cash is null or p_reuse is null or p_cash<0 or p_reuse<0
        or p_cash<>round(p_cash,2) or p_reuse<>round(p_reuse,2)
        or p_cash+p_reuse<=0 or p_cash+p_reuse>=10000000000
        or (p_source is null) is distinct from (p_reuse=0)
        or (p_credit is not null and p_source is null) then
        raise exception 'راجع مبلغ السداد والرصيد المستخدم';
    end if;
    if p_mode is null or p_mode not in ('general','claim','orders')
        or (p_claim is not null) is distinct from (p_mode='claim')
        or (coalesce(cardinality(p_orders),0)>0) is distinct from (p_mode='orders') then
        raise exception 'اختر طريقة السداد والمطالبة أو الأوردرات';
    end if;
    if p_source is not null then
        select s.available into v_source_amount from claim_apply_private.lab_directed_sources(p_lab) s
        where s.payment_id=p_source and s.credit_id is not distinct from p_credit;
        if coalesce(v_source_amount,0)<p_reuse then raise exception 'الرصيد المتاح اتغير؛ أعد المعاينة'; end if;
    end if;
    if p_mode='claim' then
        select c.* into v_claim from public.lab_claims c
        where c.id=p_claim and c.lab_id=p_lab and c.status='reviewed' and claim_apply_private.case_claim_in_use(c.id);
        if not found then raise exception 'اختر مطالبة تمت مراجعتها لهذا المعمل'; end if;
        v_limit:=claim_apply_private.lab_directed_claim_remaining(p_lab,v_claim.period);
        if v_limit=0 then raise exception 'المطالبة مسددة بالكامل'; end if;
    elsif p_mode='orders' and exists (
        select 1 from unnest(p_orders) selected(id)
        where not exists (
            select 1 from public.orders o
            join public.financial_obligations f on f.order_id=o.id
            where o.id=selected.id and o.supplier_id=p_lab and not coalesce(o.is_deleted,false)
              and o.production_status='final_delivered'
              and coalesce(o.accounting_delivery_date,o.actual_delivery_date) is not null
              and f.entity_id=p_lab and f.entity_type='external_lab' and f.direction='payable'
              and f.status in ('unpaid','partially_paid') and f.remaining_amount>0
        )
    ) then
        raise exception 'أحد الأوردرات المختارة لم يعد مستحقًا لهذا المعمل';
    end if;
    v_amount:=least(p_cash+p_reuse,coalesce(v_limit,p_cash+p_reuse));

    with accepted_lines as (
        select l.matched_order_id as order_id,
            case when d.decision in ('accept','adjust') then d.decided_amount
                 when (d.id is null or (d.decision='query' and d.reason='تم تغيير الربط؛ راجع المبلغ المقبول مرة أخرى'))
                     and public.lab_claim_link_has_equal_cost(l.id) then l.claimed_amount
                 else 0 end as accepted
        from public.lab_claim_lines l
        left join public.lab_claim_latest_decisions d on d.line_id=l.id
        where l.claim_id=p_claim and l.raw_text->>'voidAtSource' is distinct from 'true'
          and l.matched_order_id is not null
    ), accepted_orders as (
        select order_id,sum(accepted) as accepted
        from accepted_lines where accepted>0 group by order_id
    ), candidates as (
        select f.id,f.order_id,coalesce(o.case_id,'تسوية معمل') as label,f.trigger_date,f.due_date,f.remaining_amount,
            case when f.order_id is null then f.trigger_date
                 else coalesce(o.accounting_delivery_date,o.actual_delivery_date) end as work_date,
            exists (select 1 from public.accounting_closed_months m where m.month=date_trunc('month',f.trigger_date)::date)
                or (p_mode<>'claim' and public.lab_month_locked(p_lab,date_trunc('month',f.trigger_date)::date)) as locked,
            case when p_mode='claim' then greatest(a.accepted-coalesce((
                select sum(g.allocated_amount) from public.financial_obligations g
                where g.order_id=f.order_id and g.entity_id=p_lab and g.entity_type='external_lab'
                  and g.direction='payable' and g.status not in ('void','written_off')
            ),0),0) end as order_cap
        from public.financial_obligations f
        left join public.orders o on o.id=f.order_id
        left join accepted_orders a on a.order_id=f.order_id
        where f.entity_id=p_lab and f.entity_type='external_lab' and f.direction='payable'
          and f.status in ('unpaid','partially_paid') and f.remaining_amount>0
          and (p_mode='general' or (p_mode='orders' and f.order_id=any(p_orders)) or (p_mode='claim' and a.order_id is not null))
          and (f.order_id is null or (o.supplier_id=p_lab and not coalesce(o.is_deleted,false)
              and o.production_status='final_delivered'))
    ), capped as (
        select c.*,case when c.order_cap is null then c.remaining_amount
            else least(c.remaining_amount,greatest(c.order_cap-coalesce(sum(c.remaining_amount) over (
                partition by c.order_id order by c.trigger_date,c.due_date,c.id
                rows between unbounded preceding and 1 preceding
            ),0),0)) end as cap
        from candidates c
    ), ranked as (
        select c.*,coalesce(sum(c.cap) over ordered,0) as prior,
            coalesce(bool_or(c.locked or c.work_date is null) over ordered,false) as prior_block
        from capped c where c.cap>0
        window ordered as (order by c.work_date nulls last,c.trigger_date,c.due_date,c.id
            rows between unbounded preceding and 1 preceding)
    ), allocations as (
        select r.*, least(r.cap,greatest(v_amount-r.prior,0)) as amount
        from ranked r where not r.prior_block and not r.locked and r.work_date is not null and v_amount>r.prior
    )
    select coalesce((select jsonb_agg(jsonb_build_object('id',a.id,'orderId',a.order_id,'label',a.label,
                'date',a.work_date,'amount',a.amount,'remaining',a.remaining_amount-a.amount)
                order by a.work_date,a.trigger_date,a.due_date,a.id) from allocations a),'[]'::jsonb),
           coalesce((select sum(a.amount) from allocations a),0),
           (select jsonb_build_object('label',r.label,'date',r.work_date,
                'reason',case when r.locked then 'locked' else 'missing_delivery' end)
            from ranked r where not r.prior_block and (r.locked or r.work_date is null) and v_amount>r.prior
            order by r.work_date nulls last,r.trigger_date,r.due_date,r.id limit 1)
    into v_lines,v_applied,v_blocked;

    return jsonb_build_object('allocations',v_lines,'applied',v_applied,'reused',least(p_reuse,v_applied),
        'unallocated',p_cash-greatest(v_applied-p_reuse,0),'blocked',v_blocked);
end;
$$;

create function public.record_lab_supplier_payment(
    p_key uuid, p_lab uuid, p_mode text, p_claim uuid, p_orders uuid[], p_cash numeric,
    p_source uuid, p_credit uuid, p_reuse numeric, p_date date, p_cashbox uuid, p_description text,
    p_fee numeric, p_preview jsonb
) returns jsonb language plpgsql security definer set search_path='' as $$
declare
    v_actor uuid;
    v_request jsonb;
    v_previous claim_apply_private.lab_directed_payment_requests%rowtype;
    v_plan jsonb;
    v_payment uuid;
    v_result jsonb;
    v_credit_left numeric;
    v_reused numeric;
    v_slice numeric;
    v_piece jsonb;
    v_obligation uuid;
    v_allocation uuid;
    v_month date;
    v_source record;
    v_held uuid;
begin
    if not public.can_manage_lab_claims() then raise exception 'Claims administrator required' using errcode='42501'; end if;
    if p_key is null or p_preview is null then raise exception 'راجع المعاينة قبل الحفظ'; end if;
    select u.id into strict v_actor from public.users u where u.auth_id=auth.uid() and u.role='admin' and u.is_active;
    v_request:=jsonb_build_array(p_lab,p_mode,p_claim,p_orders,p_cash,p_source,p_credit,p_reuse,p_date,p_cashbox,p_description,p_fee,p_preview);
    perform pg_advisory_xact_lock(hashtextextended(p_key::text,149));
    select * into v_previous from claim_apply_private.lab_directed_payment_requests where id=p_key;
    if found then
        if (v_previous.actor,v_previous.request) is distinct from (v_actor,v_request) then
            raise exception 'طلب السداد اتغير؛ أعد المعاينة';
        end if;
        return v_previous.result;
    end if;
    if not pg_try_advisory_xact_lock(hashtextextended(p_lab::text,60412)) then
        raise exception 'حساب المعمل قيد التحديث. أعد المحاولة.' using errcode='40001';
    end if;
    if p_cash>0 and (
        p_date is null or not isfinite(p_date) or p_date>(statement_timestamp() at time zone 'Africa/Cairo')::date
        or not exists(select 1 from public.cashboxes b where b.id=p_cashbox and b.is_active)
    ) then raise exception 'اختر تاريخ التحويل والخزنة'; end if;
    if p_fee is null or p_fee<0 or p_fee<>round(p_fee,2) or p_fee>=10000000000
        or (p_cash=0 and p_fee<>0) then raise exception 'راجع عمولة التحويل'; end if;

    lock table public.accounting_closed_months in share mode;
    if p_cash>0 and exists (
        select 1 from public.accounting_closed_months m where m.month=date_trunc('month',p_date)::date
    ) then raise exception 'تاريخ حركة الخزنة في فترة محاسبية مقفولة'; end if;
    for v_month in
        select distinct months.period from (
            select c.period from public.lab_claims c where c.id=p_claim and c.lab_id=p_lab
            union all
            select date_trunc('month',f.trigger_date)::date
            from public.financial_obligations f
            join jsonb_array_elements(p_preview->'allocations') a on a->>'id'=f.id::text
            where f.entity_id=p_lab and f.entity_type='external_lab'
        ) months order by months.period
    loop
        if not pg_try_advisory_xact_lock(hashtextextended(p_lab::text||':'||v_month::text,37)) then
            raise exception 'حساب المعمل قيد التحديث. أعد المحاولة.' using errcode='40001';
        end if;
    end loop;
    if p_source is not null then
        perform 1 from public.transactions t where t.id=p_source and t.entity_id=p_lab for no key update nowait;
    end if;
    if p_credit is not null then
        perform 1 from public.account_credits c where c.id=p_credit and c.entity_id=p_lab for no key update nowait;
    end if;
    perform 1 from public.orders o where o.supplier_id=p_lab and o.id in (
        select f.order_id from public.financial_obligations f
        join jsonb_array_elements(p_preview->'allocations') a on a->>'id'=f.id::text
        where f.entity_id=p_lab and f.entity_type='external_lab'
    ) order by o.id for share nowait;
    perform 1 from public.financial_obligations f
    join jsonb_array_elements(p_preview->'allocations') a on a->>'id'=f.id::text
    where f.entity_id=p_lab and f.entity_type='external_lab' order by f.id for no key update of f nowait;

    v_plan:=public.preview_lab_supplier_payment(p_lab,p_mode,p_claim,p_orders,p_cash,p_source,p_credit,p_reuse);
    if v_plan is distinct from p_preview then raise exception 'الأرصدة اتغيرت؛ راجع المعاينة الجديدة'; end if;
    if (v_plan->>'applied')::numeric=0 and (p_cash=0 or p_mode<>'general') then
        raise exception 'مفيش مبلغ قابل للتخصيص في الاختيار الحالي';
    end if;
    if p_cash>0 then
        v_payment:=(public.create_finance_transaction_atomic('expense',p_cash,'supplier_payment',
            concat_ws(' · ','سداد للمعمل',nullif(btrim(p_description),'')),p_date,null,
            'supplier',p_lab,p_cashbox,'approved',p_fee,null)->>'id')::uuid;
    end if;
    v_credit_left:=(v_plan->>'reused')::numeric;
    v_reused:=v_credit_left;
    for v_piece in select value from jsonb_array_elements(v_plan->'allocations')
    loop
        v_obligation:=(v_piece->>'id')::uuid;
        v_slice:=least(v_credit_left,(v_piece->>'amount')::numeric);
        for v_source in
            select x.* from (values
                (p_source,p_credit,v_slice),
                (v_payment,null::uuid,(v_piece->>'amount')::numeric-v_slice)
            ) x(payment,credit,amount) where x.amount>0
        loop
            insert into public.payment_allocations(payment_transaction_id,obligation_id,entity_type,entity_id,
                direction,allocated_amount,allocation_method,allocated_by,metadata)
            values(v_source.payment,v_obligation,'external_lab',p_lab,'payable',v_source.amount,
                case when p_mode='general' and v_source.credit is null then 'fifo' else 'manual' end,
                v_actor,jsonb_strip_nulls(jsonb_build_object(
                    'source','lab_directed_payment','requestId',p_key,'claimId',p_claim,'creditId',v_source.credit)))
            returning id into v_allocation;
            insert into public.allocation_events(event_type,allocation_id,transaction_id,obligation_id,credit_id,
                entity_type,entity_id,amount,changed_by,reason)
            values(case when v_source.credit is null then 'allocation_created' else 'credit_applied' end,
                v_allocation,v_source.payment,v_obligation,v_source.credit,'external_lab',p_lab,v_source.amount,v_actor,
                'Supplier payment confirmed from preview');
        end loop;
        update public.financial_obligations f
        set allocated_amount=f.allocated_amount+(v_piece->>'amount')::numeric,
            status=case when (v_piece->>'remaining')::numeric=0 then 'paid' else 'partially_paid' end
        where f.id=v_obligation;
        v_credit_left:=v_credit_left-v_slice;
    end loop;
    if p_credit is not null and v_reused>0 then
        update public.account_credits c set remaining_amount=c.remaining_amount-v_reused,
            status=case when c.remaining_amount=v_reused then 'used' else c.status end, updated_at=clock_timestamp()
        where c.id=p_credit;
    end if;
    if p_source is not null and v_reused>0 then
        update public.financial_exception_reviews r set amount=claim_apply_private.lab_payment_available(t.id,t.amount),
            status=case when claim_apply_private.lab_payment_available(t.id,t.amount)=0 then 'resolved' else r.status end,
            resolved_at=case when claim_apply_private.lab_payment_available(t.id,t.amount)=0 then clock_timestamp() end,
            resolved_by=case when claim_apply_private.lab_payment_available(t.id,t.amount)=0 then v_actor end
        from public.transactions t
        where t.id=p_source and r.transaction_id=t.id and r.review_type='supplier_overpayment'
          and r.status='open' and r.metadata->>'automaticFifo'='true';
    end if;
    if (v_plan->>'unallocated')::numeric>0 then
        insert into public.account_credits(entity_type,entity_id,amount,remaining_amount,source,
            source_transaction_id,status,created_by,metadata)
        values('external_lab',p_lab,(v_plan->>'unallocated')::numeric,(v_plan->>'unallocated')::numeric,
            'supplier_credit',v_payment,'review',v_actor,jsonb_build_object('source','lab_directed_payment','requestId',p_key))
        returning id into v_held;
        insert into public.allocation_events(event_type,transaction_id,credit_id,entity_type,entity_id,amount,changed_by,reason)
        values('credit_created',v_payment,v_held,'external_lab',p_lab,(v_plan->>'unallocated')::numeric,v_actor,
            'Available for explicit future supplier allocation');
    end if;
    v_result:=v_plan||jsonb_build_object('transactionId',v_payment,'requestId',p_key);
    insert into claim_apply_private.lab_directed_payment_requests(id,actor,transaction_id,request,result)
    values(p_key,v_actor,v_payment,v_request,v_result);
    return v_result;
end;
$$;

revoke all on function public.lab_supplier_payment_options(uuid,boolean),
    public.preview_lab_supplier_payment(uuid,text,uuid,uuid[],numeric,uuid,uuid,numeric),
    public.record_lab_supplier_payment(uuid,uuid,text,uuid,uuid[],numeric,uuid,uuid,numeric,date,uuid,text,numeric,jsonb)
    from public, anon;
grant execute on function public.lab_supplier_payment_options(uuid,boolean),
    public.preview_lab_supplier_payment(uuid,text,uuid,uuid[],numeric,uuid,uuid,numeric),
    public.record_lab_supplier_payment(uuid,uuid,text,uuid,uuid[],numeric,uuid,uuid,numeric,date,uuid,text,numeric,jsonb)
    to authenticated;

create function claim_apply_private.payment_has_directed_history(p_payment uuid)
returns boolean language sql stable security definer set search_path='' as $$
    select exists (select 1 from claim_apply_private.lab_directed_payment_requests r where r.transaction_id=p_payment)
        or exists (select 1 from public.payment_allocations a
                   where a.payment_transaction_id=p_payment and a.metadata->>'source'='lab_directed_payment');
$$;
revoke all on function claim_apply_private.payment_has_directed_history(uuid) from public, anon, authenticated;
grant execute on function claim_apply_private.payment_has_directed_history(uuid) to postgres;

create function claim_apply_private.guard_directed_payment_history() returns trigger
language plpgsql security definer set search_path='' as $$
begin
    if tg_table_name='lab_claim_payment_links' then
        if claim_apply_private.payment_has_directed_history(new.payment_id) then
            raise exception 'الدفعة لها تخصيص موجّه؛ استخدم الرصيد المتاح من شاشة السداد';
        end if;
        return new;
    end if;
    if tg_op='UPDATE' and
        (new.amount,new.date,new.effective_date,new.status,new.is_approved,new.entity_id,new.entity_type,new.type,new.category,new.cashbox_id)
        is not distinct from
        (old.amount,old.date,old.effective_date,old.status,old.is_approved,old.entity_id,old.entity_type,old.type,old.category,old.cashbox_id) then
        return new;
    end if;
    if claim_apply_private.payment_has_directed_history(old.id) then
        raise exception 'الدفعة لها تخصيص موجّه؛ راجع سجل السداد قبل تعديلها أو حذفها';
    end if;
    if tg_op='DELETE' then return old; end if;
    return new;
end;
$$;
revoke all on function claim_apply_private.guard_directed_payment_history() from public, anon, authenticated;

create trigger guard_directed_payment_legacy_link
before insert or update on public.lab_claim_payment_links
for each row execute function claim_apply_private.guard_directed_payment_history();

create trigger guard_directed_payment_change
before update or delete on public.transactions
for each row execute function claim_apply_private.guard_directed_payment_history();

create or replace function public.lab_month_values(p_lab uuid,p_period date) returns jsonb
language sql stable security definer set search_path='' as $$
 with claims as (
  select c.*,
    coalesce((select sum(p.amount) from claim_apply_private.lab_directed_claim_payments(c.id) p),0) as directed_paid,
    coalesce((select sum(case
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
  select coalesce(sum(accepted-paid-directed_paid) filter(where period<p_period),0) as opening,
    max(claimed_total) filter(where period=p_period) as claimed,
    coalesce(sum(accepted) filter(where period=p_period),0) as accepted,
    coalesce(sum(paid+directed_paid) filter(where period=p_period),0) as paid,
    coalesce(sum(directed_paid) filter(where period=p_period),0) as directed_paid
  from claims
 ), settlements as (
  select coalesce(sum(s.amount),0) amount from public.lab_month_settlement_entries s join public.lab_month_events e on e.id=s.event_id
  where e.lab_id=p_lab and e.period=p_period
 )
 select jsonb_build_object('opening',t.opening,'claimed',t.claimed,'accepted',t.accepted,'paid',t.paid,
  'closing',t.opening+t.accepted-t.paid,'remainder',t.accepted-t.paid,'settlements',s.amount,
  'allocated',coalesce((select sum(a.amount) from public.lab_claim_allocation_entries a join claims c on c.id=(select claim_id from public.lab_claim_lines where id=a.line_id) where c.period=p_period),0)+t.directed_paid,
  'payments',coalesce((select jsonb_agg(to_jsonb(p) order by p.date,p.id) from (
    select l.payment_id as id,x.date,l.amount
    from public.lab_claim_payment_links l join claims c on c.id=l.claim_id
    join public.transactions x on x.id=l.payment_id where c.period=p_period
    union all
    select p.id,p.date,p.amount from claims c cross join lateral claim_apply_private.lab_directed_claim_payments(c.id) p
    where c.period=p_period
  ) p),'[]'),
  'decisions',coalesce((select jsonb_agg(jsonb_build_object('line',l.line_no,'patient',l.raw_text->>'patientName','decision',d.decision,
    'amount',d.decided_amount,'reason',d.reason) order by l.line_no)
    from claims c join public.lab_claim_lines l on l.claim_id=c.id join public.lab_claim_latest_decisions d on d.line_id=l.id where c.period=p_period),'[]'),
  'settlementEntries',coalesce((select jsonb_agg(jsonb_build_object('id',s.obligation_id,'eventId',e.id,'amount',s.amount,'reason',e.reason,
    'reversed',exists(select 1 from public.lab_month_events r where r.reversal_of=e.id)) order by e.occurred_at,s.obligation_id)
    from public.lab_month_settlement_entries s join public.lab_month_events e on e.id=s.event_id where e.lab_id=p_lab and e.period=p_period),'[]')
 ) from totals t cross join settlements s;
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
    v_values JSONB;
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

    v_values := public.lab_month_values(p_lab, p_period);
    IF e.kind = 'close' THEN
        RETURN e.snapshot || jsonb_build_object(
            'locked', true,
            'closingAtClose', e.snapshot->'closing',
            'opening', v_values->'opening',
            'paid', v_values->'paid',
            'payments', v_values->'payments',
            'allocated', v_values->'allocated',
            'remainder', (e.snapshot->>'accepted')::numeric - (v_values->>'paid')::numeric,
            'closing', (v_values->>'opening')::numeric + (e.snapshot->>'accepted')::numeric - (v_values->>'paid')::numeric,
            'closeId', e.id,
            'openingDate', v_opening_date,
            'cutoffDays', v_cutoff_days,
            'pending', v_pending,
            'settlementCandidates', v_settlement,
            'reconciliation', v_reconciliation
        );
    END IF;

    RETURN v_values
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
        select t.entity_id as supplier_id, sum(t.amount) as total
        from public.transactions t
        where t.entity_type = 'supplier'
          and t.type = 'expense'
          and t.category = 'supplier_payment'
          and t.amount > 0
          and (t.status in ('approved', 'settled') or (t.status is null and t.is_approved))
          and t.date >= p_period
          and t.date < p_period + interval '1 month'
        group by t.entity_id
    )
    select s.id,s.name,c.id,c.status,coalesce(w.total,0),month_state.locked,
        (v.data->>'claimed')::numeric,
        coalesce((v.data->>'accepted')::numeric, cases.order_total, 0),
        case when month_state.has_claim then coalesce((v.data->>'paid')::numeric, 0)
             when last_event.kind = 'close' then coalesce(cases.allocated_total, 0)
             -- Preserve payment-only activity for open labs in the list.
             when not month_state.locked then coalesce(p.total, 0)
             else 0 end,
        coalesce((v.data->>'remainder')::numeric, cases.remaining_total, 0)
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
        select claim_apply_private.case_claim_in_use(c.id) as has_claim,
               public.lab_month_locked(s.id,p_period) as locked
    ) month_state
    cross join lateral (
        select case when month_state.has_claim then public.lab_month_values(s.id,p_period) end data
    ) live
    cross join lateral (
        select case when not month_state.has_claim then null
                    when last_event.kind='close' then last_event.snapshot || jsonb_build_object(
                        'paid', live.data->'paid',
                        'remainder', (last_event.snapshot->>'accepted')::numeric - (live.data->>'paid')::numeric)
                    else live.data end data
    ) v
    left join lateral (
        -- Match the totals in the reviewed case list. Cash may have been recorded in another month.
        select sum(o.lab_cost) filter (where o.chargeable) as order_total,
               sum(o.paid) as allocated_total,
               sum(o.remaining) filter (where o.chargeable) as remaining_total
        from claim_apply_private.lab_case_orders o
        where not month_state.has_claim and last_event.kind='close'
          and o.lab_id=s.id and o.work_date>=p_period and o.work_date<p_period+interval '1 month'
    ) cases on true
    where coalesce(s.supplier_type,'external_lab')='external_lab'
      and (coalesce(s.is_active,true) or w.total>0 or c.id is not null or last_event.kind='close')
    order by s.name,s.id;
end;
$$;

create or replace function public.lab_claim_money_view(p_claim uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare lab uuid;
begin
 if not public.can_manage_lab_claims() then raise exception 'Claims administrator required' using errcode='42501'; end if;
 select lab_id into strict lab from public.lab_claims where id=p_claim;
 return jsonb_build_object(
   'available',coalesce((select jsonb_agg(to_jsonb(q)) from (
     select t.id,t.date,t.amount,t.description from public.transactions t
     where t.entity_id=lab and t.entity_type='supplier' and t.type='expense'
       and t.category='supplier_payment' and t.status='approved' and t.amount>0
       and not exists(select 1 from public.lab_claim_payment_links p where p.payment_id=t.id)
       and not claim_apply_private.payment_has_directed_history(t.id)
     order by t.date desc,t.id limit 150) q),'[]'),
   'linked',coalesce((select jsonb_agg(to_jsonb(p) order by p.date,p.id) from (
     select l.payment_id as id,t.date,l.amount,
       coalesce((select sum(a.amount) from public.lab_claim_allocation_entries a where a.payment_id=l.payment_id),0) as allocated,
       false as directed
     from public.lab_claim_payment_links l join public.transactions t on t.id=l.payment_id where l.claim_id=p_claim
     union all
     select d.id,d.date,d.amount,d.amount,true from claim_apply_private.lab_directed_claim_payments(p_claim) d
   ) p),'[]'),
   'directedAllocations',coalesce((
     select jsonb_agg(jsonb_build_object('id',a.id,'payment_id',a.payment_transaction_id,
        'case_id',o.case_id,'amount',a.allocated_amount) order by o.case_id,a.id)
     from public.payment_allocations a join public.financial_obligations f on f.id=a.obligation_id
     left join public.orders o on o.id=f.order_id
     where a.status='active' and a.metadata->>'source'='lab_directed_payment' and a.metadata->>'claimId'=p_claim::text
   ),'[]'),
   'allocations',coalesce((select jsonb_agg(to_jsonb(q)) from (
     select a.payment_id,a.line_id,sum(a.amount) amount from public.lab_claim_allocation_entries a
     join public.lab_claim_money_events e on e.id=a.event_id where e.claim_id=p_claim group by a.payment_id,a.line_id having sum(a.amount)>0) q),'[]'),
   'events',coalesce((select jsonb_agg(jsonb_build_object('id',e.id,'kind',e.kind,'reason',e.reason,'payload',e.payload,
        'transfer',to_jsonb(x),'occurred_at',e.occurred_at,'reversed',exists(select 1 from public.lab_claim_money_events r where r.reversal_of=e.id)) order by e.occurred_at desc)
     from public.lab_claim_money_events e left join public.lab_claim_order_transfers x on x.event_id=e.id where e.claim_id=p_claim),'[]')
 );
end $$;

CREATE OR REPLACE FUNCTION claim_apply_private.reconcile_lab_payments(
    p_lab UUID,
    p_actor UUID,
    p_return_plan BOOLEAN DEFAULT FALSE
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    payment RECORD;
    source RECORD;
    payable RECORD;
    amount_to_apply NUMERIC;
    source_remaining NUMERIC;
    payment_remaining NUMERIC;
    allocation UUID;
    plan JSONB := '[]'::jsonb;
BEGIN
    IF NOT claim_apply_private.is_lab_account(p_lab) OR NOT EXISTS (
        SELECT 1 FROM public.financial_obligations f
        WHERE f.entity_type = 'external_lab' AND f.entity_id = p_lab AND f.direction = 'payable'
            AND f.status IN ('unpaid', 'partially_paid') AND f.remaining_amount > 0
    ) THEN
        RETURN plan;
    END IF;

    IF NOT pg_try_advisory_xact_lock(hashtextextended(p_lab::text, 60412)) THEN
        RAISE EXCEPTION 'حساب المعمل قيد التحديث. أعد المحاولة.' USING ERRCODE = '40001';
    END IF;

    FOR payment IN
        SELECT t.id, t.amount, t.date
        FROM public.transactions t
        WHERE t.entity_id = p_lab AND t.entity_type = 'supplier' AND t.type = 'expense'
            AND t.category = 'supplier_payment' AND t.amount > 0
            AND (t.status IN ('approved', 'settled') OR (t.status IS NULL AND t.is_approved))
            AND NOT EXISTS (SELECT 1 FROM public.lab_claim_payment_links l WHERE l.payment_id = t.id)
            AND NOT claim_apply_private.payment_has_directed_history(t.id)
            AND NOT EXISTS (
                SELECT 1 FROM public.financial_exception_reviews r
                WHERE r.transaction_id = t.id AND (
                    r.status = 'in_review' OR (r.status = 'open' AND (
                        r.review_type <> 'supplier_overpayment' OR r.metadata->>'automaticFifo' IS DISTINCT FROM 'true'
                    ))
                )
            )
            AND t.amount > coalesce((
                SELECT sum(a.allocated_amount) FROM public.payment_allocations a
                WHERE a.payment_transaction_id = t.id AND a.status = 'active'
            ), 0) + coalesce((
                SELECT sum(CASE WHEN c.status = 'refunded' THEN c.amount ELSE c.remaining_amount END)
                FROM public.account_credits c WHERE c.source_transaction_id = t.id
                    AND c.status IN ('review', 'refunded')
            ), 0)
        ORDER BY t.date, t.created_at, t.id
        FOR NO KEY UPDATE OF t NOWAIT
    LOOP
        IF EXISTS (SELECT 1 FROM public.lab_claim_payment_links l WHERE l.payment_id = payment.id) THEN
            CONTINUE;
        END IF;

        FOR source IN
            SELECT c.id, c.remaining_amount AS balance
            FROM public.account_credits c
            WHERE c.source_transaction_id = payment.id AND c.entity_type = 'external_lab'
                AND c.entity_id = p_lab AND c.status = 'active' AND c.remaining_amount > 0
            UNION ALL
            SELECT NULL, greatest(0, payment.amount
                - coalesce((SELECT sum(a.allocated_amount) FROM public.payment_allocations a
                    WHERE a.payment_transaction_id = payment.id AND a.status = 'active'), 0)
                - coalesce((SELECT sum(CASE WHEN c.status = 'refunded' THEN c.amount ELSE c.remaining_amount END)
                    FROM public.account_credits c WHERE c.source_transaction_id = payment.id
                        AND c.status IN ('active', 'review', 'refunded')), 0))
            ORDER BY id NULLS LAST
        LOOP
            source_remaining := source.balance;
            IF source.id IS NOT NULL THEN
                SELECT c.remaining_amount INTO source_remaining
                FROM public.account_credits c
                WHERE c.id = source.id AND c.status = 'active'
                FOR NO KEY UPDATE NOWAIT;
                source_remaining := least(coalesce(source_remaining, 0), greatest(0, payment.amount
                    - coalesce((SELECT sum(a.allocated_amount) FROM public.payment_allocations a
                        WHERE a.payment_transaction_id = payment.id AND a.status = 'active'), 0)
                    - coalesce((SELECT sum(CASE WHEN c.status = 'refunded' THEN c.amount ELSE c.remaining_amount END)
                        FROM public.account_credits c WHERE c.source_transaction_id = payment.id
                            AND c.status IN ('review', 'refunded')), 0)));
            END IF;
            IF coalesce(source_remaining, 0) <= 0 THEN CONTINUE; END IF;

            FOR payable IN
                SELECT
                    f.id,
                    f.order_id,
                    f.trigger_date,
                    f.remaining_amount,
                    coalesce(o.case_id, 'ADJ-' || left(adj.id::text, 8)) AS case_id,
                    dates.work_date
                FROM public.financial_obligations f
                LEFT JOIN public.orders o ON o.id = f.order_id
                LEFT JOIN public.adjustments adj ON adj.id = f.adjustment_id
                CROSS JOIN LATERAL (
                    SELECT CASE WHEN f.order_id IS NULL THEN f.trigger_date
                                WHEN o.production_status='final_delivered' and not coalesce(o.is_deleted,false)
                                THEN coalesce(o.accounting_delivery_date,o.actual_delivery_date) END AS work_date
                ) dates
                WHERE f.entity_type = 'external_lab' AND f.entity_id = p_lab AND f.direction = 'payable'
                    AND f.status IN ('unpaid', 'partially_paid') AND f.remaining_amount > 0
                ORDER BY dates.work_date NULLS LAST, f.trigger_date, f.due_date, f.id
                FOR NO KEY UPDATE OF f NOWAIT
            LOOP
                EXIT WHEN source_remaining <= 0;
                EXIT WHEN payable.work_date IS NULL;
                EXIT WHEN NOT claim_apply_private.lock_lab_allocation_month(p_lab, payable.trigger_date);
                amount_to_apply := least(source_remaining, payable.remaining_amount);
                INSERT INTO public.payment_allocations (
                    payment_transaction_id, obligation_id, entity_type, entity_id, direction,
                    allocated_amount, allocation_method, allocated_by, metadata
                ) VALUES (
                    payment.id, payable.id, 'external_lab', p_lab, 'payable', amount_to_apply,
                    CASE WHEN source.id IS NOT NULL THEN 'credit_auto_apply' ELSE 'fifo' END,
                    p_actor, jsonb_strip_nulls(jsonb_build_object('source', 'lab_payment_reconciliation', 'creditId', source.id))
                ) RETURNING id INTO allocation;

                UPDATE public.financial_obligations
                SET allocated_amount = allocated_amount + amount_to_apply,
                    status = CASE WHEN allocated_amount + amount_to_apply = net_amount THEN 'paid' ELSE 'partially_paid' END
                WHERE id = payable.id;

                IF source.id IS NOT NULL THEN
                    UPDATE public.account_credits
                    SET remaining_amount = remaining_amount - amount_to_apply,
                        status = CASE WHEN remaining_amount = amount_to_apply THEN 'used' ELSE 'active' END
                    WHERE id = source.id;
                END IF;
                INSERT INTO public.allocation_events (
                    event_type, allocation_id, transaction_id, obligation_id, credit_id,
                    entity_type, entity_id, amount, changed_by, reason
                ) VALUES (
                    CASE WHEN source.id IS NULL THEN 'allocation_created' ELSE 'credit_applied' END,
                    allocation, payment.id, payable.id, source.id, 'external_lab', p_lab,
                    amount_to_apply, p_actor, 'External lab payment reconciliation'
                );
                source_remaining := source_remaining - amount_to_apply;
                IF p_return_plan THEN
                    plan := plan || jsonb_build_array(jsonb_build_object(
                        'paymentId', payment.id, 'paymentDate', payment.date,
                        'obligationId', payable.id, 'orderId', payable.order_id,
                        'caseId', payable.case_id, 'amount', amount_to_apply, 'creditId', source.id
                    ));
                END IF;
            END LOOP;
        END LOOP;

        payment_remaining := claim_apply_private.lab_payment_available(payment.id, payment.amount);
        UPDATE public.financial_exception_reviews
        SET amount = payment_remaining,
            status = CASE WHEN payment_remaining = 0 THEN 'resolved' ELSE status END,
            resolved_at = CASE WHEN payment_remaining = 0 THEN clock_timestamp() ELSE resolved_at END,
            resolved_by = CASE WHEN payment_remaining = 0 THEN p_actor ELSE resolved_by END,
            resolution_notes = CASE WHEN payment_remaining = 0 THEN 'External lab payment reconciled' ELSE resolution_notes END
        WHERE transaction_id = payment.id AND review_type = 'supplier_overpayment' AND status = 'open'
            AND metadata->>'automaticFifo' = 'true';
    END LOOP;
    RETURN plan;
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
    select d.id,other.period,d.amount,'claim'::text
    from c join public.lab_claims other on other.lab_id=c.lab_id and other.period<>c.period
    cross join lateral claim_apply_private.lab_directed_claim_payments(other.id) d
    join relevant r on r.payment_id=d.id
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
      and not (a.metadata->>'source' is not distinct from 'lab_directed_payment' and a.metadata ? 'claimId')
      and dates.period<>c.period
    group by a.payment_transaction_id,dates.period
)
select op.payment_id,t.date,op.period,op.amount,op.basis
from other_periods op join public.transactions t on t.id=op.payment_id
order by t.date,op.payment_id,op.period,op.basis;
$$;

commit;
