'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');

const { inspectWindowsRuntimeConfig } = require('../../packages/runtime-config');
const journal = require('../../packages/runtime-config/acquisition-journal.cjs');
const {
  openWindowsAcquisitionJournalStore
} = require('../../packages/runtime-config/windows-acquisition-journal-store.cjs');

const CREATE_FIXTURE = path.join(__dirname, 'windows-acquisition-object-create-probe.ps1');
const DATA_ROOT = process.env.OBLIVION_HOST_FAULT_DATA_ROOT;
const DATA_ROOT_ID = process.env.OBLIVION_HOST_FAULT_DATA_ROOT_ID;
const WORKSPACE_ROOT = process.env.OBLIVION_HOST_FAULT_WORKSPACE_ROOT;
const WORKSPACE_ROOT_ID = process.env.OBLIVION_HOST_FAULT_WORKSPACE_ROOT_ID;
const CONFIG_ROOT = process.env.OBLIVION_HOST_FAULT_CONFIG_ROOT;
const TX_ID = process.env.OBLIVION_HOST_FAULT_TX_ID;
const CRASH_POINT = process.env.OBLIVION_HOST_FAULT_POINT;

function randomId() {
  return crypto.randomBytes(16).toString('hex');
}

function maybeCrash(point) {
  if (CRASH_POINT === point) {
    // Deliberately skip Store.close(): owner-pipe EOF must release native handles.
    process.exit(73);
  }
}

