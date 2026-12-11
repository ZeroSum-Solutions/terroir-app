"""Fixed migration coverage and command replay. Pure; never launches a process."""
import witness_protocol as p
import witness_profile as profile
import witness_commands as commands
import witness_egress as egress
import witness_receipts as receipts

SOURCE_FILES = ('scripts/local/next-ten/witness_proof_phases.py',)
STANDARD_PHASES = (tuple(f'U1_{n:04}' for n in range(152, 169))
                   + tuple(f'D1_{n:04}' for n in range(168, 151, -1))
                   + tuple(f'U2_{n:04}' for n in range(152, 169)))
MIGRATION_PHASES = ('FOUNDATION123', *STANDARD_PHASES, *p.PRESENT_PHASE_IDS)


def specifications(inventory):
    """224 source applications; foundation123 has one directly waited native job.

    The native job plus101 manual clients is102 command receipts, not224
    fabricated child processes. The123 source files are proved by exact staging,
    genuine history and the native job; never manually inserted CLI history.
    """
    p.exact(inventory, ('source','profile_sha256','manifest_sha256','source_files',
                        'foundation','canonical','extensions','downs'))
    up = inventory['canonical'] + inventory['extensions']
    p.require(len(inventory['foundation']) == 123 and len(up) == 17
              and len(inventory['downs']) == 17, 'SOURCE')
    hashes = {x['path']: x['sha256'] for x in [*up, *inventory['downs']]}
    result = [('FOUNDATION123', 'FOUNDATION', inventory['foundation'])]
    for phase in (*STANDARD_PHASES, *p.PRESENT_PHASE_IDS):
        path = commands.MUTATIONS[phase]
        p.require(path in hashes, 'SOURCE')
        result.append((phase, 'DOWN' if '_D_' in phase or phase.startswith('D1_')
                       else 'UP', [{'path':path,'sha256':hashes[path]}]))
    p.require(sum(len(item[2]) for item in result) == 224, 'SOURCE')
    return result


class Replay:
    """One bound reader/window; all expectations derive from source builders.

    reader must be a strict private-root ArtifactRef reader. source_reader is
    restricted by the outer proof to the fixed committed dependency inventory.
    Neither callback may execute a command or obtain a different target.
    """
    RECEIPT_SCHEMA = 'CommandReceipt'
    OBSERVATION_SCHEMA = 'CommandObservation'

    def __init__(self, *, binding, root, reader, source_reader, ledger_sha256,
                 started_at, completed_at, witness_target, installed_target):
        self.binding = p.validate_record('Binding', binding)
        egress.attempt_root(root)
        p.require(callable(reader) and callable(source_reader), 'TYPE')
        p.require(type(witness_target) is commands.Target
                  and type(installed_target) is commands.Target
                  and witness_target != installed_target, 'IDENTITY')
        p.hex_value(ledger_sha256)
        p.require(receipts.instant(started_at) < receipts.instant(completed_at)
                  and (receipts.instant(completed_at)-receipts.instant(started_at)).total_seconds()
                  <= profile.ATTEMPT_SECONDS, 'LIMIT')
        self.root, self.reader, self.source_reader = root, reader, source_reader
        self.ledger = ledger_sha256
        self.start, self.end = started_at, completed_at
        self.witness, self.installed = witness_target, installed_target
        self.used = set()
        self.commands = {}

    def command(self, ref, *, phase_id, command_id, argv, stdin, seconds, prefix):
        """Read and verify a receipt once. Reuse requires explicit same reference."""
        p.validate_record('ArtifactRef', ref)
        suffix = 'receipt' if prefix.startswith('capture:') else 'receipt.json'
        p.require(prefix+':'+suffix in p.ARTIFACT_NAMES
                  and ref['path'] == str(self.root/p.ARTIFACT_NAMES[prefix+':'+suffix]), 'PATH')
        p.require(ref['path'] not in self.used, 'PATH')
        raw = self.reader(ref)
        p.require(p.digest(raw) == ref['sha256'], 'HASH')
        value = p.decode(raw, self.RECEIPT_SCHEMA)
        for field in ('stdout','stderr','observation'):
            p.require(value[field]['path'] == str(self.root/p.ARTIFACT_NAMES[prefix+':'+field]), 'PATH')
        if value['stdin'] is not None:
            p.require(value['stdin']['path'] == str(self.root/p.ARTIFACT_NAMES[prefix+':input']), 'PATH')
        observation = p.decode(self.reader(value['observation']),self.OBSERVATION_SCHEMA)
        p.require(observation['control']['path'] == str(self.root/p.ARTIFACT_NAMES[prefix+':control']), 'PATH')
        early = ((phase_id == 'INSTALLED_IDENTITY' and command_id == 'installed-identity')
                 or (phase_id == 'I0' and command_id in ('installed-catalog','installed-preservation')))
        streams = self._successful(value, binding=self.binding,
            phase_id=phase_id, command_id=command_id, argv=argv, stdin=stdin,
            reader=self.reader, ledger_sha256=p.digest(b'') if early else self.ledger, not_before=self.start,
            not_after=self.end, seconds=seconds)
        self.used.add(ref['path'])
        self.commands[ref['path']] = (ref, value, self._retain_streams(streams))
        return value, streams

    def _retain_streams(self,streams):return streams

    def _successful(self, value, **expected):
        return receipts.successful_command(value, **expected)

    def migrations(self, phases, *, inventory, jobs):
        """Requires the complete ordered migration subset, with no placeholders."""
        p.require(type(phases) is list and len(phases) == 102, 'SHAPE')
        p.require(type(jobs) is list and len(jobs) == 2, 'SHAPE')
        expected = specifications(inventory)
        hashes = {x['path']:x['sha256'] for x in
                  [*inventory['canonical'], *inventory['extensions'], *inventory['downs']]}
        previous = None
        for supplied, (phase, direction, migrations) in zip(phases, expected):
            supplied = p.validate_record('Phase', supplied)
            p.require(supplied['id'] == phase and supplied['direction'] == direction
                      and supplied['migrations'] == migrations, 'SOURCE')
            p.require(supplied['jobs'] == (jobs if phase == 'FOUNDATION123' else []), 'SOURCE')
            p.require(supplied['catalogs'] == [], 'SOURCE')
            if phase == 'FOUNDATION123':
                argv, stdin = egress.native_argv(self.root), None
                command_id, seconds = 'native-bootstrap', profile.BOOTSTRAP_SECONDS
            else:
                argv = commands.psql_argv(read_only=False)
                stdin = commands.mutation_input(phase, target=self.witness,
                    reader=self.source_reader, source_hashes=hashes)
                command_id, seconds = 'witness-migration', profile.PHASE_SECONDS
            value, _ = self.command(supplied['command'], phase_id=phase,
                command_id=command_id, argv=argv, stdin=stdin, seconds=seconds,prefix='phase:'+phase)
            p.require(supplied['input'] == value['stdin'], 'SOURCE')
            if previous is not None:
                p.require(receipts.instant(previous) <= receipts.instant(value['started_at']), 'VALUE')
            previous = value['completed_at']
        return {'migration_applications':224, 'migration_commands':102,
                'source_coverage':inventory['foundation']+inventory['canonical']+inventory['extensions']}


