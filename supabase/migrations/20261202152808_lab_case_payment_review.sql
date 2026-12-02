begin;

create function claim_apply_private.first_claim_period() returns date
language sql immutable set search_path='' as $$ select date '2026-10-01' $$;

create function claim_apply_private.case_claim_in_use(p_claim uuid) returns boolean
language sql stable set search_path='' as $$
    select exists(select 1 from public.lab_claim_files where claim_id=p_claim)
        or exists(select 1 from public.lab_claim_lines where claim_id=p_claim);
$$;

create table claim_apply_private.lab_case_actions (
    id uuid primary key,
    lab_id uuid not null references public.suppliers(id),
    order_id uuid not null references public.orders(id),
    kind text not null check(kind in ('flag_unpaid','allocate','cost')),
    request jsonb not null,
    before_state jsonb not null,
    after_state jsonb not null,
    reason text not null,
    actor uuid not null,
    occurred_at timestamptz not null default clock_timestamp()
);
create index lab_case_actions_order on claim_apply_private.lab_case_actions(order_id,lab_id,occurred_at desc);

create view claim_apply_private.lab_case_orders as
select o.id,o.supplier_id lab_id,o.case_id,o.patient_name,o.production_status,o.issue_state,o.lab_cost,
    coalesce(o.accounting_delivery_date,o.actual_delivery_date,o.delivery_date,o.created_at::date) work_date,
    coalesce(o.production_status not in ('canceled','cancelled') and o.issue_state not in ('canceled','cancelled'),true)
        and (coalesce(o.lab_cost,0)>0 or f.due>0) chargeable,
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

create function claim_apply_private.lab_payment_available(p_payment uuid,p_total numeric) returns numeric
language sql stable set search_path='' as $$
    select case when exists(select 1 from public.lab_claim_payment_links where payment_id=p_payment) then 0
        else greatest(p_total
        - coalesce((select sum(a.allocated_amount) from public.payment_allocations a
            where a.payment_transaction_id=p_payment and a.status='active'),0)
        - coalesce((select sum(c.remaining_amount) from public.account_credits c
            where c.source_transaction_id=p_payment and c.status in ('active','review')),0),0) end;
$$;

create function public.lab_claim_reconciliation_alerts(p_through date) returns jsonb
language sql stable security definer set search_path='' as $$
with labs as (
    select s.id,s.name from public.suppliers s
    where coalesce(s.supplier_type,'external_lab')='external_lab' and public.can_manage_lab_claims()
), periods as (
    select c.lab_id,c.period from public.lab_claims c join labs s on s.id=c.lab_id
    where c.period between claim_apply_private.first_claim_period() and p_through
    union
    select o.lab_id,date_trunc('month',o.work_date)::date from claim_apply_private.lab_case_orders o join labs s on s.id=o.lab_id
    where o.work_date>=claim_apply_private.first_claim_period() and o.work_date<p_through+interval '1 month'
), review as (
    select s.id lab_id,s.name lab_name,m.period,c.id claim_id,claim_apply_private.case_claim_in_use(c.id) uploaded,
        work.unmatched_orders,lines.unmatched_lines
    from periods m join labs s on s.id=m.lab_id left join public.lab_claims c on c.lab_id=s.id and c.period=m.period
    cross join lateral (
        select count(*) unmatched_lines from public.lab_claim_lines l
        left join public.lab_claim_latest_decisions d on d.line_id=l.id
        where l.claim_id=c.id and l.raw_text->>'voidAtSource' is distinct from 'true'
        and not (l.raw_text->>'includedTryIn' is not distinct from 'true' and coalesce(l.claimed_amount,0)=0)
        and ((l.matched_order_id is null and d.decision is distinct from 'reject' and l.match_status<>'zero_charge')
             or d.decision='query')
    ) lines
    cross join lateral (
        select count(*) unmatched_orders from claim_apply_private.lab_case_orders o
        where o.lab_id=s.id and o.work_date>=m.period and o.work_date<m.period+interval '1 month'
          and o.chargeable
          and case when claim_apply_private.case_claim_in_use(c.id) then
            not exists(select 1 from public.lab_claim_lines l
                where l.claim_id=c.id and l.matched_order_id=o.id and l.raw_text->>'voidAtSource' is distinct from 'true')
            and not exists(select 1 from public.lab_claim_order_dispositions d
                where d.claim_id=c.id and d.order_id=o.id and d.action='next_claim')
          else o.remaining>0 end
    ) work
)
select coalesce(jsonb_agg(to_jsonb(r) order by r.period,r.lab_name),'[]') from review r
where (r.uploaded and (r.unmatched_orders+r.unmatched_lines>0))
    or (not r.uploaded and r.unmatched_orders>0);
$$;

