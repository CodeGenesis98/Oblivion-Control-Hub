'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { inspectWindowsRuntimeConfig } = require('../../packages/runtime-config');
const {
  inspectJournal
} = require('../../packages/runtime-config/acquisition-journal.cjs');
const {
  openWindowsAcquisitionJournalStore
} = require('../../packages/runtime-config/windows-acquisition-journal-store.cjs');
const {
  openWindowsAcquisitionJournalRecoverySession
} = require('../../packages/runtime-config/windows-acquisition-journal-recovery.cjs');
const {
  runJournaledHost,
  recoverTransaction
} = require('../fixtures/windows-host-journaled-probe.cjs');

const QA_PARENT = process.env.OBLIVION_HUB_QA_ROOT || path.join(os.tmpdir(), 'oblivion-control-hub-qa');

async function makeEnvironment(t, options = {}) {
  fs.mkdirSync(QA_PARENT, { recursive: true });
  const base = fs.mkdtempSync(path.join(QA_PARENT, 'journaled-host-journaled-host-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));

  const allowedData = path.join(base, 'allowed-data');
  const workspaceAnchor = path.join(base, 'allowed-workspace');
  const protectedRoot = path.join(base, 'host-protected');
  const configRoot = path.join(base, 'config');
  for (const directory of [allowedData, workspaceAnchor, protectedRoot, configRoot]) {
    fs.mkdirSync(directory);
  }

  const runtimeData = path.join(configRoot, 'runtime');
  const config = {
    schemaVersion: 1,
    instanceId: 'journaled-host-inspector-test',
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
  const inspection = await inspectWindowsRuntimeConfig(config, {
    protectedRoots: [allowedData, workspaceAnchor]
  });
  assert.equal(inspection.ok, true, JSON.stringify(inspection.error || null));

  const dataRoot = options.nested
    ? path.join(allowedData, 'instances', 'hub-instance')
    : path.join(allowedData, 'hub-instance');
  const paths = {
    dataRoot,
    databaseFile: options.nested
      ? path.join(dataRoot, 'state', 'hub.sqlite')
      : path.join(dataRoot, 'hub.sqlite'),
    tokenFile: path.join(dataRoot, '.hub-token'),
    workspaceRoots: [options.nested
      ? path.join(workspaceAnchor, 'projects', 'default')
      : path.join(workspaceAnchor, 'default')]
  };
  const request = {
    schemaVersion: 1,
    instanceId: 'journaled-host-journaled-host-test',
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
    ]
  };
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
    return { records, summary: inspectJournal(records) };
  } finally {
    await store.close();
  }
}

function assertAbsent(paths) {
  for (const target of [paths.dataRoot, paths.databaseFile, paths.tokenFile, ...paths.workspaceRoots]) {
    assert.equal(fs.existsSync(target), false, 'Expected rollback to remove ' + target);
  }
}

function assertPresent(paths) {
  for (const target of [paths.dataRoot, paths.databaseFile, paths.tokenFile, ...paths.workspaceRoots]) {
    assert.equal(fs.existsSync(target), true, 'Expected COMMIT to preserve ' + target);
  }
}

test('Disposable clone of the actual Windows Host helper uses the acquisition journal across create, recovery and COMMIT boundaries', {
  skip: process.platform !== 'win32'
}, async t => {
  await t.test('successful Host acquisition durably records BEGIN, every create and COMMIT', async t => {
    const env = await makeEnvironment(t);
    const result = await runJournaledHost({ request: env.request });
    assert.equal(result.crashed, false);
    assert.equal(result.report.ok, true, JSON.stringify(result.report.error || null));
    assert.equal(result.journalCommitted, true);
    assert.equal(result.records[0].type, 'BEGIN');
    assert.equal(result.records[result.records.length - 1].type, 'COMMIT');
    assert.ok(result.records.some(record => record.type === 'CREATE_INTENT'));
    assert.ok(result.records.some(record => record.type === 'CREATE_CREATED'));
    assertPresent(env.paths);
    assert.equal(result.report.databaseOpened, false);
    assert.equal(result.report.tokenContentsRead, false);

    const reopened = await readJournal(env, result.txId);
    assert.equal(reopened.summary.state, 'committed');
    assert.equal(reopened.summary.lastHash, result.records[result.records.length - 1].hash);
  });

  await t.test('nested relative components are all journaled, committed and reverse-order recovered', async t => {
    const successEnv = await makeEnvironment(t, { nested: true });
    const success = await runJournaledHost({ request: successEnv.request });
    assert.equal(success.report.ok, true, JSON.stringify(success.report.error || null));
    assert.equal(success.journalCommitted, true);
    assert.equal(success.records.filter(record => record.type === 'CREATE_INTENT').length, 7);
    assert.equal(success.records.filter(record => record.type === 'CREATE_CREATED').length, 7);
    assertPresent(successEnv.paths);
    assert.equal(fs.existsSync(path.join(successEnv.allowedData, 'instances')), true);
    assert.equal(fs.existsSync(path.join(successEnv.paths.dataRoot, 'state')), true);
    assert.equal(fs.existsSync(path.join(successEnv.workspaceAnchor, 'projects')), true);

    const pendingEnv = await makeEnvironment(t, { nested: true });
    const pending = await runJournaledHost({ request: pendingEnv.request, faultPoint: 'before-commit' });
    assert.equal(pending.journalCommitted, false);
    assert.equal(pending.records.filter(record => record.type === 'CREATE_INTENT').length, 7);
    assert.equal(pending.recovery.preparation.plan.actions.length, 7);
    assert.equal(pending.recovery.receipt.deleted.length, 7);
    assert.equal(pending.recovery.completion.operationResults.length, 7);
    assert.ok(pending.recovery.receipt.deleted.every(item => item.deletedByHandle));
    assertAbsent(pendingEnv.paths);
    assert.equal(fs.existsSync(path.join(pendingEnv.allowedData, 'instances')), false);
    assert.equal(fs.existsSync(path.join(pendingEnv.allowedData, 'instances', 'hub-instance', 'state')), false);
    assert.equal(fs.existsSync(path.join(pendingEnv.workspaceAnchor, 'projects')), false);
  });

  const targetCases = [
    { label: 'DataRoot', path: env => env.paths.dataRoot },
    { label: 'DB', path: env => env.paths.databaseFile },
    { label: 'Token', path: env => env.paths.tokenFile },
    { label: 'Workspace', path: env => env.paths.workspaceRoots[0] }
  ];
  const faultCases = [
    { point: 'after-begin', owned: 0 },
    ...targetCases.flatMap((target, index) => [
      { point: 'after-intent', target, targetIndex: index, owned: index },
      { point: 'after-create-before-outcome', target, targetIndex: index, owned: index + 1 },
      { point: 'after-outcome', target, targetIndex: index, owned: index + 1 }
    ]),
    { point: 'before-commit', owned: 4 },
    { point: 'after-commit-before-report', committed: true, owned: 4 }
  ];

  for (const scenario of faultCases) {
    await t.test('fault boundary: ' + scenario.point + (scenario.target ? ' at ' + scenario.target.label : ''), async t => {
      const env = await makeEnvironment(t);
      const faultPoint = scenario.target
        ? scenario.point + ':' + scenario.target.path(env)
        : scenario.point;
      const result = await runJournaledHost({
        request: env.request,
        faultPoint
      });
      assert.equal(result.crashed, true);
      assert.equal(result.exit && result.exit.code, 73);
      assert.equal(result.recovery.blockers.length, 0);
      assert.ok(result.recovery.preparation);

      if (scenario.committed) {
        assert.equal(result.journalCommitted, true);
        assert.equal(result.recovery.preparation.plan.state, 'committed');
        assert.equal(result.recovery.preparation.plan.actions.length, 0);
        assert.ok(result.recovery.preparation.plan.entries.every(item => item.action === 'preserve-committed'));
        assert.equal(result.recovery.receipt, null);
        assert.equal(result.recovery.completion.outcome, 'committed-preserved');
        assert.equal(result.recovery.completion.operationResults.length, scenario.owned);
        assert.ok(result.recovery.completion.operationResults.every(item => item.status === 'preserved-committed'));
        assertPresent(env.paths);
        const reopened = await readJournal(env, result.txId);
        assert.equal(reopened.summary.state, 'committed');
        assert.equal(reopened.summary.recoveryComplete.outcome, 'committed-preserved');
        assert.equal(reopened.records.at(-1).type, 'RECOVERY_COMPLETE');
        const retry = await recoverTransaction(result.txId, env.allowedRoots);
        assert.equal(retry.alreadyComplete, true);
        assert.equal(retry.preparation.plan.state, 'committed');
        assert.equal(retry.preparation.plan.actions.length, 0);
      } else {
        assert.equal(result.journalCommitted, false);
        assert.equal(result.recovery.preparation.plan.state, 'pending');
        assert.equal(result.recovery.preparation.plan.blocked, false);
        assert.equal(result.recovery.preparation.plan.actions.length, scenario.owned);
        assert.ok(result.recovery.receipt);
        if (scenario.owned === 0) {
          assert.equal(result.recovery.receipt.noOp, true);
          assert.equal(result.recovery.receipt.deleted.length, 0);
        } else {
          assert.equal(result.recovery.receipt.noOp, false);
          assert.equal(result.recovery.receipt.deleted.length, scenario.owned);
          assert.ok(result.recovery.receipt.deleted.every(item => item.deletedByHandle));
        }
        assertAbsent(env.paths);
        assert.equal(result.recovery.completion.outcome, 'rolled-back');
        assert.equal(result.recovery.completion.operationResults.length, result.records.filter(item => item.type === 'CREATE_INTENT').length);
        const reopened = await readJournal(env, result.txId);
        assert.equal(reopened.summary.state, 'recovered');
        assert.equal(reopened.summary.recoveryComplete.outcome, 'rolled-back');
        assert.equal(reopened.records.at(-1).type, 'RECOVERY_COMPLETE');
        const retry = await recoverTransaction(result.txId, env.allowedRoots);
        assert.equal(retry.alreadyComplete, true);
        assert.equal(retry.preparation.plan.state, 'recovered');
        assert.equal(retry.preparation.plan.actions.length, 0);
      }
    });
  }

  await t.test('crash after delete but before RECOVERY_COMPLETE retries safely from already-absent targets', async t => {
    const env = await makeEnvironment(t);
    const result = await runJournaledHost({
      request: env.request,
      faultPoint: 'before-commit',
      recoveryFaultPoint: 'after-apply-before-complete'
    });
    assert.equal(result.crashed, true);
    assert.equal(result.recovery.blockers[0].code, 'RECOVERY_FAILED');
    assertAbsent(env.paths);
    const interrupted = await readJournal(env, result.txId);
    assert.equal(interrupted.summary.state, 'pending');
    assert.equal(interrupted.summary.recoveryComplete, null);

    const retry = await recoverTransaction(result.txId, env.allowedRoots);
    assert.equal(retry.blockers.length, 0);
    assert.equal(retry.preparation.plan.state, 'pending');
    assert.equal(retry.preparation.plan.actions.length, 0);
    assert.equal(retry.receipt.noOp, true);
    assert.equal(retry.completion.outcome, 'rolled-back');
    assert.equal(retry.completion.operationResults.length, 4);
    assert.ok(retry.completion.operationResults.every(item => item.status === 'already-absent'));
    const completed = await readJournal(env, result.txId);
    assert.equal(completed.summary.state, 'recovered');
  });

  await t.test('crash after RECOVERY_COMPLETE but before report is idempotent on restart', async t => {
    const env = await makeEnvironment(t);
    const result = await runJournaledHost({
      request: env.request,
      faultPoint: 'before-commit',
      recoveryFaultPoint: 'after-complete-before-report'
    });
    assert.equal(result.crashed, true);
    assert.equal(result.recovery.blockers[0].code, 'RECOVERY_FAILED');
    assertAbsent(env.paths);
    const completed = await readJournal(env, result.txId);
    assert.equal(completed.summary.state, 'recovered');
    assert.equal(completed.summary.recoveryComplete.outcome, 'rolled-back');

    const retry = await recoverTransaction(result.txId, env.allowedRoots);
    assert.equal(retry.blockers.length, 0);
    assert.equal(retry.alreadyComplete, true);
    assert.equal(retry.preparation.plan.state, 'recovered');
    assert.equal(retry.preparation.plan.actions.length, 0);
  });

  await t.test('terminal journals are retained and rediscovered without replay or automatic pruning', async t => {
    const env = await makeEnvironment(t);
    const result = await runJournaledHost({ request: env.request, faultPoint: 'before-commit' });
    assert.equal(result.recovery.completion.outcome, 'rolled-back');
    const journalPath = path.join(env.allowedData, 'acquisition-' + result.txId + '.jsonl');
    assert.equal(fs.existsSync(journalPath), true);

    const session = await openWindowsAcquisitionJournalRecoverySession({ allowedRoots: env.allowedRoots });
    try {
      assert.equal(session.blockers.length, 0);
      const retained = session.journals.find(item => item.txId === result.txId);
      assert.ok(retained);
      assert.equal(retained.state.state, 'recovered');
      assert.equal(retained.state.recoveryComplete.outcome, 'rolled-back');
    } finally {
      await session.close();
    }

    const retry = await recoverTransaction(result.txId, env.allowedRoots);
    assert.equal(retry.alreadyComplete, true);
    assert.equal(fs.existsSync(journalPath), true);
    const reopened = await readJournal(env, result.txId);
    assert.equal(reopened.records.at(-1).type, 'RECOVERY_COMPLETE');
  });

  await t.test('FILE_CREATE collisions preserve pre-existing data while recovery removes only EA-owned targets', async t => {
    const env = await makeEnvironment(t);
    fs.mkdirSync(env.paths.dataRoot);
    fs.writeFileSync(env.paths.databaseFile, Buffer.from('pre-existing-db-placeholder\\n', 'utf8'));

    const result = await runJournaledHost({
      request: env.request,
      faultPoint: 'before-commit'
    });
    assert.equal(result.crashed, true);
    assert.equal(result.journalCommitted, false);
    assert.equal(result.recovery.blockers.length, 0);
    assert.equal(result.recovery.preparation.plan.blocked, false);
    assert.equal(result.recovery.preparation.plan.actions.length, 2);
    assert.ok(result.records.some(record => record.type === 'CREATE_COLLISION'));
    assert.equal(fs.existsSync(env.paths.dataRoot), true);
    assert.equal(fs.existsSync(env.paths.databaseFile), true);
    assert.deepEqual(fs.readFileSync(env.paths.databaseFile), Buffer.from('pre-existing-db-placeholder\\n', 'utf8'));
    assert.equal(fs.existsSync(env.paths.tokenFile), false);
    assert.equal(fs.existsSync(env.paths.workspaceRoots[0]), false);
    assert.equal(result.recovery.receipt.deleted.length, 2);
    assert.ok(result.recovery.receipt.deleted.every(item => item.deletedByHandle));
    assert.equal(result.recovery.completion.outcome, 'rolled-back');
    assert.equal(result.recovery.completion.operationResults.filter(item => item.status === 'preserved-existing').length, 2);
    assert.equal(result.recovery.completion.operationResults.filter(item => item.status === 'deleted').length, 2);

    const reopened = await readJournal(env, result.txId);
    assert.equal(reopened.summary.state, 'recovered');
    assert.equal(reopened.summary.recoveryComplete.operationResults.length, 4);
  });
});
