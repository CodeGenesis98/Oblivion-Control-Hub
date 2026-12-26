'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');

const { inspectWindowsRuntimeConfig } = require('../../packages/runtime-config');
const journal = require('../../packages/runtime-config/acquisition-journal.cjs');
const {
  openWindowsAcquisitionJournalStore
} = require('../../packages/runtime-config/windows-acquisition-journal-store.cjs');

const PACKAGE_SOURCE = path.resolve(__dirname, '../../packages/runtime-config');
const CREATE_FIXTURE = path.join(__dirname, '../fixtures/windows-acquisition-object-create-probe.ps1');
const QA_PARENT = process.env.OBLIVION_HUB_QA_ROOT || path.join(os.tmpdir(), 'oblivion-control-hub-qa');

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
    instanceId: 'recovery-fault-test',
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
  return { base, dataRoot, workspaceRoot, roots };
}

function beginRecords(rootPath, roots, txId) {
  const journalRoot = roots.find(item => item.rootPath === rootPath);
  return journal.beginAcquisitionJournal({
    txId,
    journalRootIdentity: journalRoot.rootIdentity,
    allowedRoots: roots.map(item => ({
      path: item.rootPath,
      identity: item.rootIdentity
    })),
    createdAtUtc: '2026-12-18T15:40:00.000Z'
  });
}

async function appendRecord(store, records, type, data) {
  const next = journal.appendJournalRecord(records, type, data);
  const receipt = await store.append(next);
  assert.equal(receipt.flushed, true);
  return next;
}

async function createOwnedObject(rootPath, rootIdentity, name, txId, nonce) {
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
      OBLIVION_ACQ_OBJECT_TYPE: 'directory',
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
      reject(new Error('Object fixture timed out: ' + stderr));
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
  assert.equal(result.code, 0, 'Object fixture failed: ' + stderr);
  const parsed = JSON.parse(stdout.trim().split(/\r?\n/).filter(Boolean).at(-1));
  assert.equal(parsed.ok, true);
  return parsed;
}

function makeInstrumentedRecoveryPackage() {
  const directory = fs.mkdtempSync(path.join(QA_PARENT, 'instrumented-recovery-'));
  for (const filename of [
    'acquisition-journal.cjs',
    'windows-acquisition-journal-recovery.cjs',
    'windows-acquisition-journal-recovery.ps1'
  ]) {
    fs.copyFileSync(path.join(PACKAGE_SOURCE, filename), path.join(directory, filename));
  }

  const clientPath = path.join(directory, 'windows-acquisition-journal-recovery.cjs');
  let client = fs.readFileSync(clientPath, 'utf8').replace(/\r\n/g, '\n');
  const envAnchor = "    PATHEXT: '.COM;.EXE;.BAT;.CMD'\n";
  const envReplacement = envAnchor.slice(0, -1) + ',\n' +
    "    OBLIVION_ACQ_TEST_FAULT: process.env.OBLIVION_ACQ_TEST_FAULT || ''\n";
  assert.ok(client.includes(envAnchor));
  client = client.replace(envAnchor, envReplacement);
  fs.writeFileSync(clientPath, client, 'utf8');

  const helperPath = path.join(directory, 'windows-acquisition-journal-recovery.ps1');
  let helper = fs.readFileSync(helperPath, 'utf8').replace(/\r\n/g, '\n');
  const scriptAnchor = '$script:ParentHandles = New-Object System.Collections.Generic.List[object]\n';
  const scriptReplacement = scriptAnchor + [
    '',
    'function Invoke-TestFault([string]$point) {',
    "    if ([string]$env:OBLIVION_ACQ_TEST_FAULT -ceq $point) {",
    "        throw ('INJECTED_FAULT|' + $point)",
    '    }',
    '}',
    ''
  ].join('\n');
  assert.ok(helper.includes(scriptAnchor));
  helper = helper.replace(scriptAnchor, scriptReplacement);

  const applyStart = helper.indexOf('function Apply-Plan($request) {');
  assert.ok(applyStart >= 0);
  let head = helper.slice(0, applyStart);
  let body = helper.slice(applyStart);

  const reopenAnchor = '        $deleteHandle = Open-Relative $parentHandle $target.LeafName $deleteAccess 3 1 $target.ObjectOptions\n';
  assert.ok(body.includes(reopenAnchor));
  body = body.replace(reopenAnchor, "        Invoke-TestFault 'before-delete-reopen'\n" + reopenAnchor);

  const afterOpenAnchor = '        try {\n            $null = Get-HandleMetadata $deleteHandle';
  assert.ok(body.includes(afterOpenAnchor));
  body = body.replace(afterOpenAnchor, "        try {\n            Invoke-TestFault 'after-delete-reopen'\n            $null = Get-HandleMetadata $deleteHandle");

  const pointerAnchor = '            $pointer = [Runtime.InteropServices.Marshal]::AllocHGlobal(1)\n';
  assert.ok(body.includes(pointerAnchor));
  body = body.replace(pointerAnchor, "            Invoke-TestFault 'before-disposition'\n" + pointerAnchor);

  const statusAnchor = "                if ($status -lt 0) { throw ('RECOVERY_DELETE_BY_HANDLE_FAILED|' + (Get-StatusHex $status)) }\n";
  assert.ok(body.includes(statusAnchor));
  body = body.replace(statusAnchor, statusAnchor + "                Invoke-TestFault 'after-disposition-before-ack'\n");

  helper = head + body;
  fs.writeFileSync(helperPath, helper, 'utf8');

  return {
    directory,
    open: require(clientPath).openWindowsAcquisitionJournalRecoverySession
  };
}

