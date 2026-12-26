'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const test = require('node:test');
const crypto = require('node:crypto');

const journalApi = require('../../packages/runtime-config/acquisition-journal.cjs');
const { inspectWindowsRuntimeConfig } = require('../../packages/runtime-config');

async function getActualRootIdentity(root) {
  const workspaceRoot = path.join(path.dirname(root), path.basename(root) + '-workspace');
  const config = {
    schemaVersion: 1,
    instanceId: 'journal-probe-instance-01',
    environment: 'test',
    paths: {
      dataRoot: root,
      databaseFile: path.join(root, 'hub.sqlite'),
      tokenFile: path.join(root, '.hub-token'),
      workspaceRoots: [workspaceRoot]
    },
    network: { host: '127.0.0.1', port: 0 },
    startup: { director: 'disabled' },
    integrations: { workers: 'disabled', psec: 'disabled', tunnel: 'disabled' },
    inheritProcessEnvironment: false
  };
  const report = await inspectWindowsRuntimeConfig(config, {
    protectedRoots: [path.resolve(__dirname, '../..')]
  });
  assert.equal(report.ok, true);
  assert.match(report.configuredPaths.dataRoot.fileIdentity, /^[A-F0-9]{16}:[a-f0-9]{32}$/);
  return report.configuredPaths.dataRoot.fileIdentity;
}
test('Windows journal file uses exclusive ownership, per-record durable flush, and identity-preserving reopen', {
  skip: process.platform !== 'win32'
}, async t => {
  const parent = process.env.OBLIVION_HUB_QA_ROOT || path.join(os.tmpdir(), 'oblivion-control-hub-qa');
  fs.mkdirSync(parent, { recursive: true });
  const root = fs.mkdtempSync(path.join(parent, 'acquisition-journal-durable-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const txId = crypto.randomBytes(16).toString('hex');
  const operationId = crypto.randomBytes(16).toString('hex');
  const eaNonce = crypto.randomBytes(16).toString('hex');
  const rootIdentity = await getActualRootIdentity(root);

  let records = journalApi.beginAcquisitionJournal({
    txId,
    journalRootIdentity: rootIdentity,
    allowedRoots: [{ path: root, identity: rootIdentity }],
    createdAtUtc: '2026-12-18T12:00:00.000Z'
  });
  records = journalApi.appendJournalRecord(records, 'CREATE_INTENT', {
    operationId,
    allowedRootIdentity: rootIdentity,
    parentIdentity: rootIdentity,
    parentPath: root,
    leafName: 'runtime-data',
    objectType: 'directory',
    eaNonce
  });
  const journalText = journalApi.serializeJournal(records);

  const fixture = path.join(__dirname, '../fixtures/windows-acquisition-journal-file-probe.ps1');
  const child = spawn('powershell.exe', [
    '-NoLogo',
    '-NoProfile',
    '-NonInteractive',
    '-ExecutionPolicy',
    'Bypass',
    '-File',
    fixture
  ], {
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...process.env,
      OBLIVION_ACQ_PROBE_ROOT: root,
      OBLIVION_JOURNAL_TEXT_B64: Buffer.from(journalText, 'utf8').toString('base64')
    }
  });

  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });

  const result = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      try { child.kill(); } catch {}
      reject(new Error('Timed out waiting for the durable journal probe. stdout=' + stdout + ' stderr=' + stderr));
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

  assert.equal(
    result.code,
    0,
    'Durable journal probe failed. Signal=' + result.signal + '. stdout=' + stdout + ' stderr=' + stderr
  );
  assert.match(stdout, /JOURNAL_EXCLUSIVE_LOCK_PASS/);
  assert.match(stdout, /JOURNAL_FLUSHED_RECORDS=2/);
  assert.match(stdout, /JOURNAL_EA_AND_FILE_ID_REOPEN_PASS/);
  assert.match(stdout, /JOURNAL_FLUSHED_BYTES_REOPEN_PASS/);
  assert.match(stdout, /JOURNAL_FILE_CLEANUP_PASS/);
  assert.deepEqual(fs.readdirSync(root), [], 'Durable journal probe left test artifacts behind');
});


