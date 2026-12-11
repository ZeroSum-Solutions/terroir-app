"""Immutable retained witness data type; only the fixed store loader fills it."""
import json
import witness_protocol as p

SOURCE_FILES=('scripts/local/next-ten/witness_registered.py',)


class RegisteredWitness:
    __slots__=('_root','_facts','_reader')

    def __new__(cls,*_args,**_kwargs):
        raise p.ProtocolError('UNSUPPORTED')

    def __setattr__(self,_name,_value):
        raise p.ProtocolError('UNSUPPORTED')

    @property
    def root(self):return self._root
    @property
    def source_reader(self):return self._reader
    def _field(self,name):return json.loads(self._facts)[name]
    @property
    def expected_source(self):return self._field('expected_source')
    @property
    def expected_installed(self):return self._field('expected_installed')
    @property
    def expected_legacy(self):return self._field('expected_legacy')
    @property
    def record_ref(self):return self._field('record_ref')
    @property
    def record(self):return self._field('record')
    @property
    def before_ref(self):return self._field('before_ref')
    @property
    def published_ref(self):return self._field('published_ref')
    @property
    def checkpoint_ref(self):return self._field('checkpoint_ref')

