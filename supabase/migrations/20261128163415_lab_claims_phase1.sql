-- Claim review only. Forward rollback: disable the route and revoke claims access.
-- Keep review history; no order rows or financial records are modified.
alter table public.orders add column if not exists external_sheet_number text,
    add column if not exists external_sheet_supplier_id uuid references public.suppliers(id);

create function public.can_manage_lab_claims()
returns boolean language sql stable security definer set search_path = ''
as $$
    select exists (
        select 1 from public.users
        where auth_id = auth.uid() and role = 'admin' and is_active is true
    );
$$;
revoke all on function public.can_manage_lab_claims() from public, anon;
grant execute on function public.can_manage_lab_claims() to authenticated;

create table public.lab_claims (
    id uuid primary key default gen_random_uuid(),
    lab_id uuid not null references public.suppliers(id),
    period date not null check (extract(day from period) = 1),
    status text not null default 'draft' check (status in ('draft','in_review','reviewed')),
    claimed_total numeric(12,2) check (claimed_total >= 0),
    accepted_total numeric(12,2) check (accepted_total >= 0),
    difference_total numeric(12,2),
    created_by uuid not null default auth.uid(),
    created_at timestamptz not null default now(),
    unique (lab_id, period)
);
create table public.lab_claim_files (
    id uuid primary key default gen_random_uuid(),
    claim_id uuid not null references public.lab_claims(id),
    storage_path text not null unique,
    original_name text not null,
    mime text not null check (mime in ('application/pdf','image/jpeg','image/png')),
    sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
    uploaded_by uuid not null default auth.uid(),
    uploaded_at timestamptz not null default now(),
    unique (claim_id, sha256), unique (claim_id, id),
    check (storage_path = claim_id::text || '/' || sha256)
);
create table public.lab_claim_lines (
    id uuid primary key default gen_random_uuid(),
    claim_id uuid not null references public.lab_claims(id),
    line_no integer not null check (line_no > 0),
    raw_text jsonb not null check (jsonb_typeof(raw_text) = 'object'),
    claimed_amount numeric(12,2) check (claimed_amount >= 0),
    suggested_order_id uuid references public.orders(id),
    matched_order_id uuid references public.orders(id),
    review_group_id uuid,
    match_status text not null default 'no_candidate'
        check (match_status in ('no_candidate','review_required','matched','zero_charge')),
    source_file_id uuid,
    foreign key (claim_id, source_file_id) references public.lab_claim_files(claim_id,id),
    unique (claim_id, line_no)
);
create table public.lab_claim_decisions (
    id uuid primary key default gen_random_uuid(),
    line_id uuid not null references public.lab_claim_lines(id),
    decision text not null check (decision in ('accept','adjust','reject','query')),
    decided_amount numeric(12,2) check (decided_amount >= 0),
    reason text not null default '',
    details jsonb not null default '{}' check (jsonb_typeof(details) = 'object'),
    decided_by uuid not null default auth.uid(),
    decided_at timestamptz not null default clock_timestamp(),
    check (case decision when 'query' then decided_amount is null
        when 'reject' then decided_amount is not null and decided_amount = 0
        else decided_amount is not null end),
    unique (line_id, decided_at)
);
create table public.lab_claim_audit (
    id bigint generated always as identity primary key,
    actor uuid, action text not null, entity text not null, entity_id uuid not null,
    before jsonb, after jsonb, at timestamptz not null default clock_timestamp()
);

do $$
declare target text;
begin
    foreach target in array array['lab_claims','lab_claim_files','lab_claim_lines','lab_claim_decisions','lab_claim_audit'] loop
        execute format('alter table public.%I enable row level security', target);
        execute format('revoke all on public.%I from public, anon, authenticated', target);
        execute format('grant select on public.%I to authenticated', target);
        execute format('create policy claim_admin_read on public.%I for select to authenticated using ((select public.can_manage_lab_claims()))', target);
    end loop;
end $$;

grant insert on public.lab_claims, public.lab_claim_files, public.lab_claim_lines, public.lab_claim_decisions to authenticated;
grant update (status) on public.lab_claims to authenticated;
grant update (matched_order_id, review_group_id) on public.lab_claim_lines to authenticated;
create policy claim_admin_insert on public.lab_claims for insert to authenticated
    with check ((select public.can_manage_lab_claims()) and created_by = auth.uid()
        and exists (select 1 from public.suppliers s where s.id = lab_id and coalesce(s.supplier_type,'external_lab') = 'external_lab'));
create policy claim_admin_update on public.lab_claims for update to authenticated
    using ((select public.can_manage_lab_claims())) with check ((select public.can_manage_lab_claims()));
create policy claim_admin_insert on public.lab_claim_files for insert to authenticated
    with check ((select public.can_manage_lab_claims()) and uploaded_by = auth.uid());
create policy claim_admin_insert on public.lab_claim_lines for insert to authenticated
    with check ((select public.can_manage_lab_claims()));
