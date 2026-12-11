"""Pinned CPython in-place sort of a Source-created output vector only."""
import sys
import witness_protocol as p
from witness_semantic import fragment_bytes
from witness_semantic_budget import MAX_LIST

SOURCE_FILES=('scripts/local/next-ten/witness_semantic_sort.py',)
PYTHON_PIN=('cpython',(3,14,6))
WORKSPACE_FACTOR=2


def _cached_key(record):return record._encoding


class Output:
    def __init__(self,ledger):
        self._ledger=ledger;self._scope=ledger.index_scope('output')
        self._records=None;self._sorted=False;self._emitted=False
        self._scope._workspace(1);self._scope._storage.append(self)
        self._records=ledger.sequence()
    def append(self,record):
        if self._sorted or self._emitted or len(self._records)>=MAX_LIST:self._ledger.abort()
        self._scope._workspace(1);self._records.append(record)
    def __iter__(self):return iter(self._records)
    def sort(self):
        ledger=self._ledger;ledger.check()
        p.require((sys.implementation.name,sys.version_info[:3])==PYTHON_PIN,'PROFILE')
        if self._sorted or self._emitted:ledger.abort()
        # All encodings/guards finish before list.sort gets its nonallocating key.
        for record in self._records:
            key=fragment_bytes(record,ledger,key=True)
            p.require(_cached_key(record) is key,'IDENTITY')
        with ledger.index_scope('sort_workspace') as workspace:
            workspace._workspace(WORKSPACE_FACTOR*len(self._records))
            try:list.sort(self._records,key=_cached_key)
            except BaseException:ledger.poisoned=True;raise
        self._sorted=True
    def emit(self):
        if not self._sorted or self._emitted:self._ledger.abort()
        result=self._records.seal();self._records=None;self._emitted=True;return result
    def _clear(self):
        if self._records is not None:list.clear(self._records);self._records=None
    def _count(self):return 0 if self._records is None else len(self._records)
    def close(self):self._scope.close()
