'use strict';

const path = require('node:path');
const { spawnSync } = require('node:child_process');
const journal = require('../../packages/runtime-config/acquisition-journal.cjs');
const {
  openWindowsAcquisitionJournalStore
} = require('../../packages/runtime-config/windows-acquisition-journal-store.cjs');

const rootPath = process.env.OBLIVION_ACQ_CRASH_ROOT;
const rootIdentity = process.env.OBLIVION_ACQ_CRASH_ROOT_ID;
const txId = process.env.OBLIVION_ACQ_CRASH_TX_ID;
const operationId = process.env.OBLIVION_ACQ_CRASH_OPERATION_ID;
const eaNonce = process.env.OBLIVION_ACQ_CRASH_NONCE;
const leafName = process.env.OBLIVION_ACQ_CRASH_LEAF_NAME;
const objectType = process.env.OBLIVION_ACQ_CRASH_OBJECT_TYPE || 'directory';
const createFixture = path.join(__dirname, 'windows-acquisition-object-create-probe.ps1');

async function main() {
  const store = await openWindowsAcquisitionJournalStore({
    rootPath,
    rootIdentity,
    txId,
    mode: 'create'
  });

  let records = journal.beginAcquisitionJournal({
    txId,
    journalRootIdentity: rootIdentity,
    allowedRoots: [{ path: rootPath, identity: rootIdentity }],
    createdAtUtc: '2026-12-18T14:30:00.000Z'
  });
  await store.append(records);

  records = journal.appendJournalRecord(records, 'CREATE_INTENT', {
    operationId,
    allowedRootIdentity: rootIdentity,
    parentIdentity: rootIdentity,
    parentPath: rootPath,
    leafName,
    objectType,
    eaNonce
  });
  await store.append(records);

  const created = spawnSync('powershell.exe', [
    '-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
    '-File', createFixture
  ], {
    windowsHide: true,
    encoding: 'utf8',
    env: {
      ...process.env,
      OBLIVION_ACQ_OBJECT_ROOT: rootPath,
      OBLIVION_ACQ_OBJECT_ROOT_ID: rootIdentity,
      OBLIVION_ACQ_OBJECT_NAME: leafName,
      OBLIVION_ACQ_OBJECT_TYPE: objectType,
      OBLIVION_ACQ_OBJECT_TX_ID: txId,
      OBLIVION_ACQ_OBJECT_NONCE: eaNonce
    }
  });

  if (created.error) throw created.error;
  if (created.status !== 0) {
    throw new Error('Crash fixture object create failed: ' + created.stderr);
  }

  // This is intentional abrupt termination: do not call Store.close(), do not
  // append CREATE_CREATED, and let parent-pipe EOF release the helper handles.
  process.exit(73);
}

main().catch(error => {
  process.stderr.write((error.stack || String(error)) + '\n');
  process.exit(1);
});
