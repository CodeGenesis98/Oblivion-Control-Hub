'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const { runJournaledHost } = require('./windows-host-journaled-probe.cjs');
const { inspectJournal } = require('../../packages/runtime-config/acquisition-journal.cjs');

const CONFIG_PATH = process.argv[2];

function crashAt(point, expected) {
  if (expected === point) process.exit(73);
}

function fsyncPath(filePath) {
  const descriptor = fs.openSync(filePath, 'r+');
  try {
    fs.fsyncSync(descriptor);
  } finally {
    fs.closeSync(descriptor);
  }
}

function writeAll(descriptor, bytes) {
  let offset = 0;
  while (offset < bytes.length) {
    const written = fs.writeSync(descriptor, bytes, offset, bytes.length - offset, offset);
    if (!Number.isInteger(written) || written <= 0) {
      throw new Error('TOKEN_WRITE_DID_NOT_PROGRESS');
    }
    offset += written;
  }
}

function initializeDisposableRuntime(context, config) {
  const { request, commit, txId, records } = context;
  const { databaseFile, tokenFile, dataRoot, workspaceRoots } = request.paths;
  const expectedFault = config.runtimeFaultPoint || '';

  if (typeof commit.databaseFileIdentity !== 'string' ||
      typeof commit.tokenFileIdentity !== 'string' ||
      typeof commit.dataRootIdentity !== 'string' ||
      !Array.isArray(commit.workspaceRootIdentities) ||
      !Array.isArray(workspaceRoots) ||
      commit.workspaceRootIdentities.length !== workspaceRoots.length) {
    throw new Error('RUNTIME_COMMIT_IDENTITIES_REQUIRED');
  }

  for (const [label, target] of [
    ['DATABASE', databaseFile],
    ['TOKEN', tokenFile],
    ['DATA_ROOT', dataRoot],
    ...workspaceRoots.map((target, index) => ['WORKSPACE_' + index, target])
  ]) {
    if (!path.isAbsolute(target) || !fs.existsSync(target)) {
      throw new Error(label + '_TARGET_NOT_PRESENT');
    }
  }

  const journalState = inspectJournal(records);
  const createdOperations = journalState.operations;
  function assertCreatedByThisTransaction(label, target, expectedIdentity, expectedType) {
    const targetKey = path.win32.normalize(target).toLowerCase();
    const operation = createdOperations.find(item =>
      path.win32.normalize(path.win32.join(item.intent.parentPath, item.intent.leafName)).toLowerCase() === targetKey
    );
    if (!operation || operation.intent.objectType !== expectedType) {
      throw new Error('RUNTIME_TARGET_ACQUISITION_MISSING:' + label);
    }
    if (operation.outcome !== 'created') {
      throw new Error('PREEXISTING_RUNTIME_TARGET:' + label);
    }
    if (operation.objectIdentity !== expectedIdentity) {
      throw new Error('RUNTIME_TARGET_IDENTITY_MISMATCH:' + label);
    }
  }

  assertCreatedByThisTransaction('DATA_ROOT', dataRoot, commit.dataRootIdentity, 'directory');
  assertCreatedByThisTransaction('DATABASE', databaseFile, commit.databaseFileIdentity, 'file');
  assertCreatedByThisTransaction('TOKEN', tokenFile, commit.tokenFileIdentity, 'file');
  workspaceRoots.forEach((target, index) => {
    assertCreatedByThisTransaction('WORKSPACE_' + index, target, commit.workspaceRootIdentities[index], 'directory');
  });

  if (fs.statSync(tokenFile).size !== 0) {
    throw new Error('PREEXISTING_TOKEN_MUST_NOT_BE_OVERWRITTEN');
  }

  crashAt('before-database-open', expectedFault);

  const database = new DatabaseSync(databaseFile);
  let databaseOpen = true;
  try {
    crashAt('after-database-open', expectedFault);

    const journalMode = database.prepare('PRAGMA journal_mode=MEMORY').get().journal_mode;
    if (journalMode !== 'memory') throw new Error('PRECOMMIT_SQLITE_MEMORY_JOURNAL_REQUIRED');
    database.exec('PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=1000;');

    database.exec('BEGIN IMMEDIATE');
    try {
      database.exec([
        'CREATE TABLE projects (',
        '  id TEXT PRIMARY KEY, name TEXT NOT NULL, kind TEXT NOT NULL,',
        "  status TEXT NOT NULL DEFAULT 'ACTIVE', created_at TEXT NOT NULL",
        ');',
        'CREATE TABLE agents (',
        '  id TEXT PRIMARY KEY, name TEXT NOT NULL, kind TEXT NOT NULL,',
        '  status TEXT NOT NULL, adapter TEXT NOT NULL, created_at TEXT NOT NULL',
        ');',
        'CREATE TABLE tasks (',
        '  id TEXT PRIMARY KEY, title TEXT NOT NULL, status TEXT NOT NULL,',
        '  created_at TEXT NOT NULL, updated_at TEXT NOT NULL',
        ');',
        'CREATE TABLE events (',
        '  id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, kind TEXT NOT NULL,',
        "  actor TEXT NOT NULL, message TEXT NOT NULL, metadata TEXT NOT NULL DEFAULT '{}'",
        ');',
        'CREATE TABLE runtime_bootstrap_state (',
        '  singleton INTEGER PRIMARY KEY CHECK(singleton = 1),',
        "  status TEXT NOT NULL CHECK(status = 'RUNTIME_READY'),",
        '  schema_version INTEGER NOT NULL CHECK(schema_version = 1),',
        '  instance_id TEXT NOT NULL, acquisition_tx_id TEXT NOT NULL UNIQUE,',
        '  data_root_file_id TEXT NOT NULL, database_file_id TEXT NOT NULL,',
        '  token_file_id TEXT NOT NULL,',
        '  token_sha256 TEXT NOT NULL CHECK(length(token_sha256) = 64),',
        '  ready_at_utc TEXT NOT NULL',
        ');',
        'CREATE TABLE runtime_bootstrap_probe (',
        '  probe_id TEXT PRIMARY KEY, created_at_utc TEXT NOT NULL',
        ');'
      ].join('\n'));
      database.exec('PRAGMA user_version=1; COMMIT;');
    } catch (error) {
      try { database.exec('ROLLBACK'); } catch {}
      throw error;
    }

    crashAt('after-schema-transaction', expectedFault);

    const integrity = database.prepare('PRAGMA integrity_check').get().integrity_check;
    if (integrity !== 'ok') throw new Error('SQLITE_SCHEMA_INTEGRITY_CHECK_FAILED');
    crashAt('after-schema-integrity', expectedFault);
  } finally {
    database.close();
    databaseOpen = false;
  }

  if (databaseOpen) throw new Error('SQLITE_HANDLE_NOT_CLOSED');
  crashAt('after-database-close-before-fsync', expectedFault);
  fsyncPath(databaseFile);
  crashAt('after-database-fsync', expectedFault);

  // The token is disposable test material. It is never emitted to stdout or written to a log.
  const tokenBytes = crypto.randomBytes(32);
  const tokenText = tokenBytes.toString('hex');
  if (!/^[a-f0-9]{64}$/.test(tokenText)) throw new Error('DISPOSABLE_TOKEN_FORMAT_INVALID');

  crashAt('before-token-write', expectedFault);
  const tokenDescriptor = fs.openSync(tokenFile, 'r+');
  try {
    writeAll(tokenDescriptor, Buffer.from(tokenText, 'ascii'));
    crashAt('after-token-write-before-fsync', expectedFault);
    fs.fsyncSync(tokenDescriptor);
    crashAt('after-token-fsync-before-readback', expectedFault);
  } finally {
    fs.closeSync(tokenDescriptor);
  }

  const tokenReadback = fs.readFileSync(tokenFile);
  const tokenFormatValid = tokenReadback.length === 64 &&
    /^[a-f0-9]{64}$/.test(tokenReadback.toString('ascii'));
  if (!tokenFormatValid || !crypto.timingSafeEqual(tokenReadback, Buffer.from(tokenText, 'ascii'))) {
    throw new Error('TOKEN_READBACK_VALIDATION_FAILED');
  }
  const tokenSha256 = crypto.createHash('sha256').update(tokenReadback).digest('hex');
  crashAt('after-token-readback', expectedFault);

  const readyDatabase = new DatabaseSync(databaseFile);
  try {
    const readyJournalMode = readyDatabase.prepare('PRAGMA journal_mode=MEMORY').get().journal_mode;
    if (readyJournalMode !== 'memory') throw new Error('RUNTIME_READY_MEMORY_JOURNAL_REQUIRED');
    readyDatabase.exec('PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON; BEGIN IMMEDIATE;');
    try {
      readyDatabase.prepare([
        'INSERT INTO runtime_bootstrap_state (',
        '  singleton, status, schema_version, instance_id, acquisition_tx_id,',
        '  data_root_file_id, database_file_id, token_file_id, token_sha256, ready_at_utc',
        ") VALUES (1, 'RUNTIME_READY', 1, ?, ?, ?, ?, ?, ?, ?)"
      ].join('\n')).run(
        request.instanceId,
        txId,
        commit.dataRootIdentity,
        commit.databaseFileIdentity,
        commit.tokenFileIdentity,
        tokenSha256,
        new Date().toISOString()
      );
      readyDatabase.exec('COMMIT;');
    } catch (error) {
      try { readyDatabase.exec('ROLLBACK'); } catch {}
      throw error;
    }
    crashAt('after-runtime-ready-row-commit-before-close', expectedFault);
    if (readyDatabase.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok') {
      throw new Error('RUNTIME_READY_SQLITE_INTEGRITY_FAILED');
    }
  } finally {
    readyDatabase.close();
  }

  crashAt('after-runtime-ready-close-before-fsync', expectedFault);
  fsyncPath(databaseFile);
  crashAt('after-runtime-ready-fsync-before-reopen', expectedFault);

  const verifyDatabase = new DatabaseSync(databaseFile, { readOnly: true });
  let readyRow;
  let reopenedJournalMode;
  try {
    if (verifyDatabase.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok') {
      throw new Error('RUNTIME_READY_REOPEN_INTEGRITY_FAILED');
    }
    reopenedJournalMode = verifyDatabase.prepare('PRAGMA journal_mode').get().journal_mode;
    if (reopenedJournalMode !== 'delete') {
      throw new Error('RUNTIME_READY_REOPEN_JOURNAL_MODE_INVALID');
    }
    readyRow = verifyDatabase.prepare([
      'SELECT status, schema_version, instance_id, acquisition_tx_id,',
      '  data_root_file_id, database_file_id, token_file_id, token_sha256',
      'FROM runtime_bootstrap_state WHERE singleton=1'
    ].join('\n')).get();
  } finally {
    verifyDatabase.close();
  }

  const markerMatches = readyRow &&
    readyRow.status === 'RUNTIME_READY' &&
    readyRow.schema_version === 1 &&
    readyRow.instance_id === request.instanceId &&
    readyRow.acquisition_tx_id === txId &&
    readyRow.data_root_file_id === commit.dataRootIdentity &&
    readyRow.database_file_id === commit.databaseFileIdentity &&
    readyRow.token_file_id === commit.tokenFileIdentity &&
    readyRow.token_sha256 === tokenSha256;
  if (!markerMatches) throw new Error('RUNTIME_READY_MARKER_REOPEN_VALIDATION_FAILED');

  const tokenAfterReopen = fs.readFileSync(tokenFile);
  if (!crypto.timingSafeEqual(tokenAfterReopen, Buffer.from(tokenText, 'ascii'))) {
    throw new Error('TOKEN_CHANGED_AFTER_DATABASE_REOPEN');
  }

  const sidecars = ['-journal', '-wal', '-shm']
    .map(suffix => databaseFile + suffix)
    .filter(filePath => fs.existsSync(filePath));
  if (sidecars.length) throw new Error('PRECOMMIT_SQLITE_SIDECAR_PRESENT');

  crashAt('after-runtime-ready-reopen-verified', expectedFault);

  return {
    ready: true,
    marker: 'RUNTIME_READY',
    txId,
    databaseSchemaVersion: 1,
    tokenBytes: tokenReadback.length,
    tokenSha256,
    databaseBytes: fs.statSync(databaseFile).size,
    sqliteIntegrity: 'ok',
    sqliteJournalMode: 'memory',
    sqliteReopenedJournalMode: reopenedJournalMode,
    databaseReopened: true,
    tokenReadbackVerified: true,
    precommitSidecars: sidecars
  };
}

