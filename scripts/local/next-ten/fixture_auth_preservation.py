"""Same Auth row-hash document as the reviewed root rehearsal; no Auth HTTP."""
import json,re,hashlib
MARK='NEXT_TEN_AUTH_PRESERVATION '
def literal(value):return "'"+value.replace("'","''")+"'"
def sql(users,expected=None):
 if len(users)!=6 or not all(re.fullmatch(r'[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}',u['id']) and isinstance(u['email'],str) for u in users.values()):raise ValueError('Six actual retained Auth identities required')
 if expected is not None and not re.fullmatch('[0-9a-f]{64}',expected):raise ValueError('Actual Auth fingerprint required')
 safe={role:{'id':u['id'],'email':u['email']} for role,u in users.items()}
 check='' if expected is None else "IF encode(sha256(convert_to(doc::text,'UTF8')),'hex')<>"+literal(expected)+" THEN RAISE EXCEPTION 'RETAINED_AUTH_ROWS_CHANGED';END IF;"
 return """DO $auth_preserve$ DECLARE admitted jsonb:="""+literal(json.dumps(safe,separators=(',',':')))+"""::jsonb; doc jsonb:='[]'; tbl text; n bigint; row_hash text; item jsonb;BEGIN
 IF (SELECT count(*) FROM auth.users)<>6 THEN RAISE EXCEPTION 'RETAINED_AUTH_USERS_NOT_SIX';END IF;
 FOR item IN SELECT value FROM jsonb_each(admitted) LOOP
 IF NOT EXISTS(SELECT 1 FROM auth.users WHERE id=(item->>'id')::uuid AND email=item->>'email' AND email_confirmed_at IS NOT NULL AND deleted_at IS NULL) THEN RAISE EXCEPTION 'RETAINED_AUTH_IDENTITY_CHANGED';END IF;
 END LOOP;
 FOR tbl IN SELECT c.relname FROM pg_class c JOIN pg_namespace ns ON ns.oid=c.relnamespace WHERE ns.nspname='auth' AND c.relkind IN ('r','p') ORDER BY c.relname LOOP
 EXECUTE format('SELECT count(*),encode(sha256(convert_to(coalesce(jsonb_agg(row_hash ORDER BY row_hash),''[]''::jsonb)::text,''UTF8'')),''hex'') FROM (SELECT encode(sha256(convert_to(to_jsonb(rows)::text,''UTF8'')),''hex'') row_hash FROM auth.%I rows) hashed',tbl) INTO n,row_hash;
 doc:=doc||jsonb_build_array(jsonb_build_object('table',tbl,'count',n,'sha256',row_hash));
 END LOOP;
 IF jsonb_array_length(doc)<10 THEN RAISE EXCEPTION 'INCOMPLETE_AUTH_CATALOG';END IF;
 """+check+"""
 PERFORM set_config('terroir.next_ten.auth_preservation',jsonb_build_object('document_text',doc::text,'sha256',encode(sha256(convert_to(doc::text,'UTF8')),'hex'))::text,false);
 END $auth_preserve$;

"""