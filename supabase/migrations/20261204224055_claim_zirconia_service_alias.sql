begin;

create or replace function public.claim_match_service(v text)
returns text language sql immutable set search_path='' as $$
    select case
        when key in ('زيركون','زركون','زيركونيا','زركونيا','zirconia','zircon')
            or key ~ '^zr( |$)'
            or key ~ '^(فول|فل|كامل|full) (زيركون(يا)?|زركون(يا)?|zirconia|zircon)$'
            or key ~ '^(زيركون(يا)?|زركون(يا)?) (فول|فل|كامل)$' then 'zirconia'
        when key in ('ايماكس','امكس','emax','e max') then 'emax'
        else key
    end
    from (select public.claim_match_key(v) as key) normalized;
$$;

commit;
