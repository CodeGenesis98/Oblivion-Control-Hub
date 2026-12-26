'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');

const { inspectWindowsRuntimeConfig } = require('../../packages/runtime-config');
const journalApi = require('../../packages/runtime-config/acquisition-journal.cjs');
const {
  openWindowsAcquisitionJournalStore
} = require('../../packages/runtime-config/windows-acquisition-journal-store.cjs');
const {
  openWindowsAcquisitionJournalRecoverySession
} = require('../../packages/runtime-config/windows-acquisition-journal-recovery.cjs');

const QA_PARENT = process.env.OBLIVION_HUB_QA_ROOT || path.join(os.tmpdir(), 'oblivion-control-hub-qa');
const CREATE_FIXTURE = path.join(__dirname, '../fixtures/windows-acquisition-object-create-probe.ps1');
const HOST_CRASH_FIXTURE = path.join(__dirname, '../fixtures/windows-acquisition-host-crash-probe.cjs');

function randomId() {
  return crypto.randomBytes(16).toString('hex');
}

async function makeEnvironment(prefix) {
  fs.mkdirSync(QA_PARENT, { recursive: true });
  const base = fs.mkdtempSync(path.join(QA_PARENT, prefix));
  const dataRoot = path.join(base, 'allowed-data');
  const workspaceRoot = path.join(base, 'allowed-workspace');
  const configRoot = path.join(base, 'config');
  fs.mkdirSync(dataRoot);
  fs.mkdirSync(workspaceRoot);
  fs.mkdirSync(configRoot);

  const runtimeData = path.join(configRoot, 'runtime');
  const config = {
    schemaVersion: 1,
    instanceId: 'journal-recovery-test',
    environment: 'test',
    paths: {
      dataRoot: runtimeData,
      databaseFile: path.join(runtimeData, 'hub.sqlite'),
      tokenFile: path.join(runtimeData, '.hub-token'),
      workspaceRoots: [path.join(configRoot, 'workspace')]
    },
    network: { host: '127.0.0.1', port: 0 },
    startup: { director: 'disabled' },
    integrations: { workers: 'disabled', psec: 'mock', tunnel: 'mock' },
    inheritProcessEnvironment: false
  };
  const report = await inspectWindowsRuntimeConfig(config, {
    protectedRoots: [dataRoot, workspaceRoot]
  });
  assert.equal(report.ok, true);
  const roots = [
    { rootPath: dataRoot, rootIdentity: report.protectedRoots[0].fileIdentity },
    { rootPath: workspaceRoot, rootIdentity: report.protectedRoots[1].fileIdentity }
  ];
  return { base, dataRoot, workspaceRoot, configRoot, roots };
}

function beginRecords(root, roots, txId) {
  const journalRoot = roots.find(item => item.rootPath === root);
  return journalApi.beginAcquisitionJournal({
    txId,
    journalRootIdentity: journalRoot.rootIdentity,
    allowedRoots: roots.map(item => ({
      path: item.rootPath,
      identity: item.rootIdentity
    })),
    createdAtUtc: '2026-12-18T12:00:00.000Z'
  });
}

function intentData(root, rootIdentity, operationId, eaNonce, parentPath, parentIdentity, leafName, objectType) {
  return {
    operationId,
    allowedRootIdentity: rootIdentity,
    parentIdentity,
    parentPath,
    leafName,
    objectType,
    eaNonce
  };
}

async function appendRecord(store, records, type, data) {
  const next = journalApi.appendJournalRecord(records, type, data);
  const receipt = await store.append(next);
  assert.equal(receipt.flushed, true);
  return next;
}

async function createOwnedObject(rootPath, rootIdentity, name, objectType, txId, nonce) {
  const child = spawn('powershell.exe', [
    '-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
    '-File', CREATE_FIXTURE
  ], {
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...process.env,
      OBLIVION_ACQ_OBJECT_ROOT: rootPath,
      OBLIVION_ACQ_OBJECT_ROOT_ID: rootIdentity,
      OBLIVION_ACQ_OBJECT_NAME: name,
      OBLIVION_ACQ_OBJECT_TYPE: objectType,
      OBLIVION_ACQ_OBJECT_TX_ID: txId,
      OBLIVION_ACQ_OBJECT_NONCE: nonce
    }
  });
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
  const result = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      try { child.kill(); } catch {}
      reject(new Error('Timed out waiting for the object fixture. ' + stderr));
    }, 20000);
    child.once('error', error => {
      clearTimeout(timer);
      reject(error);
    });
    child.once('close', (code, signal) => {
      clearTimeout(timer);
      resolve({ code, signal });
    });
  });
  assert.equal(result.code, 0,
    'Object fixture failed. Signal=' + result.signal + ' stdout=' + stdout + ' stderr=' + stderr);
  const line = stdout.trim().split(/\r?\n/).filter(Boolean).at(-1);
  const parsed = JSON.parse(line);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.eaName, 'OBLIVION_ACQ_OBJECT');
  assert.equal(parsed.eaValue, txId + ':' + nonce);
  assert.match(parsed.objectIdentity, /^[A-F0-9]{16}:[a-f0-9]{32}$/);
  return parsed;
}

