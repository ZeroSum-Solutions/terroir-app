"""Strict target-postgres FINAL_HISTORY metadata; pure compiler/parser, no execution."""
from copy import deepcopy
import json
import re
import witness_protocol as p
import witness_commands as c

SQL_PATH='scripts/local/next-ten/witness_disposal_metadata.sql'
SOURCE_FILES=('scripts/local/next-ten/witness_disposal_metadata.py',SQL_PATH,*c.SOURCE_FILES)
MAX_ROWS={'db_role':128,'target_db_function':256}
MAX_ARRAY_BYTES,MAX_ENTRIES,MAX_ENTRY_BYTES=16384,64,4096
# 386 sentinel rows can retain at most6,325,768 size-approved bytes before
# expansion. The separate2MiB global guard bounds arrays admitted to unnest.
MAX_TOTAL_BYTES,MAX_OUTPUT=2097152,65536
DATABASES={'_supabase':(True,False),'postgres':(True,False),
           'template0':(False,True),'template1':(True,True)}
SELECTOR_PATHS={'config_file':'/etc/postgresql/postgresql.conf',
 'data_directory':'/var/lib/postgresql/data','hba_file':'/etc/postgresql/pg_hba.conf'}
COUNTS=('rows','null_arrays','array_bytes','unsupported_arrays','entries','malformed','exact_key','prefix_keys')


def history_select(target):
    raw=c.history_input(target=target)
    prefix=b'BEGIN READ ONLY;\n'+c.target_guard(target)
    p.require(raw.startswith(prefix) and raw.endswith(b';\nROLLBACK;\n'),'SOURCE')
    return raw[len(prefix):-len(b';\nROLLBACK;\n')]


def query(*,target,history_select_exact,source_reader):
    p.require(type(target) is c.Target and callable(source_reader),'TYPE')
    p.require(type(history_select_exact) is bytes and history_select_exact==history_select(target),'SOURCE')
    sql=source_reader(SQL_PATH)
    p.require(type(sql) is bytes and 0<len(sql)<=32768 and sql.count(b'__HISTORY_SELECT__')==1,'SOURCE')
    return (b'BEGIN READ ONLY;\n'+c.target_guard(target)+
            sql.replace(b'__HISTORY_SELECT__',history_select_exact)+b'\nROLLBACK;\n')


def _float(_):raise p.ProtocolError('JSON_INVALID')


def _path(value):
    p.text(value,4096)
    p.require(type(value) is str and 0<len(value.encode('utf-8'))<=4096
      and value.startswith('/') and not value.startswith('//') and '\\' not in value
      and not any(ord(ch)<32 or ord(ch)==127 for ch in value)
      and all(part not in ('','.','..') for part in value.split('/')[1:]),'PATH')
    return value


def _provenance(row,*,selector=None):
    p.exact(row,('value','source','sourcefile','sourceline','pending_restart') if selector
      else ('source','sourcefile','sourceline','pending_restart','provider_matches'))
    p.require(row['pending_restart'] is False,'PROFILE')
    # Other source classes require a separately reviewed process policy.
    allowed=('configuration file','override') if selector else ('configuration file','command line')
    p.require(row['source'] in allowed,'UNSUPPORTED')
    if row['source']=='configuration file':
        _path(row['sourcefile']);p.integer(row['sourceline'],1,2**31-1)
    else:p.require(row['sourcefile'] is None and row['sourceline'] is None,'SHAPE')
    if selector:
        p.require(selector in SELECTOR_PATHS,'SOURCE');_path(row['value'])
        p.require(row['value']==SELECTOR_PATHS[selector],'PROFILE')
    else:p.require(row['provider_matches'] is True,'PROFILE')


def _counts(value,*,kind):
    p.require(type(kind) is str and kind in MAX_ROWS,'SOURCE')
    p.exact(value,COUNTS)
    for key in COUNTS:p.integer(value[key],0,MAX_TOTAL_BYTES)
    p.require(value['rows']<=MAX_ROWS[kind] and value['null_arrays']<=value['rows']
      and value['array_bytes']<=value['rows']*(MAX_ARRAY_BYTES+4)
      and value['entries']<=(value['rows']-value['null_arrays'])*MAX_ENTRIES
      and value['exact_key']<=value['prefix_keys']<=value['entries']
      and value['malformed']<=value['entries'],'LIMIT')
    p.require(value['unsupported_arrays']==value['malformed']==value['prefix_keys']==value['exact_key']==0,'UNSUPPORTED')


def parse(raw,*,expected_target):
    p.require(type(expected_target) is c.Target,'TYPE')
    p.require(type(raw) is bytes and 0<len(raw)<=MAX_OUTPUT,'LIMIT')
    try:value=json.loads(raw,object_pairs_hook=p._pairs,parse_float=_float,parse_constant=p._nonfinite)
    except (ValueError,UnicodeError,RecursionError):raise p.ProtocolError('JSON_INVALID') from None
    p.exact(value,('version','kind','history','vault'))
    p.require(type(value['version']) is int and value['version']==2
      and value['kind']=='next-ten-final-history-disposal-metadata','TYPE')
    c.history_result(p.canonical(value['history']))
    v=value['vault'];p.exact(v,('version','key','system_identifier','database','read_all_settings',
      'db_role','target_db_function','budget_overflow','databases','runtime_overflow','runtime','selectors'))
    p.require(type(v['version']) is int and v['version']==1 and v['key']=='vault.getkey_script'
      and v['system_identifier']==expected_target.system_identifier and v['database']=='postgres','IDENTITY')
    p.require(v['read_all_settings'] is True and v['budget_overflow'] is False
      and v['runtime_overflow'] is False,'PROFILE')
    for key in ('db_role','target_db_function'):_counts(v[key],kind=key)
    p.require(v['target_db_function']['null_arrays']==0,'SHAPE')
    p.require(sum(v[key]['array_bytes'] for key in ('db_role','target_db_function'))<=MAX_TOTAL_BYTES,'LIMIT')
    p.require(type(v['databases']) is list and len(v['databases'])==4,'IDENTITY')
    seen={};ids=set()
    for row in v['databases']:
        p.exact(row,('oid','name','connectable','template'))
        p.require(type(row['oid']) is str and re.fullmatch(r'[1-9][0-9]{0,9}',row['oid']) is not None,'TYPE')
        p.require(int(row['oid'])<=2**32-1 and row['oid'] not in ids,'IDENTITY');ids.add(row['oid'])
        p.require(row['name'] in DATABASES and row['name'] not in seen,'IDENTITY')
        p.require(type(row['connectable']) is bool and type(row['template']) is bool
          and (row['connectable'],row['template'])==DATABASES[row['name']],'IDENTITY');seen[row['name']]=row
    p.require(v['runtime'] is not None,'UNSUPPORTED')
    p.require(list(seen)==sorted(DATABASES),'IDENTITY')
    _provenance(v['runtime'])
    p.exact(v['selectors'],('config_file','data_directory','hba_file'))
    for key,row in v['selectors'].items():_provenance(row,selector=key)
    return deepcopy(value)
