'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const packageRoot = path.join(__dirname, '..', '..', 'packages', 'adapter-kit');
const pkg = require(packageRoot);
const manifest = JSON.parse(fs.readFileSync(path.join(packageRoot, 'package.json'), 'utf8'));
const source = fs.readFileSync(path.join(packageRoot, 'index.cjs'), 'utf8');

function completeAdapter(overrides = {}) {
  const adapter = {
    id: 'synthetic-adapter',
    version: '1.0.0',
    health() {},
    capabilities() {},
    authorize() {},
    dispatch() {},
    poll() {},
    cancel() {},
    collectArtifacts() {},
    ...overrides,
  };
  return adapter;
}

test('standalone package has no runtime dependencies and exposes the public API', () => {
  assert.equal(manifest.name, '@oblivion-control-hub/adapter-kit');
  assert.equal(manifest.license, 'Apache-2.0');
  assert.equal(manifest.engines.node, '>=22.0.0');
  assert.equal(manifest.dependencies, undefined);
  assert.equal(manifest.devDependencies, undefined);
  assert.match(fs.readFileSync(path.join(packageRoot, 'LICENSE'), 'utf8'), /Apache License/);
  assert.equal(typeof pkg.validateAdapter, 'function');
  assert.equal(typeof pkg.taskPacket, 'function');
  assert.equal(typeof pkg.SimulationAdapter, 'function');
});

