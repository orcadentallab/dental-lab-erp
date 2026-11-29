\set ON_ERROR_STOP on
-- rehearsal only. Pass restored_database and manifest (JSON array) with psql -v.
select current_database() = :'restored_database'
   and current_database() ~ '^orca_restore_[0-9]{8}_[a-z0-9_]+$' as verified_clone \gset
\if :verified_clone
\else
  \echo 'Expected a dedicated ORCA restore database.'
  \quit 3
\endif
begin isolation level serializable;
set local lock_timeout = '5s';
set local statement_timeout = '120s';

create temp table cost_plan on commit drop as
select * from jsonb_to_recordset(:'manifest'::jsonb)
as x(case_id text, supplier text, old_lab numeric, new_lab numeric,
     old_cost numeric, new_cost numeric, reason text);
alter table cost_plan add primary key(case_id);

-- Serialize plans, including simultaneous replays. Keep the journal in the clone.
select pg_advisory_xact_lock(hashtext('orca-october-2026-cost-rehearsal'));
select to_regclass('cost_rehearsal_private.runs') is null as initialize_journal \gset
\if :initialize_journal
create schema if not exists cost_rehearsal_private;
revoke all on schema cost_rehearsal_private from public;
create table if not exists cost_rehearsal_private.runs (
    plan_key text primary key,
    manifest jsonb not null,
    changed_count integer not null,
    executed_at timestamptz not null default clock_timestamp()
);
revoke all on cost_rehearsal_private.runs from public;
\endif

create temp table protected_relations on commit drop as
select tablename
from pg_tables
where schemaname = 'public'
  and tablename ~ '(financial_obligation|payment_allocat|allocation_event|transaction|expense|cashbox|ledger|balance|credit|settlement)';
create temp table protected_before (tablename text primary key, fingerprint text) on commit drop;

do $$
declare item record; after_hash text; plan jsonb; batch_key text; changed integer;
begin
    if (select count(*) from cost_plan) <> 1 or exists (
        select 1 from cost_plan where
        (case_id,supplier,old_lab,new_lab,old_cost,new_cost) is distinct from
        ('2023-260902-505'::text,'Harmony Lab'::text,940::numeric,800::numeric,940::numeric,800::numeric)
        or reason is null or btrim(reason) = ''
    ) then raise exception 'Manifest does not match the scoped cost-only candidate'; end if;

    select jsonb_agg(to_jsonb(p) order by case_id) into plan from cost_plan p;
    batch_key := 'october-2026-cost-only-v1:' || encode(sha256(convert_to(plan::text,'UTF8')),'hex');
    perform 1 from public.orders o join cost_plan p on o.case_id=p.case_id
        order by o.id for update of o;
    if exists (select 1 from cost_rehearsal_private.runs r where r.plan_key = batch_key) then
        raise notice 'Replay of %: 0 updates', batch_key;
        return;
    end if;

    if (select count(*) from public.orders o join cost_plan p on p.case_id=o.case_id
        join public.suppliers s on s.id=o.supplier_id
        where not o.is_deleted and s.name=p.supplier and o.lab_cost=p.old_lab and o.cost=p.old_cost) <> 1
    then raise exception 'Order identity or cost baseline changed'; end if;

    if (select count(*) from protected_relations where tablename in
        ('transactions','financial_obligations','payment_allocations','cashboxes')) <> 4
    then raise exception 'Expected finance tables missing from restored schema'; end if;
    for item in select * from protected_relations order by tablename loop
        execute format('lock table public.%I in share row exclusive mode',item.tablename);
        execute format('insert into protected_before select %L, md5(coalesce(string_agg(md5(to_jsonb(r)::text),'''' order by md5(to_jsonb(r)::text)),'''')) from public.%I r',item.tablename,item.tablename);
    end loop;

    update public.orders o set cost=p.new_cost, lab_cost=p.new_lab
    from cost_plan p where o.case_id=p.case_id and o.cost=p.old_cost and o.lab_cost=p.old_lab;
    get diagnostics changed = row_count;
    if changed <> 1 or not exists (
        select 1 from public.orders o join cost_plan p on o.case_id=p.case_id
        where o.cost=p.new_cost and o.lab_cost=p.new_lab
    ) then raise exception 'Unexpected cost update result'; end if;

    set constraints all immediate;
    for item in select * from protected_before loop
        execute format('select md5(coalesce(string_agg(md5(to_jsonb(r)::text),'''' order by md5(to_jsonb(r)::text)),'''')) from public.%I r',item.tablename) into after_hash;
        if after_hash is distinct from item.fingerprint then
            raise exception 'Cost update changed protected financial rows in %. Rolling back.',item.tablename;
        end if;
    end loop;
    insert into cost_rehearsal_private.runs(plan_key,manifest,changed_count)
    values (batch_key,plan,changed);
    raise notice 'Plan % changed % order(s)',batch_key,changed;
end $$;
commit;