test('Windows recovery discovers exclusive journals by pinned-root enumeration and verifies their EA and File ID', {
  skip: process.platform !== 'win32'
}, async t => {
  const env = await makeEnvironment('journal-recovery-discovery-');
  t.after(() => fs.rmSync(env.base, { recursive: true, force: true }));
  const txId = randomId();
  const records = beginRecords(env.dataRoot, env.roots, txId);

  const store = await openWindowsAcquisitionJournalStore({
    rootPath: env.dataRoot,
    rootIdentity: env.roots[0].rootIdentity,
    txId,
    mode: 'create'
  });
  try {
    await store.append(records);
  } finally {
    await store.close();
  }

  const session = await openWindowsAcquisitionJournalRecoverySession({ allowedRoots: env.roots });
  try {
    assert.equal(session.blockers.length, 0);
    assert.equal(session.journals.length, 1);
    assert.equal(session.journals[0].txId, txId);
    assert.equal(session.journals[0].rootIdentity, env.roots[0].rootIdentity);
    assert.equal(session.journals[0].journalName, 'acquisition-' + txId + '.jsonl');
    assert.match(session.journals[0].journalFileIdentity, /^[A-F0-9]{16}:[a-f0-9]{32}$/);
    assert.deepEqual(session.journals[0].records, records);
    assert.match(session.handleStrategy, /NtQueryDirectoryFile/);
  } finally {
    await session.close();
  }
});

test('Windows recovery reports a live exclusive journal as busy and blocks every deletion in that session', {
  skip: process.platform !== 'win32'
}, async t => {
  const env = await makeEnvironment('journal-recovery-busy-');
  t.after(() => fs.rmSync(env.base, { recursive: true, force: true }));
  const txId = randomId();
  const records = beginRecords(env.dataRoot, env.roots, txId);
  const store = await openWindowsAcquisitionJournalStore({
    rootPath: env.dataRoot,
    rootIdentity: env.roots[0].rootIdentity,
    txId,
    mode: 'create'
  });
  let session;
  try {
    await store.append(records);
    session = await openWindowsAcquisitionJournalRecoverySession({ allowedRoots: env.roots });
    assert.equal(session.journals.length, 0);
    assert.equal(session.blockers.length, 1);
    assert.equal(session.blockers[0].code, 'SHARING_VIOLATION');
    assert.equal(session.blockers[0].retryable, true);
    await assert.rejects(session.observe(txId), error =>
      error.code === 'RECOVERY_BLOCKED_BY_DISCOVERY_FINDINGS');
  } finally {
    if (session) {
    console.log('DEBUG_RECOVERY_DISCOVERY', JSON.stringify({ journals: session.journals.length, blockers: session.blockers, first: session.journals[0] && { txId: session.journals[0].txId, records: session.journals[0].records.length, intent: session.journals[0].records[1] && session.journals[0].records[1].data } }));
    await session.close();
  }
    await store.close();
  }
});

test('Windows recovery deletes only nonce-owned objects by their retained handles in reverse order across roots', {
  skip: process.platform !== 'win32'
}, async t => {
  const env = await makeEnvironment('journal-recovery-multiroot-');
  t.after(() => fs.rmSync(env.base, { recursive: true, force: true }));
  const txId = randomId();
  const operations = [
    { id: randomId(), nonce: randomId() },
    { id: randomId(), nonce: randomId() },
    { id: randomId(), nonce: randomId() }
  ];
  let records = beginRecords(env.dataRoot, env.roots, txId);
  const store = await openWindowsAcquisitionJournalStore({
    rootPath: env.dataRoot,
    rootIdentity: env.roots[0].rootIdentity,
    txId,
    mode: 'create'
  });
  let parent;
  let child;
  let workspace;
  try {
    await store.append(records);

    records = await appendRecord(store, records, 'CREATE_INTENT', intentData(
      env.dataRoot, env.roots[0].rootIdentity, operations[0].id, operations[0].nonce,
      env.dataRoot, env.roots[0].rootIdentity, 'owned-parent', 'directory'
    ));
    parent = await createOwnedObject(
      env.dataRoot, env.roots[0].rootIdentity, 'owned-parent', 'directory', txId, operations[0].nonce
    );
    records = await appendRecord(store, records, 'CREATE_CREATED', {
      operationId: operations[0].id,
      objectIdentity: parent.objectIdentity
    });

    const parentPath = path.join(env.dataRoot, 'owned-parent');
    records = await appendRecord(store, records, 'CREATE_INTENT', intentData(
      env.dataRoot, env.roots[0].rootIdentity, operations[1].id, operations[1].nonce,
      parentPath, parent.objectIdentity, 'owned-child.bin', 'file'
    ));
    child = await createOwnedObject(
      parentPath, parent.objectIdentity, 'owned-child.bin', 'file', txId, operations[1].nonce
    );
    records = await appendRecord(store, records, 'CREATE_CREATED', {
      operationId: operations[1].id,
      objectIdentity: child.objectIdentity
    });

    records = await appendRecord(store, records, 'CREATE_INTENT', intentData(
      env.workspaceRoot, env.roots[1].rootIdentity, operations[2].id, operations[2].nonce,
      env.workspaceRoot, env.roots[1].rootIdentity, 'owned-workspace', 'directory'
    ));
    workspace = await createOwnedObject(
      env.workspaceRoot, env.roots[1].rootIdentity, 'owned-workspace', 'directory', txId, operations[2].nonce
    );
    records = await appendRecord(store, records, 'CREATE_CREATED', {
      operationId: operations[2].id,
      objectIdentity: workspace.objectIdentity
    });
  } finally {
    await store.close();
  }

  const session = await openWindowsAcquisitionJournalRecoverySession({ allowedRoots: env.roots });
  try {
    const preparation = await session.observe(txId);
    assert.equal(preparation.plan.blocked, false);
    assert.equal(preparation.plan.canApplyWithoutAmbiguity, true);
    assert.deepEqual(preparation.plan.actions.map(item => item.operationId), [
      operations[2].id, operations[1].id, operations[0].id
    ]);
    assert.throws(
      () => fs.renameSync(path.join(env.dataRoot, 'owned-parent'), path.join(env.dataRoot, 'owned-parent-moved')),
      error => ['EPERM', 'EBUSY', 'EACCES'].includes(error.code)
    );

    const applied = await session.apply(txId);
    assert.equal(applied.deleted.length, 3);
    assert.ok(applied.deleted.every(item => item.deletedByHandle));
    assert.equal(fs.existsSync(path.join(env.dataRoot, 'owned-parent')), false);
    assert.equal(fs.existsSync(path.join(env.workspaceRoot, 'owned-workspace')), false);
  } finally {
    await session.close();
  }
});

