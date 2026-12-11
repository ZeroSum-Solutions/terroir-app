"""Pure, fail-closed replay of a completed isolated PRESENT witness attempt.

Trusted inputs come from root's fresh original observer and clean committed source
reader, never from the record being admitted. This module never executes a command,
opens a runtime manifest, or treats a retained PASS as proof. Missing root launch,
shutdown, history or legacy integration is a source refusal, not a waiver.
"""
import importlib
from pathlib import Path
import witness_protocol as p
import witness_profile as profile
import witness_commands as commands
import witness_receipts as receipts
import witness_egress as egress
import witness_docker as docker
import witness_original as original
import witness_present_layout as present
import witness_proof_phases as phases
import witness_proof_catalogs as catalogs

SOURCE_FILES = ('scripts/local/next-ten/witness_proof.py',
 'scripts/local/next-ten/witness_proof_v2.py','scripts/local/next-ten/witness_proof_catalogs_v2.py',
 *phases.SOURCE_FILES,*catalogs.SOURCE_FILES)
MODULES = ('witness_protocol','witness_profile','witness_commands','witness_receipts',
 'witness_egress','witness_docker','witness_docker_native','witness_docker_transport',
 'witness_framing','witness_process','witness_bootstrap','witness_capture',
 'witness_runtime','witness_original','witness_launch','witness_shutdown','witness_legacy',
 'witness_broker','witness_broker_program','witness_broker_quarantine',
 'witness_root_runtime')


def _modules():
    try: return {name:importlib.import_module(name) for name in MODULES}
    except ImportError: raise p.ProtocolError('SOURCE') from None


def source_names():
    modules = _modules()
    names = set((*SOURCE_FILES,*catalogs.validator_names(),*commands.UP_PATHS,*commands.DOWN_PATHS))
    for module in modules.values():
        p.require(type(module.SOURCE_FILES) is tuple and bool(module.SOURCE_FILES), 'SOURCE')
        names.update(module.SOURCE_FILES)
    for name in names: p._source_path(name)
    return names


def _trusted(expected, binding):
    p.exact(expected, ('identities','protected','preservation'))
    spec = original.validate_spec(expected['preservation'])
    p.require(type(expected['identities']) is dict and bool(expected['identities']), 'IDENTITY')
    protected = expected['protected']; p.exact(protected, ('ids','containers','networks','volumes'))
    p.exact(protected['ids'], ('containers','networks','volumes'))
    for key in ('containers','networks','volumes'):
        ids = protected['ids'][key]
        p.require(type(ids) is list and ids == sorted(set(ids)) and bool(ids)
                  and type(protected[key]) is dict and set(protected[key]) == set(ids), 'IDENTITY')
    p.require(binding['installed_identity_sha256'] == p.digest(p.canonical(expected['identities']))
              == spec['identities_sha256']
              and binding['protected_inventory_sha256'] == p.digest(p.canonical(protected)), 'BINDING')
    return spec, frozenset(item for group in protected['ids'].values() for item in group)


def _json(raw):
    # Use the same bounded duplicate/nonfinite decoder without an open record
    # schema. The exact role-specific envelope is checked at each call site.
    import json
    p.require(type(raw) is bytes and 0 < len(raw) <= p.MAX_BYTES, 'LIMIT')
    try: result = json.loads(raw,object_pairs_hook=p._pairs,parse_constant=p._nonfinite)
    except (ValueError,UnicodeError,RecursionError): raise p.ProtocolError('JSON_INVALID') from None
    p.json_value(result); return result


def _gateway(value, *, binding, protected, reader, not_before, not_after):
    p.exact(value, ('version','binding','events','jobs','ledger_sha256'))
    p.require(type(value['version']) is int and value['version'] == 1, 'TYPE')
    p.validate_binding(value['binding'], binding)
    p.require(type(value['events']) is list and type(value['jobs']) is list, 'TYPE')
    refs = value['events'] + value['jobs']
    for ref in refs:p.validate_record('ArtifactRef',ref)
    p.require(len({ref['path'] for ref in refs}) == len(refs), 'PATH')
    events = [p.decode(reader(ref),'GatewayEvent') for ref in value['events']]
    jobs = [p.decode(reader(ref),'JobEvidence') for ref in value['jobs']]
    p.require(all(receipts.instant(not_before) <= receipts.instant(event['at'])
                  <= receipts.instant(not_after) for event in events), 'VALUE')
    result = docker.validate_ledger(events,jobs,binding=binding,protected=protected,
                                   profile=profile.fixed_profile(),reader=reader)
    p.require(result['ledger_sha256'] == value['ledger_sha256'], 'HASH')
    return events,jobs,result['ledger_sha256']


