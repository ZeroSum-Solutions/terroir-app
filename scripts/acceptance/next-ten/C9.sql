-- SOURCE ASSERTION FIXTURE ONLY. No SQL ran in the source task. Root binds
-- its manifest-verified owned synthetic registry and owner session; this grants
-- no application access and invents no fixture identities. Requires pgTAP.
begin;
-- c9_fixture: actorId, tenantId, venueId, rows[] containing every source row:
-- sourceRow, planned, arrived, accepted, excluded, disposition, note, approvalId,
-- packageId, volumeMl, operationKey, receiptId (JSON null for zero accepted).
-- These are actual browser/API-produced operation keys/receipts. Repeated labels
-- and delivery references are allowed; assertions bind exact IDs, never names.
-- Root's private local binder sets terroir.c9.fixture in THIS session before
-- this script. Missing or incomplete context is a failure, never a skipped case.
select plan(7);
select ok(nullif(current_setting('terroir.c9.fixture',true),'') is not null,
  'owned C9 fixture context is present');
select ok(jsonb_typeof(nullif(current_setting('terroir.c9.fixture',true),'')::jsonb->'rows') = 'array'
  and jsonb_array_length(nullif(current_setting('terroir.c9.fixture',true),'')::jsonb->'rows') between 1 and 100,
  'fixture contains every bounded source row');
select ok(exists(select 1 from jsonb_array_elements(nullif(current_setting('terroir.c9.fixture',true),'')::jsonb->'rows') r
  where (r->>'accepted')::bigint > 0), 'fixture exercises actual accepted stock');
select ok(exists(select 1 from jsonb_array_elements(nullif(current_setting('terroir.c9.fixture',true),'')::jsonb->'rows') r
  where (r->>'accepted')::bigint = 0), 'fixture exercises retained zero-accepted source');