test('Windows recovery preserves a recorded pre-existing FILE_CREATE collision without an ownership EA', {
  skip: process.platform !== 'win32'
}, async t => {
  const env = await makeEnvironment('journal-recovery-collision-');
  t.after(() => fs.rmSync(env.base, { recursive: true, force: true }));
  const collisionPath = path.join(env.dataRoot, 'pre-existing');
  fs.mkdirSync(collisionPath);
  const collisionReport = await inspectWindowsRuntimeConfig({
    schemaVersion: 1,
    instanceId: 'collision-identity-probe',
    environment: 'test',
    paths: {
      dataRoot: path.join(env.configRoot, 'probe-data'),
      databaseFile: path.join(env.configRoot, 'probe-data', 'hub.sqlite'),
      tokenFile: path.join(env.configRoot, 'probe-data', '.hub-token'),
      workspaceRoots: [path.join(env.configRoot, 'probe-workspace')]
    },
    network: { host: '127.0.0.1', port: 0 },
    startup: { director: 'disabled' },
    integrations: { workers: 'disabled', psec: 'mock', tunnel: 'mock' },
    inheritProcessEnvironment: false
  }, { protectedRoots: [collisionPath] });
  const collisionIdentity = collisionReport.protectedRoots[0].fileIdentity;

  const txId = randomId();
  const operationId = randomId();
  const records = beginRecords(env.dataRoot, env.roots, txId);
  const store = await openWindowsAcquisitionJournalStore({
    rootPath: env.dataRoot,
    rootIdentity: env.roots[0].rootIdentity,
    txId,
    mode: 'create'
  });
  let next = records;
  try {
    await store.append(next);
    next = await appendRecord(store, next, 'CREATE_INTENT', intentData(
      env.dataRoot, env.roots[0].rootIdentity, operationId, randomId(),
      env.dataRoot, env.roots[0].rootIdentity, 'pre-existing', 'directory'
    ));
    next = await appendRecord(store, next, 'CREATE_COLLISION', {
      operationId,
      objectIdentity: collisionIdentity
    });
  } finally {
    await store.close();
  }

  const session = await openWindowsAcquisitionJournalRecoverySession({ allowedRoots: env.roots });
  try {
    const preparation = await session.observe(txId);
    assert.equal(preparation.plan.blocked, false);
    assert.equal(preparation.plan.actions.length, 0);
    assert.equal(preparation.plan.entries[0].action, 'preserve-existing');
    const applied = await session.apply(txId);
    assert.equal(applied.noOp, true);
    assert.equal(fs.existsSync(collisionPath), true);
  } finally {
    await session.close();
  }
});

