-- C5 rollback-only malformed-input and deferred-integrity probes.
-- Run as the migration owner postgres. This pack does not prove Auth transport.
begin;
select plan(11);
\ir ../../tests/fixtures/0153_stock_ledger.sql
set constraints all immediate;
set constraints all deferred;

create temporary table c5_results (
  key text primary key,
  result jsonb not null
);

create function pg_temp.c5_command(
  p_kind text default 'receive',
  p_package integer default 1,
  p_cost jsonb default null,
  p_receipt uuid default null
) returns jsonb language sql as $$
  select jsonb_build_object(
    'version',1,
    'kind',p_kind,
    'source_ref','C5 synthetic receiving'
  )
  || case when p_kind <> 'reverse' then jsonb_build_object(
    'approval_id','f1537400-0000-4000-8000-'||lpad(p_package::text,12,'0'),
    'package_id','f1537300-0000-4000-8000-'||lpad(p_package::text,12,'0'),
    'package_count','2',
    'cost',p_cost
  ) else '{}'::jsonb end
  || case when p_kind <> 'receive' then jsonb_build_object(
    'receipt_id',p_receipt,
    'reason','C5 synthetic correction'
  ) else '{}'::jsonb end
$$;

create function pg_temp.c5_call(p_key integer,p_command jsonb)
returns jsonb language sql as $$
  select public.pilot_commit_receipt(
    'f1534000-0000-4000-8000-000000000001',
    'f1535000-0000-4000-8000-000000000001',
    ('f1538500-0000-4000-8000-'||lpad(p_key::text,12,'0'))::uuid,
    p_command
  )
$$;

create function pg_temp.stock_state() returns jsonb language sql as $$
  select jsonb_build_object(
    'custody_locations',(select coalesce(jsonb_agg(to_jsonb(t) order by t.id),'[]'::jsonb) from public.custody_locations t),
    'stock_operations',(select coalesce(jsonb_agg(to_jsonb(o) order by o.id),'[]'::jsonb) from public.stock_operations o),
    'receipts',(select coalesce(jsonb_agg(to_jsonb(t) order by t.id),'[]'::jsonb) from public.receipts t),
    'receipt_lines',(select coalesce(jsonb_agg(to_jsonb(t) order by t.id),'[]'::jsonb) from public.receipt_lines t),
    'receipt_line_dispositions',(select coalesce(jsonb_agg(to_jsonb(t) order by t.id),'[]'::jsonb) from public.receipt_line_dispositions t),
    'stock_lots',(select coalesce(jsonb_agg(to_jsonb(t) order by t.id),'[]'::jsonb) from public.stock_lots t),
    'stock_accounts',(select coalesce(jsonb_agg(to_jsonb(t) order by t.id),'[]'::jsonb) from public.stock_accounts t),
    'stock_movements',(select coalesce(jsonb_agg(to_jsonb(t) order by t.id),'[]'::jsonb) from public.stock_movements t),
    'stock_postings',(select coalesce(jsonb_agg(to_jsonb(t) order by t.id),'[]'::jsonb) from public.stock_postings t),
    'stock_balances',(select coalesce(jsonb_agg(to_jsonb(t) order by t.lot_id,t.account_id),'[]'::jsonb) from public.stock_balances t),
    'receipt_money_components',(select coalesce(jsonb_agg(to_jsonb(t) order by t.id),'[]'::jsonb) from public.receipt_money_components t)
  )
$$;

select set_config(
  'request.jwt.claims',
  '{"sub":"f1531000-0000-4000-8000-000000000001","role":"authenticated"}',
  true
);
insert into c5_results values
  ('first',pg_temp.c5_call(101,pg_temp.c5_command('receive',1))),
  ('second',pg_temp.c5_call(102,pg_temp.c5_command('receive',2)));

create temporary table c5_saved_state(value text not null);
insert into c5_saved_state values(pg_temp.stock_state()::text);