def _resources(value, *, binding, protected, source_hashes, inventory, events, jobs, root,reader,source_reader):
    p.exact(value, ('version','binding','ids','target_identity','installed_identity',
                    'source_pins','staged_foundation'))
    p.require(type(value['version']) is int and value['version'] == 1, 'TYPE')
    return _resource_body(value,binding=binding,protected=protected,source_hashes=source_hashes,
        inventory=inventory,events=events,jobs=jobs,root=root,reader=reader,source_reader=source_reader)


def _resource_body(value, *, binding, protected, source_hashes, inventory, events, jobs, root,reader,source_reader):
    p.validate_binding(value['binding'], binding)
    ids = p.validate_resources(value['ids'], protected=protected)
    p.require(value['source_pins'] == source_hashes, 'SOURCE')
    staged=value['staged_foundation']
    p.require(type(staged) is list and len(staged) == 123, 'SOURCE')
    paths=set()
    for i,(row,expected) in enumerate(zip(staged,inventory['foundation']),1):
        p.exact(row, ('path','sha256','before','after'))
        p.require({key:row[key] for key in ('path','sha256')} == expected, 'SOURCE')
        source=source_reader(expected['path']);p.require(p.digest(source) == expected['sha256'], 'SOURCE')
        for stage in ('before','after'):
            ref=p.validate_record('ArtifactRef',row[stage])
            p.require(ref['path'] == str(root/p.ARTIFACT_NAMES[f'staged:{stage}:{i}'])
                      and ref['path'] not in paths and reader(ref) == source, 'SOURCE')
            paths.add(ref['path'])
    db = [event['resource_id'] for event in events if event['endpoint_id'] == 'create'
          and event['observation']['facts'].get('role') == 'db']
    p.require(db == [ids['db_container']] and [job['container_id'] for job in jobs] == ids['jobs']
              and all(job['network_id'] == ids['network'] for job in jobs), 'IDENTITY')
    networks = {event['resource_id'] for event in events if event['endpoint_id'] == 'network'}
    p.require(networks == {ids['network']}, 'IDENTITY')
    return ids


def _identity(ref, *, installed, replay):
    value, streams = replay.command(ref,
        phase_id='INSTALLED_IDENTITY' if installed else 'BOOTSTRAP_IDENTITY',
        command_id='installed-identity' if installed else 'witness-identity',
        argv=commands.installed_psql_argv() if installed else commands.psql_argv(read_only=True),
        stdin=commands.IDENTITY_SQL,seconds=profile.READBACK_SECONDS,
        prefix='phase:'+('INSTALLED_IDENTITY' if installed else 'BOOTSTRAP_IDENTITY'))
    actual = commands.identity_result(streams['stdout'])
    p.require(actual == (replay.installed if installed else replay.witness), 'IDENTITY')
    return value


def _original(value, *, stage, expected, spec, replay, checker, identity_ref):
    p.exact(value, ('version','binding','stage','catalog','identity','preservation','recipe','observation'))
    p.require(type(value['version']) is int and value['version'] == 1 and value['stage'] == stage, 'VALUE')
    p.validate_binding(value['binding'],replay.binding)
    p.require(value['identity'] == identity_ref and value['recipe'] == spec, 'IDENTITY')
    observation = value['observation']; p.exact(observation, ('preservation','protected','identities'))
    preservation = {'journal_sha256':spec['journal_sha256'],'identities_sha256':spec['identities_sha256'],
                    'protected_sha256':p.digest(p.canonical(expected['protected']))}
    p.require(observation == {'preservation':preservation,'protected':expected['protected'],
                              'identities':expected['identities']}, 'IDENTITY')
    receipt, streams = replay.command(value['preservation'],phase_id=stage,
        command_id='installed-preservation',argv=commands.installed_psql_argv(),
        stdin=original.preservation_input(spec,target=replay.installed),seconds=profile.READBACK_SECONDS,
        prefix='capture:'+stage+':preservation')
    result = original.preservation_result(streams['stdout'],spec=spec)
    checker.capture(value['catalog'],stage)
    return result,receipt


