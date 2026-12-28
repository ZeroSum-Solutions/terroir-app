-- 0221: bring a whole cellar in from a file, up to 200 rows a send. It adds no stock rule and no right of its own: it runs as the
-- caller and only calls the two commands the owner already has, so each row is a listed wine and, when it has bottles, one delivery
-- in the stock ledger with its cost. All rows of a send are saved or none.
-- Every key comes from the venue, the file's fingerprint and the row. The same file sent again therefore adds nothing twice, and a
-- row that was saved with other details is refused, never changed.
create function public.pilot_import_cellar(p_business_id uuid,p_venue_id uuid,p_source jsonb,p_lines jsonb)
returns jsonb language plpgsql volatile security invoker set search_path='' as $$
declare listed jsonb;item record;answer jsonb;seed text;deliveries integer:=0;bottles bigint:=0;before integer:=0;
begin
 if p_business_id is null or p_venue_id is null or jsonb_typeof(p_source) is distinct from 'object' or jsonb_typeof(p_lines) is distinct from 'array'
 or coalesce(p_source->>'sha256','') !~ '^[0-9a-f]{64}$' or coalesce(p_source->>'currency','') !~ '^[A-Z]{3}$'
 or char_length(coalesce(p_source->>'name','')) not between 1 and 200 or p_source->>'name' ~ '[[:cntrl:]]' or p_source->>'name'<>btrim(p_source->>'name') then
  raise exception using errcode='22023',message='SETUP_REQUEST_INVALID';end if;
 if jsonb_array_length(p_lines) not between 1 and 200 or exists(select 1 from jsonb_array_elements(p_lines) l where jsonb_typeof(l.value) is distinct from 'object') then
  raise exception using errcode='22023',message='SETUP_REQUEST_INVALID';end if;
 if exists(select 1 from jsonb_array_elements(p_lines) l where coalesce(l.value->>'row','') !~ '^[1-9][0-9]{0,6}$'
  or coalesce(l.value->>'bottles','') !~ '^(0|[1-9][0-9]{0,5})$' or not (l.value ? 'costMinor')
  or (l.value->>'costMinor' is not null and l.value->>'costMinor' !~ '^(0|[1-9][0-9]{0,10})$')
  or exists(select 1 from jsonb_object_keys(l.value) k where k not in ('row','producer','wine','vintageKind','vintageYear','volumeMl','bottles','costMinor')))
 or (select count(distinct l.value->>'row') from jsonb_array_elements(p_lines) l)<>jsonb_array_length(p_lines) then
  raise exception using errcode='22023',message='SETUP_REQUEST_INVALID';end if;

 seed:='cellar-import/1/'||p_venue_id::text||'/'||(p_source->>'sha256')||'/';
 listed:=public.pilot_setup_add_wines(md5(seed||'wines/'||p_lines::text)::uuid,p_business_id,p_venue_id,
  (select jsonb_agg(l.value-array['row','bottles','costMinor'] order by l.ordinality) from jsonb_array_elements(p_lines) with ordinality l));
 for item in select l.value line,w.value wine from jsonb_array_elements(p_lines) with ordinality l
  join jsonb_array_elements(listed->'wines') w on (w.value->>'line')::bigint=l.ordinality where l.value->>'bottles'<>'0' order by l.ordinality loop
  answer:=public.pilot_commit_receipt(p_business_id,p_venue_id,md5(seed||'row/'||(item.line->>'row'))::uuid,jsonb_build_object('version',1,'kind','receive',
   'approval_id',item.wine->>'approvalId','package_id',item.wine->>'packageId','package_count',item.line->>'bottles',
   'source_ref',(p_source->>'name')||', row '||(item.line->>'row'),
   'cost',case when item.line->>'costMinor' is not null then jsonb_build_object('cost_minor',item.line->>'costMinor','currency',p_source->>'currency') end));
  deliveries:=deliveries+1;bottles:=bottles+(item.line->>'bottles')::bigint;
  -- A delivery this send makes is dated after the send began. An older date is the answer of an earlier send.
  before:=before+((answer->>'committed_at')::timestamptz<transaction_timestamp())::integer;
 end loop;
 return jsonb_build_object('version',1,'kind','import_cellar','businessId',p_business_id,'venueId',p_venue_id,'lines',jsonb_array_length(p_lines),
  'deliveries',deliveries,'bottles',bottles,'savedBefore',before);
end $$;
revoke all on function public.pilot_import_cellar(uuid,uuid,jsonb,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.pilot_import_cellar(uuid,uuid,jsonb,jsonb) to authenticated;
notify pgrst,'reload schema';
