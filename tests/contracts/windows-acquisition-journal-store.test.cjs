'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const crypto = require('node:crypto');

const { inspectWindowsRuntimeConfig } = require('../../packages/runtime-config');
const journalApi = require('../../packages/runtime-config/acquisition-journal.cjs');
const {
  openWindowsAcquisitionJournalStore
} = require('../../packages/runtime-config/windows-acquisition-journal-store.cjs');

const QA_PARENT = process.env.OBLIVION_HUB_QA_ROOT || path.join(os.tmpdir(), 'oblivion-control-hub-qa');
const PROTECTED_ROOT = path.resolve(__dirname, '../..');

async function createRootFixture(prefix) {
  fs.mkdirSync(QA_PARENT, { recursive: true });
  const root = fs.mkdtempSync(path.join(QA_PARENT, prefix));
  const workspace = path.join(path.dirname(root), path.basename(root) + '-workspace');
  const config = {
    schemaVersion: 1,
    instanceId: 'journal-store-test-instance',
    environment: 'test',
    paths: {
      dataRoot: root,
      databaseFile: path.join(root, 'hub.sqlite'),
      tokenFile: path.join(root, '.hub-token'),
      workspaceRoots: [workspace]
    },
    network: { host: '127.0.0.1', port: 0 },
    startup: { director: 'disabled' },
    integrations: { workers: 'disabled', psec: 'disabled', tunnel: 'disabled' },
    inheritProcessEnvironment: false
  };
  const report = await inspectWindowsRuntimeConfig(config, { protectedRoots: [PROTECTED_ROOT] });
  assert.equal(report.ok, true);
  const rootIdentity = report.configuredPaths.dataRoot.fileIdentity;
  assert.match(rootIdentity, /^[A-F0-9]{16}:[a-f0-9]{32}$/);
  return { root, rootIdentity };
}

function beginRecords(root, rootIdentity, txId) {
  return journalApi.beginAcquisitionJournal({
    txId,
    journalRootIdentity: rootIdentity,
    allowedRoots: [{ path: root, identity: rootIdentity }],
    createdAtUtc: '2026-12-18T12:00:00.000Z'
  });
}

function appendIntent(records, root, rootIdentity, operationId, eaNonce) {
  return journalApi.appendJournalRecord(records, 'CREATE_INTENT', {
    operationId,
    allowedRootIdentity: rootIdentity,
    parentIdentity: rootIdentity,
    parentPath: root,
    leafName: 'runtime-data',
    objectType: 'directory',
    eaNonce
  });
}

test('Windows journal store creates, flushes, reads, reopens and appends against the same file identity', {
  skip: process.platform !== 'win32'
}, async t => {
  const { root, rootIdentity } = await createRootFixture('journal-store-roundtrip-');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const txId = crypto.randomBytes(16).toString('hex');
  const operationId = crypto.randomBytes(16).toString('hex');
  const eaNonce = crypto.randomBytes(16).toString('hex');
  let records = beginRecords(root, rootIdentity, txId);

  const store = await openWindowsAcquisitionJournalStore({
    rootPath: root,
    rootIdentity,
    txId,
    mode: 'create'
  });
  assert.equal(store.journalName, 'acquisition-' + txId + '.jsonl');
  assert.match(store.journalFileIdentity, /^[A-F0-9]{16}:[a-f0-9]{32}$/);
  try {
    const first = await store.append(records);
    assert.equal(first.flushed, true);
    assert.equal(first.recordCount, 1);

    records = appendIntent(records, root, rootIdentity, operationId, eaNonce);
    const second = await store.append(records);
    assert.equal(second.flushed, true);
    assert.equal(second.recordCount, 2);
    assert.deepEqual(await store.read(), records);
    assert.equal(Object.isFrozen(store.records), true);
    assert.equal(Object.isFrozen(store.records[1].data), true);
    assert.throws(() => { store.records[1].data.leafName = 'replacement'; }, TypeError);
  } finally {
    await store.close();
  }

  const reopened = await openWindowsAcquisitionJournalStore({
    rootPath: root,
    rootIdentity,
    txId,
    mode: 'open'
  });
  try {
    assert.equal(reopened.journalFileIdentity, store.journalFileIdentity);
    assert.deepEqual(reopened.records, records);
    const completed = journalApi.appendJournalRecord(records, 'CREATE_CREATED', {
      operationId,
      objectIdentity: '0000000000000001:11111111111111111111111111111111'
    });
    const receipt = await reopened.append(completed);
    assert.equal(receipt.recordCount, 3);
    assert.deepEqual(await reopened.read(), completed);
  } finally {
    await reopened.close();
  }
  assert.deepEqual(fs.readdirSync(root), ['acquisition-' + txId + '.jsonl']);
});

test('Windows journal store rejects a concurrent second writer while the first handle is alive', {
  skip: process.platform !== 'win32'
}, async t => {
  const { root, rootIdentity } = await createRootFixture('journal-store-exclusive-');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const txId = crypto.randomBytes(16).toString('hex');

  const first = await openWindowsAcquisitionJournalStore({
    rootPath: root,
    rootIdentity,
    txId,
    mode: 'create'
  });
  try {
    await assert.rejects(
      openWindowsAcquisitionJournalStore({
        rootPath: root,
        rootIdentity,
        txId,
        mode: 'open'
      }),
      error => error.code === 'JOURNAL_NTCREATEFILE_FAILED'
    );
  } finally {
    await first.close();
  }
});

