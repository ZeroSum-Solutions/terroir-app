"""Restricted SQL source/model checks only; NEVER PostgreSQL execution proof."""
from copy import deepcopy
import hashlib
import json
import re
import unittest
from unittest.mock import patch
import witness_fields as f
import witness_pg17 as pg
import witness_protocol as p
import witness_test_fixtures as fx


def lex(source):
    """Fail closed: ordinary strings/identifiers only; nested comments supported."""
    result=[];i=0
    while i<len(source):
        if source[i] in ' \t\r\n\f\v':i+=1;continue
        if source.startswith('--',i):
            end=source.find('\n',i);i=len(source) if end<0 else end+1;continue
        if source.startswith('/*',i):
            depth=1;i+=2
            while depth:
                if i>=len(source):raise AssertionError('unterminated SQL comment')
                if source.startswith('/*',i):depth+=1;i+=2
                elif source.startswith('*/',i):depth-=1;i+=2
                else:i+=1
            continue
        if source[i] in '$\\' or source[i:i+2].lower()=="e'":raise AssertionError('unsupported SQL string')
        if source[i] in "'\"":
            quote=source[i];kind='str' if quote=="'" else 'quoted';value='';i+=1
            while True:
                if i>=len(source):raise AssertionError('unterminated SQL string')
                if source[i]=='\\':raise AssertionError('SQL backslash refused')
                if source[i]==quote:
                    if source[i:i+2]==quote*2:value+=quote;i+=2;continue
                    i+=1;break
                value+=source[i];i+=1
            result.append((kind,value));continue
        match=re.match(r'[A-Za-z_][A-Za-z0-9_]*|[0-9]+|<>|<=|>=|::',source[i:])
        if match:
            value=match[0];result.append(('word',value.lower()) if value[0].isalpha() or value[0]=='_' else ('op',value));i+=len(value)
        else:result.append(('op',source[i]));i+=1
    return result


def regions(source):
    tokens=lex(source);prefix=lex('CASE WHEN s IS NULL THEN');found=[];i=0
    while i<len(tokens):
        if tokens[i:i+len(prefix)]!=prefix:i+=1;continue
        start=i;depth=1;i+=1
        while depth:
            if i>=len(tokens):raise AssertionError('unterminated policy CASE')
            if tokens[i]==('word','case'):depth+=1
            elif tokens[i]==('word','end'):depth-=1
            i+=1
        found.append(tokens[start:i])
    if len(found)!=2:raise AssertionError('exactly two policy CASE regions required')
    return found


def expected_policy():
    quote=lambda x:"'"+x.replace("'","''")+"'"
    members=lambda x:','.join(quote(v) for v in sorted(x))
    hv="encode(sha256(convert_to(s,'UTF8')),'hex')"
    def unknown(key,fingerprint=hv):return "jsonb_build_object('key',"+quote(key)+",'present',true,'fingerprint',"+fingerprint+",'kind','unknown')"
    def safe(key):return "jsonb_build_object('key',"+quote(key)+",'value',v,'kind','safe')"
    marker=unknown(f.SETTING_MARKER);digits=len(str(f.SETTING_DECIMAL_MAX))
    grammar="length(k) BETWEEN 1 AND 128 AND translate(k,'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_.','') COLLATE \"C\"='' AND k COLLATE \"C\" ~ '^"+f.SETTING_KEY_PATTERN+"$'"
    decimal=("length(v) BETWEEN 1 AND "+str(digits)+" AND translate(v,'0123456789','') COLLATE \"C\"='' AND (length(v)=1 OR left(v,1) COLLATE \"C\"<>'0') AND (length(v)<"+str(digits)+" OR v COLLATE \"C\"<='"+str(f.SETTING_DECIMAL_MAX)+"')")
    arms=["WHEN s IS NULL THEN "+unknown(f.SETTING_MARKER,'NULL'),
        "WHEN position('=' in s)=0 OR position('=' in s)=1 THEN "+marker,
        "WHEN NOT ("+grammar+") THEN "+marker,
        "WHEN k COLLATE \"C\" IN ("+members(f.CREDENTIAL_SETTINGS)+") THEN jsonb_build_object('key',k,'present',true,'fingerprint',"+hv+",'kind','credential')",
        "WHEN k COLLATE \"C\"='app.settings.jwt_exp' AND ("+decimal+") THEN "+safe('app.settings.jwt_exp'),
        *["WHEN k COLLATE \"C\"="+quote(key)+" AND v COLLATE \"C\" IN ("+members(f.VALIDATED_SETTINGS[key])+") THEN "+safe(key) for key in ('log_statement','session_preload_libraries')],
        *["WHEN k COLLATE \"C\"="+quote(key)+" THEN "+unknown(key) for key in f.VALIDATED_SETTINGS],
        "WHEN lower(k) COLLATE \"C\" IN ("+members(f.SAFE_SETTINGS)+") THEN jsonb_build_object('key',lower(k),'value',v,'kind','safe')"]
    return 'CASE '+' '.join(arms)+' ELSE '+marker+' END'