test('Windows recovery blocks a transaction/nonce EA mismatch and preserves the unexpected object', {
  skip: process.platform !== 'win32'
}, async t => {
  const env = await makeEnvironment('journal-recovery-marker-mismatch-');
  t.after(() => fs.rmSync(env.base, { recursive: true, force: true }));
  const txId = randomId();
  const operationId = randomId();
  const expectedNonce = randomId();
  const wrongNonce = randomId();
  let records = beginRecords(env.dataRoot, env.roots, txId);
  const store = await openWindowsAcquisitionJournalStore({
    rootPath: env.dataRoot,
    rootIdentity: env.roots[0].rootIdentity,
    txId,
    mode: 'create'
  });
  try {
    await store.append(records);
    records = await appendRecord(store, records, 'CREATE_INTENT', intentData(
      env.dataRoot, env.roots[0].rootIdentity, operationId, expectedNonce,
      env.dataRoot, env.roots[0].rootIdentity, 'unexpected-object', 'directory'
    ));
    await createOwnedObject(
      env.dataRoot, env.roots[0].rootIdentity, 'unexpected-object', 'directory', txId, wrongNonce
    );
  } finally {
    await store.close();
  }

  const session = await openWindowsAcquisitionJournalRecoverySession({ allowedRoots: env.roots });
  try {
    const preparation = await session.observe(txId);
    assert.equal(preparation.plan.blocked, true);
    assert.equal(preparation.plan.canApplyWithoutAmbiguity, false);
    assert.equal(preparation.plan.actions.length, 0);
    assert.equal(preparation.plan.entries[0].reason, 'OBJECT_EA_MARKER_MISMATCH');
    await assert.rejects(session.apply(txId), error => error.code === 'RECOVERY_PLAN_NOT_APPLICABLE');
    assert.equal(fs.existsSync(path.join(env.dataRoot, 'unexpected-object')), true);
  } finally {
    await session.close();
  }
});


test('Windows recovery deletes a matching EA-owned object when the process died after CREATE_INTENT but before CREATE_CREATED', {
  skip: process.platform !== 'win32'
}, async t => {
  const env = await makeEnvironment('journal-recovery-pending-create-');
  t.after(() => fs.rmSync(env.base, { recursive: true, force: true }));
  const txId = randomId();
  const operationId = randomId();
  const eaNonce = randomId();
  const leafName = 'owned-after-intent';
  const child = spawn(process.execPath, [HOST_CRASH_FIXTURE], {
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...process.env,
      OBLIVION_ACQ_CRASH_ROOT: env.dataRoot,
      OBLIVION_ACQ_CRASH_ROOT_ID: env.roots[0].rootIdentity,
      OBLIVION_ACQ_CRASH_TX_ID: txId,
      OBLIVION_ACQ_CRASH_OPERATION_ID: operationId,
      OBLIVION_ACQ_CRASH_NONCE: eaNonce,
      OBLIVION_ACQ_CRASH_LEAF_NAME: leafName,
      OBLIVION_ACQ_CRASH_OBJECT_TYPE: 'directory'
    }
  });
  let crashStdout = '';
  let crashStderr = '';
  child.stdout.setEncoding('utf8').on('data', chunk => { crashStdout += chunk; });
  child.stderr.setEncoding('utf8').on('data', chunk => { crashStderr += chunk; });
  const crashExit = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      try { child.kill(); } catch {}
      reject(new Error('Host crash fixture timed out. ' + crashStderr));
    }, 30000);
    child.once('error', error => {
      clearTimeout(timer);
      reject(error);
    });
    child.once('close', (code, signal) => {
      clearTimeout(timer);
      resolve({ code, signal });
    });
  });
  assert.equal(crashExit.code, 73,
    'Host fixture did not terminate at the intended crash point. stdout=' + crashStdout + ' stderr=' + crashStderr);
  const session = await openWindowsAcquisitionJournalRecoverySession({ allowedRoots: env.roots });
  try {
    const preparation = await session.observe(txId);
    assert.equal(preparation.plan.blocked, false);
    assert.equal(preparation.plan.actions.length, 1);
    assert.equal(preparation.plan.actions[0].operationId, operationId);
    assert.equal(preparation.plan.entries[0].reason, 'PENDING_CREATE_EA_AND_PARENT_MATCH');
    assert.equal(preparation.observations[0].objectIdentity !== null, true);
    const applied = await session.apply(txId);
    assert.equal(applied.deleted.length, 1);
    assert.equal(applied.deleted[0].objectIdentity, preparation.observations[0].objectIdentity);
    assert.equal(applied.deleted[0].deletedByHandle, true);
    assert.equal(fs.existsSync(path.join(env.dataRoot, leafName)), false);
  } finally {
    await session.close();
  }
});


test('Windows recovery treats a journal-looking noncanonical filename as a blocker instead of silently ignoring it', {
  skip: process.platform !== 'win32'
}, async t => {
  const env = await makeEnvironment('journal-recovery-noncanonical-name-');
  t.after(() => fs.rmSync(env.base, { recursive: true, force: true }));
  const txId = randomId();
  const records = beginRecords(env.dataRoot, env.roots, txId);
  const store = await openWindowsAcquisitionJournalStore({
    rootPath: env.dataRoot,
    rootIdentity: env.roots[0].rootIdentity,
    txId,
    mode: 'create'
  });
  try {
    await store.append(records);
  } finally {
    await store.close();
  }
  const original = path.join(env.dataRoot, 'acquisition-' + txId + '.jsonl');
  const renamed = path.join(env.dataRoot, 'Acquisition-' + txId + '.jsonl');
  fs.renameSync(original, renamed);

  const session = await openWindowsAcquisitionJournalRecoverySession({ allowedRoots: env.roots });
  try {
    assert.equal(session.journals.length, 0);
    assert.equal(session.blockers.length, 1);
    assert.equal(session.blockers[0].code, 'JOURNAL_NAME_NONCANONICAL');
    await assert.rejects(session.observe(txId), error =>
      error.code === 'RECOVERY_BLOCKED_BY_DISCOVERY_FINDINGS');
  } finally {
    await session.close();
  }
});


