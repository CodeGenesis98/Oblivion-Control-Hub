'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');

const { inspectWindowsRuntimeConfig } = require('../../packages/runtime-config');
const { inspectJournal } = require('../../packages/runtime-config/acquisition-journal.cjs');
const {
  openWindowsAcquisitionJournalStore
} = require('../../packages/runtime-config/windows-acquisition-journal-store.cjs');
const {
  recoverTransaction
} = require('../fixtures/windows-host-journaled-probe.cjs');

const OWNER = path.join(__dirname, '../fixtures/windows-host-runtime-ready-owner.cjs');
const QA_PARENT = process.env.OBLIVION_HUB_QA_ROOT || path.join(os.tmpdir(), 'oblivion-control-hub-qa');

async function makeEnvironment(t, options = {}) {
  fs.mkdirSync(QA_PARENT, { recursive: true });
  const base = fs.mkdtempSync(path.join(QA_PARENT, 'runtime-ready-runtime-ready-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));

  const allowedData = path.join(base, 'allowed-data');
  const workspaceAnchor = path.join(base, 'allowed-workspace');
  const protectedRoot = path.join(base, 'host-protected');
  const configRoot = path.join(base, 'config');
  for (const directory of [allowedData, workspaceAnchor, protectedRoot, configRoot]) {
    fs.mkdirSync(directory);
  }

  const config = {
    schemaVersion: 1,
    instanceId: 'runtime-ready-runtime-ready-test',
    environment: 'test',
    paths: {
      dataRoot: path.join(configRoot, 'runtime'),
      databaseFile: path.join(configRoot, 'runtime', 'hub.sqlite'),
      tokenFile: path.join(configRoot, 'runtime', '.hub-token'),
      workspaceRoots: [path.join(configRoot, 'workspace')]
    },
    network: { host: '127.0.0.1', port: 0 },
    startup: { director: 'disabled' },
    integrations: { workers: 'disabled', psec: 'mock', tunnel: 'mock' },
    inheritProcessEnvironment: false
  };
  const inspection = await inspectWindowsRuntimeConfig(config, {
    protectedRoots: [allowedData, workspaceAnchor]
  });
  assert.equal(inspection.ok, true, JSON.stringify(inspection.error || null));

  const paths = {
    dataRoot: options.nested
      ? path.join(allowedData, 'instances', 'hub-instance')
      : path.join(allowedData, 'hub-instance'),
    databaseFile: options.nested
      ? path.join(allowedData, 'instances', 'hub-instance', 'state', 'hub.sqlite')
      : path.join(allowedData, 'hub-instance', 'hub.sqlite'),
    tokenFile: path.join(allowedData, 'hub-instance', '.hub-token'),
    workspaceRoots: [options.nested
      ? path.join(workspaceAnchor, 'projects', 'default')
      : path.join(workspaceAnchor, 'default')]
  };
  const request = {
    schemaVersion: 1,
    instanceId: config.instanceId,
    paths,
    protectedRoots: [protectedRoot],
    allowedRoots: [allowedData, workspaceAnchor]
  };

  return {
    base,
    allowedData,
    workspaceAnchor,
    protectedRoot,
    paths,
    request,
    allowedRoots: [
      { rootPath: allowedData, rootIdentity: inspection.protectedRoots[0].fileIdentity },
      { rootPath: workspaceAnchor, rootIdentity: inspection.protectedRoots[1].fileIdentity }
    ],
    configPath: path.join(base, 'owner-config.json'),
    helperTempRoot: path.join(base, 'host-helper')
  };
}

function runOwner(env, options = {}) {
  const txId = options.txId || crypto.randomBytes(16).toString('hex');
  const config = {
    txId,
    request: env.request,
    tempRoot: env.helperTempRoot,
    runtimeFaultPoint: options.runtimeFaultPoint || '',
    ownerFaultPoint: options.ownerFaultPoint || '',
    hostFaultPoint: options.hostFaultPoint || '',
    timeoutMs: 60000
  };
  fs.writeFileSync(env.configPath, JSON.stringify(config), { flag: 'wx' });

  const systemRoot = process.env.SystemRoot || process.env.WINDIR || 'C:\\Windows';
  const temp = process.env.TEMP || path.join(systemRoot, 'Temp');
  const childEnv = {
    SystemRoot: systemRoot,
    WINDIR: systemRoot,
    PATH: path.join(systemRoot, 'System32'),
    TEMP: temp,
    TMP: temp,
    ComSpec: path.join(systemRoot, 'System32', 'cmd.exe'),
    PATHEXT: '.COM;.EXE;.BAT;.CMD',
    OBLIVION_HUB_QA_ROOT: QA_PARENT
  };

  const child = spawn(process.execPath, [OWNER, env.configPath], {
    cwd: path.dirname(OWNER),
    env: childEnv,
    windowsHide: true,
    shell: false,
    stdio: ['ignore', 'pipe', 'pipe']
  });

  return new Promise((resolve, reject) => {
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      try { child.kill(); } catch {}
      reject(new Error('Runtime ready owner process timed out. ' + stderr.slice(-4000)));
    }, 90000);

    child.stdout.setEncoding('utf8').on('data', chunk => {
      if (stdout.length < 65536) stdout += chunk.slice(0, 65536 - stdout.length);
    });
    child.stderr.setEncoding('utf8').on('data', chunk => {
      if (stderr.length < 16384) stderr += chunk.slice(0, 16384 - stderr.length);
    });
    child.once('error', error => {
      clearTimeout(timer);
      reject(error);
    });
    child.once('close', (code, signal) => {
      clearTimeout(timer);
      const lines = stdout.split(/\r?\n/).filter(Boolean);
      let result = null;
      if (lines.length) {
        try { result = JSON.parse(lines[lines.length - 1]); }
        catch (error) {
          return reject(new Error('Runtime ready owner returned invalid JSON: ' + error.message + ' stderr=' + stderr));
        }
      }
      resolve({ txId, code, signal, result, stdout, stderr });
    });
  });
}