def arms(tokens):
    if tokens[0]!=('word','case') or tokens[-1]!=('word','end'):raise AssertionError('policy CASE shape')
    pairs=[];i=1
    while tokens[i]==('word','when'):
        begin=i+1;i=begin
        while tokens[i]!=('word','then'):i+=1
        condition=tokens[begin:i];i+=1;begin=i
        while tokens[i] not in (('word','when'),('word','else')):i+=1
        pairs.append((condition,tokens[begin:i]))
    if tokens[i]!=('word','else'):raise AssertionError('policy ELSE shape')
    return pairs,tokens[i+1:-1]


def in_members(condition):
    i=condition.index(('word','in'))+1
    if condition[i]!=('op','('):raise AssertionError('literal IN required')
    i+=1;values=[]
    while True:
        if condition[i][0]!='str':raise AssertionError('literal domain required')
        values.append(condition[i][1]);i+=1
        if condition[i]==('op',')'):break
        if condition[i]!=('op',','):raise AssertionError('literal separator required')
        i+=1
    if i!=len(condition)-1 or len(values)!=len(set(values)):raise AssertionError('domain tail/duplicate')
    return frozenset(values)


def split_tokens(tokens, separator):
    result=[];start=i=depth=0
    while i<len(tokens):
        if depth==0 and tokens[i:i+len(separator)]==separator:
            result.append(tokens[start:i]);i+=len(separator);start=i;continue
        if tokens[i]==('op','('):depth+=1
        elif tokens[i]==('op',')'):depth-=1
        if depth<0:raise AssertionError('unbalanced expression')
        i+=1
    if depth:raise AssertionError('unbalanced expression')
    return [*result,tokens[start:]]


def producer(source, catalog):
    tokens=lex(source);prefix=lex("UNION ALL SELECT '"+catalog+"',")
    starts=[i+len(prefix) for i in range(len(tokens)) if tokens[i:i+len(prefix)]==prefix]
    if len(starts)!=1:raise AssertionError('catalog producer missing/duplicate')
    start=starts[0];depth=0
    for i in range(start,len(tokens)):
        if depth==0 and tokens[i:i+3]==lex('UNION ALL SELECT'):return tokens[start:i]
        if tokens[i]==('op','('):depth+=1
        elif tokens[i]==('op',')'):depth-=1
    raise AssertionError('catalog producer terminator missing')


def proc_overlays(source):
    # Fixed actual fourth SELECT value: catalog/classid/objid/value/seed.
    expression=split_tokens(producer(source,'pg_proc'),lex(','))[2]
    pieces=split_tokens(expression,lex('||'));result={}
    if pieces[0]!=lex('to_jsonb(t)'):raise AssertionError('pg_proc base row changed')
    for piece in pieces[1:]:
        if piece[:2]!=lex('jsonb_build_object(') or piece[-1:]!=lex(')'):raise AssertionError('pg_proc overlay shape')
        args=split_tokens(piece[2:-1],lex(','))
        if len(args)%2:raise AssertionError('pg_proc overlay pairs')
        for key,value in zip(args[::2],args[1::2]):
            if len(key)!=1 or key[0][0]!='str' or key[0][1] in result:raise AssertionError('pg_proc overlay key')
            result[key[0][1]]=value
    return result


def body_expression(name):
    return lex("CASE WHEN t.prosqlbody IS NULL THEN NULL ELSE jsonb_build_object('raw',t.prosqlbody::text,'sql',"+name+"(t.oid)) END")


