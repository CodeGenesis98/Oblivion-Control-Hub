'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const { inspectWindowsRuntimeConfig } = require('../../packages/runtime-config');
const journal = require('../../packages/runtime-config/acquisition-journal.cjs');

const SOURCE_PACKAGE = path.resolve(__dirname, '../../packages/runtime-config');
const QA_PARENT = process.env.OBLIVION_HUB_QA_ROOT || path.join(os.tmpdir(), 'oblivion-control-hub-qa');

function randomId() {
  return crypto.randomBytes(16).toString('hex');
}

async function makeEnvironment() {
  fs.mkdirSync(QA_PARENT, { recursive: true });
  const base = fs.mkdtempSync(path.join(QA_PARENT, 'journal-store-fault-'));
  const rootPath = path.join(base, 'journal-root');
  const configRoot = path.join(base, 'config');
  fs.mkdirSync(rootPath);
  fs.mkdirSync(configRoot);

  const runtimeRoot = path.join(configRoot, 'runtime');
  const config = {
    schemaVersion: 1,
    instanceId: 'journal-store-fault-test',
    environment: 'test',
    paths: {
      dataRoot: runtimeRoot,
      databaseFile: path.join(runtimeRoot, 'hub.sqlite'),
      tokenFile: path.join(runtimeRoot, '.hub-token'),
      workspaceRoots: [path.join(configRoot, 'workspace')]
    },
    network: { host: '127.0.0.1', port: 0 },
    startup: { director: 'disabled' },
    integrations: { workers: 'disabled', psec: 'mock', tunnel: 'mock' },
    inheritProcessEnvironment: false
  };
  const report = await inspectWindowsRuntimeConfig(config, { protectedRoots: [rootPath] });
  assert.equal(report.ok, true);
  return { base, rootPath, rootIdentity: report.protectedRoots[0].fileIdentity };
}

function makeRecords(rootPath, rootIdentity, txId) {
  const begin = journal.beginAcquisitionJournal({
    txId,
    journalRootIdentity: rootIdentity,
    allowedRoots: [{ path: rootPath, identity: rootIdentity }],
    createdAtUtc: '2026-12-18T15:15:00.000Z'
  });
  const intent = journal.appendJournalRecord(begin, 'CREATE_INTENT', {
    operationId: randomId(),
    allowedRootIdentity: rootIdentity,
    parentIdentity: rootIdentity,
    parentPath: rootPath,
    leafName: 'runtime-data',
    objectType: 'directory',
    eaNonce: randomId()
  });
  return { begin, intent };
}