create policy claim_admin_update on public.lab_claim_lines for update to authenticated
    using ((select public.can_manage_lab_claims())) with check ((select public.can_manage_lab_claims()));
create policy claim_admin_append on public.lab_claim_decisions for insert to authenticated
    with check ((select public.can_manage_lab_claims()) and decided_by = auth.uid());

create view public.lab_claim_latest_decisions with (security_invoker=true) as
select distinct on (line_id) * from public.lab_claim_decisions
order by line_id, decided_at desc, id desc;
revoke all on public.lab_claim_latest_decisions from public, anon, authenticated;
grant select on public.lab_claim_latest_decisions to authenticated;

create function public.audit_lab_claim_change() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
    if tg_op = 'UPDATE' and to_jsonb(old) = to_jsonb(new) then return new; end if;
    insert into public.lab_claim_audit(actor,action,entity,entity_id,before,after)
    values (auth.uid(),lower(tg_op),tg_table_name,new.id,
        case when tg_op='UPDATE' then to_jsonb(old) end,to_jsonb(new));
    return new;
end;
$$;
revoke all on function public.audit_lab_claim_change() from public, anon, authenticated;
create trigger audit_lab_claim after insert or update on public.lab_claims
    for each row execute function public.audit_lab_claim_change();
create trigger audit_lab_claim_file after insert on public.lab_claim_files
    for each row execute function public.audit_lab_claim_change();
create trigger audit_lab_claim_line after insert or update on public.lab_claim_lines
    for each row execute function public.audit_lab_claim_change();
create trigger audit_lab_claim_decision after insert on public.lab_claim_decisions
    for each row execute function public.audit_lab_claim_change();

-- One transaction for recording a linked case and the corresponding review decision.
create function public.save_lab_claim_decision(
    p_line_id uuid, p_order_id uuid, p_decision text, p_amount numeric, p_reason text,
    p_details jsonb, p_expected_latest uuid
) returns uuid language plpgsql security invoker set search_path = '' as $$
declare saved_id uuid; latest_id uuid;
begin
    if not public.can_manage_lab_claims() then raise exception 'Claim review requires admin access' using errcode='42501'; end if;
    perform 1 from public.lab_claim_lines where id=p_line_id for update;
    if not found then raise exception 'Claim line not found'; end if;
    select id into latest_id from public.lab_claim_latest_decisions where line_id=p_line_id;
    if latest_id is distinct from p_expected_latest then
        raise exception 'This line changed. Reload it before saving.';
    end if;
    if p_order_id is null and p_decision in ('accept','adjust') then
        raise exception 'Choose an order before accepting an amount';
    end if;
    update public.lab_claim_lines set matched_order_id=p_order_id where id=p_line_id;
    insert into public.lab_claim_decisions(line_id,decision,decided_amount,reason,details)
    values(p_line_id,p_decision,p_amount,coalesce(p_reason,''),coalesce(p_details,'{}'))
    returning id into saved_id;
    return saved_id;
end;
$$;
revoke all on function public.save_lab_claim_decision(uuid,uuid,text,numeric,text,jsonb,uuid) from public, anon;
grant execute on function public.save_lab_claim_decision(uuid,uuid,text,numeric,text,jsonb,uuid) to authenticated;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('lab-claim-files','lab-claim-files',false,20971520,array['application/pdf','image/jpeg','image/png']);
-- Restrictive policies prevent existing permissive policies from opening this bucket.
create policy lab_claim_bucket_anonymous_deny on storage.objects as restrictive for all to anon
    using (bucket_id <> 'lab-claim-files') with check (bucket_id <> 'lab-claim-files');
create policy lab_claim_bucket_admin_boundary on storage.objects as restrictive for all to authenticated
    using (bucket_id <> 'lab-claim-files' or (select public.can_manage_lab_claims()))
    with check (bucket_id <> 'lab-claim-files' or (select public.can_manage_lab_claims()));
create policy lab_claim_bucket_read on storage.objects for select to authenticated
    using (bucket_id='lab-claim-files' and (select public.can_manage_lab_claims())
        and exists (select 1 from public.lab_claims c where c.id::text=split_part(name,'/',1)));
create policy lab_claim_bucket_upload on storage.objects for insert to authenticated
    with check (bucket_id='lab-claim-files' and (select public.can_manage_lab_claims())
        and name ~ '^[0-9a-f-]{36}/[0-9a-f]{64}$'
        and exists (select 1 from public.lab_claims c where c.id::text=split_part(name,'/',1)));
create policy lab_claim_bucket_immutable_update on storage.objects as restrictive for update to authenticated
    using (bucket_id <> 'lab-claim-files') with check (bucket_id <> 'lab-claim-files');
create policy lab_claim_bucket_immutable_delete on storage.objects as restrictive for delete to authenticated
    using (bucket_id <> 'lab-claim-files');