async function readJournal(env, txId) {
  const store = await openWindowsAcquisitionJournalStore({
    rootPath: env.allowedData,
    rootIdentity: env.allowedRoots[0].rootIdentity,
    txId,
    mode: 'open'
  });
  try {
    const records = await store.read();
    const summary = inspectJournal(records);
    const commit = records.find(record => record.type === 'COMMIT') || null;
    return { records, summary, commit };
  } finally {
    await store.close();
  }
}

function assertAbsent(paths) {
  for (const target of [paths.dataRoot, paths.databaseFile, paths.tokenFile, ...paths.workspaceRoots]) {
    assert.equal(fs.existsSync(target), false, 'Expected rollback to remove ' + target);
  }
  for (const suffix of ['-journal', '-wal', '-shm']) {
    assert.equal(fs.existsSync(paths.databaseFile + suffix), false);
  }
}

function assertPresent(paths) {
  for (const target of [paths.dataRoot, paths.databaseFile, paths.tokenFile, ...paths.workspaceRoots]) {
    assert.equal(fs.existsSync(target), true, 'Expected committed target to remain ' + target);
  }
}

function verifyRuntimeReady(env, txId, options = {}) {
  const token = fs.readFileSync(env.paths.tokenFile);
  assert.equal(token.length, 64);
  assert.match(token.toString('ascii'), /^[a-f0-9]{64}$/);
  const tokenHash = crypto.createHash('sha256').update(token).digest('hex');

  const db = new DatabaseSync(env.paths.databaseFile, { readOnly: true });
  try {
    assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
    const mode = db.prepare('PRAGMA journal_mode').get().journal_mode;
    const row = db.prepare([
      'SELECT status, schema_version, instance_id, acquisition_tx_id,',
      '  data_root_file_id, database_file_id, token_file_id, token_sha256',
      'FROM runtime_bootstrap_state WHERE singleton=1'
    ].join('\n')).get();
    assert.ok(row);
    assert.equal(row.status, 'RUNTIME_READY');
    assert.equal(row.schema_version, 1);
    assert.equal(row.instance_id, env.request.instanceId);
    assert.equal(row.acquisition_tx_id, txId);
    assert.equal(row.token_sha256, tokenHash);
    if (options.commit) {
      assert.equal(row.data_root_file_id, options.commit.data.dataRootIdentity);
      assert.equal(row.database_file_id, options.commit.data.databaseFileIdentity);
      assert.equal(row.token_file_id, options.commit.data.tokenFileIdentity);
    }
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all()
      .map(item => item.name);
    for (const required of [
      'agents', 'events', 'projects', 'runtime_bootstrap_probe',
      'runtime_bootstrap_state', 'tasks'
    ]) assert.ok(tables.includes(required), 'missing runtime table ' + required);
    assert.ok(mode === 'memory' || mode === 'delete' || mode === 'wal');
    return { tokenBytes: token.length, tokenSha256: tokenHash, journalMode: mode, tables };
  } finally {
    db.close();
  }
}