function makeInstrumentedPackage() {
  const directory = fs.mkdtempSync(path.join(QA_PARENT, 'instrumented-store-'));
  for (const filename of [
    'acquisition-journal.cjs',
    'windows-acquisition-journal-store.cjs',
    'windows-acquisition-journal-store.ps1'
  ]) {
    fs.copyFileSync(path.join(SOURCE_PACKAGE, filename), path.join(directory, filename));
  }

  const clientPath = path.join(directory, 'windows-acquisition-journal-store.cjs');
  let client = fs.readFileSync(clientPath, 'utf8').replace(/\r\n/g, '\n');
  const envAnchor = "    PATHEXT: '.COM;.EXE;.BAT;.CMD'\n";
  const envReplacement = envAnchor.slice(0, -1) + ',\n' +
    "    OBLIVION_ACQ_TEST_FAULT: process.env.OBLIVION_ACQ_TEST_FAULT || ''\n";
  assert.ok(client.includes(envAnchor));
  client = client.replace(envAnchor, envReplacement);
  fs.writeFileSync(clientPath, client, 'utf8');

  const helperPath = path.join(directory, 'windows-acquisition-journal-store.ps1');
  let helper = fs.readFileSync(helperPath, 'utf8').replace(/\r\n/g, '\n');
  const functionAnchor = '$script:MaxRecordCount = 10000\n';
  const functionReplacement = functionAnchor + [
    '',
    'function Invoke-TestFault([string]$point) {',
    '    $spec = [string]$env:OBLIVION_ACQ_TEST_FAULT',
    '    if ([string]::IsNullOrWhiteSpace($spec)) { return }',
    "    $parts = $spec.Split(':', 2)",
    '    $sequence = 0',
    "    if ($parts.Count -eq 2 -and $parts[0] -ceq $point -and [int]::TryParse($parts[1], [ref]$sequence) -and $sequence -eq $script:RecordCount) {",
    "        throw ('INJECTED_FAULT|' + $point + ':' + $script:RecordCount)",
    '    }',
    '}',
    ''
  ].join('\n');
  assert.ok(helper.includes(functionAnchor));
  helper = helper.replace(functionAnchor, functionReplacement);

  const writeAnchor = '        $written = [uint32]0\n';
  const writeReplacement = [
    "        Invoke-TestFault 'before-write'",
    '        $requestedBytes = [uint32]$bytes.Length',
    "        $spec = [string]$env:OBLIVION_ACQ_TEST_FAULT",
    "        if ($spec -match '^partial-write:(\\d+)$' -and [int]$Matches[1] -eq $script:RecordCount) {",
    '            $requestedBytes = [uint32][Math]::Max(1, [Math]::Floor($bytes.Length / 2))',
    '        }',
    writeAnchor
  ].join('\n');
  assert.ok(helper.includes(writeAnchor));
  helper = helper.replace(writeAnchor, () => writeReplacement);

  const callAnchor = '            $script:JournalHandle, $pointer, [uint32]$bytes.Length, [ref]$written, [IntPtr]::Zero) -or\n';
  const callReplacement = '            $script:JournalHandle, $pointer, $requestedBytes, [ref]$written, [IntPtr]::Zero) -or\n';
  assert.ok(helper.includes(callAnchor));
  helper = helper.replace(callAnchor, callReplacement);

  const flushAnchor = '        if (-not [OblivionAcquisitionJournalStoreNative]::FlushFileBuffers($script:JournalHandle)) {\n';
  const flushReplacement = "        Invoke-TestFault 'after-write-before-flush'\n" +
    "        Invoke-TestFault 'before-flush'\n" + flushAnchor;
  assert.ok(helper.includes(flushAnchor));
  helper = helper.replace(flushAnchor, flushReplacement);

  const flushCallAnchor = "        if (-not [OblivionAcquisitionJournalStoreNative]::FlushFileBuffers($script:JournalHandle)) {\n            throw ('JOURNAL_APPEND_FLUSH_FAILED|Win32=' + [Runtime.InteropServices.Marshal]::GetLastWin32Error())\n        }\n";
  const flushCallReplacement = flushCallAnchor + "        Invoke-TestFault 'after-flush-before-ack'\n";
  assert.ok(helper.includes(flushCallAnchor));
  helper = helper.replace(flushCallAnchor, flushCallReplacement);


  const ackAnchor = '                $result = Write-JournalRecord $recordLine\n                Send-Response $result\n';
  const ackReplacement = '                $result = Write-JournalRecord $recordLine\n' +
    "                $spec = [string]$env:OBLIVION_ACQ_TEST_FAULT\n" +
    "                if ($spec -match '^ack-mismatch:(\\d+)$' -and [int]$Matches[1] -eq ($script:RecordCount - 1)) { $result.lastHash = ('f' * 64) }\n" +
    '                Send-Response $result\n';
  assert.ok(helper.includes(ackAnchor));
  helper = helper.replace(ackAnchor, () => ackReplacement);
  fs.writeFileSync(helperPath, helper, 'utf8');

  return {
    directory,
    open: require(clientPath).openWindowsAcquisitionJournalStore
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

async function runAppendFault(t, fault, expectedError) {
  const env = await makeEnvironment();
  const txId = randomId();
  const records = makeRecords(env.rootPath, env.rootIdentity, txId);
  const pkg = makeInstrumentedPackage();
  let store = null;
  t.after(() => {
    if (store) store.abort().catch(() => undefined);
    fs.rmSync(env.base, { recursive: true, force: true });
    fs.rmSync(pkg.directory, { recursive: true, force: true });
  });

  await withFault(fault, async () => {
    store = await pkg.open({
      rootPath: env.rootPath,
      rootIdentity: env.rootIdentity,
      txId,
      mode: 'create'
    });
    const first = await store.append(records.begin);
    assert.equal(first.flushed, true);
    await assert.rejects(
      store.append(records.intent),
      error => error.code === expectedError
    );
  });
  assert.equal(store._poisoned, true);
  await store.abort();
  store = null;
  return { env, txId, records, pkg };
}

test('Store fail-before-write returns no false append and leaves the previous complete prefix readable', {
  skip: process.platform !== 'win32'
}, async t => {
  const { env, txId, records, pkg } = await runAppendFault(t, 'before-write:1', 'INJECTED_FAULT');
  const reopened = await pkg.open({
    rootPath: env.rootPath,
    rootIdentity: env.rootIdentity,
    txId,
    mode: 'open'
  });
  try {
    assert.deepEqual(reopened.records, records.begin);
  } finally {
    await reopened.close();
  }
});

test('Store short-write injection preserves the torn journal as evidence and refuses to reopen it', {
  skip: process.platform !== 'win32'
}, async t => {
  const { env, txId } = await runAppendFault(t, 'partial-write:1', 'JOURNAL_APPEND_WRITE_FAILED');
  const journalPath = path.join(env.rootPath, 'acquisition-' + txId + '.jsonl');
  assert.equal(fs.existsSync(journalPath), true);
  assert.ok(fs.statSync(journalPath).size > 0);
  await assert.rejects(pkgOpenReadOnly(env, txId));
});

async function pkgOpenReadOnly(env, txId) {
  const original = require('../../packages/runtime-config/windows-acquisition-journal-store.cjs')
    .openWindowsAcquisitionJournalStore;
  return original({
    rootPath: env.rootPath,
    rootIdentity: env.rootIdentity,
    txId,
    mode: 'open'
  });
}

test('Store full-write-before-flush uncertainty is never acknowledged; a fresh process can reconcile the complete appended record', {
  skip: process.platform !== 'win32'
}, async t => {
  const { env, txId, records, pkg } = await runAppendFault(t, 'after-write-before-flush:1', 'INJECTED_FAULT');
  const reopened = await pkg.open({
    rootPath: env.rootPath,
    rootIdentity: env.rootIdentity,
    txId,
    mode: 'open'
  });
  try {
    assert.deepEqual(reopened.records, records.intent);
    assert.equal(reopened.summary.lastSequence, 1);
  } finally {
    await reopened.close();
  }
});

test('Store flushed-but-unacknowledged record can be reconciled by reopening; the failed client remains poisoned', {
  skip: process.platform !== 'win32'
}, async t => {
  const { env, txId, records, pkg } = await runAppendFault(t, 'after-flush-before-ack:1', 'INJECTED_FAULT');
  const reopened = await pkg.open({
    rootPath: env.rootPath,
    rootIdentity: env.rootIdentity,
    txId,
    mode: 'open'
  });
  try {
    assert.deepEqual(reopened.records, records.intent);
    assert.equal(reopened.summary.lastSequence, 1);
  } finally {
    await reopened.close();
  }
});

test('Store rejects a mismatched acknowledgement after flush and a new process sees the actual appended record', {
  skip: process.platform !== 'win32'
}, async t => {
  const { env, txId, records, pkg } = await runAppendFault(t, 'ack-mismatch:1', 'JOURNAL_STORE_APPEND_ACK_MISMATCH');
  const reopened = await pkg.open({
    rootPath: env.rootPath,
    rootIdentity: env.rootIdentity,
    txId,
    mode: 'open'
  });
  try {
    assert.deepEqual(reopened.records, records.intent);
    assert.equal(reopened.summary.lastSequence, 1);
  } finally {
    await reopened.close();
  }
});
