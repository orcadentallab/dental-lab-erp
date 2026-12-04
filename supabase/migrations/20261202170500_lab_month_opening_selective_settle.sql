begin;

alter table public.lab_month_cutoffs
    add column if not exists opening_date date not null default date '2026-10-31';

alter table public.lab_month_events
    drop constraint if exists lab_month_events_kind_check;
alter table public.lab_month_events
    add constraint lab_month_events_kind_check
    check (kind in ('close','reopen','cutoff','opening_date','settle','reverse_settlement'));

-- Ensure CSV mime types are allowed in both lab_claim_files and storage bucket.
alter table public.lab_claim_files drop constraint if exists lab_claim_files_mime_check;
alter table public.lab_claim_files add constraint lab_claim_files_mime_check
    check (mime in ('application/pdf','image/jpeg','image/png','text/csv','application/csv','application/vnd.ms-excel'));

update storage.buckets
set allowed_mime_types = array(
    select distinct m
    from unnest(coalesce(allowed_mime_types, array[]::text[]) || array['text/csv','application/csv','application/vnd.ms-excel']) as m
)
where id = 'lab-claim-files';

-- Older balances = unpaid unmatched orders dated on or before opening_date.
-- Awaiting claim = unpaid unmatched orders dated after opening_date (independent of cutoffDays).
create or replace function public.lab_month_unmatched(p_lab uuid, p_period date)
returns table(
    obligation_id uuid,
    case_id text,
    patient_name text,
    order_id uuid,
    accounting_date date,
    remaining numeric,
    bucket text,
    trigger_type text
)
language sql stable security definer set search_path='' as $$
    with bounds as (
        select coalesce((select opening_date from public.lab_month_cutoffs where lab_id=p_lab), date '2026-10-31') as opening_date
    )
    select f.id, o.case_id, o.patient_name, o.id, f.trigger_date, f.remaining_amount,
        case when f.trigger_date > b.opening_date then 'pending_next' else 'settlement' end,
        f.trigger_type
    from public.financial_obligations f
    join public.orders o on o.id = f.order_id
    cross join bounds b
    where public.can_manage_lab_claims()
      and f.entity_type = 'external_lab'
      and f.direction = 'payable'
      and f.entity_id = p_lab
      and f.status in ('unpaid','partially_paid')
      and f.remaining_amount > 0
      and not exists (
          select 1
          from public.lab_claim_lines l
          join public.lab_claims c on c.id = l.claim_id
          where c.lab_id = p_lab
            and c.period <= p_period
            and l.raw_text->>'voidAtSource' is distinct from 'true'
            and (l.matched_order_id = o.id or (l.match_status = 'matched' and l.suggested_order_id = o.id))
      )
    order by f.trigger_date, f.id;
$$;

create or replace function public.lab_month_statement(p_lab uuid, p_period date) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare
    e public.lab_month_events%rowtype;
    v_opening_date date;
    v_cutoff_days integer;
    v_pending jsonb;
    v_settlement jsonb;
    v_reconciliation jsonb;