def audit(source):
    groups=(set(f.SAFE_SETTINGS),set(f.CREDENTIAL_SETTINGS),set(f.VALIDATED_SETTINGS))
    if any(a&b for i,a in enumerate(groups) for b in groups[i+1:]):raise AssertionError('policy overlap')
    if any(f.SETTING_MARKER in group for group in groups):raise AssertionError('marker overlap')
    if f.SETTING_DECIMAL_PATTERN!='0|[1-9][0-9]{0,'+str(len(str(f.SETTING_DECIMAL_MAX))-1)+'}':raise AssertionError('decimal grammar mismatch')
    whole=lex(source);mode=lex('SET LOCAL standard_conforming_strings=on;')
    if sum(whole[i:i+len(mode)]==mode for i in range(len(whole)))!=1:raise AssertionError('executable string mode missing')
    actual=regions(source);expected=lex(expected_policy())
    for tokens in actual:
        if tokens!=expected:raise AssertionError('policy literals/order/guards/output mismatch')
        rows,_=arms(tokens)
        if in_members(rows[3][0])!=f.CREDENTIAL_SETTINGS or in_members(rows[10][0])!=f.SAFE_SETTINGS:raise AssertionError('name parity')
        for index,key in ((5,'log_statement'),(6,'session_preload_libraries')):
            if in_members(rows[index][0][6:])!=f.VALIDATED_SETTINGS[key]:raise AssertionError('value parity')
    for field,catalog in (('setconfig','pg_db_role_setting'),('proconfig','pg_proc')):
        clause=lex("'"+field+"',CASE WHEN t."+field+" IS NULL THEN NULL ELSE (SELECT coalesce(jsonb_agg(")+expected+lex(" ORDER BY s),'[]'::jsonb) FROM unnest(t."+field+") AS entries(s) CROSS JOIN LATERAL (SELECT split_part(s,'=',1) AS k,substr(s,position('=' in s)+1) AS v) AS setting) END")
        branch=producer(source,catalog)
        if sum(branch[i:i+len(clause)]==clause for i in range(len(branch)))!=1:raise AssertionError('executable producer binding')
    if proc_overlays(source).get('prosqlbody')!=body_expression('pg_get_function_sqlbody'):raise AssertionError('body-only SQL projection required')
    return actual


def output(tokens,env):
    """Model only the audited output expressions, not PostgreSQL execution."""
    index=0
    def value():
        nonlocal index
        kind,item=tokens[index];index+=1
        if kind=='str':return item
        if kind!='word':raise AssertionError('unsupported output token')
        if item=='true':return True
        if item=='null':return None
        if index>=len(tokens) or tokens[index]!=('op','('):return env[item]
        index+=1;args=[]
        while True:
            args.append(value())
            if tokens[index]==('op',')'):index+=1;break
            if tokens[index]!=('op',','):raise AssertionError('output comma')
            index+=1
        if item=='jsonb_build_object':return dict(zip(args[::2],args[1::2]))
        if item=='lower':return args[0].lower()
        if item=='convert_to':
            if args[1]!='UTF8':raise AssertionError('output encoding')
            return args[0].encode()
        if item=='sha256':return hashlib.sha256(args[0]).digest()
        if item=='encode':
            if args[1]!='hex':raise AssertionError('output encoding')
            return args[0].hex()
        raise AssertionError('unsupported output function')
    result=value()
    if index!=len(tokens):raise AssertionError('output tail')
    return result


def projected(tokens,s):
    """Finite reference selection + actual source-extracted output expressions."""
    rows,fallback=arms(tokens);k,sep,v=('', '', '') if s is None else s.partition('=')
    if s is None:chosen=0
    elif not sep or not k:chosen=1
    elif len(k)>128 or re.fullmatch(f.SETTING_KEY_PATTERN,k) is None:chosen=2
    elif k in f.CREDENTIAL_SETTINGS:chosen=3
    elif k in f.VALIDATED_SETTINGS:
        good=(len(v)<=19 and re.fullmatch(f.SETTING_DECIMAL_PATTERN,v) is not None and int(v)<=f.SETTING_DECIMAL_MAX) if k=='app.settings.jwt_exp' else v in f.VALIDATED_SETTINGS[k]
        chosen=list(f.VALIDATED_SETTINGS).index(k)+(4 if good else 7)
    elif k.lower() in f.SAFE_SETTINGS:chosen=10
    else:chosen=None
    return output(fallback if chosen is None else rows[chosen][1],{'s':s,'k':k,'v':v})


def proc_projected(source,row,body):
    """Complete synthetic record/model, never actual SQL/deparser execution."""
    result=deepcopy(row);overlays=proc_overlays(source)
    for field,tokens in overlays.items():
        if field=='prosqlbody':
            names=[name for name in ('pg_get_function_sqlbody','pg_get_functiondef') if tokens==body_expression(name)]
            if len(names)!=1:raise AssertionError('unknown body projection')
            full='CREATE FUNCTION example() SET '+repr(row['proconfig'])+' '+body
            result[field]=None if row[field] is None else {'raw':row[field],'sql':body if names[0]=='pg_get_function_sqlbody' else full}
        elif field=='proconfig':
            cases=regions(source);result[field]=None if row[field] is None else [projected(cases[1],s) for s in row[field]]
        else:result[field]=deepcopy(row[field])
    if set(result)!=set(f.FIELDS['pg_proc']):raise AssertionError('complete pg_proc fields required')
    return result


