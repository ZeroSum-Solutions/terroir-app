"""Actual retained-tar config closure checks with synthetic public bytes only."""
from copy import deepcopy
import importlib.util
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
import witness_disposal_config as c
import witness_disposal_metadata as m
import witness_disposal_namespace as n
import witness_protocol as p


def load(name):
    spec=importlib.util.spec_from_file_location('config_data_'+name.replace('.','_'),Path(__file__).with_name(name))
    module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module);return module


model=load('witness_disposal_namespace.test.py');metadata=load('witness_disposal_metadata.test.py')
MAIN='/etc/postgresql/postgresql.conf'
ARGV=('/usr/lib/postgresql/17/bin/postgres','-D','/etc/postgresql')
CONFIG=(model.CONFIG+b"data_directory='/var/lib/postgresql/data'\nhba_file='/etc/postgresql/pg_hba.conf'\n")


def inputs(folder,*,main=CONFIG,root=(),cluster=(),argv=ARGV):
    raws=model.sources()
    raws[0]=model.edits(raws[0],{MAIN.lstrip('/'):('file',main)},list(root))
    raws[1]=model.edits(raws[1],{},[('data/postmaster.opts','file',c.opts_bytes(argv)),*cluster])
    return n.Namespace(model.packages(folder,raws))


def runtime():return m.parse(p.canonical(metadata.value()),expected_target=m.c.Target('123'))['vault']


