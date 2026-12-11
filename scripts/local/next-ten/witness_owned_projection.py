"""Shared exact owned-stack predicates for CLI records and fixed Daemon reads.

Pure data only. Callers obtain their own actual records; this grants no custody,
context selection, filesystem baseline or effect authority.
"""
SOURCE_FILES=('scripts/local/next-ten/witness_owned_projection.py',)


def names(actual,*,services,project):
    if set(actual)!={f'supabase_{service}_{project}' for service in services}:
        raise ValueError('REFUSING unexpected candidate container inventory')


def network(value,*,project):
    if (value['Driver']!='bridge' or value['Options'].get(
            'com.docker.network.bridge.host_binding_ipv4')!='127.0.0.1'
            or value.get('Labels',{}).get('terroir.owner')!=project):
        raise ValueError('REFUSING unowned or non-loopback network')


def container(value,*,service,project,network_name,network_id,ports,require_running,containers,mounted):
    labels=value['Config'].get('Labels') or {}
    if labels.get('com.supabase.cli.project')!=project:
        raise ValueError('REFUSING container project mismatch')
    if value['Id'] in containers.values():raise ValueError('REFUSING duplicate container identity')
    for mount in value.get('Mounts',[]):
        if mount['Type']!='volume' or not mount.get('Name','').endswith('_'+project):
            raise ValueError('REFUSING foreign container mount')
        mounted.add(mount['Name'])
    running=value['State']['Running']
    if not running and require_running:raise ValueError('REFUSING stopped candidate service')
    if (set(value['NetworkSettings']['Networks'])!={network_name}
            or value['NetworkSettings']['Networks'][network_name].get('NetworkID')!=network_id):
        raise ValueError('REFUSING container network mismatch')
    published=value['NetworkSettings']['Ports'] if running else value['HostConfig']['PortBindings']
    for bindings in published.values():
        for binding in bindings or []:
            if binding['HostIp'] not in (('127.0.0.1','::1') if running else ('','127.0.0.1','::1')) or int(binding['HostPort']) not in ports:
                raise ValueError('REFUSING non-loopback or foreign port')
    required={'db':('5432/tcp','58622'),'kong':('8000/tcp','58621')}.get(service)
    if required and not any(b['HostPort']==required[1] for b in published.get(required[0],[]) or []):
        raise ValueError('REFUSING exact database/API binding mismatch')
    containers[service]=value['Id']


def mounts_present(mounted,named):
    if not mounted.issubset(named):raise ValueError('REFUSING missing mounted volume identity')


def state_ready(state):
    if state.get('phase')!='ready':raise ValueError('REFUSING missing, partial or stopped ownership')


def owned_identity(state,current):
    if state.get('phase')!='ready' or state.get('identities')!=current:
        raise ValueError('REFUSING missing, partial or replaced ownership')


def owned_engine(state,engine):
    if state.get('engine')!=engine:
        raise ValueError('REFUSING missing, partial or replaced ownership')


def owned_matches(state,current,engine):
    owned_identity(state,current);owned_engine(state,engine)


def running(value,*,require_running):
    if require_running and not value['State']['Running']:
        raise ValueError('REFUSING stopped candidate service')


def preserved_inventory(state,current):
    for kind,values in state['protected'].items():
        if type(values) is not list or len(values)!=len(set(values)) or not set(values).issubset(current[kind]):
            raise ValueError('REFUSING protected resource disappeared')


def preserved_names(state,names):
    if set(names)!=set(state['protected']['containers']):raise ValueError('REFUSING protected state coverage changed')


def preserved_states(state,observed):
    for cid,status in state['protected_states'].items():
        if observed[cid]['State']['Status']!=status:raise ValueError('REFUSING protected container state changed')


def preserved_volumes(state,actual):
    if actual!=state['protected_volumes']:raise ValueError('REFUSING protected volume identity changed')
