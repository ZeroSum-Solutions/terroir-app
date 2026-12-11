"""Synthetic system-column rows; no database or actual observation claims."""
import witness_test_fixtures as fx


def sysattrs(raw):
    for oid,name,length,byval in [(26,'tid',6,False),(27,'xid',4,True),(28,'cid',4,True),(29,'oid',4,True)]:
        if not any(row['oid']==oid for row in fx.select(raw,'pg_type')):
            fx.add(raw,'pg_type',oid=oid,typname=name,typnamespace=11,typowner=1,typlen=length,typbyval=byval,typtype='b',typisdefined=True,typinput=30,typoutput=30)
    for rel in fx.select(raw,'pg_class'):
        if rel['relkind'] not in {'r','m','S','t'}:continue
        for number,name,typ in [(-1,'ctid',26),(-2,'xmin',27),(-3,'cmin',28),(-4,'xmax',27),(-5,'cmax',28),(-6,'tableoid',29)]:
            if any(row['attrelid']==rel['oid'] and row['attnum']==number for row in fx.select(raw,'pg_attribute')):continue
            row=fx.attribute(raw,rel['oid'],number,name,typ)
            row.update(attlen=6 if typ==26 else 4,attbyval=typ!=26,attnotnull=True,attislocal=True)
    return raw