function activatePostCommitWal(env) {
  const db = new DatabaseSync(env.paths.databaseFile);
  let mode;
  try {
    mode = db.prepare('PRAGMA journal_mode=WAL').get().journal_mode;
    assert.equal(mode, 'wal');
    db.exec('PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON; BEGIN IMMEDIATE;');
    db.prepare('INSERT INTO runtime_bootstrap_probe(probe_id,created_at_utc) VALUES(?,?)')
      .run('post-commit-wal-probe', new Date().toISOString());
    db.exec('COMMIT;');
    assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
    assert.equal(db.prepare('PRAGMA synchronous').get().synchronous, 2);
    assert.equal(fs.existsSync(env.paths.databaseFile + '-wal'), true);
  } finally {
    db.close();
  }
  for (const suffix of ['-journal', '-wal', '-shm']) {
    assert.equal(fs.existsSync(env.paths.databaseFile + suffix), false, 'sidecar retained after close: ' + suffix);
  }
}

async function recoverPending(env, txId) {
  const recovery = await recoverTransaction(txId, env.allowedRoots);
  assert.equal(recovery.blockers.length, 0, JSON.stringify(recovery.blockers));
  assert.equal(recovery.preparation.plan.state, 'pending');
  assert.equal(recovery.preparation.plan.blocked, false);
  assert.equal(recovery.completion.outcome, 'rolled-back');
  return recovery;
}

const preCommitFaults = [
  'before-database-open',
  'after-database-open',
  'after-schema-transaction',
  'after-schema-integrity',
  'after-database-fsync',
  'after-token-write-before-fsync',
  'after-token-fsync-before-readback',
  'after-token-readback',
  'after-runtime-ready-row-commit-before-close',
  'after-runtime-ready-close-before-fsync',
  'after-runtime-ready-fsync-before-reopen',
  'after-runtime-ready-reopen-verified'
];