async function main() {
  if (!CONFIG_PATH) throw new Error('OWNER_CONFIG_PATH_REQUIRED');
  const config = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
  if (!config || typeof config !== 'object' ||
      typeof config.txId !== 'string' ||
      !config.request || typeof config.request !== 'object' ||
      typeof config.tempRoot !== 'string') {
    throw new Error('OWNER_CONFIG_INVALID');
  }

  const result = await runJournaledHost({
    request: config.request,
    txId: config.txId,
    tempRoot: config.tempRoot,
    cleanupTempRoot: false,
    timeoutMs: config.timeoutMs || 45000,
    faultPoint: config.hostFaultPoint || '',
    ownerFaultPoint: config.ownerFaultPoint || '',
    recoveryFaultPoint: config.recoveryFaultPoint || '',
    beforeCommit: context => initializeDisposableRuntime(context, config)
  });

  const safeResult = {
    txId: result.txId,
    crashed: result.crashed,
    journalCommitted: result.journalCommitted,
    reportOk: result.report ? result.report.ok === true : null,
    errorCode: result.error ? String(result.error).slice(0, 100) : null,
    runtimeReady: result.runtime?.ready === true,
    runtimeMarker: result.runtime?.marker || null,
    tokenBytes: result.runtime?.tokenBytes || null,
    databaseBytes: result.runtime?.databaseBytes || null,
    sqliteIntegrity: result.runtime?.sqliteIntegrity || null,
    sqliteJournalMode: result.runtime?.sqliteJournalMode || null,
    sqliteReopenedJournalMode: result.runtime?.sqliteReopenedJournalMode || null,
    precommitSidecars: result.runtime?.precommitSidecars || null,
    recoveryOutcome: result.recovery?.completion?.outcome || null,
    recoveryBlockers: (result.recovery?.blockers || []).map(item => item.code || 'UNKNOWN').slice(0, 10),
    recordTypes: (result.records || []).map(record => record.type)
  };
  process.stdout.write(JSON.stringify(safeResult) + '\n');
}

main().catch(error => {
  process.stderr.write((error.stack || String(error)) + '\n');
  process.exitCode = 1;
});