begin
    if not public.can_manage_lab_claims() then
        raise exception 'Claims administrator required' using errcode='42501';
    end if;

    select coalesce(opening_date, date '2026-10-31'), coalesce(days, 0)
    into v_opening_date, v_cutoff_days
    from public.lab_month_cutoffs
    where lab_id = p_lab;

    v_opening_date := coalesce(v_opening_date, date '2026-10-31');
    v_cutoff_days := coalesce(v_cutoff_days, 0);

    select coalesce(jsonb_agg(
        to_jsonb(u) || jsonb_build_object(
            'doctor_name', coalesce(d.name, ''),
            'service_name', coalesce((
                select string_agg(distinct i.product_type, '، ' order by i.product_type)
                from public.order_items i
                where i.order_id = u.order_id
            ), ''),
            'candidateLine', (
                select min(l.line_no)
                from public.lab_claim_lines l
                join public.lab_claims c on c.id = l.claim_id
                where c.lab_id = p_lab
                  and c.period = p_period
                  and (l.suggested_order_id = u.order_id or nullif(btrim(l.raw_text->>'patientName'),'') = btrim(u.patient_name))
            )
        )
        order by u.accounting_date, u.case_id
    ), '[]'::jsonb)
    into v_pending
    from public.lab_month_unmatched(p_lab, p_period) u
    join public.orders o on o.id = u.order_id
    left join public.doctors d on d.id = o.doctor_id
    where u.bucket = 'pending_next';

    select coalesce(jsonb_agg(
        to_jsonb(u) || jsonb_build_object(
            'doctor_name', coalesce(d.name, ''),
            'service_name', coalesce((
                select string_agg(distinct i.product_type, '، ' order by i.product_type)
                from public.order_items i
                where i.order_id = u.order_id
            ), ''),
            'monthLocked', public.lab_month_locked(p_lab, date_trunc('month', u.accounting_date)::date)
        )
        order by u.accounting_date, u.case_id
    ), '[]'::jsonb)
    into v_settlement
    from public.lab_month_unmatched(p_lab, p_period) u
    join public.orders o on o.id = u.order_id
    left join public.doctors d on d.id = o.doctor_id
    where u.bucket = 'settlement';

    with unpaid_after as (
        select
            f.id as obligation_id,
            o.id as order_id,
            o.case_id,
            o.patient_name,
            coalesce(d.name, '') as doctor_name,
            coalesce((
                select string_agg(distinct i.product_type, '، ' order by i.product_type)
                from public.order_items i
                where i.order_id = o.id
            ), '') as service_name,
            f.trigger_date as accounting_date,
            f.net_amount,
            f.allocated_amount,
            f.remaining_amount as remaining,
            exists (
                select 1
                from public.lab_claim_lines l
                join public.lab_claims c on c.id = l.claim_id
                where c.lab_id = p_lab
                  and c.period <= p_period
                  and l.raw_text->>'voidAtSource' is distinct from 'true'
                  and (l.matched_order_id = o.id or (l.match_status = 'matched' and l.suggested_order_id = o.id))
            ) as in_claim
        from public.financial_obligations f
        join public.orders o on o.id = f.order_id
        left join public.doctors d on d.id = o.doctor_id
        where f.entity_type = 'external_lab'
          and f.direction = 'payable'
          and f.entity_id = p_lab
          and f.status in ('unpaid','partially_paid')
          and f.remaining_amount > 0
          and f.trigger_date > v_opening_date
        order by f.trigger_date, o.case_id
    ),
    older_unpaid as (
        select coalesce(sum(f.remaining_amount), 0) as total
        from public.financial_obligations f
        where f.entity_type = 'external_lab'
          and f.direction = 'payable'
          and f.entity_id = p_lab
          and f.status in ('unpaid','partially_paid')
          and f.remaining_amount > 0
          and f.trigger_date <= v_opening_date
    ),
    pay_rows as (
        select
            t.id,
            t.date,
            t.amount,
            coalesce(t.description, '') as description,
            coalesce(sum(a.allocated_amount) filter (where a.status = 'active' and f.trigger_date > v_opening_date), 0) as allocated_after,
            coalesce(sum(a.allocated_amount) filter (where a.status = 'active' and f.trigger_date <= v_opening_date), 0) as allocated_older,
            t.amount - coalesce(sum(a.allocated_amount) filter (where a.status = 'active'), 0) as unallocated
        from public.transactions t
        left join public.payment_allocations a on a.payment_transaction_id = t.id
        left join public.financial_obligations f on f.id = a.obligation_id
        where t.entity_id = p_lab
          and t.entity_type = 'supplier'
          and t.type = 'expense'
          and t.category = 'supplier_payment'
          and t.status = 'approved'
        group by t.id, t.date, t.amount, t.description
        having t.date > v_opening_date
            or coalesce(sum(a.allocated_amount) filter (where a.status = 'active' and f.trigger_date > v_opening_date), 0) > 0
            or (t.amount - coalesce(sum(a.allocated_amount) filter (where a.status = 'active'), 0)) > 0
        order by t.date desc, t.id
    )
    select jsonb_build_object(
        'ourBalance', coalesce((select sum(remaining) from unpaid_after), 0),
        'olderBalance', (select total from older_unpaid),
        'unpaidAfterOpening', coalesce((select jsonb_agg(to_jsonb(u)) from unpaid_after u), '[]'::jsonb),
        'payments', coalesce((select jsonb_agg(to_jsonb(p)) from pay_rows p), '[]'::jsonb)
    ) into v_reconciliation;

    select * into e
    from public.lab_month_events
    where lab_id = p_lab and period = p_period and kind in ('close','reopen')
    order by occurred_at desc, id desc
    limit 1;

    if e.kind = 'close' then
        return e.snapshot || jsonb_build_object(
            'locked', true,
            'closeId', e.id,
            'openingDate', v_opening_date,
            'cutoffDays', v_cutoff_days,
            'pending', v_pending,
            'settlementCandidates', v_settlement,
            'reconciliation', v_reconciliation
        );
    end if;

    return public.lab_month_values(p_lab, p_period)
        || jsonb_build_object(
            'locked', public.lab_month_locked(p_lab, p_period),
            'closeId', case when e.kind = 'close' then e.id end,
            'openingDate', v_opening_date,
            'cutoffDays', v_cutoff_days,
            'pending', v_pending,
            'settlementCandidates', v_settlement,
            'reconciliation', v_reconciliation
        );
end $$;

create or replace function public.lab_month_action(p_lab uuid, p_period date, p_key uuid, p_action text, p_reason text, p_data jsonb)
returns uuid language plpgsql security definer set search_path='' as $$
declare
    e public.lab_month_events%rowtype;
    prev public.lab_month_events%rowtype;
    original uuid;
    item record;
    f public.financial_obligations%rowtype;
    snap jsonb;
    amount numeric;
    days integer;
    v_opening_date date;
    current_remaining numeric;
    v_obligation_month date;