def _history(flat, replay):
    outputs = []
    for phase in ('FOUNDATION_HISTORY','FINAL_HISTORY'):
        items = [item for item in flat if item['id'] == phase]
        p.require(len(items) == 1, 'SHAPE')
        _, streams = replay.command(items[0]['command'],phase_id=phase,command_id='witness-history',
            argv=commands.psql_argv(read_only=True),stdin=commands.history_input(target=replay.witness),
            seconds=profile.READBACK_SECONDS,prefix='phase:'+phase)
        result = commands.history_result(streams['stdout'])
        outputs.append((result,streams['stdout']))
    p.require(outputs[0] == outputs[1], 'HASH')


def _chronology(flat, *, replay, checker, migration_phases, identity_refs, originals, workers):
    """Every authenticated command occurs once, with exact source metadata."""
    p.require(type(flat) is list and 1 <= len(flat) <= 512, 'SHAPE')
    p.require(type(workers) is list and len(workers) == len(flat), 'SHAPE')
    p.require(len({value['command']['path'] for value in flat}) == len(flat)
              and {value['command']['path'] for value in flat} == replay.used, 'SOURCE')
    mutations = {phase['command']['path']:phase for phase in migration_phases}
    capture_by_command = {entry[0]['command_receipt']['path']:(stage,entry)
                          for stage,entry in checker.captures.items()}
    expected = [('INSTALLED_IDENTITY','installed-identity'),('I0','installed-preservation'),('I0','installed-catalog'),
                ('FOUNDATION123','native-bootstrap'),('BOOTSTRAP_IDENTITY','witness-identity')]
    expected.append(('FOUNDATION123','witness-catalog'))
    expected.append(('FOUNDATION_HISTORY','witness-history'))
    boundaries = {'U1_0163':'UP12','U1_0168':'UP5','D1_0164':'DOWN5','D1_0152':'DOWN12','U2_0168':'REAPPLY5'}
    for phase in phases.STANDARD_PHASES:
        expected.extend(((phase,'witness-migration'),(phase,'witness-catalog')))
        if phase in boundaries: expected.append((boundaries[phase],'witness-catalog'))
    expected.append(('FINAL_READBACK','witness-catalog'))
    for phase in p.PRESENT_PHASE_IDS: expected.extend(((phase,'witness-migration'),(phase,'witness-catalog')))
    expected.extend((('PRESENT_READBACK','witness-catalog'),('FINAL_HISTORY','witness-history'),
                     ('I1','installed-preservation'),('I1','installed-catalog')))
    actual = []; last = None
    for seq,item in enumerate(flat,1):
        p.validate_record('Phase',item)
        ref,receipt,_ = replay.commands[item['command']['path']]
        p.require(item['command'] == ref and item['id'] == receipt['phase_id']
                  and item['input'] == receipt['stdin'], 'SOURCE')
        worker = workers[seq-1]
        p.require(worker['seq'] == seq and worker['phase_id'] == receipt['phase_id']
                  and worker['command_id'] == receipt['command_id']
                  and worker['pid'] == receipt['worker_pid']
                  and worker['pgid'] == receipt['worker_pgid']
                  and worker['actual_exit'] == receipt['worker_exit']
                  and worker['observation'] == receipt['observation'], 'IDENTITY')
        actual.append((receipt['phase_id'],receipt['command_id']))
        if ref['path'] in mutations: p.require(item == mutations[ref['path']], 'SOURCE')
        else:
            p.require(item['direction'] == 'READBACK' and item['migrations'] == [] and item['jobs'] == [], 'SOURCE')
            capture = capture_by_command.get(ref['path'])
            p.require(item['catalogs'] == ([] if capture is None else [capture[1][2]]), 'SOURCE')
        if last is not None: p.require(receipts.instant(last) <= receipts.instant(receipt['started_at']), 'VALUE')
        last = receipt['completed_at']
    p.require(actual == expected, 'SOURCE')
    # The raw input/source program is selected before formal I0, and the original
    # target cannot be aliased through a second identity or command reference.
    p.require(len(identity_refs) == 2 and len(originals) == 2, 'IDENTITY')


