"""Production-shaped in-memory rows for pure harness regressions; never a seed/proof."""
from copy import deepcopy
import hashlib
import json

def uid(n):return '00000000-0000-4000-8000-'+str(n).zfill(12)
def pg(value):
    if isinstance(value,dict):return '{'+', '.join(json.dumps(k,ensure_ascii=False)+': '+pg(value[k]) for k in sorted(value,key=lambda k:(len(k.encode()),k.encode())))+'}'
    if isinstance(value,list):return '['+', '.join(pg(v) for v in value)+']'
    return json.dumps(value,ensure_ascii=False,allow_nan=False)
def digest(value):return '\\x'+hashlib.sha256(pg(value).encode()).hexdigest()
def fingerprint(h,table,values):
    key=lambda r:json.dumps([r[k] for k in h.sql.KEYS[table]],ensure_ascii=False)
    return {'count':len(values),'sha256':hashlib.sha256(pg(values).encode()).hexdigest(),'rowHashes':{key(r):hashlib.sha256(pg(r).encode()).hexdigest() for r in values},'details':deepcopy(values)}
def complete(h,criterion,req,scope,facts,before,after,normalized):
    now='2026-10-15T00:00:01Z';tenant,venue,actor=scope['tenantId'],scope['venueId'],scope['actorId'];c=req.get('command',{});op=facts['operation'];op.setdefault('id',uid(700));op.update(payload_version=1,grant_id=uid(710),grant_scope_kind='venue',committed_at=now);op['payload_sha256']=digest(op['canonical_payload']);facts['payloadText']=pg(op['canonical_payload']);facts['operationGrant']={'id':uid(710),'actor_id':actor,'tenant_id':tenant,'scope_kind':'venue','venue_id':venue,'revoked_at':None,'granted_at':'2026-10-14T00:00:00Z',**{key:True for key in ('can_view_catalog','can_receive','enter_cost','view_cost','can_service','can_reconcile_pos','can_manage_places','can_place_sealed','can_count')}}
    for table in h.sql.TABLES:
        before[table].setdefault('details',[]);after[table].setdefault('details',[])
    def retain(table,row):
        if not any(r.get('id')==row.get('id') for r in before[table]['details']):before[table]['details'].append(deepcopy(row));after[table]['details'].append(deepcopy(row))
    def place(identity,kind='venue',parent=None):
        row={'id':identity,'tenant_id':tenant,'venue_id':venue,'kind':kind,'parent_location_id':parent,'name':'Room' if kind=='venue' else 'Bin','active':True};retain('custody_locations',row);return row
    def lineage(lot_id,wine=uid(61),package=uid(3)):
        receipt={'id':uid(301),'owner_tenant_id':tenant,'venue_id':venue,'destination_location_id':uid(41),'operation_id':uid(300),'received_by_actor_id':actor,'received_at':now};line={'id':uid(302),'owner_tenant_id':tenant,'venue_id':venue,'receipt_id':receipt['id'],'received_package_id':package,'package_volume_ml':750,'identity_snapshot':{'wine_id':wine,'wine_name':'Wine'}};d={'id':uid(303),'owner_tenant_id':tenant,'receipt_line_id':line['id'],'kind':'accepted_available','condition_code':'sound'};lot={'id':lot_id,'owner_tenant_id':tenant,'origin_disposition_id':d['id'],'package_id':package,'package_volume_ml':750,'condition_state':'sound'}
        for table,row in [('receipts',receipt),('receipt_lines',line),('receipt_line_dispositions',d),('stock_lots',lot)]:retain(table,row)
    package=req.get('packageId') or c.get('packageId') or uid(3);wine=c.get('wineId',uid(61));catalog={'package_id':package,'package_kind':'bottle','volume_ml':750,'release_id':uid(721),'wine_id':wine,'producer_id':uid(722),'vintage_kind':'non_vintage','vintage_year':None,'wine_name':'Wine','producer_name':'Producer','package_source_system':'synthetic','package_source_id':'owned'};approval={'id':req.get('approvalId',uid(4)),'business_id':tenant,'venue_id':venue,'package_id':package,'withdrawn_at':None,'effective_from':'2026-01-01','effective_to':None}
    facts['observedDate']='2026-10-15';facts['catalog']=[catalog];facts['approvals']=[approval];prior={'observedDate':'2026-10-15','operation':None,'catalog':[deepcopy(catalog)],'approvals':[deepcopy(approval)]};facts['_prior']=prior
    if criterion in ('C8','C9'):
        r=facts['receipts'][0];r.update(owner_tenant_id=tenant,venue_id=venue,operation_id=op['id'],destination_location_id=uid(41),source_system='manual_pilot',received_by_actor_id=actor,corrects_receipt_id=None);r['received_at']=now;place(uid(41))
        line=facts['lines'][0];line.update(id=uid(730),receipt_id=r['id'],owner_tenant_id=tenant,venue_id=venue,expected_package_id=None,source_line_ref=None,condition_note=None,identity_snapshot=catalog)
        d=facts['dispositions'][0];d.update(receipt_line_id=line['id'],owner_tenant_id=tenant,condition_code='sound')
        lot=facts['lots'][0];lot.update(owner_tenant_id=tenant,package_volume_ml=750,condition_state='sound',parent_lot_id=None,lineage_kind=None,created_at=now)
        for row in facts['money']:row.update(id=uid(731),owner_tenant_id=tenant,receipt_id=r['id'],receipt_line_id=line['id'],component_kind='product',source_amount_text=req['cost']['costMinor'],normalization_version='minor_integer_v1',source_ref=req['sourceRef'],recorded_by_actor_id=actor,recorded_at=now)
        for row in facts['postingAccounts']:row.update(unit_kind='package',active=True,custody_location_id=uid(41) if row['kind']=='available_sealed' else None)
    if criterion=='C6' and c['kind']=='create':
        place(c['parentId'],'venue' if c['placeKind']=='room' else 'room');facts['createdPlaces'][0].setdefault('name',c['name']);facts['creations'][0].update(operation_id=op['id'],owner_tenant_id=tenant,venue_id=venue,actor_id=actor,recorded_at=now)
    if criterion=='C6' and c['kind']=='move':
        place(c['sourcePlaceId']);place(c['destinationPlaceId'],'room',c['sourcePlaceId']);lineage(c['lotId'],c['wineId'],c['packageId'])
        for row in facts['postingAccounts']:row.update(unit_kind='package',active=True);retain('stock_accounts',row)
        e=facts['events'][0];e.update(operation_id=op['id'],owner_tenant_id=tenant,venue_id=venue,bottle_id=c['bottleId'],lot_id=c['lotId'],custody_location_id=c['destinationPlaceId'],movement_id=facts['movements'][0]['id'],event_kind='move',entry_ordinal=0,actor_ref=actor,occurred_at=now,recorded_at=now,reverses_event_id=None)
        facts['moves'][0].update(operation_id=op['id'],owner_tenant_id=tenant,venue_id=venue,bottle_id=c['bottleId'],lot_id=c['lotId'],source_place_id=c['sourcePlaceId'],destination_place_id=c['destinationPlaceId'],before_state=e['before_state'],after_state=e['after_state'],event_id=e['id'],movement_id=facts['movements'][0]['id'],actor_id=actor,recorded_at=now)
    if criterion in ('C8','C9') or criterion=='C6' and c['kind']=='move':
        m=facts['movements'][0];m.update(owner_tenant_id=tenant,venue_id=venue,operation_id=op['id'],receipt_id=facts['receipts'][0]['id'] if criterion in ('C8','C9') else uid(301),kind='receive' if criterion in ('C8','C9') else 'move',actor_id=actor,grant_id=op['grant_id'],grant_scope_kind='venue',occurred_at=now,source_ref=req.get('sourceRef',c.get('reason','Sealed placement')),reverses_movement_id=None,reason_code=None)
        # Canonical receiving ordinal1 is the positive physical account; move ordinal1 is negative source.
        for i,p in enumerate(facts['postings']):p.update(id=uid(740+i),movement_id=m['id'],posting_ordinal=(1 if p['quantity_delta']>0 else 2) if criterion in ('C8','C9') else i+1)
    if c.get('kind')=='import':
        v2=c['sourceSystem']=='synthetic_csv_v2';batch=facts['v2Batches' if v2 else 'importBatches'][0];batch.update(owner_tenant_id=tenant,venue_id=venue,actor_id=actor,operation_id=op['id'],source_system=c['sourceSystem'],schema_version=c['schemaVersion'],rights=c['rights'],content_sha256='\\x'+c['contentSha256'],review_sha256='\\x'+c['reviewSha256'],recorded_at=now)
        source_keys=('ordinal','sourceEventId','sourceRevision','itemLabel','quantity','unit','financialStatus','occurredAt')+ (('sourceItemId','sourceItemKind') if v2 else ())
        obs_by_id={r['id']:r for r in facts['childObservations']};child_index=0
        for n,(r,saved) in enumerate(zip(c['rows'],facts['v2Rows' if v2 else 'importRows'])):
            saved.update(id=uid(800+n),batch_id=batch['id'],owner_tenant_id=tenant,venue_id=venue,source_event_id=r['sourceEventId'],source_revision=r['sourceRevision'],source_record={k:r[k] for k in source_keys},package_id=r['packageId'],quantity_ml=r['quantityMl'])
            if v2:saved['review_record']=r
            else:saved['reason']=r['reason']
            if r['disposition']!='accepted':continue
            obs=obs_by_id[saved['observation_id']];child=facts['childOperations'][child_index];child_index+=1
            command={**{k:v for k,v in r.items() if k not in ('ordinal','disposition','reason')},'version':2,'kind':'observe','sourceSystem':'synthetic_csv_v2','sourceRef':'Synthetic CSV v2 reviewed evidence','provenance':'synthetic'} if v2 else {'version':1,'kind':'observe','sourceSystem':'synthetic_csv_v1','sourceEventId':r['sourceEventId'],'sourceRevision':r['sourceRevision'],'itemLabel':r['itemLabel'],'sourceQuantity':r['quantity'],'sourceUnit':r['unit'],'interpretationVersion':1,'packageId':r['packageId'],'quantityMl':r['quantityMl'],'financialStatus':r['financialStatus'],'occurredAt':r['occurredAt'],'sourceRef':'Synthetic CSV v1 reviewed evidence','provenance':'synthetic'}
            child.update(id=uid(850+n),operation_key=uid(880+n),grant_id=op['grant_id'],grant_scope_kind='venue',payload_version=1,canonical_payload=[1,tenant,venue,actor,command],committed_at=now);child['payload_sha256']=digest(child['canonical_payload']);child['result']={'version':1,'kind':'pos_corroboration','action':'observe','operationKey':child['operation_key'],'tenantId':tenant,'venueId':venue,'actorId':actor,'stockEffect':'none','replayed':False,'observationId':obs['id']}
            obs.update(owner_tenant_id=tenant,venue_id=venue,operation_id=child['id'],source_system=c['sourceSystem'],source_ref=command['sourceRef'],provenance='synthetic',occurred_at=r['occurredAt'],recorded_at=now,payload_sha256=digest(command))
    if c.get('kind')=='mapping':
        series=facts['mappingSeries'][0];series.update(owner_tenant_id=tenant,venue_id=venue,source_namespace=c['sourceNamespace'],source_item_id=c['sourceItemId'],source_unit=c['sourceUnit'],creation_operation_id=op['id'],created_at=now)
        version=facts['mappingVersions'][0];version.update(owner_tenant_id=tenant,venue_id=venue,reviewer_actor_id=actor,operation_id=op['id'],reviewed_at=now)
    if criterion=='C10':
        result=op['result'];now=result['cutoff'];op['committed_at']=now;s=facts['sessions'][0];s['cutoff']=now;x=facts['selectors'][0];x.update(session_id=s['id'],operation_id=op['id'],lot_account_bindings=[])
        facts['bottleSnapshots']=[];facts['lotSnapshots']=[]
        for n,b in enumerate(result['bottles']):
            row=dict(zip(('id','owner_tenant_id','venue_id','lot_id','wine_id','captured_capacity_ml','remaining_ml','state_version','status'),(b[k] for k in h.a.BOTTLE_KEYS)));row.update(retired=False,custody_location_id=uid(41),lot_ordinal=n+1,created_at='2026-10-14T00:00:00Z');retain('physical_bottles',row);place(uid(41));lineage(b['lotId'],b['wineId']);facts['bottleSnapshots'].append({'session_id':s['id'],'bottle_id':b['bottleId'],'owner_tenant_id':tenant,'snapshot':deepcopy(b)})
        for n,b in enumerate(result['lots']):
            lineage(b['lotId']);place(b['custodyLocationId']);account={'id':uid(1900+n),'owner_tenant_id':tenant,'custody_location_id':b['custodyLocationId'],'kind':'available_sealed','unit_kind':'package','active':True};retain('stock_accounts',account)
            balance={'owner_tenant_id':tenant,'lot_id':b['lotId'],'account_id':account['id'],'unit_kind':'package','quantity':b['packageCount'],'posting_version':b['postingVersion'],'updated_at':'2026-10-14T00:00:00Z'}
            before['stock_balances']['details'].append(deepcopy(balance));after['stock_balances']['details'].append(deepcopy(balance))
            if not any(row['lot_id']==b['lotId'] for row in before['physical_bottles']['details']):
                retain('physical_bottles',{'id':uid(2100+n),'owner_tenant_id':tenant,'venue_id':venue,'lot_id':b['lotId'],'wine_id':uid(61),'captured_capacity_ml':750,'remaining_ml':750,'state_version':0,'status':'sealed','retired':False,'custody_location_id':b['custodyLocationId'],'lot_ordinal':n+1,'created_at':'2026-10-14T00:00:00Z'})
            x['lot_account_bindings'].append({'lotId':b['lotId'],'custodyLocationId':b['custodyLocationId'],'accountId':account['id'],'unitKind':'package'});facts['lotSnapshots'].append({'session_id':s['id'],'lot_id':b['lotId'],'owner_tenant_id':tenant,'custody_location_id':b['custodyLocationId'],'account_id':account['id'],'unit_kind':'package','snapshot':deepcopy(b)})
    aliases={'stock_operations':'childOperations','receipts':'receipts','receipt_lines':'lines','receipt_line_dispositions':'dispositions','stock_lots':'lots','stock_movements':'movements','stock_postings':'postings','receipt_money_components':'money','physical_stock_events':'events','pilot_pos_observations':'childObservations','pilot_pos_import_batches':'importBatches','pilot_pos_import_rows':'importRows','pilot_pos_import_v2_batches':'v2Batches','pilot_pos_import_v2_rows':'v2Rows','pilot_pos_mapping_series':'mappingSeries','pilot_pos_mapping_versions':'mappingVersions','pilot_pos_mapping_bindings':'bindings','pilot_venue_place_creations':'creations','pilot_venue_sealed_moves':'moves','pilot_count_sessions':'sessions','pilot_count_exact_selectors':'selectors','pilot_count_bottle_snapshots':'bottleSnapshots','pilot_count_lot_snapshots':'lotSnapshots','stock_accounts':'postingAccounts','custody_locations':'createdPlaces'}
    for table,alias in aliases.items():
        extra=list(facts.get(alias,[]))+([op] if table=='stock_operations' else []);old=after[table]['details'];keys=h.sql.KEYS[table]
        for row in extra:
            if not any(all(other[k]==row[k] for k in keys) for other in old):old.append(deepcopy(row))
    for snapshot in (before,after):
        for table in h.sql.TABLES:snapshot[table]=fingerprint(h,table,snapshot[table]['details'])
    return prior