begin
    if not public.can_manage_lab_claims() then
        raise exception 'Claims administrator required' using errcode='42501';
    end if;
    if p_key is null or p_lab is null or p_period is null or extract(day from p_period) <> 1 or nullif(btrim(p_reason),'') is null then
        raise exception 'Lab, month, request key and reason required';
    end if;
    if not exists (select 1 from public.suppliers where id=p_lab and supplier_type='external_lab') then
        raise exception 'Select an external lab';
    end if;

    p_data := coalesce(p_data, '{}'::jsonb);
    perform pg_advisory_xact_lock(hashtextextended(p_key::text, 22));
    perform public.lock_lab_month(p_lab, p_period);

    select * into e from public.lab_month_events where id = p_key;
    if found then
        if (e.lab_id, e.period, e.kind, e.reason, e.request) is distinct from (p_lab, p_period, p_action, btrim(p_reason), p_data) then
            raise exception 'Request key reused with different input';
        end if;
        return e.id;
    end if;

    if p_action = 'reopen' then
        select * into strict prev from public.lab_month_events
        where lab_id = p_lab and period = p_period and kind in ('close','reopen')
        order by occurred_at desc, id desc limit 1;
        if prev.kind <> 'close' or prev.id is distinct from (p_data->>'closeId')::uuid then
            raise exception 'Close revision changed';
        end if;
        if exists (
            select 1 from public.lab_month_events x
            where x.lab_id = p_lab and x.period > p_period and x.kind = 'close'
              and not exists (select 1 from public.lab_month_events r where r.reversal_of = x.id)
        ) then
            raise exception 'Reopen the later month first';
        end if;
        original := prev.id;
    else
        perform public.require_lab_month_open(p_lab, p_period);
    end if;

    case p_action
    when 'close' then
        if exists (select 1 from public.lab_claims where lab_id=p_lab and period=p_period and status<>'reviewed') then
            raise exception 'Finish the claim review before closing';
        end if;
        if exists (select 1 from public.lab_claims where lab_id=p_lab and period<p_period and not public.lab_month_locked(p_lab,period)) then
            raise exception 'Close the prior claim month first';
        end if;
        snap := public.lab_month_statement(p_lab, p_period);
    when 'cutoff' then
        days := (p_data->>'days')::integer;
        insert into public.lab_month_cutoffs(lab_id, days)
        values (p_lab, days)
        on conflict (lab_id) do update set days = excluded.days;
    when 'opening_date' then
        v_opening_date := (p_data->>'openingDate')::date;
        if v_opening_date is null or not isfinite(v_opening_date) then
            raise exception 'A valid opening balance date is required';
        end if;
        insert into public.lab_month_cutoffs(lab_id, days, opening_date)
        values (p_lab, 0, v_opening_date)
        on conflict (lab_id) do update set opening_date = excluded.opening_date;
    when 'reverse_settlement' then
        select * into strict prev from public.lab_month_events
        where id = (p_data->>'settlementId')::uuid and kind = 'settle' and lab_id = p_lab and period = p_period;
        original := prev.id;
    when 'reopen' then
        null;
    when 'settle' then
        if jsonb_typeof(p_data->'items') is distinct from 'array' or jsonb_array_length(p_data->'items') = 0 then
            raise exception 'Select settlement items';
        end if;
    else
        raise exception 'Unsupported month action';
    end case;

    insert into public.lab_month_events
    values (p_key, p_lab, p_period, p_action, btrim(p_reason), auth.uid(), p_data, snap, original, clock_timestamp());

    if p_action in ('settle','reverse_settlement') then
        for item in
            select id, v
            from jsonb_to_recordset(case when p_action = 'settle' then p_data->'items' else '[]'::jsonb end) as x(id uuid, v numeric)
            union all
            select obligation_id, -s.amount
            from public.lab_month_settlement_entries s
            where s.event_id = original and p_action = 'reverse_settlement'
            order by 1
        loop
            select * into strict f
            from public.financial_obligations
            where id = item.id and entity_id = p_lab and entity_type = 'external_lab' and direction = 'payable'
              and status not in ('void','written_off')
            for update;

            v_obligation_month := date_trunc('month', f.trigger_date)::date;
            if public.lab_month_locked(p_lab, v_obligation_month) then
                raise exception 'لا يمكن تسوية مستحق في شهر مقفول (%). أعد فتح الشهر أولاً.', to_char(f.trigger_date, 'YYYY-MM');
            end if;

            amount := item.v;
            if p_action = 'settle' then
                select remaining into current_remaining
                from public.lab_month_unmatched(p_lab, p_period)
                where obligation_id = f.id and bucket = 'settlement';
                if not found or amount is distinct from current_remaining or amount <= 0 then
                    raise exception 'Settlement candidate changed';
                end if;
            end if;

            if amount is null or f.net_amount - amount < f.allocated_amount then
                raise exception 'Settlement would reduce below paid amount';
            end if;

            update public.financial_obligations
            set adjustment_amount = adjustment_amount - amount,
                net_amount = net_amount - amount,
                status = case
                    when net_amount - amount = allocated_amount then 'paid'
                    when allocated_amount > 0 then 'partially_paid'
                    else 'unpaid'
                end
            where id = f.id;

            insert into public.lab_month_settlement_entries values (p_key, f.id, amount);
        end loop;
    end if;

    return p_key;
end $$;

commit;
