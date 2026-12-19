#!/usr/bin/env python3
"""Foreground-only preview bound to verified five-plays Auth/DB/Storage identity.

Runs for at most 30 minutes; no daemon, inherited provider, dotenv or port override.
An explicit --jev-synthetic opt-in resolves only TypeSafe through normal ZS Vault
after owned target validation; its key stays in the private child environment.
Do not leave the parent call unattended beyond its explicit duration.
"""
import fcntl
import importlib.util
import json
import os
from pathlib import Path
import secrets
import signal
import socket
import stat
import subprocess
import sys
import time

spec = importlib.util.spec_from_file_location('runtime', Path(__file__).with_name('five-plays-run.py'))
r = importlib.util.module_from_spec(spec)
spec.loader.exec_module(r)
p = r.p


def enable_synthetic_jev(env):
    """Only the owner-admitted provider is loaded, never inherited or published."""
    helper = os.environ.get('TERROIR_SECRET_HELPER', '')  # credential helper executable, set by the owner
    if not os.path.isabs(helper):
        raise ValueError('TERROIR_SECRET_HELPER must name the credential helper by absolute path')
    token = r.command([helper, 'get', 'typesafe_api_key', '--field', 'value'], timeout=20).strip()
    if not token or len(token) > 8192 or any(char.isspace() for char in token):
        raise ValueError('TypeSafe credential lookup returned no usable token; value withheld')
    env['TYPESAFE_API_KEY'] = token


def preview_arguments(argv):
    if len(argv) not in (1, 2, 3):
        raise ValueError('Use [duration] [--jev-synthetic] only')
    if len(argv) == 3 and argv[2] != '--jev-synthetic':
        raise ValueError('Only --jev-synthetic is admitted as a provider opt-in')
    duration = int(argv[1]) if len(argv) >= 2 else 600
    return duration, len(argv) == 3


def main(duration, jev_synthetic=False):
    if not 30 <= duration <= 1800:
        raise ValueError('Preview duration must be 30..1800 seconds')
    def stop(_signal, _frame):
        # Preparation helpers reap their owned children when interrupted.
        raise KeyboardInterrupt()
    for sig in PREVIEW_SIGNALS:
        signal.signal(sig, stop)
    p.validate()
    if any(p.ROOT.glob('.env*')) and any(not x.name.endswith('.example') for x in p.ROOT.glob('.env*')):
        raise ValueError('REFUSING runtime dotenv files')
    r.owned()
    secret = p.WORK / 'status.json'
    info = secret.lstat()
    if stat.S_IMODE(info.st_mode) != 0o600:
        raise ValueError('REFUSING nonprivate local status')
    status = json.loads(p.regular(secret))
    if status.get('API_URL') != p.API or status.get('DB_URL') != p.DB:
        raise ValueError('REFUSING preview target drift')
    key = status.get('PUBLISHABLE_KEY') or status.get('ANON_KEY')
    if not isinstance(key, str) or not key or not status.get('SERVICE_ROLE_KEY'):
        raise ValueError('REFUSING incomplete local credentials')
    with socket.socket() as sock:
        sock.bind(('127.0.0.1', 3120))
    env = {key: os.environ[key] for key in
           ("PATH", "HOME", "LANG", "TMPDIR", "NEXT_TELEMETRY_DISABLED", "DO_NOT_TRACK")
           if key in os.environ}
    env.update(NEXT_PUBLIC_SUPABASE_URL=p.API,
               NEXT_PUBLIC_SUPABASE_AUTH_COOKIE_NAME='sb-' + p.PROJECT + '-auth-token',
               NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=key,
               SUPABASE_SERVICE_ROLE_KEY=status['SERVICE_ROLE_KEY'],
               NEXT_PUBLIC_APP_URL=p.APP,
               ACTIVE_RESTAURANT_COOKIE_SECRET=secrets.token_hex(32))
    if jev_synthetic:
        enable_synthetic_jev(env)
    run_owned_preview(['corepack', 'pnpm@10.34.1', 'exec', 'next', 'dev',
                       '--hostname', '127.0.0.1', '--port', '3120'],
                      cwd=p.ROOT, env=env, duration=duration,
                      report=lambda child: print(json.dumps({
                          'project': p.PROJECT, 'app': p.APP, 'child_pid': child.pid,
                          'duration_seconds': duration,
                          'provider': 'jev_synthetic' if jev_synthetic else 'disabled'
                      }), flush=True))


PREVIEW_SIGNALS = (signal.SIGTERM, signal.SIGINT, signal.SIGHUP)


def close_owned_group(child):
    """Caller retains nonraising handlers throughout entry and group cleanup."""
    _reap_owned_group(child)


def _reap_owned_group(child):
    try:
        os.killpg(child.pid, signal.SIGTERM)
    except ProcessLookupError:
        pass
    try:
        child.wait(timeout=10)
    except subprocess.TimeoutExpired:
        try:
            os.killpg(child.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
        child.wait(timeout=5)
    for _ in range(50):
        try:
            os.killpg(child.pid, 0)
        except ProcessLookupError:
            break
        time.sleep(0.1)
    else:
        try:
            os.killpg(child.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
        time.sleep(0.2)
    # Group existence is stronger proof than parent exit; never claim shutdown prematurely.
    try:
        os.killpg(child.pid, 0)
    except ProcessLookupError:
        pass
    else:
        raise RuntimeError('Owned preview descendants remain; investigate before handoff')


def run_owned_preview(command, *, cwd, env, duration, report):
    """Keep nonraising signal handlers from acquisition through verified cleanup."""
    child = None
    received = []
    previous_handlers = {sig: signal.getsignal(sig) for sig in PREVIEW_SIGNALS}
    def stop(sig, _frame):
        # Never raise asynchronously, including before cleanup's first instruction.
        if not received:
            received.append(sig)
    deadline = time.monotonic() + duration
    try:
        for sig in PREVIEW_SIGNALS:
            signal.signal(sig, stop)
        # No blocked mask is inherited by the child. Signals only update the flag.
        child = subprocess.Popen(command, cwd=cwd, env=env, start_new_session=True)
        if not received:
            report(child)
        while not received:
            result = child.poll()
            if result is not None:
                if result:
                    raise RuntimeError(f'Preview exited {result}')
                break
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                print('Preview duration reached; closing owned process group', flush=True)
                break
            time.sleep(min(0.1, remaining))
    finally:
        try:
            if child is not None:
                close_owned_group(child)
        finally:
            # Handlers are restored only after cleanup, never before entering it.
            for sig, handler in previous_handlers.items():
                signal.signal(sig, handler)
    print('Owned preview process group absent', flush=True)
    if received:
        raise KeyboardInterrupt()



if __name__ == '__main__':
    with (p.ROOT / '.tmp/five-plays-a3-preview.lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        main(*preview_arguments(sys.argv))