test('disposable Host acquisition writes durable BEGIN/intents/completions, initializes SQLite and token, commits multi-root identities, and recovery preserves the committed instance', {
  skip: process.platform !== 'win32'
}, async t => {
  const env = await makeEnvironment('journal-recovery-host-commit-');
  t.after(() => fs.rmSync(env.base, { recursive: true, force: true }));
  const txId = randomId();
  const dataOperation = { id: randomId(), nonce: randomId() };
  const dbOperation = { id: randomId(), nonce: randomId() };
  const tokenOperation = { id: randomId(), nonce: randomId() };
  const workspaceOperation = { id: randomId(), nonce: randomId() };
  const dataRootPath = path.join(env.dataRoot, 'hub-instance');
  const dbPath = path.join(dataRootPath, 'hub.sqlite');
  const tokenPath = path.join(dataRootPath, '.hub-token');
  const workspacePath = path.join(env.workspaceRoot, 'default');
  const tokenBytes = Buffer.from('disposable-host-token-v1\n', 'utf8');
  let records = beginRecords(env.dataRoot, env.roots, txId);

  const store = await openWindowsAcquisitionJournalStore({
    rootPath: env.dataRoot,
    rootIdentity: env.roots[0].rootIdentity,
    txId,
    mode: 'create'
  });
  let dataRoot;
  let database;
  let token;
  let workspace;
  try {
    const beginReceipt = await store.append(records);
    assert.equal(beginReceipt.flushed, true);

    records = await appendRecord(store, records, 'CREATE_INTENT', intentData(
      env.dataRoot, env.roots[0].rootIdentity, dataOperation.id, dataOperation.nonce,
      env.dataRoot, env.roots[0].rootIdentity, 'hub-instance', 'directory'
    ));
    dataRoot = await createOwnedObject(
      env.dataRoot, env.roots[0].rootIdentity, 'hub-instance', 'directory', txId, dataOperation.nonce
    );
    records = await appendRecord(store, records, 'CREATE_CREATED', {
      operationId: dataOperation.id,
      objectIdentity: dataRoot.objectIdentity
    });

    records = await appendRecord(store, records, 'CREATE_INTENT', intentData(
      env.dataRoot, env.roots[0].rootIdentity, dbOperation.id, dbOperation.nonce,
      dataRootPath,
      dataRoot.objectIdentity, 'hub.sqlite', 'file'
    ));
    database = await createOwnedObject(
      dataRoot.canonicalPath, dataRoot.objectIdentity, 'hub.sqlite', 'file', txId, dbOperation.nonce
    );
    records = await appendRecord(store, records, 'CREATE_CREATED', {
      operationId: dbOperation.id,
      objectIdentity: database.objectIdentity
    });

    const { DatabaseSync } = require('node:sqlite');
    const db = new DatabaseSync(dbPath);
    try {
      db.exec('PRAGMA journal_mode=DELETE; CREATE TABLE runtime_probe (id INTEGER PRIMARY KEY, value TEXT NOT NULL); INSERT INTO runtime_probe(value) VALUES (\'initialized\');');
      const integrity = db.prepare('PRAGMA integrity_check').get();
      assert.equal(integrity.integrity_check, 'ok');
    } finally {
      db.close();
    }

    records = await appendRecord(store, records, 'CREATE_INTENT', intentData(
      env.dataRoot, env.roots[0].rootIdentity, tokenOperation.id, tokenOperation.nonce,
      dataRootPath,
      dataRoot.objectIdentity, '.hub-token', 'file'
    ));
    token = await createOwnedObject(
      dataRoot.canonicalPath, dataRoot.objectIdentity, '.hub-token', 'file', txId, tokenOperation.nonce
    );
    fs.writeFileSync(tokenPath, tokenBytes, { flag: 'r+' });
    assert.deepEqual(fs.readFileSync(tokenPath), tokenBytes);
    records = await appendRecord(store, records, 'CREATE_CREATED', {
      operationId: tokenOperation.id,
      objectIdentity: token.objectIdentity
    });

    records = await appendRecord(store, records, 'CREATE_INTENT', intentData(
      env.workspaceRoot, env.roots[1].rootIdentity, workspaceOperation.id, workspaceOperation.nonce,
      env.workspaceRoot, env.roots[1].rootIdentity, 'default', 'directory'
    ));
    workspace = await createOwnedObject(
      env.workspaceRoot, env.roots[1].rootIdentity, 'default', 'directory', txId, workspaceOperation.nonce
    );
    fs.writeFileSync(path.join(workspacePath, '.host-fixture'), 'workspace-ready', 'utf8');
    records = await appendRecord(store, records, 'CREATE_CREATED', {
      operationId: workspaceOperation.id,
      objectIdentity: workspace.objectIdentity
    });

    const identityProbe = await inspectWindowsRuntimeConfig({
      schemaVersion: 1,
      instanceId: 'host-commit-identity-probe',
      environment: 'test',
      paths: {
        dataRoot: path.join(env.configRoot, 'runtime'),
        databaseFile: path.join(env.configRoot, 'runtime', 'hub.sqlite'),
        tokenFile: path.join(env.configRoot, 'runtime', '.hub-token'),
        workspaceRoots: [path.join(env.configRoot, 'workspace')]
      },
      network: { host: '127.0.0.1', port: 0 },
      startup: { director: 'disabled' },
      integrations: { workers: 'disabled', psec: 'mock', tunnel: 'mock' },
      inheritProcessEnvironment: false
    }, {
      protectedRoots: [dataRootPath, dbPath, tokenPath, workspacePath]
    });
    assert.equal(identityProbe.ok, true);
    assert.deepEqual(
      identityProbe.protectedRoots.map(item => item.fileIdentity),
      [dataRoot.objectIdentity, database.objectIdentity, token.objectIdentity, workspace.objectIdentity]
    );

    records = await appendRecord(store, records, 'COMMIT', {
      committedAtUtc: '2026-12-18T14:00:00.000Z',
      instanceId: 'disposable-host-instance-134',
      dataRootIdentity: dataRoot.objectIdentity,
      databaseFileIdentity: database.objectIdentity,
      tokenFileIdentity: token.objectIdentity,
      workspaceRootIdentities: [workspace.objectIdentity]
    });
    assert.equal(journalApi.inspectJournal(records).state, 'committed');
  } finally {
    await store.close();
  }

  const recovery = await openWindowsAcquisitionJournalRecoverySession({ allowedRoots: env.roots });
  try {
    assert.equal(recovery.blockers.length, 0);
    assert.equal(recovery.journals.length, 1);
    const preparation = await recovery.observe(txId);
    assert.equal(preparation.plan.state, 'committed');
    assert.equal(preparation.plan.blocked, false);
    assert.equal(preparation.plan.actions.length, 0);
    assert.ok(preparation.plan.entries.every(item => item.action === 'preserve-committed'));

    const { DatabaseSync } = require('node:sqlite');
    const db = new DatabaseSync(dbPath);
    try {
      assert.equal(db.prepare('SELECT value FROM runtime_probe WHERE id = 1').get().value, 'initialized');
      assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
    } finally {
      db.close();
    }
    assert.deepEqual(fs.readFileSync(tokenPath), tokenBytes);
    assert.equal(fs.readFileSync(path.join(workspacePath, '.host-fixture'), 'utf8'), 'workspace-ready');
    assert.equal(fs.existsSync(dataRootPath), true);
  } finally {
    await recovery.close();
  }
});