class Config(unittest.TestCase):
    def run_derive(self,**kwargs):
        with tempfile.TemporaryDirectory() as name:
            return c.derive(inputs(Path(name),**kwargs),expected_argv=ARGV,runtime=runtime())
    def test_complete_default_closure_corroborates_actual_opts_and_runtime(self):
        result=self.run_derive()
        self.assertEqual(result['files'][0]['sha256'],p.digest(CONFIG))
        self.assertEqual(result['missing_optional'],[n.PGDATA+'/postgresql.auto.conf'])
        self.assertEqual(result['assignments'],[{'path':MAIN,'line':1,'value_matches':True}])
        self.assertEqual(result['postmaster_opts']['sha256'],p.digest(c.opts_bytes(ARGV)))
    def test_actual_shape_override_selectors_are_corroborated_not_treated_as_hidden(self):
        observed=metadata.value()
        for row in observed['vault']['selectors'].values():row.update(source='override',sourcefile=None,sourceline=None)
        actual=m.parse(p.canonical(observed),expected_target=m.c.Target('123'))['vault']
        with tempfile.TemporaryDirectory() as name:
            result=c.derive(inputs(Path(name)),expected_argv=ARGV,runtime=actual)
        self.assertEqual(result['config_file'],MAIN);self.assertEqual(result['data_directory'],n.PGDATA)
    def test_configuration_file_selectors_join_exact_winning_assignment_and_line(self):
        r=runtime()
        for key,number in (('data_directory',2),('hba_file',3)):
            r['selectors'][key].update(source='configuration file',sourcefile=MAIN,sourceline=number)
        with tempfile.TemporaryDirectory() as name:
            self.assertEqual(c.derive(inputs(Path(name)),expected_argv=ARGV,runtime=r)['hba_file'],m.SELECTOR_PATHS['hba_file'])
            for key in ('data_directory','hba_file','config_file'):
                for path,line in (('/foreign.conf',999),(MAIN,999)):
                    bad=deepcopy(r);bad['selectors'][key].update(source='configuration file',sourcefile=path,sourceline=line)
                    with self.subTest(key=key,path=path,line=line),self.assertRaises(p.ProtocolError):
                        c.derive(inputs(Path(name)),expected_argv=ARGV,runtime=bad)
    def test_selector_provenance_tracks_auto_and_included_last_assignment_not_old_main(self):
        included="data_directory='/var/lib/postgresql/data'\nhba_file='/etc/postgresql/pg_hba.conf'\n".encode()
        main=CONFIG+b"include 'selectors.conf'\n"
        for extra,cluster,path in (([('etc/postgresql/selectors.conf','file',included)],[],MAIN.rsplit('/',1)[0]+'/selectors.conf'),
            ([],[('data/postgresql.auto.conf','file',included)],n.PGDATA+'/postgresql.auto.conf')):
            with tempfile.TemporaryDirectory() as name:
                space=inputs(Path(name),main=main if extra else CONFIG,root=extra,cluster=cluster)
                r=runtime()
                for key,number in (('data_directory',1),('hba_file',2)):
                    r['selectors'][key].update(source='configuration file',sourcefile=path,sourceline=number)
                self.assertEqual(c.derive(space,expected_argv=ARGV,runtime=r)['data_directory'],n.PGDATA)
                r['selectors']['hba_file'].update(sourcefile=MAIN,sourceline=3)
                with self.assertRaises(p.ProtocolError):c.derive(space,expected_argv=ARGV,runtime=r)

    def test_pg17_line_optional_equals_comments_quote_escape_case_and_octal(self):
        cases={"INCLUDE 'a.conf' # x":('include','a.conf'),
          "vault.getkey_script='a''b'":('vault.getkey_script',"a'b"),
          r"key = 'a\141\t\n\q'":('key','aa\t\nq'),
          'port = 5432':('port','5432'),"key='a#b' # outside":('key','a#b')}
        for text,expected in cases.items():self.assertEqual(c.line(text),expected)
        for text in ("key='physical\nnewline'", "key='unterminated",'key=\n',
          "key='x' garbage",'key = \\',"key='\\000'","key='\\377'",'våult.key=x','key-name=x'):
            with self.subTest(text=text),self.assertRaises(p.ProtocolError):c.line(text)
    def test_relative_includes_casefold_byte_sorted_directory_and_auto_precedence(self):
        main=CONFIG+b"INCLUDE_IF_EXISTS 'missing.conf'\ninclude_dir 'conf.d'\n"
        root=[('etc/postgresql/conf.d','directory',None),
          ('etc/postgresql/conf.d/z.conf','file',b"unrelated='z'\n"),
          ('etc/postgresql/conf.d/A.conf','file',b"unrelated='A'\n"),
          ('etc/postgresql/conf.d/.hidden.conf','file',b'invalid!'),
          ('etc/postgresql/conf.d/no.txt','file',b'invalid!'),
          ('etc/postgresql/conf.d/sub.conf','directory',None)]
        with tempfile.TemporaryDirectory() as name:
            space=inputs(Path(name),main=main,root=root,cluster=[('data/postgresql.auto.conf','file',model.CONFIG)])
            r=runtime();r['runtime'].update(sourcefile=n.PGDATA+'/postgresql.auto.conf',sourceline=1)
            result=c.derive(space,expected_argv=ARGV,runtime=r)
        self.assertEqual([Path(row['path']).name for row in result['files']],
          ['postgresql.conf','A.conf','z.conf','postgresql.auto.conf'])
        self.assertIn('/etc/postgresql/missing.conf',result['missing_optional'])
    def test_depth_10_supported_11_cycles_and_required_missing_refuse(self):
        def chain(count):
            return [('etc/postgresql/f'+str(i)+'.conf','file',
              (b"include 'f"+str(i+1).encode()+b".conf'\n") if i<count else b"unrelated='end'\n")
              for i in range(1,count+1)]
        self.run_derive(main=CONFIG+b"include 'f1.conf'\n",root=chain(10))
        for main,root in ((CONFIG+b"include 'f1.conf'\n",chain(11)),
          (CONFIG+b"include 'postgresql.conf'\n",()),(CONFIG+b"include 'missing'\n",()),
          (CONFIG+b"include '../outside.conf'\n",())):
            with self.assertRaises(p.ProtocolError):self.run_derive(main=main,root=root)
    def test_actual_two_mib_config_reads_complete_and_per_file_budget_refuses(self):
        large=CONFIG+b'#'+b'x'*(2*1024**2)
        result=self.run_derive(main=large)
        self.assertEqual(result['files'][0]['bytes'],len(large));self.assertEqual(result['files'][0]['sha256'],p.digest(large))
        with tempfile.TemporaryDirectory() as name:
            space=inputs(Path(name),main=large)
            with self.assertRaises(p.ProtocolError):space.read_config(MAIN,remaining=len(large)-1)
        with patch.object(c,'MAX_FILE',len(CONFIG)-1):
            with self.assertRaises(p.ProtocolError):self.run_derive()
        with patch.object(c,'MAX_TOTAL',len(CONFIG)-1):
            with self.assertRaises(p.ProtocolError):self.run_derive()
    def test_combined_selected_budget_and_after_inventory_file_mutation_refuse(self):
        with tempfile.TemporaryDirectory() as name:
            extra=b"unrelated='value'\n"
            space=inputs(Path(name),main=CONFIG+b"include 'f.conf'\n",
              root=[('etc/postgresql/f.conf','file',extra)])
            # Main and child each fit, but the actual selected reader must
            # reject the child before allocation when cumulative budget ends.
            with patch.object(c,'MAX_TOTAL',len(CONFIG)+len(b"include 'f.conf'\n")+len(extra)-1):
                with self.assertRaises(p.ProtocolError):c.derive(space,expected_argv=ARGV,runtime=runtime())
        with tempfile.TemporaryDirectory() as name:
            space=inputs(Path(name));archive=space.layers[0][1]
            archive.index[MAIN]['sha256']='0'*64
            with self.assertRaises(p.ProtocolError):c.derive(space,expected_argv=ARGV,runtime=runtime())
    def test_argv_unknown_option_foreign_opts_and_runtime_source_line_mismatch_refuse(self):
        for args in (ARGV+('-c','vault.getkey_script=/foreign'),ARGV+('-p','5432'),
          (ARGV[0],'-D','/other'),(ARGV[0],'-D','/etc/postgresql','-c','config_file=/other')):
            with tempfile.TemporaryDirectory() as name:
                space=inputs(Path(name),argv=args)
                with self.assertRaises(p.ProtocolError):c.derive(space,expected_argv=ARGV,runtime=runtime())
        for mutate in (lambda r:r['runtime'].update(sourceline=2),
          lambda r:r['runtime'].update(sourcefile='/foreign'),lambda r:r['runtime'].update(pending_restart=True),
          lambda r:r['selectors']['data_directory'].update(value='/foreign')):
            with tempfile.TemporaryDirectory() as name:
                space=inputs(Path(name));r=runtime();mutate(r)
                with self.assertRaises(p.ProtocolError):c.derive(space,expected_argv=ARGV,runtime=r)
        for argv in ((ARGV[0],'-D','a"b'),(ARGV[0],'-D','a\\b')):
            with self.assertRaises(p.ProtocolError):c.opts_bytes(argv)
    def test_foreign_target_alias_other_vault_key_and_file_count_refuse(self):
        for extra in (b"vault.getkey_script='/foreign'\n",b"vault.alternate='x'\n"):
            with self.assertRaises(p.ProtocolError):self.run_derive(main=CONFIG+extra)
        with patch.object(c,'MAX_FILES',1):
            with self.assertRaises(p.ProtocolError):self.run_derive(main=CONFIG+b"include 'f.conf'\n",
              root=[('etc/postgresql/f.conf','file',b"x=1\n")])
    def test_command_line_provider_is_explicit_and_not_a_missing_file_inference(self):
        argv=ARGV+('-c','vault.getkey_script='+c.SCRIPT)
        with tempfile.TemporaryDirectory() as name:
            space=inputs(Path(name),main=CONFIG.replace(model.CONFIG,b''),argv=argv)
            r=runtime();r['runtime'].update(source='command line',sourcefile=None,sourceline=None)
            result=c.derive(space,expected_argv=argv,runtime=r)
        self.assertEqual(result['assignments'],[])


if __name__=='__main__':unittest.main()