test('the module imports only Node crypto and contains no OS, filesystem or network execution API', () => {
  assert.match(source, /require\(['"]node:crypto['"]\)/);
  assert.doesNotMatch(source, /require\(['"](?:node:)?(?:fs|child_process|http|https|net|tls|dns|dgram|worker_threads)['"]\)/);
  assert.doesNotMatch(source, /\bfetch\s*\(/);
  assert.doesNotMatch(source, /\bprocess\.(?:env|kill|cwd|chdir)\b/);
});

test('required adapter method list is immutable and complete', () => {
  assert.deepEqual(pkg.REQUIRED_METHODS, [
    'health',
    'capabilities',
    'authorize',
    'dispatch',
    'poll',
    'cancel',
    'collectArtifacts',
  ]);
  assert.equal(Object.isFrozen(pkg.REQUIRED_METHODS), true);
  assert.throws(() => pkg.REQUIRED_METHODS.push('shell'), TypeError);
});

test('validates a synthetic adapter with methods inherited from a class prototype', () => {
  class SyntheticAdapter {
    constructor() {
      this.id = 'synthetic-adapter';
      this.version = '1.0.0';
    }
    health() {}
    capabilities() {}
    authorize() {}
    dispatch() {}
    poll() {}
    cancel() {}
    collectArtifacts() {}
  }

  const descriptor = pkg.validateAdapter(new SyntheticAdapter());
  assert.equal(descriptor.id, 'synthetic-adapter');
  assert.equal(descriptor.version, '1.0.0');
  assert.equal(Object.isFrozen(descriptor), true);
  assert.equal(descriptor.methods, pkg.REQUIRED_METHODS);
});

test('rejects missing methods, malformed IDs and invalid versions', () => {
  const missing = completeAdapter();
  delete missing.poll;
  assert.throws(() => pkg.validateAdapter(missing), error => error.code === 'ADAPTER_METHOD_MISSING');
  assert.throws(() => pkg.validateAdapter(completeAdapter({ id: '../outside' })),
    error => error.code === 'ADAPTER_ID_INVALID');
  assert.throws(() => pkg.validateAdapter(completeAdapter({ version: 'bad version' })),
    error => error.code === 'ADAPTER_VERSION_INVALID');
});

test('rejects adapter getters without executing them', () => {
  let getterCalls = 0;
  const adapter = completeAdapter();
  Object.defineProperty(adapter, 'id', {
    enumerable: true,
    configurable: true,
    get() { getterCalls += 1; return 'synthetic-adapter'; },
  });
  assert.throws(() => pkg.validateAdapter(adapter), error => error.code === 'ADAPTER_ACCESSOR_REJECTED');
  assert.equal(getterCalls, 0);
});

test('rejects accessor-backed adapter methods without invoking them', () => {
  let getterCalls = 0;
  const adapter = completeAdapter();
  Object.defineProperty(adapter, 'poll', {
    enumerable: true,
    configurable: true,
    get() { getterCalls += 1; return () => {}; },
  });
  assert.throws(() => pkg.validateAdapter(adapter), error => error.code === 'ADAPTER_ACCESSOR_REJECTED');
  assert.equal(getterCalls, 0);
});

test('normalizes and minimizes a valid task record', () => {
  const description = 'd'.repeat(8100);
  const packet = pkg.taskPacket({
    id: 'task_abcdef123456',
    title: 'Synthetic contract task',
    description,
    project_id: 'control-hub',
    agent_id: 'local-executor',
    priority: 'LOW',
    created_at: '2026-12-09T12:00:00.000Z',
    fullChatHistory: 'must-not-be-exported',
    arbitraryDatabaseColumn: 'must-not-be-exported',
  });

  assert.deepEqual(packet, {
    taskId: 'task_abcdef123456',
    title: 'Synthetic contract task',
    description: 'd'.repeat(8000),
    projectId: 'control-hub',
    agentId: 'local-executor',
    priority: 'LOW',
    createdAt: '2026-12-09T12:00:00.000Z',
  });
  assert.equal(Object.isFrozen(packet), true);
  assert.equal(Object.hasOwn(packet, 'fullChatHistory'), false);
  assert.equal(Object.hasOwn(packet, 'arbitraryDatabaseColumn'), false);
});

test('applies defaults only to absent optional task fields', () => {
  assert.deepEqual(pkg.createTaskPacket({ id: 'task_abc123' }), {
    taskId: 'task_abc123',
    title: '',
    description: '',
    projectId: null,
    agentId: null,
    priority: 'NORMAL',
    createdAt: null,
  });
});

test('rejects invalid task IDs, identifiers and priorities', () => {
  assert.throws(() => pkg.taskPacket({ id: '../bad' }),
    error => error.code === 'TASK_ID_INVALID');
  assert.throws(() => pkg.taskPacket({ id: 'task_abc123', project_id: '../outside' }),
    error => error.code === 'TASK_IDENTIFIER_INVALID');
  assert.throws(() => pkg.taskPacket({ id: 'task_abc123', priority: 'URGENT' }),
    error => error.code === 'TASK_PRIORITY_INVALID');
  assert.throws(() => pkg.taskPacket({ id: 'task_abc123', title: 42 }),
    error => error.code === 'TASK_FIELD_INVALID');
});

test('rejects task accessors, symbol keys, non-enumerable keys and custom prototypes safely', () => {
  let getterCalls = 0;
  const getterTask = { id: 'task_abc123' };
  Object.defineProperty(getterTask, 'fullChatHistory', {
    enumerable: true,
    get() { getterCalls += 1; return 'private'; },
  });
  assert.throws(() => pkg.taskPacket(getterTask), error => error.code === 'TASK_ACCESSOR_REJECTED');
  assert.equal(getterCalls, 0);

  const symbolTask = { id: 'task_abc123' };
  symbolTask[Symbol('private')] = 'hidden';
  assert.throws(() => pkg.taskPacket(symbolTask), error => error.code === 'TASK_SYMBOL_REJECTED');

  const hiddenTask = { id: 'task_abc123' };
  Object.defineProperty(hiddenTask, 'hidden', { value: 'private' });
  assert.throws(() => pkg.taskPacket(hiddenTask), error => error.code === 'TASK_NON_ENUMERABLE_REJECTED');

  const customTask = Object.assign(Object.create({ id: 'task_abc123' }), { title: 'not plain' });
  assert.throws(() => pkg.taskPacket(customTask), error => error.code === 'TASK_PROTOTYPE_REJECTED');
});

test('SimulationAdapter is explicitly non-executing and only authorizes the no-op operation', async () => {
  const adapter = new pkg.SimulationAdapter();
  assert.equal(pkg.validateAdapter(adapter).id, 'simulation');

  const packet = pkg.taskPacket({
    id: 'task_abcdef123456',
    title: 'Contract simulation',
    description: 'synthetic only',
  });

  assert.deepEqual(await adapter.health(), {
    ok: true,
    mode: 'SIMULATION_ONLY',
    execution: false,
  });

  const capabilities = adapter.capabilities();
  assert.equal(capabilities.filesystem, false);
  assert.equal(capabilities.processExecution, false);
  assert.equal(capabilities.network, false);
  assert.equal(capabilities.secrets, false);
  assert.equal(Object.isFrozen(capabilities), true);

  assert.equal((await adapter.authorize(packet, 'simulation.noop')).allowed, true);
  assert.equal((await adapter.authorize(packet, 'process.execute')).allowed, false);
});

test('SimulationAdapter dispatches only synthetic output and collects its report artifact', async () => {
  const adapter = new pkg.SimulationAdapter();
  const packet = pkg.taskPacket({ id: 'task_abcdef123456', title: 'No side effects' });

  const result = await adapter.dispatch(packet);
  assert.match(result.runId, /^run_[a-f0-9]{14}$/);
  assert.equal(result.status, 'SIMULATING');
  assert.match(result.output.stdout, /No operating-system command was executed/);
  assert.equal(result.artifact.content.filesystemAccess, false);
  assert.equal(result.artifact.content.processExecution, false);
  assert.equal(result.artifact.content.networkAccess, false);
  assert.deepEqual(await adapter.poll(result.runId), {
    runId: result.runId,
    status: 'COMPLETED',
  });
  assert.deepEqual(await adapter.cancel(result.runId), {
    runId: result.runId,
    cancelled: true,
  });
  assert.deepEqual(await adapter.collectArtifacts(result), [result.artifact]);
  assert.deepEqual(await adapter.collectArtifacts({}), []);
});

test('SimulationAdapter rejects malformed packets and run identifiers', async () => {
  const adapter = new pkg.SimulationAdapter();
  await assert.rejects(adapter.dispatch({ taskId: '../bad', title: 'invalid' }),
    error => error.code === 'TASK_PACKET_ID_INVALID');
  await assert.rejects(adapter.poll('run_bad'), error => error.code === 'SIMULATION_RUN_ID_INVALID');
  await assert.rejects(adapter.cancel('run_bad'), error => error.code === 'SIMULATION_RUN_ID_INVALID');
});