test('Windows journal store rejects a replaced or mismatched allowed-root identity before creating a journal', {
  skip: process.platform !== 'win32'
}, async t => {
  const { root } = await createRootFixture('journal-store-root-mismatch-');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const txId = crypto.randomBytes(16).toString('hex');
  await assert.rejects(
    openWindowsAcquisitionJournalStore({
      rootPath: root,
      rootIdentity: '0000000000000000:' + '0'.repeat(32),
      txId,
      mode: 'create'
    }),
    error => error.code === 'JOURNAL_ROOT_IDENTITY_MISMATCH'
  );
  assert.deepEqual(fs.readdirSync(root), []);
});

test('Windows journal store reopens its flushed records after the owning Node process is terminated', {
  skip: process.platform !== 'win32'
}, async t => {
  const { root, rootIdentity } = await createRootFixture('journal-store-owner-crash-');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const txId = crypto.randomBytes(16).toString('hex');
  const operationId = crypto.randomBytes(16).toString('hex');
  const eaNonce = crypto.randomBytes(16).toString('hex');

  const storeModule = path.resolve(__dirname, '../../packages/runtime-config/windows-acquisition-journal-store.cjs');
  const journalModule = path.resolve(__dirname, '../../packages/runtime-config/acquisition-journal.cjs');
  const childSource = [
    "'use strict';",
    "const { openWindowsAcquisitionJournalStore } = require(" + JSON.stringify(storeModule) + ");",
    "const api = require(" + JSON.stringify(journalModule) + ");",
    "const root = process.env.OBLIVION_STORE_ROOT;",
    "const rootIdentity = process.env.OBLIVION_STORE_ROOT_ID;",
    "const txId = process.env.OBLIVION_STORE_TX_ID;",
    "(async () => {",
    "  const store = await openWindowsAcquisitionJournalStore({ rootPath: root, rootIdentity, txId, mode: 'create' });",
    "  let records = api.beginAcquisitionJournal({ txId, journalRootIdentity: rootIdentity, allowedRoots: [{ path: root, identity: rootIdentity }], createdAtUtc: '2026-12-18T12:00:00.000Z' });",
    "  await store.append(records);",
    "  records = api.appendJournalRecord(records, 'CREATE_INTENT', { operationId: process.env.OBLIVION_STORE_OPERATION_ID, allowedRootIdentity: rootIdentity, parentIdentity: rootIdentity, parentPath: root, leafName: 'runtime-data', objectType: 'directory', eaNonce: process.env.OBLIVION_STORE_EA_NONCE });",
    "  await store.append(records);",
    "  process.stdout.write('JOURNAL_STORE_OWNER_READY\\n');",
    "  setInterval(() => {}, 1000);",
    "})().catch(error => { console.error(error.stack || error.message); process.exit(1); });"
  ].join('\n');

  const owner = spawn(process.execPath, ['-e', childSource], {
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...process.env,
      OBLIVION_STORE_ROOT: root,
      OBLIVION_STORE_ROOT_ID: rootIdentity,
      OBLIVION_STORE_TX_ID: txId,
      OBLIVION_STORE_OPERATION_ID: operationId,
      OBLIVION_STORE_EA_NONCE: eaNonce
    }
  });

  let stdout = '';
  let stderr = '';
  owner.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
  owner.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });

  let didTerminate = false;
  try {
    const deadline = Date.now() + 20000;
    while (!stdout.includes('JOURNAL_STORE_OWNER_READY') && Date.now() < deadline) {
      if (owner.exitCode !== null) {
        throw new Error('Journal owner exited before ready. stdout=' + stdout + ' stderr=' + stderr);
      }
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    assert.match(stdout, /JOURNAL_STORE_OWNER_READY/);
    owner.kill();
    didTerminate = true;
    const ownerExit = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Node owner did not terminate.')), 10000);
      owner.once('error', error => {
        clearTimeout(timer);
        reject(error);
      });
      owner.once('close', (code, signal) => {
        clearTimeout(timer);
        resolve({ code, signal });
      });
    });
    assert.ok(ownerExit.code !== 0 || ownerExit.signal, 'the owner must be force-terminated before explicit close');

    const reopened = await openWindowsAcquisitionJournalStore({
      rootPath: root,
      rootIdentity,
      txId,
      mode: 'open'
    });
    try {
      assert.equal(reopened.records.length, 2);
      assert.equal(reopened.summary.state, 'pending');
      assert.equal(reopened.records[1].type, 'CREATE_INTENT');
      assert.equal(reopened.records[1].data.eaNonce, eaNonce);
    } finally {
      await reopened.close();
    }
  } finally {
    if (!didTerminate && owner.exitCode === null && owner.signalCode === null) {
      try { owner.kill(); } catch {}
    }
  }
});
