"""Exact safe error envelopes for fixed application/RPC HTTP routes. Pure only."""
from urllib.parse import urlsplit

APP='http://127.0.0.1:3130'
API='http://127.0.0.1:58621'
READS={'stock','pos','physical/history','pos/import','pos/mappings','places','stock/export','receiving/cost-draft','receiving/cost-permission'}
WRITES={'service','count','pos/import','pos/mappings','places','receiving','session'}
RPC_MESSAGES={
 'pilot_commit_physical_service':{'PHYSICAL_PERMISSION_DENIED'},
 'pilot_commit_pos_import':{'PHYSICAL_PERMISSION_DENIED'},
 'pilot_commit_pos_mapping':{'PHYSICAL_PERMISSION_DENIED','POS_MAPPING_DENIED'},
 'pilot_commit_venue_place':{'VENUE_PLACES_DENIED'},
 'pilot_begin_count':{'PHYSICAL_PERMISSION_DENIED'},
 'pilot_commit_receipt':{'STOCK_PERMISSION_DENIED','STOCK_AUTH_REQUIRED'},
 'pilot_commit_prepared_receiving_cost':{'STOCK_PERMISSION_DENIED','STOCK_AUTH_REQUIRED'},
}
PHYSICAL_CONFLICTS={'PHYSICAL_OPERATION_CONFLICT','PHYSICAL_STALE_STATE','PHYSICAL_COUNT_STALE_CUTOFF',
 'PHYSICAL_INSUFFICIENT_VOLUME','PHYSICAL_EXPLICIT_WASTE_REQUIRED','PHYSICAL_REVERSAL_INVALID','PHYSICAL_IDENTITY_MISMATCH'}


def check(ok):
    if not ok:raise AssertionError('unsafe_or_unexpected_error_envelope')


def validate(origin,method,path,status,value):
    check(type(status) is int and type(value) is dict)
    route=urlsplit(path).path
    if origin==API:
        rpc=route.removeprefix('/rest/v1/rpc/')
        check(method=='POST' and route=='/rest/v1/rpc/'+rpc and rpc in RPC_MESSAGES and status==403)
        check(set(value)=={'code','message','details','hint'} and value['code']=='42501'
              and value['details'] is None and value['hint'] is None and type(value['message']) is str and value['message'] in RPC_MESSAGES[rpc])
        return value
    check(origin==APP and route.startswith('/api/pilot/'))
    name=route.removeprefix('/api/pilot/')
    check((method=='GET' and name in READS) or (method=='POST' and name in WRITES))
    candidates=[]
    if name=='session':
        if status==403:candidates.append({'message':'Request not allowed.'})
        if status==401:candidates.append({'message':'Email or password was not recognized.'})
        if status==400:candidates.append({'message':'Enter a valid email and password.'})
    else:
        if status==401:candidates.append({'message':'Sign in required.'})
        if status==403:
            candidates.append({'message':'Pilot access is not assigned.'})
            messages={
             ('GET','stock'):['Venue access changed. Request stock again.'],
             ('GET','physical/history'):['Return to the original bottle workspace.'],
             ('GET','places'):['Venue access changed. Reload the original venue.','Venue places are unavailable.'],
             ('GET','pos/import'):['POS reconciliation access is not assigned.','POS import access changed. Reload the original account and venue.'],
             ('GET','pos/mappings'):['POS reconciliation access is not assigned.','Mapping access changed. Reload the original venue.'],
             ('GET','stock/export'):['Sign in to the original venue before exporting.','Venue access changed. Request a new export.'],
             ('POST','service'):['Sign in to the original venue before retrying this operation.'],
             ('POST','count'):['Sign in to the original venue before retrying this operation.'],
             ('POST','receiving'):['Sign in again before retrying this receipt.'],
             ('POST','places'):['Return to the original account and venue.'],
             ('POST','pos/import'):['POS reconciliation access is not assigned.','Return to the original account and venue.'],
             ('POST','pos/mappings'):['POS reconciliation access is not assigned.','Return to the original account and venue.']}
            candidates.extend({'message':m} for m in messages.get((method,name),[]))
            if method=='POST' and name in ('places','pos/import','pos/mappings'):
                candidates.append({'code':{'places':'venue_places_denied','pos/import':'pos_import_denied','pos/mappings':'pos_mapping_denied'}[name]})
        if status==400:
            candidates.append({'message':'Select a valid business and venue.'})
            if name in ('pos','pos/import','pos/mappings'):candidates.append({'message':'Select a business venue for POS corroboration.'})
            if method=='GET' and name=='physical/history':candidates.append({'message':'Choose one exact physical bottle.'})
            if method=='GET' and name=='receiving/cost-draft':candidates.append({'message':'Check the receiving review.'})
            if method=='POST':
                if name in ('service','count'):candidates.append({'code':'PHYSICAL_COMMAND_INVALID','message':'The operation could not be confirmed.'})
                if name in ('pos/import','pos/mappings'):candidates.append({'code':'pos_import_invalid' if name=='pos/import' else 'pos_mapping_invalid'})
                if name=='places':candidates.append({'message':'Check the exact place or sealed bottle review.'})
                if name=='receiving':candidates.append({'message':'Check the product, quantity and reference, then try again.'})
        if status==409 and method=='POST':
            if name in ('service','count'):candidates.extend({'code':code,'message':'This operation needs review against its original snapshot.'} for code in PHYSICAL_CONFLICTS)
            if name=='receiving':candidates.append({'code':'stock_operation_conflict','message':'This request was already submitted with different details.'})
            if name in ('places','pos/import','pos/mappings'):candidates.append({'code':{'places':'venue_places_rejected','pos/import':'pos_import_rejected','pos/mappings':'pos_mapping_rejected'}[name]})
    # Shared reader emits only these safe fixed messages, and only for POST bodies.
    if method=='POST' and status in (400,408,413):
        candidates.append({'message':{400:'Check the operation details.',408:'The operation body did not finish. Retry its retained details.',413:'Operation is too large.'}[status]})
    check(any(type(value)==type(candidate) and value==candidate for candidate in candidates))
    return value