test('Windows journal remains recoverable after the owner process is terminated immediately after durable flush', {
  skip: process.platform !== 'win32'
}, async t => {
  const parent = process.env.OBLIVION_HUB_QA_ROOT || path.join(os.tmpdir(), 'oblivion-control-hub-qa');
  fs.mkdirSync(parent, { recursive: true });
  const root = fs.mkdtempSync(path.join(parent, 'acquisition-journal-crash-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const txId = crypto.randomBytes(16).toString('hex');
  const operationId = crypto.randomBytes(16).toString('hex');
  const rootIdentity = await getActualRootIdentity(root);
  let records = journalApi.beginAcquisitionJournal({
    txId,
    journalRootIdentity: rootIdentity,
    allowedRoots: [{ path: root, identity: rootIdentity }],
    createdAtUtc: '2026-12-18T12:00:00.000Z'
  });
  records = journalApi.appendJournalRecord(records, 'CREATE_INTENT', {
    operationId,
    allowedRootIdentity: rootIdentity,
    parentIdentity: rootIdentity,
    parentPath: root,
    leafName: 'runtime-data',
    objectType: 'directory',
    eaNonce: crypto.randomBytes(16).toString('hex')
  });
  const journalText = journalApi.serializeJournal(records);
  const markerPath = path.join(root, 'owner-ready.json');
  const fixture = path.join(__dirname, '../fixtures/windows-acquisition-journal-file-probe.ps1');
  const script = [
    '-NoLogo', '-NoProfile', '-NonInteractive',
    '-ExecutionPolicy', 'Bypass', '-File', fixture
  ];

  const spawnProbe = extraEnv => {
    const child = spawn('powershell.exe', script, {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        ...process.env,
        OBLIVION_ACQ_PROBE_ROOT: root,
        OBLIVION_JOURNAL_TEXT_B64: Buffer.from(journalText, 'utf8').toString('base64'),
        OBLIVION_JOURNAL_MARKER_PATH: markerPath,
        ...extraEnv
      }
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
    child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
    return { child, getOutput: () => ({ stdout, stderr }) };
  };

  let owner = null;
  let recovery = null;
  try {
    const first = spawnProbe({ OBLIVION_JOURNAL_CRASH_AFTER_FLUSH: '1' });
    owner = first.child;

    const markerDeadline = Date.now() + 20000;
    while (!fs.existsSync(markerPath) && Date.now() < markerDeadline) {
      if (owner.exitCode !== null) {
        const output = first.getOutput();
        throw new Error('Journal owner exited before durable-ready marker. stdout=' + output.stdout + ' stderr=' + output.stderr);
      }
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    assert.equal(fs.existsSync(markerPath), true, 'owner did not reach the post-flush crash boundary');
    const markerBytes = fs.readFileSync(markerPath);
    assert.ok(markerBytes.length > 0, 'durable-ready marker must be fully written before it becomes visible');
    const marker = JSON.parse(markerBytes.toString('utf8'));
    assert.equal(marker.transactionId, txId);
    assert.ok(fs.existsSync(path.join(root, marker.journalName)));

    owner.kill();
    const ownerExit = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('owner process did not terminate')), 10000);
      owner.once('error', error => {
        clearTimeout(timer);
        reject(error);
      });
      owner.once('close', (code, signal) => {
        clearTimeout(timer);
        resolve({ code, signal });
      });
    });
    owner = null;
    assert.ok(ownerExit.code !== 0 || ownerExit.signal, 'the owner was expected to be terminated before its normal exit');

    const second = spawnProbe({ OBLIVION_JOURNAL_REOPEN: '1' });
    recovery = second.child;
    const recoveryExit = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        try { recovery.kill(); } catch {}
        reject(new Error('journal recovery process timed out'));
      }, 20000);
      recovery.once('error', error => {
        clearTimeout(timer);
        reject(error);
      });
      recovery.once('close', (code, signal) => {
        clearTimeout(timer);
        resolve({ code, signal });
      });
    });
    const output = second.getOutput();
    assert.equal(
      recoveryExit.code,
      0,
      'journal recovery failed. Signal=' + recoveryExit.signal + ' stdout=' + output.stdout + ' stderr=' + output.stderr
    );
    assert.match(output.stdout, /JOURNAL_RECOVERED_AFTER_OWNER_TERMINATION_PASS/);
    assert.match(output.stdout, /JOURNAL_FILE_CLEANUP_PASS/);
    recovery = null;
    assert.deepEqual(fs.readdirSync(root), [], 'recovery left journal or marker artifacts behind');
  } finally {
    for (const child of [owner, recovery]) {
      if (child && child.exitCode === null && child.signalCode === null) {
        try { child.kill(); } catch {}
      }
    }
  }
});