async function withFault(value, callback) {
  const previous = process.env.OBLIVION_ACQ_TEST_FAULT;
  process.env.OBLIVION_ACQ_TEST_FAULT = value;
  try {
    return await callback();
  } finally {
    if (previous === undefined) delete process.env.OBLIVION_ACQ_TEST_FAULT;
    else process.env.OBLIVION_ACQ_TEST_FAULT = previous;
  }
}

async function prepareSingleOwnedDirectory(env, txId) {
  const root = env.dataRoot;
  const rootIdentity = env.roots[0].rootIdentity;
  const leafName = 'owned-target';
  const operationId = randomId();
  const eaNonce = randomId();
  let records = beginRecords(root, env.roots, txId);
  const store = await openWindowsAcquisitionJournalStore({
    rootPath: root,
    rootIdentity,
    txId,
    mode: 'create'
  });
  try {
    await store.append(records);
    records = await appendRecord(store, records, 'CREATE_INTENT', {
      operationId,
      allowedRootIdentity: rootIdentity,
      parentIdentity: rootIdentity,
      parentPath: root,
      leafName,
      objectType: 'directory',
      eaNonce
    });
    const created = await createOwnedObject(root, rootIdentity, leafName, txId, eaNonce);
    records = await appendRecord(store, records, 'CREATE_CREATED', {
      operationId,
      objectIdentity: created.objectIdentity
    });
  } finally {
    await store.close();
  }
  return { records, targetPath: path.join(root, leafName) };
}

async function runDeleteFault(t, fault) {
  const env = await makeEnvironment('journal-recovery-fault-');
  const txId = randomId();
  const prepared = await prepareSingleOwnedDirectory(env, txId);
  const instrumented = makeInstrumentedRecoveryPackage();
  let faultySession = null;
  let normalSession = null;
  t.after(async () => {
    if (faultySession) await faultySession.abort().catch(() => undefined);
    if (normalSession) await normalSession.abort().catch(() => undefined);
    fs.rmSync(env.base, { recursive: true, force: true });
    fs.rmSync(instrumented.directory, { recursive: true, force: true });
  });

  await withFault(fault, async () => {
    faultySession = await instrumented.open({ allowedRoots: env.roots });
  });
  const observation = await faultySession.observe(txId);
  assert.equal(observation.plan.actions.length, 1);
  await assert.rejects(
    faultySession.apply(txId),
    error => error.code === 'INJECTED_FAULT'
  );
  await faultySession.close();
  faultySession = null;

  normalSession = await require('../../packages/runtime-config/windows-acquisition-journal-recovery.cjs')
    .openWindowsAcquisitionJournalRecoverySession({ allowedRoots: env.roots });
  const retry = await normalSession.observe(txId);
  return { env, txId, prepared, retry, faultySession, normalSession };
}

test('Recovery failure before relative delete reopen preserves the target and a clean session can retry', {
  skip: process.platform !== 'win32'
}, async t => {
  const state = await runDeleteFault(t, 'before-delete-reopen');
  try {
    assert.equal(fs.existsSync(state.prepared.targetPath), true);
    assert.equal(state.retry.plan.actions.length, 1);
    const receipt = await state.normalSession.apply(state.txId);
    assert.equal(receipt.deleted.length, 1);
    assert.equal(fs.existsSync(state.prepared.targetPath), false);
  } finally {
    await state.normalSession.close();
  }
});

test('Recovery failure after relative delete reopen but before identity validation preserves the target', {
  skip: process.platform !== 'win32'
}, async t => {
  const state = await runDeleteFault(t, 'after-delete-reopen');
  try {
    assert.equal(fs.existsSync(state.prepared.targetPath), true);
    const receipt = await state.normalSession.apply(state.txId);
    assert.equal(receipt.deleted.length, 1);
    assert.equal(fs.existsSync(state.prepared.targetPath), false);
  } finally {
    await state.normalSession.close();
  }
});

test('Recovery failure before FileDispositionInfo preserves the verified target and a clean session can retry', {
  skip: process.platform !== 'win32'
}, async t => {
  const state = await runDeleteFault(t, 'before-disposition');
  try {
    assert.equal(fs.existsSync(state.prepared.targetPath), true);
    const receipt = await state.normalSession.apply(state.txId);
    assert.equal(receipt.deleted.length, 1);
    assert.equal(fs.existsSync(state.prepared.targetPath), false);
  } finally {
    await state.normalSession.close();
  }
});

test('Recovery lost acknowledgement after FileDispositionInfo is reconciled as already absent by a fresh session', {
  skip: process.platform !== 'win32'
}, async t => {
  const state = await runDeleteFault(t, 'after-disposition-before-ack');
  try {
    assert.equal(fs.existsSync(state.prepared.targetPath), false);
    assert.equal(state.retry.plan.actions.length, 0);
    const receipt = await state.normalSession.apply(state.txId);
    assert.equal(receipt.noOp, true);
    assert.equal(receipt.reason, 'NO_OWNED_TARGETS_REMAIN');
  } finally {
    await state.normalSession.close();
  }
});
