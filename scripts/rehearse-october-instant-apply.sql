\set ON_ERROR_STOP on
-- Restore-only rehearsal. Invoke over the named restore container's Unix socket.
select current_database()='postgres' and inet_server_addr() is null as local_socket \gset
\if :local_socket
\else
\quit 3
\endif
begin;
create schema if not exists claim_decision_rehearsal;
revoke all on schema claim_decision_rehearsal from public;
create table if not exists claim_decision_rehearsal.guard (
    xid xid8 primary key, order_id uuid not null
);
create table if not exists claim_decision_rehearsal.effects (
    decision_key text primary key,
    order_id uuid not null,
    supplier_id uuid not null,
    work_key text,
    reason text not null,
    actor text not null,
    occurred_at timestamptz not null default clock_timestamp(),
    before_state jsonb not null,
    after_state jsonb not null,
    unique (order_id, supplier_id, work_key)
);

-- Preserve native replacement and allocation provenance. Suppress FIFO in the
-- protected transaction and put any resulting credit in the existing review queue.
do $$
declare ddl text; needle text; replacement text;
begin
    select pg_get_functiondef('public.apply_entity_credits_fifo(text,uuid,text,uuid)'::regprocedure) into ddl;
    needle := E'BEGIN\n    FOR v_credit IN';
    replacement := E'BEGIN\n    IF EXISTS (SELECT 1 FROM claim_decision_rehearsal.guard WHERE xid = pg_current_xact_id_if_assigned()) THEN RETURN; END IF;\n    FOR v_credit IN';
    if position('claim_decision_rehearsal.guard' in ddl)=0 then
        if strpos(ddl,needle)=0 or length(ddl)-length(replace(ddl,needle,''))<>length(needle) then raise exception 'Unexpected FIFO definition'; end if;
        execute replace(ddl,needle,replacement);
    end if;
    select pg_get_functiondef('public.reallocate_voided_obligation_allocations(uuid,uuid,uuid)'::regprocedure) into ddl;
    needle := E'                \'active\',\n                p_changed_by,\n                jsonb_build_object(';
    replacement := E'                CASE WHEN EXISTS (SELECT 1 FROM claim_decision_rehearsal.guard WHERE xid = pg_current_xact_id_if_assigned() AND order_id = v_old.order_id) THEN \'review\' ELSE \'active\' END,\n                p_changed_by,\n                jsonb_build_object(';
    if position('claim_decision_rehearsal.guard' in ddl)=0 then
        if strpos(ddl,needle)=0 or length(ddl)-length(replace(ddl,needle,''))<>length(needle) then raise exception 'Unexpected reallocation definition'; end if;
        execute replace(ddl,needle,replacement);
    end if;
end $$;

create or replace function claim_decision_rehearsal.apply_october(p_key text)
returns text language plpgsql security invoker
set search_path=pg_catalog,public,claim_decision_rehearsal
as $$
declare p record; o public.orders%rowtype; result public.orders%rowtype;
    supplier uuid; component_obligation uuid; before_values jsonb; after_values jsonb;
    before_payable numeric; after_payable numeric; old_credit_ids uuid[]; new_credits numeric;
