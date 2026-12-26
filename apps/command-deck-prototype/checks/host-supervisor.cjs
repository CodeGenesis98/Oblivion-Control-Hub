'use strict';

const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { PassThrough } = require('node:stream');
const test = require('node:test');
const { pathToFileURL } = require('node:url');

const appRoot = path.resolve(__dirname, '..');
const bridgeScript = path.join(appRoot, 'src', 'host-bridge.mjs');

class FakeChild extends EventEmitter {
  constructor(pid) {
    super();
    this.pid = pid;
    this.stdout = new PassThrough();
    this.stderr = new PassThrough();
    this.stdin = new PassThrough();
    this.exitCode = null;
    this.killCalls = 0;
    this.stdin.on('data', chunk => {
      if (String(chunk).includes('STOP')) this.finish(0);
    });
  }

  finish(code = 0) {
    if (this.exitCode !== null) return;
    this.exitCode = code;
    this.emit('exit', code, null);
  }

  kill() {
    this.killCalls += 1;
    this.finish(1);
    return true;
  }
}

function makeHarness(options = {}) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'command-deck-supervisor-'));
  const dbPath = path.join(temp, 'hub.sqlite');
  fs.writeFileSync(dbPath, 'synthetic database placeholder');
  const children = [];
  const spawnCalls = [];
  const spawnImpl = (executable, args, spawnOptions) => {
    spawnCalls.push({ executable, args, options: spawnOptions });
    const child = new FakeChild(41000 + children.length);
    children.push(child);
    queueMicrotask(() => child.stdout.write(JSON.stringify({
      status: 'READY',
      mode: 'READ_ONLY_SQLITE',
      origin: 'http://127.0.0.1:4175'
    }) + '\n'));
    return child;
  };
  return {
    temp, dbPath, children, spawnCalls,
    create: async () => {
      const { createHostSupervisor } = await import(
        pathToFileURL(path.join(appRoot, 'src', 'host-supervisor.mjs'))
      );
      return createHostSupervisor({
        dbPath,
        bridgeScript,
        nodePath: process.execPath,
        spawnImpl,
        output: () => {},
        errorOutput: () => {},
        restartDelayMs: 5,
        readyTimeoutMs: 500,
        stopTimeoutMs: 100,
        ...options
      });
    },
    cleanup: () => fs.rmSync(temp, { recursive: true, force: true })
  };
}

async function waitFor(predicate, timeoutMs = 1000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  assert.fail('Timed out waiting for the expected supervisor state.');
}

test('host supervisor rejects relative database paths, non-loopback hosts and invalid ports', async t => {
  const h = makeHarness();
  t.after(h.cleanup);
  const { createHostSupervisor } = await import(
    pathToFileURL(path.join(appRoot, 'src', 'host-supervisor.mjs'))
  );
  const base = { dbPath: h.dbPath, bridgeScript, nodePath: process.execPath };
  assert.throws(() => createHostSupervisor({ ...base, dbPath: 'hub.sqlite' }), /absolute path/i);
  assert.throws(() => createHostSupervisor({ ...base, host: '0.0.0.0' }), /127.0.0.1/i);
  assert.throws(() => createHostSupervisor({ ...base, port: 70000 }), /port must be between/i);
  assert.throws(() => createHostSupervisor({ ...base, maxAutoRestarts: 10 }), /restart limit/i);
});

test('host supervisor uses a fixed child command and a minimal explicit environment', async t => {
  const h = makeHarness();
  t.after(h.cleanup);
  const previous = process.env.COMMAND_DECK_TEST_SECRET;
  process.env.COMMAND_DECK_TEST_SECRET = 'must-not-be-forwarded';
  try {
    const supervisor = await h.create();
    const status = await supervisor.start();
    assert.equal(status.state, 'RUNNING');
    assert.equal(status.mode, 'READ_ONLY_SQLITE');
    assert.equal(status.databasePathConfigured, true);
    assert.equal(h.spawnCalls.length, 1);
    const call = h.spawnCalls[0];
    assert.equal(call.executable, process.execPath);
    assert.deepEqual(call.args, [bridgeScript]);
    assert.equal(call.options.shell, false);
    assert.equal(call.options.detached, false);
    assert.equal(call.options.windowsHide, true);
    assert.equal(call.options.env.OBLIVION_HUB_DB, h.dbPath);
    assert.equal(call.options.env.COMMAND_DECK_HOST, '127.0.0.1');
    assert.equal(call.options.env.COMMAND_DECK_PORT, '4175');
    assert.equal('COMMAND_DECK_TEST_SECRET' in call.options.env, false);
    assert.equal('NODE_OPTIONS' in call.options.env, false);
    assert.equal(supervisor.status().pid, h.children[0].pid);

    await supervisor.stop();
    assert.equal(supervisor.status().state, 'STOPPED');
    assert.equal(h.children[0].exitCode, 0);
    assert.equal(h.children[0].killCalls, 0);
  } finally {
    if (previous === undefined) delete process.env.COMMAND_DECK_TEST_SECRET;
    else process.env.COMMAND_DECK_TEST_SECRET = previous;
  }
});

test('manual restart gracefully replaces only the supervised sidecar child', async t => {
  const h = makeHarness();
  t.after(h.cleanup);
  const supervisor = await h.create();
  await supervisor.start();
  const first = h.children[0];
  const restarted = await supervisor.restart();
  assert.equal(h.children.length, 2);
  assert.equal(first.exitCode, 0);
  assert.equal(restarted.state, 'RUNNING');
  assert.equal(restarted.pid, h.children[1].pid);
  await supervisor.stop();
  assert.equal(h.children[1].exitCode, 0);
});

test('unexpected sidecar exits trigger bounded restart and then fail closed', async t => {
  const h = makeHarness({ maxAutoRestarts: 1 });
  t.after(h.cleanup);
  const supervisor = await h.create();
  await supervisor.start();
  h.children[0].finish(1);
  await waitFor(() => h.children.length === 2 && supervisor.status().state === 'RUNNING');
  h.children[1].finish(1);
  await waitFor(() => supervisor.status().state === 'FAILED');
  assert.equal(h.children.length, 2);
  assert.equal(supervisor.status().autoRestartCount, 1);

  const manual = await supervisor.restart();
  assert.equal(h.children.length, 3);
  assert.equal(manual.state, 'RUNNING');
  assert.equal(supervisor.status().autoRestartCount, 0);
  await supervisor.stop();
});