function createNativeObject(rootPath, rootIdentity, name, objectType, nonce) {
  const result = spawnSync('powershell.exe', [
    '-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
    '-File', CREATE_FIXTURE
  ], {
    windowsHide: true,
    encoding: 'utf8',
    env: {
      ...process.env,
      OBLIVION_ACQ_OBJECT_ROOT: rootPath,
      OBLIVION_ACQ_OBJECT_ROOT_ID: rootIdentity,
      OBLIVION_ACQ_OBJECT_NAME: name,
      OBLIVION_ACQ_OBJECT_TYPE: objectType,
      OBLIVION_ACQ_OBJECT_TX_ID: TX_ID,
      OBLIVION_ACQ_OBJECT_NONCE: nonce
    }
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error('Native object creation failed: ' + result.stderr);
  }
  const parsed = JSON.parse(result.stdout.trim().split(/\r?\n/).filter(Boolean).at(-1));
  if (parsed.ok !== true || parsed.eaValue !== TX_ID + ':' + nonce) {
    throw new Error('Native create fixture returned an invalid identity/EA receipt.');
  }
  return parsed;
}

async function append(store, records, type, data) {
  const next = journal.appendJournalRecord(records, type, data);
  const receipt = await store.append(next);
  if (receipt.flushed !== true) throw new Error('Journal append did not report a flush.');
  return next;
}

async function createTracked(store, records, definition) {
  const operationId = randomId();
  const eaNonce = randomId();
  records = await append(store, records, 'CREATE_INTENT', {
    operationId,
    allowedRootIdentity: definition.allowedRootIdentity,
    parentIdentity: definition.parentIdentity,
    parentPath: definition.parentPath,
    leafName: definition.leafName,
    objectType: definition.objectType,
    eaNonce
  });
  maybeCrash('after-' + definition.key + '-intent');

  const created = createNativeObject(
    definition.parentPath,
    definition.parentIdentity,
    definition.leafName,
    definition.objectType,
    eaNonce
  );
  maybeCrash('after-' + definition.key + '-create-before-created');

  records = await append(store, records, 'CREATE_CREATED', {
    operationId,
    objectIdentity: created.objectIdentity
  });
  maybeCrash('after-' + definition.key + '-created');
  return { records, created, operationId, eaNonce };
}

async function main() {
  if (!DATA_ROOT || !DATA_ROOT_ID || !WORKSPACE_ROOT || !WORKSPACE_ROOT_ID ||
      !CONFIG_ROOT || !TX_ID || !/^[a-f0-9]{32}$/.test(TX_ID) ||
      !/^[A-F0-9]{16}:[a-f0-9]{32}$/.test(DATA_ROOT_ID) ||
      !/^[A-F0-9]{16}:[a-f0-9]{32}$/.test(WORKSPACE_ROOT_ID)) {
    throw new Error('Invalid disposable Host fixture input.');
  }

  const dataRootPath = path.join(DATA_ROOT, 'hub-instance');
  const databasePath = path.join(dataRootPath, 'hub.sqlite');
  const tokenPath = path.join(dataRootPath, '.hub-token');
  const workspacePath = path.join(WORKSPACE_ROOT, 'default');
  const tokenBytes = Buffer.from('acquisition-fixture-disposable-host-token\n', 'utf8');

  let records = journal.beginAcquisitionJournal({
    txId: TX_ID,
    journalRootIdentity: DATA_ROOT_ID,
    allowedRoots: [
      { path: DATA_ROOT, identity: DATA_ROOT_ID },
      { path: WORKSPACE_ROOT, identity: WORKSPACE_ROOT_ID }
    ],
    createdAtUtc: '2026-12-18T15:50:00.000Z'
  });

  const store = await openWindowsAcquisitionJournalStore({
    rootPath: DATA_ROOT,
    rootIdentity: DATA_ROOT_ID,
    txId: TX_ID,
    mode: 'create'
  });
  await store.append(records);
  maybeCrash('after-begin');

  const dataResult = await createTracked(store, records, {
    key: 'data',
    allowedRootPath: DATA_ROOT,
    allowedRootIdentity: DATA_ROOT_ID,
    parentPath: DATA_ROOT,
    parentIdentity: DATA_ROOT_ID,
    leafName: 'hub-instance',
    objectType: 'directory'
  });
  records = dataResult.records;

  const databaseResult = await createTracked(store, records, {
    key: 'database',
    allowedRootPath: DATA_ROOT,
    allowedRootIdentity: DATA_ROOT_ID,
    parentPath: dataRootPath,
    parentIdentity: dataResult.created.objectIdentity,
    leafName: 'hub.sqlite',
    objectType: 'file'
  });
  records = databaseResult.records;
  maybeCrash('after-database-created-before-init');

  const { DatabaseSync } = require('node:sqlite');
  const database = new DatabaseSync(databasePath);
  try {
    database.exec(
      "PRAGMA journal_mode=DELETE; CREATE TABLE runtime_probe (id INTEGER PRIMARY KEY, value TEXT NOT NULL); INSERT INTO runtime_probe(value) VALUES ('acquisition-fixture-initialized');"
    );
    const integrity = database.prepare('PRAGMA integrity_check').get();
    if (integrity.integrity_check !== 'ok') throw new Error('Disposable SQLite integrity check failed.');
  } finally {
    database.close();
  }
  maybeCrash('after-database-initialized');

  const tokenResult = await createTracked(store, records, {
    key: 'token',
    allowedRootPath: DATA_ROOT,
    allowedRootIdentity: DATA_ROOT_ID,
    parentPath: dataRootPath,
    parentIdentity: dataResult.created.objectIdentity,
    leafName: '.hub-token',
    objectType: 'file'
  });
  records = tokenResult.records;
  fs.writeFileSync(tokenPath, tokenBytes, { flag: 'r+' });
  if (!fs.readFileSync(tokenPath).equals(tokenBytes)) throw new Error('Disposable token readback mismatch.');
  maybeCrash('after-token-initialized');

  const workspaceResult = await createTracked(store, records, {
    key: 'workspace',
    allowedRootPath: WORKSPACE_ROOT,
    allowedRootIdentity: WORKSPACE_ROOT_ID,
    parentPath: WORKSPACE_ROOT,
    parentIdentity: WORKSPACE_ROOT_ID,
    leafName: 'default',
    objectType: 'directory'
  });
  records = workspaceResult.records;

  const identityProbe = await inspectWindowsRuntimeConfig({
    schemaVersion: 1,
    instanceId: 'host-fault-identity-probe',
    environment: 'test',
    paths: {
      dataRoot: path.join(CONFIG_ROOT, 'runtime'),
      databaseFile: path.join(CONFIG_ROOT, 'runtime', 'hub.sqlite'),
      tokenFile: path.join(CONFIG_ROOT, 'runtime', '.hub-token'),
      workspaceRoots: [path.join(CONFIG_ROOT, 'workspace')]
    },
    network: { host: '127.0.0.1', port: 0 },
    startup: { director: 'disabled' },
    integrations: { workers: 'disabled', psec: 'mock', tunnel: 'mock' },
    inheritProcessEnvironment: false
  }, {
    protectedRoots: [dataRootPath, databasePath, tokenPath, workspacePath]
  });
  if (identityProbe.ok !== true || identityProbe.protectedRoots.length !== 4) {
    throw new Error('Disposable Host protected-identity inspection failed.');
  }
  const identities = identityProbe.protectedRoots.map(item => item.fileIdentity);
  const expectedIdentities = [
    dataResult.created.objectIdentity,
    databaseResult.created.objectIdentity,
    tokenResult.created.objectIdentity,
    workspaceResult.created.objectIdentity
  ];
  if (identities.some((identity, index) => identity !== expectedIdentities[index])) {
    throw new Error('Disposable Host protected identities do not match created handles.');
  }
  maybeCrash('after-identity-tracking');
  maybeCrash('before-commit');

  records = await append(store, records, 'COMMIT', {
    committedAtUtc: '2026-12-18T15:51:00.000Z',
    instanceId: 'acquisition-fixture-disposable-host',
    dataRootIdentity: dataResult.created.objectIdentity,
    databaseFileIdentity: databaseResult.created.objectIdentity,
    tokenFileIdentity: tokenResult.created.objectIdentity,
    workspaceRootIdentities: [workspaceResult.created.objectIdentity]
  });
  if (journal.inspectJournal(records).state !== 'committed') {
    throw new Error('Disposable Host COMMIT record did not produce committed state.');
  }
  maybeCrash('after-commit-before-report');

  // The crash test always exits at one of the explicit points above.
  await store.close();
  process.exit(0);
}

main().catch(error => {
  process.stderr.write((error.stack || String(error)) + '\n');
  process.exit(1);
});