test('Windows recovery blocks journal-looking filenames with an invalid transaction identifier', {
  skip: process.platform !== 'win32'
}, async t => {
  const env = await makeEnvironment('journal-recovery-invalid-tx-name-');
  t.after(() => fs.rmSync(env.base, { recursive: true, force: true }));
  const txId = randomId();
  const records = beginRecords(env.dataRoot, env.roots, txId);
  const store = await openWindowsAcquisitionJournalStore({
    rootPath: env.dataRoot,
    rootIdentity: env.roots[0].rootIdentity,
    txId,
    mode: 'create'
  });
  try {
    await store.append(records);
  } finally {
    await store.close();
  }
  fs.renameSync(
    path.join(env.dataRoot, 'acquisition-' + txId + '.jsonl'),
    path.join(env.dataRoot, 'acquisition-not-a-128bit-id.jsonl')
  );

  const session = await openWindowsAcquisitionJournalRecoverySession({ allowedRoots: env.roots });
  try {
    assert.equal(session.journals.length, 0);
    assert.equal(session.blockers.length, 1);
    assert.equal(session.blockers[0].code, 'JOURNAL_NAME_NONCANONICAL');
    assert.equal(session.blockers[0].txId, null);
    await assert.rejects(session.observe(txId), error =>
      error.code === 'RECOVERY_BLOCKED_BY_DISCOVERY_FINDINGS');
  } finally {
    await session.close();
  }
});