create function public.lab_case_reconciliation(p_lab uuid,p_period date,p_history boolean) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare first_period date:=claim_apply_private.first_claim_period(); start_date date; end_date date; use_claim boolean;
begin
    if not public.can_manage_lab_claims() then raise exception 'Forbidden' using errcode='42501'; end if;
    if not exists(select 1 from public.suppliers where id=p_lab and coalesce(supplier_type,'external_lab')='external_lab') then
        raise exception 'المعمل غير متاح';
    end if;
    if p_history then
        start_date:='-infinity'::date; end_date:=first_period;
    else
        if p_period is null or extract(day from p_period)<>1 or p_period<first_period then raise exception 'اختر شهرًا من أكتوبر ٢٠٢٦'; end if;
        start_date:=p_period; end_date:=(p_period+interval '1 month')::date;
    end if;
    select exists(select 1 from public.lab_claims c where c.lab_id=p_lab and c.period=p_period
        and claim_apply_private.case_claim_in_use(c.id)) into use_claim;
    return (
        with work as (
            select o.*,public.lab_month_locked(o.lab_id,date_trunc('month',o.work_date)::date) locked,
                last_action.kind='flag_unpaid' and o.remaining>0 flagged,
                last_action.reason note
            from claim_apply_private.lab_case_orders o
            left join lateral (
                select e.kind,e.reason from claim_apply_private.lab_case_actions e where e.order_id=o.id and e.lab_id=o.lab_id and e.kind in ('flag_unpaid','allocate')
                order by e.occurred_at desc,e.id desc limit 1
            ) last_action on true
            where o.lab_id=p_lab and o.work_date>=start_date and o.work_date<end_date
                and (not p_history or o.remaining>0 and o.chargeable)
        ), recorded_payments as (
            select t.id,t.date,t.amount,t.description,
                t.date>=start_date and t.date<end_date in_period,
                claim_apply_private.lab_payment_available(t.id,t.amount) available
            from public.transactions t
            where t.entity_id=p_lab and t.entity_type='supplier' and t.type='expense' and t.category='supplier_payment'
              and t.status='approved' and t.amount>0 and (
                 t.date>=start_date and t.date<case when p_history then end_date else end_date+interval '1 month' end
                 or exists(select 1 from work o where t.id=any(o.payment_ids)))
        ), payments as (
            select * from recorded_payments t where not p_history or t.available>0
                or exists(select 1 from work o where t.id=any(o.payment_ids))
        )
        select jsonb_build_object(
            'useClaim',use_claim and not p_history,
            'orders',coalesce((select jsonb_agg(to_jsonb(o) order by work_date,case_id) from work o),'[]'),
            'payments',coalesce((select jsonb_agg(to_jsonb(t) order by date,id) from payments t),'[]'),
            'orderTotal',coalesce((select sum(lab_cost) from work where chargeable),0),
            'paymentTotal',coalesce((select sum(amount) from payments where in_period),0),
            'allocatedTotal',coalesce((select sum(paid) from work),0),
            'remainingTotal',coalesce((select sum(remaining) from work where chargeable),0)
        )
    );
end $$;

create function public.preview_lab_case_action(p_lab uuid,p_period date,p_history boolean,p_order uuid,
    p_kind text,p_payment uuid,p_amount numeric) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare o claim_apply_private.lab_case_orders; t public.transactions;
    state jsonb; payable jsonb; due numeric; projected_total numeric; payment_available numeric;
begin
    if not public.can_manage_lab_claims() then raise exception 'Forbidden' using errcode='42501'; end if;
    select * into strict o from claim_apply_private.lab_case_orders where id=p_order and lab_id=p_lab;
    if p_history is null or (p_history and o.work_date>=claim_apply_private.first_claim_period())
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

create function public.apply_lab_case_action(p_key uuid,p_lab uuid,p_period date,p_history boolean,p_order uuid,
    p_kind text,p_payment uuid,p_amount numeric,p_reason text,p_preview jsonb) returns uuid
language plpgsql security definer set search_path=pg_catalog,public as $$
declare o public.orders; old_event claim_apply_private.lab_case_actions; actual jsonb; after_state jsonb;
    request jsonb; actor_id uuid; allocation uuid; target uuid; free_amount numeric; actual_paid numeric;
    order_month date; payable_month date;
