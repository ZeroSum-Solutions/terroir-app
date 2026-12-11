"""Bounded PG17 config closure for one audited vault provider; no execution."""
import posixpath
import re
import witness_protocol as p
import witness_disposal_metadata as metadata

SOURCE_FILES=('scripts/local/next-ten/witness_disposal_config.py',*metadata.SOURCE_FILES)
MAX_FILE,MAX_TOTAL,MAX_FILES,MAX_DEPTH=8*1024**2,32*1024**2,128,10
SCRIPT='/usr/lib/postgresql/bin/pgsodium_getkey.sh'
KEY='vault.getkey_script'
NAME=r'[A-Za-z_][A-Za-z_0-9]*(?:\.[A-Za-z_][A-Za-z_0-9]*)?'


def absolute(value):
    p.text(value,4096)
    p.require(type(value) is str and value.startswith('/') and value!='/' and len(value.encode())<=4096
      and '\\' not in value and not any(ord(c)<32 or ord(c)==127 for c in value)
      and all(x not in ('','.','..') for x in value.split('/')[1:]),'PATH')
    return value


def _value(text,index):
    if index>=len(text) or text[index]=='#':raise p.ProtocolError('UNSUPPORTED')
    if text[index]!="'":
        end=index
        while end<len(text) and not text[end].isspace() and text[end]!='#':end+=1
        value=text[index:end]
        p.require(re.fullmatch(r'[A-Za-z0-9_./:+-]+',value) is not None,'UNSUPPORTED')
        return value,end
    index+=1;out=[]
    while index<len(text):
        char=text[index];index+=1
        if char=="'":
            if index<len(text) and text[index]=="'":out.append("'");index+=1;continue
            return ''.join(out),index
        if char=='\\':
            p.require(index<len(text),'UNSUPPORTED');char=text[index];index+=1
            if char in '01234567':
                octal=char
                while index<len(text) and len(octal)<3 and text[index] in '01234567':octal+=text[index];index+=1
                p.require(int(octal,8)<128,'UNSUPPORTED');char=chr(int(octal,8))
            else:char={'b':'\b','f':'\f','n':'\n','r':'\r','t':'\t'}.get(char,char)
        p.require(char!='\x00','UNSUPPORTED');out.append(char)
    raise p.ProtocolError('UNSUPPORTED')


def line(raw):
    """One physical line, optional '=', quoted escapes; never continuation."""
    p.require(type(raw) is str and '\n' not in raw and '\x00' not in raw,'UNSUPPORTED')
    text=raw.strip(' \t\r');match=re.match(NAME,text)
    if not text or text.startswith('#'):return None
    p.require(match is not None,'UNSUPPORTED');key=match[0].lower();index=match.end()
    p.require(index<len(text) and (text[index].isspace() or text[index]=='='),'UNSUPPORTED')
    while index<len(text) and text[index].isspace():index+=1
    if index<len(text) and text[index]=='=':index+=1
    while index<len(text) and text[index].isspace():index+=1
    value,index=_value(text,index)
    tail=text[index:].strip();p.require(not tail or tail.startswith('#'),'UNSUPPORTED')
    return key,value


def _include(value,source):
    p.require(type(value) is str and value,'PATH')
    # Do not lexically erase '..' before resolving an ancestor symlink.
    p.require('..' not in value.split('/') and '.' not in value.split('/'),'PATH')
    return absolute(value if value.startswith('/') else posixpath.dirname(source)+'/'+value)


def opts_bytes(argv):
    p.require(type(argv) is tuple and 1<=len(argv)<=128,'TYPE')
    p.require(all(type(arg) is str and 0<len(arg.encode())<=4096
      and not any(ch in arg for ch in ('"','\\','\n','\r','\x00')) for arg in argv),'UNSUPPORTED')
    raw=(argv[0]+''.join(' "'+arg+'"' for arg in argv[1:])+'\n').encode()
    p.require(len(raw)<=65536,'LIMIT');return raw


def _process(argv):
    opts_bytes(argv);p.require(posixpath.basename(argv[0])=='postgres','UNSUPPORTED')
    values={};index=1;directory=None
    while index<len(argv):
        option=argv[index];p.require(index+1<len(argv),'UNSUPPORTED');value=argv[index+1];index+=2
        if option=='-D':p.require(directory is None,'UNSUPPORTED');directory=absolute(value)
        elif option=='-c':
            p.require('=' in value,'UNSUPPORTED');key,text=value.split('=',1)
            p.require(re.fullmatch(NAME,key) is not None,'UNSUPPORTED');key=key.lower()
            p.require(key not in values,'UNSUPPORTED');values[key]=text
        else:raise p.ProtocolError('UNSUPPORTED')
    p.require(directory is not None or 'config_file' in values,'UNSUPPORTED')
    return directory,values