test('Windows recovery reopens the target under its pinned parent and preserves a replacement after an observed file is renamed', {
  skip: process.platform !== 'win32'
}, async t => {
  const env = await makeEnvironment('journal-recovery-rebound-target-');
  t.after(() => fs.rmSync(env.base, { recursive: true, force: true }));
  const txId = randomId();
  const operationId = randomId();
  const eaNonce = randomId();
  const originalBytes = Buffer.from('original-owned-file\n', 'utf8');
  const replacementBytes = Buffer.from('replacement-must-survive\n', 'utf8');
  let records = beginRecords(env.dataRoot, env.roots, txId);
  const store = await openWindowsAcquisitionJournalStore({
    rootPath: env.dataRoot,
    rootIdentity: env.roots[0].rootIdentity,
    txId,
    mode: 'create'
  });
  try {
    await store.append(records);
    records = await appendRecord(store, records, 'CREATE_INTENT', intentData(
      env.dataRoot, env.roots[0].rootIdentity, operationId, eaNonce,
      env.dataRoot, env.roots[0].rootIdentity, 'target.bin', 'file'
    ));
    const created = await createOwnedObject(
      env.dataRoot, env.roots[0].rootIdentity, 'target.bin', 'file', txId, eaNonce
    );
    fs.writeFileSync(path.join(env.dataRoot, 'target.bin'), originalBytes, { flag: 'r+' });
    records = await appendRecord(store, records, 'CREATE_CREATED', {
      operationId,
      objectIdentity: created.objectIdentity
    });
  } finally {
    await store.close();
  }

  const session = await openWindowsAcquisitionJournalRecoverySession({ allowedRoots: env.roots });
  try {
    const preparation = await session.observe(txId);
    assert.equal(preparation.plan.canApplyWithoutAmbiguity, true);

    fs.renameSync(
      path.join(env.dataRoot, 'target.bin'),
      path.join(env.dataRoot, 'target-moved.bin')
    );
    fs.writeFileSync(path.join(env.dataRoot, 'target.bin'), replacementBytes, { flag: 'wx' });

    await assert.rejects(session.apply(txId), error =>
      error.code === 'RECOVERY_APPLY_REOPENED_OBJECT_IDENTITY_CHANGED'
    );
    assert.deepEqual(fs.readFileSync(path.join(env.dataRoot, 'target.bin')), replacementBytes);
    assert.deepEqual(fs.readFileSync(path.join(env.dataRoot, 'target-moved.bin')), originalBytes);
  } finally {
    await session.close();
  }
});


test('Windows recovery refuses a reparse-point target and preserves its external destination', {
  skip: process.platform !== 'win32'
}, async t => {
  const env = await makeEnvironment('journal-recovery-reparse-target-');
  t.after(() => fs.rmSync(env.base, { recursive: true, force: true }));
  const outside = path.join(env.base, 'outside-directory');
  const linkPath = path.join(env.dataRoot, 'reparse-target');
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(outside, 'sentinel.txt'), 'must-survive', 'utf8');
  fs.symlinkSync(outside, linkPath, 'junction');

  const txId = randomId();
  const operationId = randomId();
  let records = beginRecords(env.dataRoot, env.roots, txId);
  const store = await openWindowsAcquisitionJournalStore({
    rootPath: env.dataRoot,
    rootIdentity: env.roots[0].rootIdentity,
    txId,
    mode: 'create'
  });
  try {
    await store.append(records);
    records = await appendRecord(store, records, 'CREATE_INTENT', intentData(
      env.dataRoot, env.roots[0].rootIdentity, operationId, randomId(),
      env.dataRoot, env.roots[0].rootIdentity, 'reparse-target', 'directory'
    ));
  } finally {
    await store.close();
  }

  const session = await openWindowsAcquisitionJournalRecoverySession({ allowedRoots: env.roots });
  try {
    await assert.rejects(session.observe(txId), error =>
      error.code === 'REPARSE_POINT_REJECTED'
    );
    assert.equal(fs.lstatSync(linkPath).isSymbolicLink(), true);
    assert.equal(fs.readFileSync(path.join(outside, 'sentinel.txt'), 'utf8'), 'must-survive');
  } finally {
    await session.close();
  }
});


test('Windows recovery rejects a tampered hash-chained journal before observing or deleting its pending target', {
  skip: process.platform !== 'win32'
}, async t => {
  const env = await makeEnvironment('journal-recovery-tampered-chain-');
  t.after(() => fs.rmSync(env.base, { recursive: true, force: true }));
  const txId = randomId();
  const operationId = randomId();
  const eaNonce = randomId();
  const leafName = 'owned-before-tamper';
  let records = beginRecords(env.dataRoot, env.roots, txId);
  const store = await openWindowsAcquisitionJournalStore({
    rootPath: env.dataRoot,
    rootIdentity: env.roots[0].rootIdentity,
    txId,
    mode: 'create'
  });
  try {
    await store.append(records);
    records = await appendRecord(store, records, 'CREATE_INTENT', intentData(
      env.dataRoot, env.roots[0].rootIdentity, operationId, eaNonce,
      env.dataRoot, env.roots[0].rootIdentity, leafName, 'directory'
    ));
    await createOwnedObject(
      env.dataRoot, env.roots[0].rootIdentity, leafName, 'directory', txId, eaNonce
    );
  } finally {
    await store.close();
  }

  const journalPath = path.join(env.dataRoot, 'acquisition-' + txId + '.jsonl');
  const original = fs.readFileSync(journalPath, 'utf8');
  const replacementName = 'x'.repeat(leafName.length);
  const tampered = original.replace(leafName, replacementName);
  assert.notEqual(tampered, original);
  assert.equal(Buffer.byteLength(tampered, 'utf8'), Buffer.byteLength(original, 'utf8'));
  const journalHandle = fs.openSync(journalPath, 'r+');
  try {
    fs.writeSync(journalHandle, Buffer.from(tampered, 'utf8'), 0, Buffer.byteLength(tampered, 'utf8'), 0);
    fs.fsyncSync(journalHandle);
  } finally {
    fs.closeSync(journalHandle);
  }
  assert.equal(fs.readFileSync(journalPath, 'utf8'), tampered);
  assert.throws(() => journalApi.parseJournalText(tampered));
  await assert.rejects(
    openWindowsAcquisitionJournalStore({
      rootPath: env.dataRoot,
      rootIdentity: env.roots[0].rootIdentity,
      txId,
      mode: 'open'
    }),
    error => error.code === 'JOURNAL_RECORD_HASH_INVALID'
  );

  let session = null;
  let recoveryError = null;
  try {
    session = await openWindowsAcquisitionJournalRecoverySession({ allowedRoots: env.roots });
  } catch (error) {
    recoveryError = error;
  }
  if (session) await session.close();
  assert.ok(recoveryError, 'Recovery must reject a journal whose hash-chain contents were altered while its EA remains intact.');
  assert.equal(fs.existsSync(path.join(env.dataRoot, leafName)), true);
});

