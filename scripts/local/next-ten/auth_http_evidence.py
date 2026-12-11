"""Bounded decode -> sanitized representation. Original transport bytes never persist."""
import base64
from dataclasses import dataclass
import json
import math
import re
import weakref
import unicodedata

LIMIT=16*1024*1024
MAX_DEPTH=32
MAX_NODES=200000
SENSITIVE={'password','passwd','passwordhash','accesstoken','refreshtoken','idtoken','token','authorization','proxyauthorization','cookie','setcookie','apikey','xapikey','anonkey','servicerolekey','servicekey','secretkey','clientsecret','jwtsecret','secretkeybase'}

def sensitive(key):return re.sub('[^a-z0-9]','',unicodedata.normalize('NFKC',key).casefold()) in SENSITIVE

def unique(pairs):
    result={}
    for key,value in pairs:
        if key in result:raise ValueError('duplicate_json_key')
        result[key]=value
    return result

def bounded(value,depth=0,budget=None):
    budget=[MAX_NODES] if budget is None else budget;budget[0]-=1
    if depth>MAX_DEPTH or budget[0]<0:raise ValueError('json_structure_bound')
    if isinstance(value,float) and not math.isfinite(value):raise ValueError('nonfinite_json')
    if isinstance(value,dict):
        for item in value.values():bounded(item,depth+1,budget)
    elif isinstance(value,list):
        for item in value:bounded(item,depth+1,budget)

def loads(raw):
    if not isinstance(raw,bytes) or len(raw)>LIMIT:raise ValueError('json_byte_bound')
    try:value=json.loads(raw.decode('utf-8','strict'),object_pairs_hook=unique,parse_constant=lambda _:(_ for _ in ()).throw(ValueError('nonfinite_json')))
    except (RecursionError,UnicodeError) as error:raise ValueError('invalid_json') from error
    bounded(value);return value

def encode(value):
    raw=json.dumps(value,ensure_ascii=False,separators=(',',':'),allow_nan=False).encode()
    if len(raw)>LIMIT:raise ValueError('sanitized_byte_bound')
    return raw

def sanitize(value,secrets):
    bounded(value)
    def text(value):
        for secret in sorted({s for s in secrets if isinstance(s,str) and s},key=len,reverse=True):value=value.replace(secret,'[REDACTED]')
        return value
    def clean(value):
        if isinstance(value,str):return text(value)
        if isinstance(value,list):return [clean(item) for item in value]
        if isinstance(value,dict):
            result={}
            for key,item in value.items():
                name=text(key)
                if name in result:raise ValueError('sanitized_key_collision')
                result[name]='[REDACTED]' if sensitive(key) else clean(item)
            return result
        return value
    result=clean(value);encode(result);return result

@dataclass(frozen=True,eq=False)
class Evidence:
    raw:bytes
    representation:str
    status:str
    complete:bool

_minted=weakref.WeakKeyDictionary()
def _mint(raw,representation,status,complete):
    value=Evidence(raw,representation,status,complete);_minted[value]=(raw,representation,status,complete);return value
def validated(value):return isinstance(value,Evidence) and _minted.get(value)==(value.raw,value.representation,value.status,value.complete)

def withheld(code,size,complete,phase='decode'):
    return _mint(encode({'evidence':'withheld','code':code,'phase':phase,'bytesObserved':size,'complete':complete}),'withheld','withheld',complete)

def prepare(raw,secrets,*,kind='json',complete=True):
    size=len(raw)
    if size>LIMIT:return withheld('byte_bound',size,complete,kind)
    if not complete:return withheld('incomplete_body',size,False,kind)
    try:
        if kind in ('text','csv'):
            value=raw.decode('utf-8','strict');bounded(value);cleaned=sanitize(value,secrets)
            return _mint(encode({'text':cleaned}),'bounded-'+kind,'sanitized',True)
        value=loads(raw)
        if kind=='session':
            if value!={'authenticated':True} or type(value['authenticated']) is not bool:return withheld('unrecognized_auth_body',size,True,kind)
        elif kind=='auth-user':
            allowed={'id','aud','role','email','email_confirmed_at','phone','phone_confirmed_at','confirmed_at','last_sign_in_at','app_metadata','user_metadata','identities','created_at','updated_at','is_anonymous','factors','banned_until','deleted_at','recovery_sent_at','confirmation_sent_at','email_change_sent_at','new_email','new_phone','phone_change_sent_at','reauthentication_sent_at'}
            if not isinstance(value,dict) or not set(value)<=allowed or not isinstance(value.get('id'),str) or not re.fullmatch('[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}',value['id']) or not isinstance(value.get('email'),str) or not 1<=len(value['email'])<=320 or not re.fullmatch(r'[\x21-\x7e]+@[a-z0-9.-]+\.terroir\.test',value['email']):return withheld('unrecognized_auth_body',size,True,kind)
            value={'id':value['id'],'email':value['email']}
        elif kind!='json':raise ValueError('unknown_evidence_kind')
        return _mint(encode(sanitize(value,secrets)),'safe-auth-projection' if kind in ('session','auth-user') else 'sanitized-json','sanitized',True)
    except (ValueError,TypeError,RecursionError):return withheld('decode_or_sanitize_refused',size,True,kind)

def sql_envelope(raw):
    if len(raw)>LIMIT:raise ValueError('sql_output_byte_bound')
    try:lines=raw.decode('utf-8','strict').splitlines()
    except UnicodeError as error:raise ValueError('sql_output_utf8') from error
    records=[line[len('NEXT_TEN_HTTP_SQL='):] for line in lines if line.startswith('NEXT_TEN_HTTP_SQL=')]
    if len(records)!=1:raise ValueError('sql_marker_cardinality')
    try:value=loads(base64.b64decode(records[0],validate=True))
    except (ValueError,TypeError) as error:raise ValueError('sql_envelope_decode') from error
    if not isinstance(value,dict) or set(value)!={'database','actor','readOnly','value'} or value['database']!='postgres' or value['actor']!='postgres' or value['readOnly']!='on':raise ValueError('sql_envelope_identity')
    return value
