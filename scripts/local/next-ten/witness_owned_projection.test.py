"""Pure CLI/API projection parity and original short-circuit regressions."""
from copy import deepcopy
import importlib.util
import json
from pathlib import Path
import unittest
from unittest.mock import patch
import witness_owned_projection as shared

path=Path(__file__).parents[1]/'next-ten-run.py'
spec=importlib.util.spec_from_file_location('owned_projection_runner',path)
r=importlib.util.module_from_spec(spec);spec.loader.exec_module(r)


def service(name):
    ports={'db':{'5432/tcp':[dict(HostIp='127.0.0.1',HostPort='58622')]},
           'kong':{'8000/tcp':[dict(HostIp='127.0.0.1',HostPort='58621')]}}.get(name,{})
    return dict(Id=name+'-id',Config=dict(Labels={'com.supabase.cli.project':r.p.PROJECT}),
        Mounts=[],State=dict(Running=True,Status='running'),HostConfig=dict(PortBindings=ports),
        NetworkSettings=dict(Ports=ports,Networks={r.p.NETWORK:dict(NetworkID='owned-network')}))


class Projection(unittest.TestCase):
    def check(self,row,*,name='db',running=True,containers=None,mounted=None):
        containers={} if containers is None else containers
        mounted=set() if mounted is None else mounted
        shared.container(row,service=name,project=r.p.PROJECT,network_name=r.p.NETWORK,
            network_id='owned-network',ports=r.p.PORTS,require_running=running,
            containers=containers,mounted=mounted)
        return containers,mounted
    def test_all_six_services_project_to_original_identity_shape(self):
        containers={};mounted=set()
        for name in r.SERVICES:self.check(service(name),name=name,containers=containers,mounted=mounted)
        self.assertEqual(containers,{name:name+'-id' for name in r.SERVICES})
        self.assertEqual(mounted,set())
    def test_mount_network_label_port_and_duplicate_refusals(self):
        changes=[lambda c:c['Config']['Labels'].clear(),
            lambda c:c.update(Mounts=[dict(Type='bind',Name='foreign')]),
            lambda c:c['NetworkSettings']['Networks'].update(foreign={}),
            lambda c:c['NetworkSettings']['Networks'][r.p.NETWORK].update(NetworkID='replacement'),
            lambda c:c['NetworkSettings']['Ports']['5432/tcp'][0].update(HostIp='0.0.0.0'),
            lambda c:c['NetworkSettings']['Ports']['5432/tcp'][0].update(HostPort='58620')]
        for change in changes:
            row=service('db');change(row)
            with self.subTest(change=change),self.assertRaises(ValueError):self.check(row)
        with self.assertRaisesRegex(ValueError,'duplicate'):self.check(service('db'),containers={'auth':'db-id'})
    def test_original_competing_error_order_label_before_mount_before_running(self):
        row=service('db');row['Config']['Labels']={};row['Mounts']=[dict(Type='bind')]
        row['State']['Running']=False
        with self.assertRaisesRegex(ValueError,'project mismatch'):self.check(row)
        row['Config']['Labels']={'com.supabase.cli.project':r.p.PROJECT}
        with self.assertRaisesRegex(ValueError,'foreign container mount'):self.check(row)
        row['Mounts']=[]
        with self.assertRaisesRegex(ValueError,'stopped'):self.check(row)
    def test_degraded_stopped_projection_uses_recorded_ports_only(self):
        row=service('db');row['State']['Running']=False
        row['NetworkSettings']['Ports']={};row['HostConfig']['PortBindings']['5432/tcp'][0]['HostIp']=''
        self.assertEqual(self.check(row,running=False)[0],{'db':'db-id'})
        with self.assertRaisesRegex(ValueError,'stopped'):self.check(row)
    def test_protected_full_metadata_and_status_remain_exact(self):
        state=dict(protected={'containers':['a'],'networks':['n'],'volumes':['v']},
            protected_states={'a':'running'},protected_volumes={'v':dict(Name='v',Options={'x':'y'})})
        shared.preserved_inventory(state,{**state['protected'],'containers':['a','other']})
        shared.preserved_names(state,['a']);shared.preserved_states(state,{'a':{'State':{'Status':'running'}}})
        shared.preserved_volumes(state,deepcopy(state['protected_volumes']))
        for action in (lambda:shared.preserved_inventory(state,{**state['protected'],'volumes':[]}),
            lambda:shared.preserved_names(state,[]),
            lambda:shared.preserved_states(state,{'a':{'State':{'Status':'exited'}}}),
            lambda:shared.preserved_volumes(state,{'v':dict(Name='v',Options={})})):
            with self.assertRaises(ValueError):action()
    def test_replaced_identity_refuses_before_context_or_protected_reads(self):
        state=dict(phase='ready',identities={'containers':{'db':'old'}},engine={})
        with patch.object(r.p,'materialized'),patch.object(r.p,'private',return_value=json.dumps(state)),\
                patch.object(r,'identities',return_value={'containers':{'db':'replacement'}}),\
                patch.object(r,'context',side_effect=AssertionError('must short circuit')) as context,\
                patch.object(r,'preserved',side_effect=AssertionError('must short circuit')) as preserved:
            with self.assertRaisesRegex(ValueError,'replaced ownership'):r.owned()
        context.assert_not_called();preserved.assert_not_called()
    def test_engine_refuses_before_service_and_protected_reads(self):
        identities={'containers':{'db':'db-id'}};state=dict(phase='ready',identities=identities,engine={'name':'old'})
        with patch.object(r.p,'materialized'),patch.object(r.p,'private',return_value=json.dumps(state)),\
                patch.object(r,'identities',return_value=identities),patch.object(r,'context',return_value={'name':'new'}),\
                patch.object(r,'data',side_effect=AssertionError('no container read')) as data,\
                patch.object(r,'preserved') as preserved:
            with self.assertRaisesRegex(ValueError,'replaced ownership'):r.owned()
        data.assert_not_called();preserved.assert_not_called()
    def test_actual_cli_context_checks_still_precede_inventory(self):
        with patch.object(r,'command',return_value='foreign') as command,patch.object(r,'data') as data:
            with self.assertRaisesRegex(ValueError,'Docker context'):r.identities()
        self.assertEqual(command.call_args.args[0],['docker','context','show']);data.assert_not_called()
    def test_context_endpoint_is_not_implicitly_attested_by_api_projection(self):
        with patch.object(r,'command',return_value='orbstack'),\
                patch.object(r,'data',return_value=[{'Endpoints':{'docker':{'Host':'unix:///foreign'}}}]) as data:
            with self.assertRaisesRegex(ValueError,'Docker context'):r.identities()
        self.assertEqual(data.call_count,1)


if __name__=='__main__':unittest.main()