test('Windows read-only file observation hashes a pinned handle and blocks concurrent write/rename until session close', {
  skip: process.platform !== 'win32'
}, async t => {
  const env = await makeEnvironment('restore-file-observation-pinned-');
  t.after(() => fs.rmSync(env.base, { recursive: true, force: true }));
  const targetPath = path.join(env.dataRoot, 'restore-observation.bin');
  const movedPath = path.join(env.dataRoot, 'restore-observation-moved.bin');
  const bytes = Buffer.from('restore recovery dry-run pinned file bytes\n', 'utf8');
  fs.writeFileSync(targetPath, bytes, { flag: 'wx' });
  const expectedHash = crypto.createHash('sha256').update(bytes).digest('hex');
  const targetId = randomId();
  const session = await openWindowsAcquisitionJournalRecoverySession({ allowedRoots: env.roots });
  try {
    const observations = await session.observeFiles([{
      targetId,
      allowedRootIdentity: env.roots[0].rootIdentity,
      parentPath: env.dataRoot,
      leafName: path.basename(targetPath)
    }]);
    assert.equal(observations.length, 1);
    assert.equal(observations[0].targetId, targetId);
    assert.equal(observations[0].exists, true);
    assert.equal(observations[0].objectIdentity, (await inspectWindowsRuntimeConfig({
      schemaVersion: 1,
      instanceId: 'restore-observation-identity',
      environment: 'test',
      paths: {
        dataRoot: path.join(env.configRoot, 'identity-runtime'),
        databaseFile: path.join(env.configRoot, 'identity-runtime', 'hub.sqlite'),
        tokenFile: path.join(env.configRoot, 'identity-runtime', '.hub-token'),
        workspaceRoots: [path.join(env.configRoot, 'identity-workspace')]
      },
      network: { host: '127.0.0.1', port: 0 },
      startup: { director: 'disabled' },
      integrations: { workers: 'disabled', psec: 'mock', tunnel: 'mock' },
      inheritProcessEnvironment: false
    }, { protectedRoots: [targetPath] })).protectedRoots[0].fileIdentity);
    assert.equal(observations[0].size, bytes.length);
    assert.equal(observations[0].sha256, expectedHash);
    assert.equal(observations[0].linkCount, 1);
    assert.equal(observations[0].isDirectory, false);
    assert.equal(observations[0].deletePending, false);
    assert.deepEqual(fs.readFileSync(targetPath), bytes);
    assert.throws(() => fs.openSync(targetPath, 'r+'));
    assert.throws(() => fs.renameSync(targetPath, movedPath));
    assert.equal(fs.existsSync(movedPath), false);
    assert.equal(fs.existsSync(targetPath), true);
  } finally {
    await session.close();
  }
  fs.renameSync(targetPath, movedPath);
  assert.deepEqual(fs.readFileSync(movedPath), bytes);
});

test('Windows read-only file observation reports missing targets without creating parent directories', {
  skip: process.platform !== 'win32'
}, async t => {
  const env = await makeEnvironment('restore-file-observation-missing-');
  t.after(() => fs.rmSync(env.base, { recursive: true, force: true }));
  const missingParent = path.join(env.dataRoot, 'not-created');
  const session = await openWindowsAcquisitionJournalRecoverySession({ allowedRoots: env.roots });
  try {
    const observations = await session.observeFiles([{
      targetId: randomId(),
      allowedRootIdentity: env.roots[0].rootIdentity,
      parentPath: missingParent,
      leafName: 'missing.bin'
    }]);
    assert.equal(observations.length, 1);
    assert.equal(observations[0].exists, false);
    assert.equal(observations[0].objectIdentity, null);
    assert.equal(observations[0].sha256, null);
    assert.equal(fs.existsSync(missingParent), false);
  } finally {
    await session.close();
  }
  assert.equal(fs.existsSync(missingParent), false);
});