begin
    if not public.can_manage_lab_claims() then raise exception 'Forbidden' using errcode='42501'; end if;
    if p_key is null or nullif(btrim(p_reason),'') is null or p_preview is null then
        raise exception 'راجع المعاينة واكتب سبب التأكيد'; end if;
    request:=jsonb_build_object('period',p_period,'history',p_history,'payment',p_payment,'amount',p_amount,'preview',p_preview);
    perform pg_advisory_xact_lock(hashtextextended(p_key::text,81));
    select * into old_event from claim_apply_private.lab_case_actions where id=p_key;
    if found then
        if (old_event.lab_id,old_event.order_id,old_event.kind,old_event.request,old_event.reason)
            is distinct from (p_lab,p_order,p_kind,request,btrim(p_reason)) then raise exception 'الطلب اتغير'; end if;
        return old_event.id;
    end if;
    select date_trunc('month',work_date)::date into strict order_month
        from claim_apply_private.lab_case_orders where id=p_order and lab_id=p_lab;
    payable_month:=date_trunc('month',(p_preview->'targetPayable'->>'date')::date)::date;
    perform public.require_lab_month_open(p_lab,m) from (
        select distinct m from unnest(array[order_month,payable_month]) m where m is not null order by m
    ) months;
    if p_payment is not null then perform 1 from public.transactions where id=p_payment for update; end if;
    select * into strict o from public.orders where id=p_order and supplier_id=p_lab for update;
    perform 1 from public.financial_obligations where order_id=o.id and entity_id=p_lab order by id for update;
    actual:=public.preview_lab_case_action(p_lab,p_period,p_history,p_order,p_kind,p_payment,p_amount);
    if actual is distinct from p_preview then raise exception 'الحساب اتغير، افتح المعاينة مرة أخرى'; end if;
    select id into strict actor_id from public.users where auth_id=auth.uid() and role='admin' and is_active;
    if p_kind='cost' then
        insert into claim_apply_private.guard values(pg_current_xact_id(),o.id,p_lab,'external_lab_ready');
        update public.orders set lab_cost=p_amount,cost=p_amount+coalesce(designer_cost,0),
            manual_cost=case when manual_cost is null then null else p_amount end where id=o.id;
        delete from claim_apply_private.guard where xid=pg_current_xact_id() and order_id=o.id;
        select due,paid into strict free_amount,actual_paid from claim_apply_private.lab_case_orders where id=o.id;
        if free_amount is distinct from (actual->>'newDue')::numeric or actual_paid is distinct from (actual->>'paid')::numeric
            then raise exception 'ظهر أثر غير متوقع على المستحق أو المبلغ المدفوع'; end if;
    elsif p_kind='allocate' then
        target:=(actual->'targetPayable'->>'id')::uuid;
        insert into public.payment_allocations(payment_transaction_id,obligation_id,entity_type,entity_id,direction,
            allocated_amount,allocation_method,allocated_by,metadata)
        values(p_payment,target,'external_lab',p_lab,'payable',p_amount,'manual',actor_id,
            jsonb_build_object('labCaseAction',p_key)) returning id into allocation;
        update public.financial_obligations set allocated_amount=allocated_amount+p_amount,
            status=case when allocated_amount+p_amount=net_amount then 'paid' else 'partially_paid' end where id=target;
        insert into public.allocation_events(event_type,allocation_id,transaction_id,obligation_id,entity_type,
            entity_id,amount,reason,changed_by,metadata)
        values('allocation_created',allocation,p_payment,target,'external_lab',p_lab,p_amount,btrim(p_reason),
            actor_id,jsonb_build_object('labCaseAction',p_key));
        free_amount:=(actual->>'paymentAvailable')::numeric-p_amount;
        update public.financial_exception_reviews set amount=free_amount,
            status=case when free_amount=0 then 'resolved' else status end,
            resolved_by=case when free_amount=0 then actor_id else resolved_by end,
            resolved_at=case when free_amount=0 then clock_timestamp() else resolved_at end,
            resolution_notes=case when free_amount=0 then btrim(p_reason) else resolution_notes end
            where transaction_id=p_payment and entity_id=p_lab and review_type='supplier_overpayment' and status in ('open','in_review');
    end if;
    after_state:=claim_apply_private.order_state(o.id,p_lab);
    insert into claim_apply_private.lab_case_actions
        (id,lab_id,order_id,kind,request,before_state,after_state,reason,actor)
    values(p_key,p_lab,o.id,p_kind,request,actual->'state',after_state,btrim(p_reason),auth.uid());
    insert into public.lab_claim_audit(actor,action,entity,entity_id,before,after)
        values(auth.uid(),p_kind,'lab_case_reconciliation',o.id,actual->'state',
            after_state||jsonb_build_object('reason',btrim(p_reason),'request',p_key,'payment',p_payment));
    return p_key;
end $$;

create function public.lab_claim_month_uploads(p_period date) returns uuid[]
language sql stable security definer set search_path='' as $$
    select coalesce(array_agg(c.id),'{}'::uuid[]) from public.lab_claims c
    where c.period=p_period and public.can_manage_lab_claims() and claim_apply_private.case_claim_in_use(c.id);
$$;

revoke all on function public.lab_claim_month_uploads(date) from public,anon,authenticated;
grant execute on function public.lab_claim_month_uploads(date) to authenticated;

revoke all on function public.lab_claim_reconciliation_alerts(date),public.lab_case_reconciliation(uuid,date,boolean),
    public.preview_lab_case_action(uuid,date,boolean,uuid,text,uuid,numeric),
    public.apply_lab_case_action(uuid,uuid,date,boolean,uuid,text,uuid,numeric,text,jsonb) from public,anon,authenticated;
grant execute on function public.lab_claim_reconciliation_alerts(date),public.lab_case_reconciliation(uuid,date,boolean),
    public.preview_lab_case_action(uuid,date,boolean,uuid,text,uuid,numeric),
    public.apply_lab_case_action(uuid,uuid,date,boolean,uuid,text,uuid,numeric,text,jsonb) to authenticated;

commit;
