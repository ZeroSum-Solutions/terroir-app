"""Fixed preview observation under a genuine browser scope; no bootstrap cap."""
import hashlib
import os
import time
import bootstrap as b
import schema_admission as schema

SOURCE_FILES=('scripts/local/next-ten/browser_preview.py',)


def observe(manifest,*,scope):
    schema.validate_scope(scope,purpose='browser')
    b.c.budget(scope.deadline)
    deadline=min(time.monotonic()+30,scope.deadline)
    scope.guard_metadata(deadline=deadline)
    b.require(manifest['source']==scope.source and manifest['identities']==scope.identities,
        'browser preview scope binding')
    state=b.r.owned(deadline=deadline)
    b.require(state['identities']==scope.identities,'browser preview identities')
    value,fixed=b.preview_evidence(scope.source,time.time(),deadline=deadline)
    fixed.update({b.c.MANIFEST:b.c.regular(b.c.MANIFEST,b.c.GOAL,True,deadline=deadline),
        b.r.STATE:b.c.regular(b.r.STATE,b.p.ROOT,True,deadline=deadline)})

    def guard():
        b.c.budget(deadline);scope.guard_metadata(deadline=deadline)
        b.p.materialized(deadline=deadline)
        b.require(b.r.owned(deadline=deadline)==state,'browser preview owned identity changed')
        for path,raw in fixed.items():
            b.c.budget(deadline)
            base=b.c.GOAL if path.is_relative_to(b.c.GOAL) else b.p.ROOT
            b.require(b.c.regular(path,base,True,deadline=deadline)==raw,'browser preview fixed provenance changed')
        b.c.budget(deadline)

    def command(args):
        guard()
        try:return b.r.command(args,timeout=20,deadline=deadline)
        finally:guard()

    def pgid(pid):
        b.c.budget(deadline);value=os.getpgid(pid);b.c.budget(deadline);return value

    pid,group=value['child_pid'],value['child_pgid']
    raw=command(['/bin/ps','-p',str(pid),'-o','pid=,pgid=,lstart=,stat=,comm='])
    b.process_row(raw,pid,group,value['started_at'])
    b.require(pgid(pid)==group,'browser preview process group changed')
    raw=command(['/usr/sbin/lsof','-nP','-iTCP:3130','-sTCP:LISTEN','-Fpn'])
    b.listeners(raw,group,pgid)
    guard();result=hashlib.sha256(b.f.encoded(value)).hexdigest()
    b.c.budget(deadline);return result
