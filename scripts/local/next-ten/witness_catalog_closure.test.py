"""Mechanical pinned-root contract; pure synthetic policy, not SQL execution."""
from pathlib import Path
import re
import unittest
import witness_fields as f

SQL=Path(__file__).with_name('witness_catalog.sql').read_text()


class PinnedCatalogTests(unittest.TestCase):
    def test_exact_primary_join_and_original_root_union_are_source_owned(self):
        pinned=SQL.split('pinned_roots(classid,objid) AS (',1)[1].split('),\nroots(',1)[0]
        plain=re.sub(r'/\*.*?\*/','',pinned,flags=re.S)
        self.assertIn('c.oid=b.classid AND c.relname=b.catalog',plain)
        self.assertIn('b.objid>0 AND b.objid<12000',plain)
        self.assertIn("b.classid<>'pg_database'::regclass::oid",plain)
        self.assertRegex(plain,r"b.classid='pg_namespace'::regclass::oid\s+AND b.objid=2200")
        self.assertNotIn("nspname='public'",plain)
        self.assertIn('SELECT DISTINCT classid,objid FROM base WHERE seed AND objid<>0\n UNION SELECT classid,objid FROM pinned_roots',SQL)
        self.assertIn('UNION SELECT e.refclassid,e.refobjid FROM needed n JOIN edges e USING(classid,objid) WHERE e.refobjid<>0',SQL)

    def test_pinned_exceptions_boundary_and_metadata_subjects(self):
        # REL_17_6 IsPinnedObject: immutable bootstrap identities, never names.
        def eligible(cat,class_catalog,oid):
            return cat==class_catalog and 0<oid<12000 and cat!='pg_database' and not(cat=='pg_namespace' and oid==2200)
        for oid,want in ((0,False),(1,True),(11999,True),(12000,False)):
            self.assertEqual(eligible('pg_proc','pg_proc',oid),want)
        self.assertFalse(eligible('pg_database','pg_database',1))
        self.assertFalse(eligible('pg_namespace','pg_namespace',2200))
        self.assertTrue(eligible('pg_namespace','pg_namespace',5000))
        self.assertFalse(eligible('pg_description','pg_proc',10))
        self.assertFalse(eligible('pg_depend','pg_class',10))
        self.assertNotIn('pg_largeobject',f.FIELDS)
        self.assertNotIn('pg_largeobject_metadata',f.FIELDS)
        self.assertEqual(len(f.FIELDS),38)

    def test_bootstrap_public_exception_does_not_depend_on_renamed_public(self):
        pinned=SQL.split('pinned_roots(classid,objid) AS (',1)[1].split('),\nroots(',1)[0]
        self.assertIn('b.objid=2200',pinned)
        self.assertNotIn('SELECT oid FROM pg_namespace',pinned)
        # Existing five-scope security roots remain independent of this exception.
        self.assertIn("t.nspname IN ('auth','public','scope_internal','stock_internal','storage')",SQL)
        self.assertNotIn('LIMIT ',pinned.upper())


if __name__=='__main__':unittest.main()
