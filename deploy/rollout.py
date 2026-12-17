#!/usr/bin/python3 -I
"""Operator-installed QA Bot rollout. Never execute repository scripts as root."""
import io
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tarfile
import tempfile
import time

ROOT = Path('/opt/qa-bot')
RELEASES = ROOT / 'releases'
CURRENT = ROOT / 'current'
REPO = 'https://github.com/EneroPl/qa-bot.git'
SHA = re.compile('[a-f0-9]{40}')
SERVICE = 'qa-bot.service'
USER = 'qabotdeploy'


def run(*args, unprivileged=False, timeout=60):
    if unprivileged:
        args = ('/usr/sbin/runuser', '-u', USER, '--', *args)
    return subprocess.run(args, cwd='/', check=True, timeout=timeout, stdin=subprocess.DEVNULL,
                          stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                          env={'PATH': '/usr/sbin:/usr/bin:/sbin:/bin', 'LANG': 'C.UTF-8',
                               'GIT_TERMINAL_PROMPT': '0'}).stdout


def head():
    return run('git', 'ls-remote', '--exit-code', REPO, 'refs/heads/main',
               unprivileged=True).decode('ascii').split()[0]


def unpack(archive, dest):
    # Only regular files from the three runtime paths. No symlinks or git metadata.
    with tarfile.open(fileobj=io.BytesIO(archive), mode='r:') as tar:
        for entry in tar:
            if entry.isdir():
                continue
            name = Path(entry.name)
            if (not entry.isfile() or name.is_absolute() or '..' in name.parts
                    or not (name == Path('package.json') or name.parts[0] in ('src', 'web'))):
                raise ValueError('Unexpected repository file')
            target = dest / name
            target.parent.mkdir(parents=True, exist_ok=True)
            with tar.extractfile(entry) as src, target.open('xb') as output:
                shutil.copyfileobj(src, output)
    for path in ['src/index.js', 'web/open.js', 'web/report.js', 'web/report.css', 'package.json']:
        if not (dest / path).is_file():
            raise ValueError('Missing runtime file')


def prepare(revision):
    target = RELEASES / revision
    if target.exists():
        if target.is_symlink() or (target/'revision.env').read_text().strip() != 'QA_REVISION='+revision:
            raise ValueError('Inconsistent release')
        return target
    with tempfile.TemporaryDirectory(dir=RELEASES, prefix='.stage-') as temp:
        stage = Path(temp)
        stage.chmod(0o755)
        repo = stage / 'repo'
        repo.mkdir()
        shutil.chown(repo, USER, USER)
        run('git', 'clone', '--quiet', '--no-checkout', '--depth=1', '--branch=main',
            '--single-branch', '--no-tags', REPO, repo, unprivileged=True, timeout=100)
        if run('git', '-C', repo, 'rev-parse', 'HEAD', unprivileged=True).decode().strip() != revision:
            return None
        tree = stage / 'runtime'
        tree.mkdir()
        unpack(run('git', '-C', repo, 'archive', '--format=tar', revision, '--',
                   'package.json', 'src', 'web', unprivileged=True), tree)
        for script in tree.rglob('*.js'):
            run(ROOT/'node/bin/node', '--check', script, unprivileged=True, timeout=10)
        (tree/'revision.env').write_text('QA_REVISION='+revision+'\n', encoding='ascii')
        tree.rename(target)
    return target


def probe(revision):
    env = Path('/etc/qa-bot/production.env').read_text().splitlines()
    origin, = [line.split('=',1)[1] for line in env if line.startswith('QA_ORIGIN=')]
    if not re.fullmatch(r'https://[a-zA-Z0-9.-]+', origin):
        raise ValueError('Unexpected service origin')
    curl = ['curl', '-qsS', '--noproxy', '*', '--max-time', '3',
            '--resolve', origin[8:]+':443:127.0.0.1']
    end = time.monotonic() + 75
    while time.monotonic() < end:
        try:
            info = json.loads(run(*curl, '-f', origin+'/qa-bot/healthz'))
            # The first installed version predates the Telegram readiness flag.
            if (info.get('service') == 'qa-bot' and info.get('revision') == revision
                    and info.get('ok') is True and info.get('telegram', True) is True):
                denied = run(*curl, '-o', '/dev/null', '-w', '%{http_code}',
                             '-H', 'Authorization: Bearer qa_invalid', origin+'/api/reports')
                if denied == b'401':
                    return
        except (subprocess.SubprocessError, ValueError, AttributeError):
            pass
        time.sleep(1)
    raise RuntimeError('QA Bot startup or HTTPS verification failed')


def switch(target):
    link = ROOT / 'current.next'
    link.unlink(missing_ok=True)
    link.symlink_to(target)
    os.replace(link, CURRENT)
    run('systemctl', 'restart', SERVICE, timeout=100)
    probe(target.name)


def rollout(revision):
    previous = CURRENT.resolve(strict=True)
    if previous.parent != RELEASES or not SHA.fullmatch(previous.name):
        raise ValueError('Unexpected current release')
    if revision != head():
        return 'superseded'
    if previous.name == revision:
        probe(revision)
        return 'current'
    target = prepare(revision)
    if not target or head() != revision:
        return 'superseded'
    try:
        switch(target)
    except BaseException:
        print('Restoring previous QA Bot release', flush=True)
        switch(previous)
        raise
    for old in RELEASES.iterdir():
        if (old not in (target, previous) and SHA.fullmatch(old.name)
                and old.is_dir() and not old.is_symlink()):
            shutil.rmtree(old, ignore_errors=True)
    return 'activated'


def parse_request(raw):
    match = re.fullmatch(r'deploy ([a-f0-9]{40})', raw)
    if not match:
        raise ValueError('Only deploy <SHA> is allowed')
    return match[1]


if __name__ == '__main__':
    import fcntl
    revision = parse_request(sys.stdin.read(64))
    if os.getuid() != 0:
        sys.exit('Must run through the installed deployment command')
    os.umask(0o022)
    with open('/run/qa-bot-rollout.lock', 'a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        print(rollout(revision), flush=True)