test('Disposable actual Host helper reaches RUNTIME_READY before durable acquisition COMMIT', {
  skip: process.platform !== 'win32'
}, async t => {
  await t.test('fresh runtime initializes, flushes and reopens SQLite/token, then commits and runs in WAL mode', async t => {
    const env = await makeEnvironment(t);
    const run = await runOwner(env);
    assert.equal(run.code, 0, run.stderr);
    assert.ok(run.result);
    assert.equal(run.result.crashed, false, JSON.stringify(run.result));
    assert.equal(run.result.reportOk, true);
    assert.equal(run.result.journalCommitted, true);
    assert.equal(run.result.runtimeReady, true);
    assert.equal(run.result.runtimeMarker, 'RUNTIME_READY');
    assert.equal(run.result.tokenBytes, 64);
    assert.equal(run.result.sqliteIntegrity, 'ok');
    assert.deepEqual(run.result.precommitSidecars, []);
    assertPresent(env.paths);

    const journal = await readJournal(env, run.txId);
    assert.ok(journal.commit);
    assert.equal(journal.records.at(-2).type, 'RUNTIME_READY');
    assert.equal(journal.records.at(-1).type, 'COMMIT');
    assert.equal(journal.summary.state, 'committed');
    assert.equal(journal.summary.runtimeReady.sqliteIntegrity, 'ok');
    assert.equal(journal.summary.runtimeReady.sqliteJournalMode, 'memory');
    assert.equal(journal.summary.runtimeReady.sqliteReopenedJournalMode, 'delete');
    assert.equal(journal.summary.runtimeReady.tokenReadbackVerified, true);
    assert.equal(journal.summary.runtimeReady.databaseReopened, true);
    const ready = verifyRuntimeReady(env, run.txId, { commit: journal.commit });
    assert.equal(ready.tokenBytes, 64);
    assert.equal(ready.tokenSha256.length, 64);
    assert.equal(journal.records.at(-1).type, 'COMMIT');
    activatePostCommitWal(env);
    const afterWal = verifyRuntimeReady(env, run.txId, { commit: journal.commit });
    assert.equal(afterWal.journalMode, 'wal');
  });

  for (const point of preCommitFaults) {
    await t.test('owner crash before acquisition COMMIT: ' + point, async t => {
      const env = await makeEnvironment(t);
      const run = await runOwner(env, { runtimeFaultPoint: point });
      assert.equal(run.code, 73, 'expected injected owner death at ' + point + ': ' + run.stderr);
      assert.equal(run.result, null);
      const recovery = await recoverPending(env, run.txId);
      assert.ok(recovery.completion.operationResults.length >= 2);
      assertAbsent(env.paths);
      const journal = await readJournal(env, run.txId);
      assert.equal(journal.records.at(-1).type, 'RECOVERY_COMPLETE');
    });
  }

  await t.test('owner crash after verified RUNTIME_READY but before journal COMMIT rolls back disposable targets', async t => {
    const env = await makeEnvironment(t);
    const run = await runOwner(env, { ownerFaultPoint: 'after-runtime-ready-before-commit' });
    assert.equal(run.code, 73);
    assert.equal(run.result, null);
    await recoverPending(env, run.txId);
    assertAbsent(env.paths);
  });

  await t.test('owner crash after durable RUNTIME_READY record but before COMMIT recovers every target', async t => {
    const env = await makeEnvironment(t);
    const run = await runOwner(env, { ownerFaultPoint: 'after-runtime-ready-record-before-commit' });
    assert.equal(run.code, 73);
    assert.equal(run.result, null);

    const interrupted = await readJournal(env, run.txId);
    assert.equal(interrupted.summary.state, 'pending');
    assert.ok(interrupted.summary.runtimeReady);
    assert.equal(interrupted.summary.runtimeReady.tokenLengthBytes, 64);
    assert.equal(interrupted.commit, null);
    assert.equal(interrupted.records.at(-1).type, 'RUNTIME_READY');

    await recoverPending(env, run.txId);
    assertAbsent(env.paths);
  });

  await t.test('helper crash after durable acquisition COMMIT preserves verified database and token', async t => {
    const env = await makeEnvironment(t);
    const run = await runOwner(env, { hostFaultPoint: 'after-commit-before-report' });
    assert.equal(run.code, 0, run.stderr);
    assert.ok(run.result);
    assert.equal(run.result.crashed, true);
    assert.equal(run.result.journalCommitted, true);
    assert.equal(run.result.runtimeReady, true);
    assert.equal(run.result.recoveryOutcome, 'committed-preserved');
    assert.deepEqual(run.result.recoveryBlockers, []);
    assertPresent(env.paths);

    const journal = await readJournal(env, run.txId);
    assert.ok(journal.commit);
    assert.equal(journal.records.at(-1).type, 'RECOVERY_COMPLETE');
    assert.equal(journal.records.at(-1).data.outcome, 'committed-preserved');
    verifyRuntimeReady(env, run.txId, { commit: journal.commit });
  });

  await t.test('a pre-existing token is never overwritten; only newly owned siblings are rolled back', async t => {
    const env = await makeEnvironment(t);
    fs.mkdirSync(env.paths.dataRoot);
    const sentinel = Buffer.from('OWNER-EXISTING-TOKEN-CANARY', 'ascii');
    fs.writeFileSync(env.paths.tokenFile, sentinel, { flag: 'wx' });

    const run = await runOwner(env);
    assert.equal(run.code, 0, run.stderr);
    assert.ok(run.result);
    assert.equal(run.result.journalCommitted, false);
    assert.equal(run.result.runtimeReady, false);
    assert.match(run.result.errorCode, /PREEXISTING_RUNTIME_TARGET:DATA_ROOT/);
    assert.equal(run.result.recoveryOutcome, 'rolled-back');
    assert.deepEqual(fs.readFileSync(env.paths.tokenFile), sentinel);
    assert.equal(fs.existsSync(env.paths.dataRoot), true);
    assert.equal(fs.existsSync(env.paths.databaseFile), false);
    assert.equal(fs.existsSync(env.paths.workspaceRoots[0]), false);
  });
});