def replay(record, *, root, expected_source, expected_installed, expected_legacy, source_reader,
           route):
    """Return only after all actual evidence and independent comparisons replay.

    expected_source/installed/legacy are trusted root observations. An artifact
    does not select them. Root must authenticate the current committed tree and
    live original manifest under its leases before calling this pure function.
    """
    p.enum(route, ('PRESENTLAYOUTCONFORMANCE',))
    record = p.validate_record('ConformanceRecord',record)
    p.require(record['source'] == p.validate_record('Source',expected_source), 'SOURCE')
    egress.attempt_root(root); p.validate_root(root)
    reader = lambda ref:p.read_ref(ref,root=root,limit=p.MAX_BYTES)
    modules = _modules(); names = source_names()
    p.require(callable(source_reader), 'TYPE')
    source_bytes = {name:source_reader(name) for name in names}
    p.require(all(type(raw) is bytes for raw in source_bytes.values()), 'SOURCE')
    source_hashes = {name:p.digest(raw) for name,raw in source_bytes.items()}
    fixed_source = lambda path:source_bytes[path] if path in source_bytes else p.require(False,'SOURCE')
    inventory = profile.validate_source(expected_source,reader=fixed_source)
    p.require(record['migrations'] == inventory['foundation']+inventory['canonical']+inventory['extensions'], 'SOURCE')
    index = p.decode(reader(record['captured_application']),'AttemptIndex')
    binding = index['binding'];p.require(binding['source'] == expected_source, 'BINDING')
    spec, protected = _trusted(expected_installed,binding)
    p.require(record['installed_identities'] == expected_installed['identities'], 'IDENTITY')
    p.require(binding['profile_sha256'] == inventory['profile_sha256']
              and binding['manifest_sha256'] == inventory['manifest_sha256'], 'BINDING')
    p.require(index['status'] == 'PASS' and type(index['controller_exit']) is int and index['controller_exit'] == 0, 'VALUE')
    for field in ('installed_before','installed_after','comparison'):
        p.require(record[field] == index[field], 'HASH')
    profile.validate_profile(_json(reader(index['profile'])))
    for field in ('protected_before','protected_after'):
        p.require(_json(reader(index[field])) == expected_installed['protected'], 'IDENTITY')
    launch = _json(reader(index['controller_launch']))
    modules['witness_launch'].validate_launch(launch,binding=binding,root=root,source_reader=fixed_source)
    p.require(reader(launch['policy']) == egress.policy(root)
              and reader(launch['program']) == fixed_source(present.PROGRAM_PATH), 'SOURCE')
    wait = _json(reader(index['controller_wait']))
    modules['witness_launch'].validate_wait(wait,launch_ref=index['controller_launch'],launch=launch,reader=reader)
    p.require(type(wait['actual_exit']) is int and wait['actual_exit'] == index['controller_exit'] == 0, 'VALUE')
    modules['witness_legacy'].validate_legacy(_json(reader(record['legacy_provenance'])),expected=expected_legacy,reader=reader)
    events,jobs,ledger = _gateway(_json(reader(index['gateway'])),binding=binding,protected=protected,reader=reader,
                                not_before=launch['started_at'],not_after=wait['completed_at'])
    resources = _json(reader(index['resources']))
    ids = _resources(resources,binding=binding,protected=protected,source_hashes=source_hashes,
        inventory=inventory,events=events,jobs=jobs,root=root,reader=reader,source_reader=fixed_source)
    p.require(record['rehearsal_identities'] == ids, 'IDENTITY')
    targets = []
    for key in ('target_identity','installed_identity'):
        receipt = p.decode(reader(resources[key]),'CommandReceipt')
        targets.append(commands.identity_result(reader(receipt['stdout'])))
    replayed = phases.Replay(binding=binding,root=root,reader=reader,source_reader=fixed_source,
        ledger_sha256=ledger,started_at=launch['started_at'],completed_at=wait['completed_at'],
        witness_target=targets[0],installed_target=targets[1])
    _identity(resources['installed_identity'],installed=True,replay=replayed)
    _identity(resources['target_identity'],installed=False,replay=replayed)
    flat = [p.decode(reader(ref),'Phase') for ref in index['phases']]
    p.require(all(ref['path'] == str(root/p.ARTIFACT_NAMES['phase-record:'+str(i+1)])
                  for i,ref in enumerate(index['phases'])), 'PATH')
    mutation_records = [item for item in flat if item['direction'] in ('FOUNDATION','UP','DOWN')]
    gateway = _json(reader(index['gateway']))
    coverage = replayed.migrations(mutation_records,inventory=inventory,jobs=gateway['jobs'])
    _history(flat,replayed)
    before,after = (_json(reader(record[key])) for key in ('installed_before','installed_after'))
    i0record = p.decode(reader(before['catalog']),'CatalogCapture')
    server = p.decode(reader(i0record['raw_catalog']),'RawCatalog')['server']
    checker = catalogs.Catalogs(replayed,resources=ids,installed=expected_installed['identities'],
                               expected_server=server,source_hashes=source_hashes)
    results = [_original(value,stage=stage,expected=expected_installed,spec=spec,replay=replayed,
                         checker=checker,identity_ref=resources['installed_identity'])
               for stage,value in (('I0',before),('I1',after))]
    p.require(results[0][0] == results[1][0], 'HASH')
    p.require(receipts.instant(launch['program_selected_at']) <= receipts.instant(results[0][1]['started_at']), 'SOURCE')
    rehearsal = _json(reader(record['rehearsal_catalog']))
    comparison = checker.recompute(rehearsal,comparison_ref=record['comparison'])
    pe = p.decode(reader(rehearsal['present_layout']),'PresentLayoutEvidence')
    p.require(pe['program'] == launch['program'], 'SOURCE')
    _chronology(flat,replay=replayed,checker=checker,migration_phases=mutation_records,
                identity_refs=(resources['installed_identity'],resources['target_identity']),
                originals=(before,after),workers=wait['workers'])
    bootstrap = next(value for _,value,_ in replayed.commands.values()
                     if value['command_id'] == 'native-bootstrap')
    p.require(all(receipts.instant(checker.captures['I0'][3]['completed_at'])
                  <= receipts.instant(event['at']) <= receipts.instant(bootstrap['completed_at'])
                  for event in events), 'VALUE')
    modules['witness_shutdown'].validate_shutdown(_json(reader(index['shutdown'])),binding=binding,
        resources=ids,protected=expected_installed['protected'],reader=reader,
        not_before=replayed.commands[flat[-1]['command']['path']][1]['completed_at'],
        not_after=wait['completed_at'])
    return {'record':record,'coverage':coverage,'comparison':comparison}