class ReplayV2(Replay):
    """Explicit trusted epoch and retained bytes; never a v1 record conversion."""
    RECEIPT_SCHEMA = 'CommandReceiptV2'
    OBSERVATION_SCHEMA = 'CommandObservationV2'

    def __init__(self, *, expected_epoch, binding, root, reader, source_reader,
                 ledger_sha256, started_at, completed_at, witness_target, installed_target):
        import witness_engine as engine
        p.enum(expected_epoch, ('prefixture','ready'))
        engine.validate_reader(source_reader,expected_source=binding['source'])
        before=source_reader.parent_before
        p.require(before['epoch'] == expected_epoch and before['binding'] == binding, 'BINDING')
        super().__init__(binding=binding,root=root,reader=reader,source_reader=source_reader,
            ledger_sha256=ledger_sha256,started_at=started_at,completed_at=completed_at,
            witness_target=witness_target,installed_target=installed_target)
        self.epoch=expected_epoch

    def _retain_streams(self,streams):
        # Caller consumes this command only; the 219-command index retains refs.
        return None

    def _successful(self, value, **expected):
        return receipts.successful_command_v2(value,expected_epoch=self.epoch,**expected)


def standard_stages():
    stages = ['W123']
    milestones = {'U1_0163':'W163','U1_0168':'W168_U1',
                  'D1_0164':'W163_D5','D1_0152':'W123_D12','U2_0168':'W168_U2'}
    for phase in STANDARD_PHASES:
        stages.append('W_' + phase)
        if phase in milestones: stages.append(milestones[phase])
    return (*stages, 'W168_U2_READBACK')


def capture_phase(stage):
    if stage in ('I0','I1'): return stage
    if stage == 'W123': return 'FOUNDATION123'
    if stage == 'W168_U2_READBACK': return 'FINAL_READBACK'
    if stage == 'W_PRESENT_READBACK': return 'PRESENT_READBACK'
    milestones = {'W163':'UP12','W168_U1':'UP5','W163_D5':'DOWN5',
                  'W123_D12':'DOWN12','W168_U2':'REAPPLY5'}
    if stage in milestones: return milestones[stage]
    p.require(stage in {'W_'+x for x in (*STANDARD_PHASES,*p.PRESENT_PHASE_IDS)}, 'SOURCE')
    return stage[2:]