begin
    perform pg_advisory_xact_lock(hashtext('claims-october-2026-per-order-rehearsal'));
    if exists (select 1 from effects where decision_key=p_key) then return 'replay: 0 changes'; end if;
    select * into strict p from (values
        ('drm-1','2008-260927-525','Dr.M Lab','cost',960,960,480,480,0,-480,'تصحيح تكلفة أكتوبر'),
        ('drm-2','1517-261005-518','Dr.M Lab','try_in',250,250,250,250,50,50,'تراي إن فقط. الفاينال لدى Harmony'),
        ('drm-5','1517-261013-519','Dr.M Lab','try_in',1000,1000,1000,1000,100,100,'تراي إن فقط. الفاينال لدى Harmony'),
        ('drm-6','1517-261018-520','Dr.M Lab','redo',960,960,960,960,960,960,'استعادة مستحق الإعادة'),
        ('harmony-1-4','2020-260927-518','Harmony Lab','zero',500,500,500,500,0,0,'تأكيد مرتجع الطبيب بصفر في المطالبة'),
        ('harmony-1-8','2005-260907-515','Harmony Lab','zero',400,400,400,400,0,0,'تأكيد المكرر بصفر مع حفظ السطر المقبول'),
        ('harmony-1-18','3003-261006-537','Harmony Lab','cost',1200,1200,1450,1450,0,250,'مبلغ أكتوبر المتفق عليه'),
        ('harmony-2-1','2029-260930-503','Harmony Lab','same',450,450,450,450,0,0,'تأكيد تكلفة مطابقة'),
        ('harmony-2-5','3003-260910-527','Harmony Lab','cost',600,600,725,725,0,125,'مبلغ أكتوبر المتفق عليه'),
        ('harmony-2-18','2030-261001-501','Harmony Lab','redo',1000,1100,400,500,400,400,'إعادة 400 وإبقاء التصميم 100'),
        ('harmony-3-1','1013-261020-509','Harmony Lab','same',800,800,800,800,0,0,'تأكيد السطر الأساسي'),
        ('harmony-3-4','6005-260810-505','Harmony Lab','cost',14400,14400,13920,13920,0,-480,'مبلغ أكتوبر المتفق عليه لنفس الأوردر'),
        ('harmony-3-5','2023-260902-505','Harmony Lab','cost',940,940,800,800,0,-140,'تصحيح تكلفة أكتوبر'),
        ('harmony-3-6','1013-261020-509','Harmony Lab','zero',800,800,800,800,0,0,'تأكيد التكرار بصفر مع حفظ السطر الأساسي'),
        ('harmony-3-7','2030-261001-501','Harmony Lab','zero',400,500,400,500,0,0,'تأكيد السطر المشطوب بصفر')
    ) as plan(key,case_id,lab,kind,old_lab,old_cost,new_lab,new_cost,component,payable_delta,reason)
    where 'october-2026:' || key=p_key;
    select * into strict o from public.orders where case_id=p.case_id and not is_deleted for update;
    select id into strict supplier from public.suppliers where name=p.lab;
    if (o.lab_cost,o.cost) is distinct from (p.old_lab::numeric,p.old_cost::numeric) then raise exception 'Cost baseline changed: %',p.case_id; end if;
    if p.kind <> 'try_in' and o.supplier_id is distinct from supplier then raise exception 'Supplier changed: %',p.case_id; end if;
    if p.kind='redo' and (o.issue_state is distinct from 'redo' or coalesce(o.rejected_lab_cost,0)<>0) then raise exception 'Redo baseline changed'; end if;
    lock table public.financial_obligations, public.payment_allocations, public.account_credits in share row exclusive mode;
    select coalesce(array_agg(id),'{}') into old_credit_ids from public.account_credits;
    select coalesce(sum(net_amount),0) into before_payable from public.financial_obligations
      where order_id=o.id and entity_id=supplier and entity_type='external_lab' and direction='payable' and status not in ('void','written_off');
    select jsonb_build_object('lab',o.lab_cost,'cost',o.cost,'designer',o.designer_cost,'redo',o.rejected_lab_cost,'payable',before_payable,
        'obligations',coalesce((select jsonb_agg(id order by id) from public.financial_obligations where order_id=o.id and entity_id=supplier and status not in ('void','written_off')),'[]'))
    into before_values;
    insert into guard values (pg_current_xact_id(),o.id);
    if p.kind='cost' then
        update public.orders set lab_cost=p.new_lab,cost=p.new_cost where id=o.id;
    elsif p.kind='redo' then
        update public.orders set lab_cost=p.new_lab,cost=p.new_cost,rejected_lab_cost=p.component,
          rejected_lab_cost_status='resolved',rejection_financial_review_status='resolved' where id=o.id;
    elsif p.kind='try_in' then
        if exists(select 1 from effects where order_id=o.id and supplier_id=supplier and work_key='try_in:first') then
            raise exception 'Try-in work already posted';
        end if;
        insert into public.financial_obligations(order_id,entity_type,entity_id,direction,trigger_type,trigger_date,due_date,gross_amount,net_amount,source,notes,metadata)
        values(o.id,'external_lab',supplier,'payable','manual_adjustment','2026-10-31',
          public.calculate_financial_obligation_due_date('external_lab',supplier,'2026-10-31'),
          p.component,p.component,'adjustment',p.reason,jsonb_build_object('workKey','try_in:first','claimPeriod','2026-10','decisionKey',p_key))
        returning id into component_obligation;
    end if;
    select * into strict result from public.orders where id=o.id;
    if (result.lab_cost,result.cost,result.designer_cost,result.supplier_id)
        is distinct from (p.new_lab::numeric,p.new_cost::numeric,o.designer_cost,o.supplier_id) then
        raise exception 'Unexpected cost or designer mutation: %',p.case_id;
    end if;
    select coalesce(sum(net_amount),0) into after_payable from public.financial_obligations
      where order_id=o.id and entity_id=supplier and entity_type='external_lab' and direction='payable' and status not in ('void','written_off');
    if after_payable-before_payable<>p.payable_delta then raise exception 'Wrong payable delta for %: %',p.case_id,after_payable-before_payable; end if;
    select coalesce(sum(remaining_amount),0) into new_credits from public.account_credits where not(id=any(old_credit_ids));
    if new_credits<>greatest(0,-p.payable_delta) or exists
        (select 1 from public.account_credits c left join public.financial_obligations f on f.id=c.source_obligation_id
         where not(c.id=any(old_credit_ids)) and (c.status<>'review' or f.order_id is distinct from o.id)) then
        raise exception 'Unexpected credit scope or amount';
    end if;
    select jsonb_build_object('lab',result.lab_cost,'cost',result.cost,'designer',result.designer_cost,'redo',result.rejected_lab_cost,
      'payable',after_payable,'payableDelta',p.payable_delta,'retainedCredit',new_credits,'componentObligation',component_obligation,
      'obligations',coalesce((select jsonb_agg(id order by id) from public.financial_obligations where order_id=o.id and entity_id=supplier and status not in ('void','written_off')),'[]'),
      'reviewCreditIds',coalesce((select jsonb_agg(id order by id) from public.account_credits where not(id=any(old_credit_ids))),'[]'))
    into after_values;
    insert into effects(decision_key,order_id,supplier_id,work_key,reason,actor,before_state,after_state)
    values (p_key,o.id,supplier,case when p.kind='try_in' then 'try_in:first' end,p.reason,session_user,before_values,after_values);
    delete from guard where xid=pg_current_xact_id();
    return p.kind || ': committed';
end $$;
revoke all on function claim_decision_rehearsal.apply_october(text) from public;
commit;