-- M1-M7: the public RPC must normalize every malformed boundary to one result.
select throws_ok(
  $$select pg_temp.c5_call(1,'[]'::jsonb)$$,
  '22023','STOCK_COMMAND_INVALID','M1 command must be a JSON object'
);
select throws_ok(
  $$select pg_temp.c5_call(2,pg_temp.c5_command()||'{"unknown":true}'::jsonb)$$,
  '22023','STOCK_COMMAND_INVALID','M2 unknown top-level key is rejected'
);
select throws_ok(
  $$select pg_temp.c5_call(3,jsonb_set(pg_temp.c5_command(),'{approval_id}','"not-a-uuid"'::jsonb))$$,
  '22023','STOCK_COMMAND_INVALID','M3 malformed approval UUID is rejected'
);
select throws_ok(
  $$select pg_temp.c5_call(4,jsonb_set(pg_temp.c5_command(),'{package_count}','"2147483648"'::jsonb))$$,
  '22023','STOCK_COMMAND_INVALID','M4 package count overflow is rejected'
);
select throws_ok(
  $$select pg_temp.c5_call(5,pg_temp.c5_command('receive',1,'{"cost_minor":"9223372036854775808","currency":"USD"}'::jsonb))$$,
  '22023','STOCK_COMMAND_INVALID','M5 minor-unit overflow is rejected'
);
select throws_ok(
  $$select pg_temp.c5_call(6,jsonb_set(pg_temp.c5_command(),'{source_ref}',to_jsonb(repeat('x',401))))$$,
  '22023','STOCK_COMMAND_INVALID','M6 overlong source reference is rejected'
);
select throws_ok(
  $$select pg_temp.c5_call(7,jsonb_set(
    pg_temp.c5_command(
      'reverse',
      1,
      null,
      (select (result->>'receipt_id')::uuid from c5_results where key='first')
    ),
    '{reason}',
    to_jsonb(repeat('x',1001))
  ))$$,
  '22023','STOCK_COMMAND_INVALID','M7 overlong correction reason is rejected'
);

-- I1: split one receive across an existing lot and its newly-created lot.
create function pg_temp.c5_wrong_lot() returns trigger language plpgsql as $$
begin
  if new.posting_ordinal=1 and exists(
    select 1
    from public.stock_movements m
    join public.stock_operations o on o.id=m.operation_id
    where m.id=new.movement_id
      and o.operation_key='f1538500-0000-4000-8000-000000000008'
  ) then
    select p.lot_id into new.lot_id
    from public.stock_postings p
    where p.movement_id=(
      select (result->'event_ids'->>0)::uuid
      from c5_results
      where key='first'
    )
    order by p.posting_ordinal
    limit 1;
  end if;
  return new;
end
$$;
create trigger c5_wrong_lot_before_insert
before insert on public.stock_postings
for each row execute function pg_temp.c5_wrong_lot();
select throws_ok(
  $$select pg_temp.c5_call(8,pg_temp.c5_command('receive',1))$$,
  '23514','STOCK_CONSERVATION','I1 balanced movement with mismatched lots is rejected'
);
drop trigger c5_wrong_lot_before_insert on public.stock_postings;

-- I2: attach another balanced lot to one already-credited disposition.
select throws_ok($i2$
  do $body$
  declare
    first_movement uuid;
    first_lot public.stock_lots%rowtype;
    second_lot uuid:='f153b500-0000-4000-8000-000000000001';
  begin
    select (result->'event_ids'->>0)::uuid into first_movement
    from c5_results
    where key='first';
    select l.* into strict first_lot
    from public.stock_lots l
    join public.stock_postings p on p.lot_id=l.id
    where p.movement_id=first_movement
    order by l.id
    limit 1;

    insert into public.stock_lots(
      id,owner_tenant_id,package_id,package_volume_ml,origin_disposition_id,
      condition_state,created_at
    ) values(
      second_lot,first_lot.owner_tenant_id,first_lot.package_id,
      first_lot.package_volume_ml,first_lot.origin_disposition_id,
      first_lot.condition_state,first_lot.created_at
    );
    insert into public.stock_postings(
      movement_id,owner_tenant_id,lot_id,account_id,unit_kind,
      quantity_delta,posting_ordinal
    )
    select
      p.movement_id,p.owner_tenant_id,second_lot,p.account_id,p.unit_kind,
      p.quantity_delta,p.posting_ordinal+2
    from public.stock_postings p
    where p.movement_id=first_movement
    order by p.posting_ordinal;
    set constraints all immediate;
  end
  $body$
$i2$,'23514','STOCK_ORIGIN_QUANTITY','I2 duplicate disposition credit is rejected');

select is(
  pg_temp.stock_state()::text,
  (select value from c5_saved_state),
  'N1 every rejected statement rolls back its complete stock effect'
);
select lives_ok(
  'set constraints all immediate',
  'all deferred constraints pass after corruption probes are removed'
);
select * from finish();
rollback;
