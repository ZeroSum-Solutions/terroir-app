"""Single canonical future review launch contract; no provider call on import.

Ignored user settings are not claimed to disable managed/project settings.
Remaining fixed configuration sources must be absent, except the byte-pinned
repository MCP config whose three servers are disabled in every launch.
Credentials are never read.
Binary pins came from actual local file bytes, not installed package metadata.
"""
import hashlib
from pathlib import Path
import uuid

CODEX = '/opt/homebrew/bin/codex'
HOME = str(Path.home())  # bound once at import; a later environment change never reaches the child
CLAUDE = str(Path(HOME) / '.local/bin/claude')
CLAUDE_REAL = str(Path(HOME) / '.local/share/claude/versions/2.1.296')
NODE = str(Path(HOME) / '.nvm/versions/node/v24.18.0/bin/node')
LAUNCHER = '/opt/homebrew/lib/node_modules/@openai/codex/bin/codex.js'
PACKAGE = '/opt/homebrew/lib/node_modules/@openai/codex/package.json'
PLATFORM = '/opt/homebrew/lib/node_modules/@openai/codex/node_modules/@openai/codex-darwin-arm64'
NATIVE = PLATFORM + '/vendor/aarch64-apple-darwin/bin/codex'
PINS = {LAUNCHER: '61b0194f3bb6534439c8d26a3ed57d0805f84b884588b761795323eeb92fcf70',
        PACKAGE: '4c48deba216b641aa1f8229a9cc69f053d7798cde2d5d631b22bff7863012bbb',
        PLATFORM + '/package.json': 'a6eb0fcbf2c1cdb3f19971b9530a693da1971b556bc6c7e8e91fb96517abf014',
        NATIVE: '8238273076041e55beded03ba1d51e034f997b7d100b0642d36daf036620fe57',
        CLAUDE_REAL: 'c9b5341637becbd423ddffc5b254afb645682a3868cb708bbc6cc0e7bb419937',
        NODE: 'ee6fb0e015284d83a91e8ec5213f43a157f8a392b58555301682892ba928c04a'}
ROLES = {'opus_max': 'claude-opus-5-5', 'security': 'claude-sonnet-5-5',
         'typescript': 'claude-sonnet-5-5', 'database': 'claude-sonnet-5-5', 'design': 'claude-sonnet-5-5'}
PROJECT_CONFIG_SHA = 'b3d190e23f867d85dff661136991b13735cbcaec175b87f446d649106f50594b'
DISABLED_MCP = {
    'terroir_components': '{command="bash",args=["scripts/mcp/shadcn.sh"],enabled=false}',
    'terroir_21st': '{url="https://21st.dev/api/mcp",enabled=false}',
    'terroir_jev': '{command="bash",args=["scripts/mcp/launch.sh","jev"],enabled=false}',
}
CONTROLS = ['--restricted', '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}',
            '--setting-sources', '', '--tools', 'Read,Glob,Grep', '--no-session-persistence']


def install(contract):
    global c
    c = contract


def environment():
    return {'HOME': HOME, 'PATH': str(Path(NODE).parent) + ':/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin',
            'LANG': 'en_US.UTF-8', 'TERM': 'dumb', 'TMPDIR': '/tmp', 'DO_NOT_TRACK': '1', 'NEXT_TELEMETRY_DISABLED': '1'}


def prefix(criterion, kind):
    c.require(criterion in c.CRITERIA and kind in ROLES, 'unsupported review contract')
    return c.GOAL / 'reviews' / f'{criterion}.{kind}'


