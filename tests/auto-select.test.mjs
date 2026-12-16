import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';

async function withTestEnv(limitsByKey, fn, options = {}) {
  const home = await mkdtemp(join(tmpdir(), 'droidx-auto-test-'));
  try {
    await mkdir(join(home, '.config/droidx'), { recursive: true });
    await writeFile(
      join(home, '.config/droidx/profiles.json'),
      JSON.stringify({
        profiles: options.profiles ?? ['faye', 'ken'],
        settings: options.settings ?? { weeklyWeight: 0.6, timeSensitivity: 3 },
      }),
    );
    const bin = join(home, 'bin');
    await mkdir(bin);
    await writeFile(
      join(bin, 'droid'),
      options.droidScript ?? `#!/bin/sh\nprintf '{"key":"%s","args":"%s"}\\n' "$FACTORY_API_KEY" "$*"\n`,
      { mode: 0o700 },
    );
    const fetchMock = join(home, 'mock-fetch.mjs');
    await writeFile(
      fetchMock,
      `const map = JSON.parse(process.env.DROIDX_MOCK_LIMITS || '{}');
const delays = JSON.parse(process.env.DROIDX_MOCK_DELAYS || '{}');
globalThis.fetch = async (_url, init = {}) => {
  const auth = init.headers?.Authorization || init.headers?.authorization || '';
  const key = String(auth).replace(/^Bearer\\s+/, '');
  if (delays[key]) await new Promise((r) => setTimeout(r, delays[key]));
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
      DROIDX_MOCK_DELAYS: JSON.stringify(options.delays ?? {}),
    };
    const run = (args) =>
      spawnSync(process.execPath, ['--loader', loader, '--import', fetchMock, cli, ...args], {
        env,
        encoding: 'utf8',
      });
    await fn(run, { home, cli, loader, fetchMock, env });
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

test('100% unused profiles tie-break deterministically regardless of fetch latency', async () => {
  const unused = {
    usesTokenRateLimitsBilling: true,
    limits: {
      standard: {
        fiveHour: { usedPercent: 0, windowEnd: null, secondsRemaining: null },
        weekly: { usedPercent: 0, windowEnd: null, secondsRemaining: null },
        monthly: { usedPercent: 0, windowEnd: null, secondsRemaining: null },
      },
    },
  };

  // Delay ken so faye finishes first, then delay faye so ken finishes first:
  // in both cases alphabetical tie-breaker must pick "faye" (equal urgency and 5h).
  for (const delays of [{ 'test-key-ken': 40 }, { 'test-key-faye': 40 }]) {
    await withTestEnv(
      { 'test-key-faye': unused, 'test-key-ken': unused },
      async (run) => {
        const res = run(['--dry-run']);
        assert.equal(res.status, 0, res.stderr);
        assert.match(res.stdout, /Using "faye"/);
      },
      { delays },
    );
  }
});

test('prioritizes 100% unstarted profile over active profile to start its reset clock, then yields back once started', async () => {
  const activeKen = makeLimits({
    fiveHourUsed: 1,
    weeklyUsed: 59,
    monthlyUsed: 1,
    weeklySecLeft: 4 * 86_400 + 20 * 3_600,
    monthlySecLeft: 28 * 86_400 + 20 * 3_600,
  });
  const unstartedFaye = {
    usesTokenRateLimitsBilling: true,
    limits: {
      standard: {
        fiveHour: { usedPercent: 0, windowEnd: null, secondsRemaining: null },
        weekly: { usedPercent: 0, windowEnd: null, secondsRemaining: null },
        monthly: { usedPercent: 0, windowEnd: null, secondsRemaining: null },
      },
    },
  };

  // Before faye is used (reset_at === null), auto-select picks faye to kick off its cycle.
  await withTestEnv(
    { 'test-key-faye': unstartedFaye, 'test-key-ken': activeKen },
    async (run) => {
      const dry = run(['--dry-run']);
      assert.equal(dry.status, 0, dry.stderr);
      assert.match(dry.stdout, /Using "faye"/);

      const status = run(['status']);
      assert.equal(status.status, 0, status.stderr);
      assert.match(status.stdout, /★ Recommended: faye/);
    },
  );

  // Once faye's window has started (99% remaining, ~7d left), auto-select yields back to ken.
  const justStartedFaye = makeLimits({
    fiveHourUsed: 1,
    weeklyUsed: 1,
    monthlyUsed: 1,
    weeklySecLeft: 7 * 86_400 - 60,
    monthlySecLeft: 30 * 86_400 - 60,
  });
  await withTestEnv(
    { 'test-key-faye': justStartedFaye, 'test-key-ken': activeKen },
    async (run) => {
      const dry = run(['--dry-run']);
      assert.equal(dry.status, 0, dry.stderr);
      assert.match(dry.stdout, /Using "ken"/);
    },
  );
});

test('gates exhausted 5h quota even when min-5h is 0, handles invalid reset_at and 5-hour-only profiles', async () => {
  const limits = {
    'test-key-faye': [
      { window: '5-hour', limit: 100, remaining: 0, reset_at: '2026-12-14T15:00:00.000Z' },
      { window: 'weekly', limit: 100, remaining: 90, reset_at: 'not-a-date' },
    ],
    'test-key-ken': [
      { window: '5-hour', limit: 100, remaining: 80, reset_at: 'not-a-date' },
    ],
  };

  await withTestEnv(
    limits,
    async (run) => {
      const res = run(['--dry-run']);
      assert.equal(res.status, 0, res.stderr);
      assert.match(res.stdout, /Using "ken"/);
    },
    { settings: { min5hPct: 0, weeklyWeight: 0.6, timeSensitivity: 1 } },
  );
});

test('forwards SIGTERM to the spawned droid child process', async () => {
  const droidScript = `#!/bin/sh
trap 'printf "child-got-term\\n"; exit 0' TERM
printf 'ready\\n'
while true; do sleep 1; done
`;

  await withTestEnv(
    {},
    async (_run, { cli, loader, env }) => {
      const child = spawn(process.execPath, ['--loader', loader, cli, 'run', 'ken', '--', 'droid'], {
        env,
        stdio: ['ignore', 'pipe', 'pipe'],
      });

      let stdout = '';
      await new Promise((resolveReady, rejectReady) => {
        const timer = setTimeout(() => rejectReady(new Error('timed out waiting for ready')), 5_000);
        child.stdout.on('data', (chunk) => {
          stdout += chunk.toString('utf8');
          if (stdout.includes('ready')) {
            clearTimeout(timer);
            resolveReady();
          }
        });
        child.on('error', rejectReady);
      });

      child.kill('SIGTERM');
      const [code] = await new Promise((resolveExit) => {
        child.on('exit', (exitCode, signal) => resolveExit([exitCode, signal]));
      });

      assert.equal(code, 0);
      assert.match(stdout, /child-got-term/);
    },
    { droidScript },
  );
});
