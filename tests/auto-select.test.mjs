import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

async function withTestEnv(limitsByKey, fn) {
  const home = await mkdtemp(join(tmpdir(), 'droidx-auto-test-'));
  try {
    await mkdir(join(home, '.config/droidx'), { recursive: true });
    await writeFile(
      join(home, '.config/droidx/profiles.json'),
      JSON.stringify({ profiles: ['faye', 'ken'], settings: { weeklyWeight: 0.6, timeSensitivity: 3 } }),
    );
    const bin = join(home, 'bin');
    await mkdir(bin);
    await writeFile(
      join(bin, 'droid'),
      `#!/bin/sh\nprintf '{"key":"%s","args":"%s"}\\n' "$FACTORY_API_KEY" "$*"\n`,
      { mode: 0o700 },
    );
    const fetchMock = join(home, 'mock-fetch.mjs');
    await writeFile(
      fetchMock,
      `const map = JSON.parse(process.env.DROIDX_MOCK_LIMITS || '{}');
globalThis.fetch = async (_url, init = {}) => {
  const auth = init.headers?.Authorization || init.headers?.authorization || '';
  const key = String(auth).replace(/^Bearer\\s+/, '');
  const body = map[key];
  if (!body) return new Response('unauthorized', { status: 401 });
  return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
};
`,
    );

    const cli = resolve('dist/cli.js');
    const loader = resolve('tests/keytar-loader.mjs');
    const env = {
      ...process.env,
      HOME: home,
      PATH: `${bin}:${process.env.PATH}`,
      DROIDX_MOCK_LIMITS: JSON.stringify(limitsByKey),
    };
    const run = (args) =>
      spawnSync(process.execPath, ['--loader', loader, '--import', fetchMock, cli, ...args], {
        env,
        encoding: 'utf8',
      });
    await fn(run);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
}

function makeLimits({ fiveHourUsed, weeklyUsed, monthlyUsed, weeklySecLeft, monthlySecLeft }) {
  return {
    usesTokenRateLimitsBilling: true,
    limits: {
      standard: {
        fiveHour: { usedPercent: fiveHourUsed, windowEnd: null, secondsRemaining: 10_000 },
        weekly: { usedPercent: weeklyUsed, windowEnd: null, secondsRemaining: weeklySecLeft },
        monthly: { usedPercent: monthlyUsed, windowEnd: null, secondsRemaining: monthlySecLeft },
      },
    },
  };
}

test('skips profiles with exhausted weekly quota and keeps stdout clean for ACP', async () => {
  const limits = {
    // faye: 5h=100%, weekly=0% (exhausted), monthly=26% near expiry (would score high without weekly gate)
    'test-key-faye': makeLimits({
      fiveHourUsed: 0,
      weeklyUsed: 100,
      monthlyUsed: 74,
      weeklySecLeft: 86_400,
      monthlySecLeft: 86_400,
    }),
    // ken: freshly reset windows (low urgency, but usable)
    'test-key-ken': makeLimits({
      fiveHourUsed: 0,
      weeklyUsed: 0,
      monthlyUsed: 0,
      weeklySecLeft: 7 * 86_400,
      monthlySecLeft: 30 * 86_400,
    }),
  };

  await withTestEnv(limits, async (run) => {
    const acp = run(['--', 'droid', 'exec', '--output-format', 'acp-daemon']);
    assert.equal(acp.status, 0, acp.stderr);
    // stdout must contain ONLY droid's output (no "Using ..." banner)
    assert.equal(acp.stdout.trim(), '{"key":"test-key-ken","args":"exec --output-format acp-daemon"}');
    assert.match(acp.stderr, /Using "ken"/);

    // --dry-run preserves stdout summary
    const dry = run(['--dry-run']);
    assert.equal(dry.status, 0, dry.stderr);
    assert.match(dry.stdout, /Using "ken"/);
    assert.match(dry.stdout, /\(dry run — not launching droid\)/);

    // status marks faye as unavailable (-) and recommends ken
    const status = run(['status']);
    assert.equal(status.status, 0, status.stderr);
    assert.match(status.stdout, /★ Recommended: ken/);
    assert.match(status.stdout, /faye\s+.*0\/100 \(0%\).*\s-\s*$/m);
  });
});

test('skips profiles with exhausted monthly quota', async () => {
  const limits = {
    'test-key-faye': makeLimits({
      fiveHourUsed: 0,
      weeklyUsed: 20,
      monthlyUsed: 100,
      weeklySecLeft: 3_600,
      monthlySecLeft: 86_400,
    }),
    'test-key-ken': makeLimits({
      fiveHourUsed: 0,
      weeklyUsed: 0,
      monthlyUsed: 0,
      weeklySecLeft: 7 * 86_400,
      monthlySecLeft: 30 * 86_400,
    }),
  };

  await withTestEnv(limits, async (run) => {
    const res = run(['--dry-run']);
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stdout, /Using "ken"/);
  });
});