def argv(provider, criterion, kind, session, auth=False):
    base = prefix(criterion, kind)
    c.require(provider in {'codex', 'claude'} and (provider == 'claude' or kind != 'opus_max'), 'invalid reviewer provider')
    if provider == 'codex':
        c.require(not auth, 'Codex review does not run Claude auth')
        return [CODEX, 'exec', '--ignore-user-config', '--model', 'gpt-6.1-sol',
                '-c', 'model_provider="openai"', '-c', 'forced_login_method="chatgpt"',
                '-c', 'model_reasoning_effort="xhigh"', '-c', 'service_tier="priority"',
                *[arg for name, definition in DISABLED_MCP.items() for arg in ('-c', f'mcp_servers.{name}={definition}')],
                '--sandbox', 'read-only', '--ephemeral', '--json', '--output-last-message', str(base) + '.last-message.txt', '-']
    c.require(str(uuid.UUID(session)) == session, 'Claude requires canonical session UUID')
    if auth: return [CLAUDE, *CONTROLS, 'auth', 'status']
    return [CLAUDE, '-p', *CONTROLS, '--model', ROLES[kind], '--output-format', 'json', '--session-id', session]


def binary_identity(provider):
    paths = [LAUNCHER, PACKAGE, PLATFORM + '/package.json', NATIVE, NODE] if provider == 'codex' else [CLAUDE_REAL]
    expected = LAUNCHER if provider == 'codex' else CLAUDE_REAL
    c.require(str(Path(CODEX if provider == 'codex' else CLAUDE).resolve()) == expected, 'changed CLI resolution')
    c.require(not (Path(LAUNCHER).parent / 'node_modules/@openai/codex-darwin-arm64').exists(), 'native resolution shadow')
    facts = {}
    for path in paths:
        file = Path(path)
        c.require(str(file.resolve()) == path and file.is_file() and file.stat().st_nlink == 1, 'changed binary path/type')
        with file.open('rb') as stream: sha = hashlib.file_digest(stream, 'sha256').hexdigest()
        c.require(sha == PINS[path], 'binary change requires reviewed source update')
        facts[path] = sha
    return {'version': '0.162.0' if provider == 'codex' else '2.1.296', 'files': facts}


def config_constraints(provider):
    paths = []
    if provider == 'codex':
        for parent in [c.ROOT, *c.ROOT.parents]:
            if parent == Path(HOME): break  # user config is explicitly ignored
            paths.append(parent / '.codex/config.toml')
        paths += [Path('/etc/codex/config.toml'), Path('/etc/codex/requirements.toml'),
                  Path('/Library/Application Support/Codex/managed_config.toml'),
                  Path('/Library/Managed Preferences/com.openai.codex.plist')]
    else:
        paths = [Path('/Library/Application Support/ClaudeCode/managed-settings.json'),
                 Path('/Library/Application Support/ClaudeCode/managed-mcp.json'),
                 Path('/Library/Managed Preferences/com.anthropic.claude.plist')]
    result = []
    for path in paths:
        if provider == 'codex' and path == c.ROOT / '.codex/config.toml' and path.exists():
            c.require(not path.is_symlink(), 'linked repository review configuration')
            raw = c.regular(path, c.ROOT, limit=16384)
            sha = hashlib.sha256(raw).hexdigest()
            c.require(sha == PROJECT_CONFIG_SHA, 'unreviewed repository configuration bytes')
            result.append({'path': str(path), 'state': 'admitted_mcp_disabled', 'sha256': sha})
            continue
        c.require(not path.exists() and not path.is_symlink(), 'unadmitted applicable review configuration')
        result.append({'path': str(path), 'state': 'absent'})
    return result


def context(provider):
    return {'environment': environment(), 'cwd': str(c.ROOT), 'binary_identity': binary_identity(provider),
            'config_constraints': config_constraints(provider)}


def validate(launch, provider, criterion, kind, session, auth=False):
    c.require(launch.get('argv') == argv(provider, criterion, kind, session, auth), 'noncanonical review argv')
    expected = context(provider)
    c.require(all(launch.get(key) == value for key, value in expected.items())
              and 'environment_keys' not in launch, 'unbound actual review environment/binary/config')
    lane = 'Codex ChatGPT OAuth' if provider == 'codex' else 'Claude Max OAuth'
    c.require(launch.get('lane') == lane, 'incorrect launch-pinned OAuth lane')
    if provider == 'codex': c.require(launch.get('service_tier') == 'priority', 'incorrect launch-pinned service tier')
    return expected