def assemble(index_ref, *, rehearsal_catalog_ref, legacy_ref, root, expected_source,
             expected_installed, expected_legacy, source_reader, route):
    """Construct a record only through the same complete replay used by admission.

    Root alone durably writes/admits the returned record after an independently
    observed outer wait. This function neither executes nor supplies such a wait.
    """
    egress.attempt_root(root);p.validate_root(root)
    reader=lambda ref:p.read_ref(ref,root=root,limit=p.MAX_BYTES)
    index=p.decode(reader(index_ref),'AttemptIndex')
    inventory=profile.validate_source(expected_source,reader=source_reader)
    resources=_json(reader(index['resources']))
    record={'version':1,'kind':'next-ten-witness-schema-conformance','source':expected_source,
        'migrations':inventory['foundation']+inventory['canonical']+inventory['extensions'],
        'installed_identities':expected_installed['identities'],'rehearsal_identities':resources['ids'],
        'captured_application':index_ref,'installed_before':index['installed_before'],
        'installed_after':index['installed_after'],'rehearsal_catalog':rehearsal_catalog_ref,
        'comparison':index['comparison'],'legacy_provenance':legacy_ref}
    record=p.validate_record('ConformanceRecord',record)
    replay(record,root=root,expected_source=expected_source,expected_installed=expected_installed,
           expected_legacy=expected_legacy,source_reader=source_reader,route=route)
    return record


def replay_v2(record, **trusted):
    from witness_proof_v2 import replay_v2 as verify
    return verify(record,**trusted)


def assemble_v2(index_ref, **trusted):
    from witness_proof_v2 import assemble_v2 as construct
    return construct(index_ref,**trusted)
