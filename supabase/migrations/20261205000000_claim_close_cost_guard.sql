begin;
set local lock_timeout='5s';

-- Additive: lists accepted/adjusted claim decisions whose amount differs from the
-- effective lab cost currently recorded on the linked order.
create or replace function public.lab_claim_cost_mismatches(p_lab uuid, p_period date)
returns jsonb language sql stable security definer set search_path='' as $$
  select coalesce(jsonb_agg(jsonb_build_object(
      'lineId',l.id,'lineNo',l.line_no,'patient',l.raw_text->>'patientName',
      'caseId',o.case_id,'decided',d.decided_amount,'system',x.eff,
      'reason',case when o.id is null then 'unlinked' else 'cost_differs' end) order by l.line_no),'[]'::jsonb)
  from public.lab_claims c
  join public.lab_claim_lines l on l.claim_id=c.id
  join public.lab_claim_latest_decisions d on d.line_id=l.id
  left join public.orders o on o.id=l.matched_order_id
  left join lateral (select case
      when o.issue_state in ('redo','doctor_rejected') then o.rejected_lab_cost
      when o.issue_state in ('cancelled','lab_rejected') then 0
      else o.lab_cost end as eff) x on true
  where public.can_manage_lab_claims()
    and c.lab_id=p_lab and c.period=p_period
    and d.decision in ('accept','adjust') and d.decided_amount is not null
    and coalesce((l.raw_text->>'voidAtSource')::boolean,false)=false
    and (d.details->>'tryInAmount') is null
    and coalesce(d.details->>'costDecision','') not in ('try_in')
    and d.details->'separateWork' is null
    and coalesce((d.details->>'noCharge')::boolean,false)=false
    and (o.id is null or x.eff is distinct from d.decided_amount);
$$;
revoke all on function public.lab_claim_cost_mismatches(uuid,date) from public,anon;
grant execute on function public.lab_claim_cost_mismatches(uuid,date) to authenticated;

-- Block month close while any decision differs from the system cost.
do $$
declare ddl text; needle text; patch text;
begin
  select replace(pg_get_functiondef('public.lab_month_action(uuid,date,uuid,text,text,jsonb)'::regprocedure),E'\r\n',E'\n') into ddl;
  needle:=E'        snap := public.lab_month_statement(p_lab, p_period);';
  patch:=E'        if jsonb_array_length(public.lab_claim_cost_mismatches(p_lab, p_period)) > 0 then\n'
      || E'            raise exception ''Claim decisions differ from system order costs. Apply or correct them before closing.'';\n'
      || E'        end if;\n' || needle;
  if strpos(ddl,needle)=0 or length(ddl)-length(replace(ddl,needle,''))<>length(needle) then
    raise exception 'Unexpected lab_month_action signature';
  end if;
  execute replace(ddl,needle,patch);
end $$;

commit;