def derive(namespace,*,expected_argv,runtime,deadline=None):
    """Expected argv/runtime are independently authenticated Source-policy inputs.

    Returned manifest is evidence, never a minted disposal capability. No old
    config_files list selects or truncates this closure.
    """
    p.read_budget(deadline)
    if deadline is not None:p.require(namespace.deadline==deadline,'LIMIT')
    p.require(type(runtime) is dict and runtime.get('key')==KEY,'SHAPE')
    selectors=runtime['selectors']
    p.require(all(selectors[key]['value']==path for key,path in metadata.SELECTOR_PATHS.items()),'PROFILE')
    main=absolute(selectors['config_file']['value'])
    data=absolute(selectors['data_directory']['value']);hba=absolute(selectors['hba_file']['value'])
    directory,command=_process(expected_argv)
    p.require(main==command.get('config_file',directory+'/postgresql.conf' if directory else None),'PROFILE')
    p.require(all(not key.startswith('vault.') or key==KEY for key in command),'UNSUPPORTED')
    opts_row,opts=namespace.read_config(data+'/postmaster.opts',remaining=MAX_TOTAL)
    p.require(opts==opts_bytes(expected_argv),'PROFILE')
    total=0;files=[];missing=[];settings={};assignments=[];stack=[];occurrences=0
    def visit(path,depth,optional=False):
        nonlocal total,occurrences
        p.read_budget(deadline)
        absolute(path);p.require(depth<=MAX_DEPTH and path not in stack,'LIMIT')
        if not namespace.config_exists(path):
            p.require(optional,'COVERAGE');missing.append(path);return
        p.require(occurrences<MAX_FILES,'LIMIT');occurrences+=1
        row,raw=namespace.read_config(path,remaining=MAX_TOTAL-total)
        p.require(len(raw)<=MAX_FILE,'LIMIT');total+=len(raw)
        try:text=raw.decode('utf-8','strict')
        except UnicodeError:raise p.ProtocolError('UNSUPPORTED') from None
        p.require('\x00' not in text,'UNSUPPORTED')
        files.append({'path':path,'resolved_path':row['path'],'bytes':len(raw),'sha256':p.digest(raw)})
        stack.append(path)
        for number,raw_line in enumerate(text.split('\n'),1):
            p.read_budget(deadline)
            item=line(raw_line)
            if item is None:continue
            key,value=item
            if key in ('include','include_if_exists','include_dir'):
                target=_include(value,path)
                if key=='include_dir':
                    for child in namespace.config_directory(target):
                        p.read_budget(deadline);visit(child,depth+1)
                else:visit(target,depth+1,key=='include_if_exists')
            else:
                settings[key]=(value,path,number)
                if key.startswith('vault.'):
                    p.require(key==KEY and value==SCRIPT,'UNSUPPORTED')
                    assignments.append({'path':path,'line':number,'value_matches':True})
        stack.pop()
    visit(main,0)
    # The observed data_directory is corroborated before choosing auto.conf.
    for key,expected in (('data_directory',data),('config_file',main),('hba_file',hba)):
        if key in command:p.require(absolute(command[key])==expected,'PROFILE')
        elif key in settings:p.require(_include(settings[key][0],main)==expected,'PROFILE')
    visit(data+'/postgresql.auto.conf',0,True)
    for key in ('data_directory','config_file','hba_file'):
        observed=selectors[key];metadata._provenance(observed,selector=key)
        if key in settings:p.require(_include(settings[key][0],main)==observed['value'],'PROFILE')
        if observed['source']=='configuration file':
            p.require(key in settings,'COVERAGE')
            _value,path,number=settings[key]
            p.require(observed['sourcefile']==path and observed['sourceline']==number,'PROFILE')
        # PG SelectConfigFiles may report Source override with NULL location.
        # Its exact value remains independently corroborated above; inventing a
        # file/line for that legitimate internal override would be false.
    if KEY in command:
        p.require(command[KEY]==SCRIPT and runtime['runtime']['source']=='command line','PROFILE')
        p.require(runtime['runtime']['sourcefile'] is None and runtime['runtime']['sourceline'] is None,'PROFILE')
    else:
        p.require(KEY in settings,'COVERAGE');value,path,number=settings[KEY]
        p.require(value==SCRIPT and runtime['runtime']['source']=='configuration file'
          and runtime['runtime']['sourcefile']==path and runtime['runtime']['sourceline']==number,'PROFILE')
    p.require(runtime['runtime']['provider_matches'] is True and runtime['runtime']['pending_restart'] is False,'PROFILE')
    p.read_budget(deadline)
    return {'version':1,'key':KEY,'files':files,'missing_optional':missing,'assignments':assignments,
      'selected_bytes':total,'postmaster_opts':{'path':data+'/postmaster.opts','sha256':p.digest(opts)},
      'config_file':main,'data_directory':data,'hba_file':hba,'provider_matches':True}
