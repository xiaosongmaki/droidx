import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

test('plain droid switches profiles without exporting secrets or restarting the shell', async () => {
  const home = await mkdtemp(join(tmpdir(), 'droidx-test-'));
  try {
    const config = join(home, '.config/droidx/profiles.json');
    await mkdir(join(home, '.config/droidx'), { recursive: true });
    await writeFile(config, JSON.stringify({ profiles: ['faye', 'ken', 'missing'], settings: { weeklyWeight: 0.6 } }));
    const bin = join(home, 'bin');
    await mkdir(bin);
    const cli = resolve('dist/cli.js');
    const loader = resolve('tests/keytar-loader.mjs');
    const quote = value => `'${value.replaceAll("'", "'\\''")}'`;
    await writeFile(join(bin, 'droidx'), `#!/bin/sh\nexec ${quote(process.execPath)} --loader ${quote(loader)} ${quote(cli)} "$@"\n`, { mode: 0o700 });
    await writeFile(join(bin, 'droid'), `#!/bin/sh\nprintf '%s\\n' "key=$FACTORY_API_KEY" "$@"\n`, { mode: 0o700 });
    const env = { ...process.env, HOME: home, PATH: `${bin}:${process.env.PATH}`, FACTORY_API_KEY: 'original-key' };
    const run = args => spawnSync(process.execPath, ['--loader', loader, cli, ...args], { env, encoding: 'utf8' });
    const shell = spawnSync('bash', ['--noprofile', '--norc', '-c', `
      eval "$(droidx shell-init)"
      droidx use faye && droid exec 'two words' &&
      droidx use ken && droid --version &&
      droidx use --clear && droid &&
      printf 'parent=%s\\n' "$FACTORY_API_KEY"
    `], { env, encoding: 'utf8' });
    assert.equal(shell.status, 0, shell.stderr);
    assert.match(shell.stdout, /key=test-key-faye\nexec\ntwo words\n/);
    assert.match(shell.stdout, /key=test-key-ken\n--version\n/);
    assert.match(shell.stdout, /key=original-key\nparent=original-key/);
    assert.equal(run(['use', 'unknown']).status, 1);
    assert.equal(run(['use', 'missing']).status, 1);
    assert.equal(run(['use', 'ken', '--clear']).status, 1);
    assert.equal(run(['use', 'ken']).status, 0);
    assert.equal(run(['use']).stdout.trim(), 'ken');
    assert.equal(run(['remove', 'ken']).status, 1);
    const saved = JSON.parse(await readFile(config, 'utf8'));
    assert.equal(saved.defaultProfile, 'ken');
    assert.equal(saved.settings.weeklyWeight, 0.6);
    assert.ok(!JSON.stringify(saved).includes('test-key'));
    assert.equal(run(['run-default', '--', 'other-command']).status, 1);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});