class SettingsPolicy(unittest.TestCase):
    def test_both_actual_source_policies_match_literal_domains_and_complete_order(self):
        actual=audit(pg.extract_sql().decode());self.assertEqual(actual[0],actual[1])
        for key in f.SAFE_SETTINGS|f.CREDENTIAL_SETTINGS|set(f.VALIDATED_SETTINGS):
            self.assertIsNotNone(re.fullmatch(f.SETTING_KEY_PATTERN,key));self.assertLessEqual(len(key),128)
        self.assertEqual(len(f.VALIDATED_SETTINGS['session_preload_libraries']),7)

    def test_source_guard_precedence_domain_collision_and_one_branch_mutations(self):
        source=pg.extract_sql().decode();region=expected_policy()
        mutations=[source.replace("'all','ddl','mod','none'","'all','ddl','mod'",1),
            source.replace("<='9223372036854775807'","<='9223372036854775808'",1),
            source.replace('COLLATE "C"','',1),source.replace("'key','__unknown_setting__'","'key',k",1),
            source.replace("position('=' in s)=0 OR position('=' in s)=1","false",1),
            source.replace("WHEN NOT (length(k)","WHEN NOT (length(v)",1)]
        # Reorder separator/grammar below the credential branch, not just comments.
        start=source.index('CASE WHEN s IS NULL');end=source.index(' END ORDER BY s',start)+4
        fragment=source[start:end];parts=re.split(r'(?=WHEN )',fragment)
        mutations.append(source[:start]+''.join([parts[0],parts[1],parts[4],parts[2],parts[3],*parts[5:]])+source[end:])
        for changed in mutations:
            self.assertNotEqual(source,changed)
            with self.assertRaises(AssertionError):audit(changed)
        with patch.object(f,'SAFE_SETTINGS',f.SAFE_SETTINGS|{'log_statement'}),self.assertRaises(AssertionError):audit(source)

    def test_lexer_handles_nested_comments_quotes_and_refuses_unsupported_regions(self):
        source=pg.extract_sql().decode();decorated=source.replace('WHEN s IS NULL','/* outer /* WHEN fake THEN */ */ WHEN -- ignored\n s IS NULL',1)
        self.assertEqual(audit(decorated),audit(source));self.assertEqual(lex("'a''b'"),[('str',"a'b")])
        for bad in ("E'none'",'$$none$$',"'no\\ne'","'none",'/* outer /* inner */'):
            changed=source.replace("'none'",bad,1)
            with self.subTest(bad=bad),self.assertRaises((AssertionError,ValueError)):audit(changed)

    def test_executable_binding_rejects_comment_decoys_and_wrong_producer(self):
        source=pg.extract_sql().decode();original="substr(s,position('=' in s)+1) AS v"
        for field in ('setconfig','proconfig'):
            anchor='FROM unnest(t.'+field+')';start=source.index(anchor);end=source.index(' AS setting',start)
            binding=source[start:end];bad=binding.replace(original,"split_part(s,'=',2) AS v")
            for decoy in ('/* '+binding+' */','-- '+binding+'\n'):
                changed=source[:start]+bad+source[end:]+'\n'+decoy
                with self.assertRaises(AssertionError):audit(changed)
        # A live correct binding in the other catalog cannot cover the bad one.
        changed=source.replace('unnest(t.setconfig)','unnest(t.proconfig)',1)
        with self.assertRaises(AssertionError):audit(changed)

    def test_complete_pg_proc_projection_retains_body_and_masks_settings_everywhere(self):
        source=pg.extract_sql().decode();audit(source)
        row=fx.row('pg_proc',oid=123,prosqlbody='({QUERY :commandType 1})',prosrc='',proargtypes=[])
        for entry in ('app.settings.jwt_exp=password_sentinel','app.settings.jwt_secret=password_sentinel',
                      'log_statement password_sentinel','valid.unknown=password_sentinel'):
            row['proconfig']=[entry];emitted=proc_projected(source,row,'SELECT 1')
            self.assertNotIn('password_sentinel',json.dumps(emitted));self.assertEqual(emitted['prosqlbody'],{'raw':row['prosqlbody'],'sql':'SELECT 1'})
            self.assertEqual(emitted['proconfig'][0]['fingerprint'],hashlib.sha256(entry.encode()).hexdigest())
        old=source.replace('pg_get_function_sqlbody(t.oid)','pg_get_functiondef(t.oid)',1)
        self.assertIn('password_sentinel',json.dumps(proc_projected(old,row,'SELECT 1')))
        with self.assertRaises(AssertionError):audit(old)
        # Lost masking overlay leaves the raw base-row array visible.
        unmasked=source.replace("'proconfig',CASE WHEN t.proconfig","'proconfig_unmasked',CASE WHEN t.proconfig",1)
        with self.assertRaises(AssertionError):audit(unmasked)
        row['prosqlbody']=None;row['proconfig']=None
        emitted=proc_projected(source,row,'SELECT 1');self.assertIsNone(emitted['prosqlbody']);self.assertIsNone(emitted['proconfig'])

    def test_source_output_model_masks_entire_malformed_or_unknown_entry(self):
        marker={'key':f.SETTING_MARKER,'present':True,'fingerprint':None,'kind':'unknown'}
        for tokens in audit(pg.extract_sql().decode()):
            self.assertEqual(projected(tokens,None),marker)
            for name in f.CREDENTIAL_SETTINGS:
                self.assertEqual(projected(tokens,name)['key'],f.SETTING_MARKER)
                self.assertEqual(projected(tokens,name)['kind'],'unknown')
            for entry in ('log_statement password_sentinel','=password_sentinel','log_statement password_sentinel=none',
                'password_sentinel=secret','valid.unknown=password_sentinel','log_statement=password_sentinel',
                'app.settings.jwt_exp=password_sentinel','session_preload_libraries=password_sentinel',
                'log_statement=none=password_sentinel','app.settings.jwt_exp\n=password_sentinel'):
                result=projected(tokens,entry);self.assertNotIn('password_sentinel',json.dumps(result))
                self.assertNotIn('value',result);self.assertEqual(result['kind'],'unknown')
                self.assertEqual(result['fingerprint'],hashlib.sha256(entry.encode()).hexdigest())
                if entry.startswith(('log_statement=','app.settings.jwt_exp=','session_preload_libraries=')):
                    self.assertEqual(result['key'],entry.partition('=')[0])
                else:self.assertEqual(result['key'],f.SETTING_MARKER)
            for key,values in f.VALIDATED_SETTINGS.items():
                for val in ('0','1','3600',str(f.SETTING_DECIMAL_MAX)) if values=='decimal' else sorted(values):
                    item=projected(tokens,key+'='+val);self.assertEqual(item,{'kind':'safe','key':key,'value':val});pg._settings([item])

    def test_python_value_boundaries_static_diagnostics_unknown_precedence_and_no_early_int(self):
        class Substring(str):pass
        bad_values=(True,1,1.5,None,Substring('3600'),'','01','+1','-1','1_0','1.0','1e2',' 1','1\n','١','１',str(f.SETTING_DECIMAL_MAX+1),'1'*1000)
        for val in bad_values:
            item={'kind':'safe','key':'app.settings.jwt_exp','value':val}
            with self.subTest(type=type(val).__name__),self.assertRaises(p.ProtocolError) as caught:pg._settings([item])
            error=caught.exception;seen=set()
            while error is not None and id(error) not in seen:
                seen.add(id(error));self.assertNotIn('password_sentinel',repr(error)+str(error)+repr(error.args));error=error.__cause__ or error.__context__
            if type(val) is not str or re.fullmatch(f.SETTING_DECIMAL_PATTERN,val) is None:
                with patch.object(pg,'int',create=True,side_effect=AssertionError('int before grammar')),self.assertRaises(p.ProtocolError):pg._settings([item])
        for key in f.VALIDATED_SETTINGS:
            with self.assertRaises(p.ProtocolError) as caught:pg._settings([{'kind':'safe','key':key,'value':'password_sentinel'}])
            error=caught.exception
            while error is not None:
                self.assertNotIn('password_sentinel',str(error)+repr(error)+repr(error.args));error=error.__cause__ or error.__context__
        unknown={'kind':'unknown','key':f.SETTING_MARKER,'present':True,'fingerprint':None}
        safe={'kind':'safe','key':'log_statement','value':'none'}
        with self.assertRaises(p.ProtocolError) as caught:pg._settings([safe,safe,unknown,unknown])
        self.assertEqual(caught.exception.code,'UNSUPPORTED')
        for kind in ('safe','credential'):
            with self.assertRaises(p.ProtocolError):pg._settings([{**unknown,'kind':kind}])


if __name__=='__main__':unittest.main(verbosity=2)