select lives_ok($c9$
do $assert$
declare f jsonb;row jsonb;op public.stock_operations%rowtype;line public.receipt_lines%rowtype;
 planned bigint;arrived bigint;accepted bigint;excluded bigint;counted integer;posted bigint;
begin
 f:=nullif(current_setting('terroir.c9.fixture',true),'')::jsonb;
 if f is null or not(f ?& array['actorId','tenantId','venueId','rows']) or jsonb_typeof(f->'rows') is distinct from 'array'
 or jsonb_array_length(f->'rows') not between 1 and 100 then raise exception 'C9_COMPLETE_FIXTURE_MISSING';end if;
 if (select count(distinct value->>'sourceRow') from jsonb_array_elements(f->'rows'))<>jsonb_array_length(f->'rows')
 or (select count(distinct value->>'operationKey') from jsonb_array_elements(f->'rows'))<>jsonb_array_length(f->'rows') then raise exception 'C9_DUPLICATE_SOURCE_OR_OPERATION';end if;
 for row in select value from jsonb_array_elements(f->'rows') loop
 if jsonb_typeof(row) is distinct from 'object' or not(row ?& array['sourceRow','planned','arrived','accepted','excluded','disposition','note','approvalId','packageId','volumeMl','operationKey','receiptId'])
 or coalesce(row->>'planned','') !~ '^(0|[1-9][0-9]{0,9})$' or coalesce(row->>'arrived','') !~ '^(0|[1-9][0-9]{0,9})$'
 or coalesce(row->>'accepted','') !~ '^(0|[1-9][0-9]{0,9})$' or coalesce(row->>'excluded','') !~ '^(0|[1-9][0-9]{0,9})$'
 or coalesce(row->>'disposition','') not in ('none','delivery_difference','excluded','damage','substitution') then raise exception 'C9_ROW_FIXTURE_MISSING_OR_INVALID';end if;
 planned:=(row->>'planned')::bigint;arrived:=(row->>'arrived')::bigint;accepted:=(row->>'accepted')::bigint;excluded:=(row->>'excluded')::bigint;
 if least(planned,arrived,accepted,excluded)<0 or greatest(planned,arrived,accepted,excluded)>2147483647 or arrived<>accepted+excluded
 or ((excluded>0 or arrived<>planned) and (row->>'disposition'='none' or coalesce(btrim(row->>'note'),'')='')) then raise exception 'C9_UNREVIEWED_OR_INCONSISTENT_ROW';end if;
 select count(*) into counted from public.stock_operations where owner_tenant_id=(f->>'tenantId')::uuid and venue_id=(f->>'venueId')::uuid and operation_key=(row->>'operationKey')::uuid;
 if accepted=0 then
 if counted<>0 or row->'receiptId' is distinct from 'null'::jsonb then raise exception 'C9_ZERO_ACCEPTED_CREATED_OPERATION';end if;
 else
 if counted<>1 then raise exception 'C9_ACCEPTED_OPERATION_NOT_EXACTLY_ONCE';end if;
 select * into op from public.stock_operations where owner_tenant_id=(f->>'tenantId')::uuid and venue_id=(f->>'venueId')::uuid and operation_key=(row->>'operationKey')::uuid;
 if op.actor_id is distinct from (f->>'actorId')::uuid or op.kind<>'receive' or (op.result->>'receipt_id')::uuid is distinct from (row->>'receiptId')::uuid then raise exception 'C9_RECEIPT_BINDING_MISMATCH';end if;
 select count(*) into counted from public.receipt_lines where receipt_id=(row->>'receiptId')::uuid and owner_tenant_id=(f->>'tenantId')::uuid and venue_id=(f->>'venueId')::uuid;
 if counted<>1 then raise exception 'C9_RECEIPT_LINE_NOT_EXACT';end if;
 select * into line from public.receipt_lines where receipt_id=(row->>'receiptId')::uuid and owner_tenant_id=(f->>'tenantId')::uuid and venue_id=(f->>'venueId')::uuid;
 if line.approval_id is distinct from (row->>'approvalId')::uuid or line.received_package_id is distinct from (row->>'packageId')::uuid
 or line.received_packages is distinct from accepted or line.package_volume_ml is distinct from (row->>'volumeMl')::integer then raise exception 'C9_ACCEPTED_IDENTITY_OR_QUANTITY_MISMATCH';end if;
 select coalesce(sum(p.quantity_delta),0) into posted from public.stock_postings p join public.stock_movements m on m.id=p.movement_id
 join public.stock_accounts a on a.id=p.account_id where m.operation_id=op.id and m.kind='receive' and a.kind='available_sealed' and p.unit_kind='package';
 if posted<>accepted then raise exception 'C9_EXCLUDED_QUANTITY_ENTERED_STOCK';end if;
 end if;
 end loop;
end $assert$;
$c9$, 'all reviewed counts, identities, receipt lines and ledger postings bind exactly');
with f as (select nullif(current_setting('terroir.c9.fixture',true),'')::jsonb j)
select is((select count(*) from f cross join lateral jsonb_array_elements(f.j->'rows') r
  join public.stock_operations o on o.owner_tenant_id=(f.j->>'tenantId')::uuid
    and o.venue_id=(f.j->>'venueId')::uuid and o.operation_key=(r->>'operationKey')::uuid
  where (r->>'accepted')::bigint=0), 0::bigint, 'zero-accepted rows have no stock operation');
with f as (select nullif(current_setting('terroir.c9.fixture',true),'')::jsonb j)
select is((select coalesce(sum(l.received_packages),0)::bigint from f cross join lateral jsonb_array_elements(f.j->'rows') r
  join public.receipt_lines l on l.receipt_id=(r->>'receiptId')::uuid
    and l.owner_tenant_id=(f.j->>'tenantId')::uuid and l.venue_id=(f.j->>'venueId')::uuid
  where (r->>'accepted')::bigint>0),
  (select sum((r->>'accepted')::bigint)::bigint from f cross join lateral jsonb_array_elements(f.j->'rows') r),
  'received total equals accepted total, without excluded or zero units');
select * from finish();
rollback;
-- This owner-side read audit is not an Auth/RLS/browser proof. Root must separately
-- capture fresh/revoked/foreign HTTP cases; before/after stock counts for preview,
-- zero and failed requests; exact lost-ack replay; accepted-quantity/ack conflicts;
-- retained selection/reasons, C8 private-cost storage isolation, 320/390 px both
-- themes, keyboard and reduced-motion evidence. No tests ran when this was written.
