'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');

const { inspectWindowsRuntimeConfig } = require('../../packages/runtime-config');
const {
  openWindowsAcquisitionJournalRecoverySession
} = require('../../packages/runtime-config/windows-acquisition-journal-recovery.cjs');

const FIXTURE = path.join(__dirname, '../fixtures/windows-acquisition-host-fault-probe.cjs');
const QA_PARENT = process.env.OBLIVION_HUB_QA_ROOT || path.join(os.tmpdir(), 'oblivion-control-hub-qa');
const TOKEN_BYTES = Buffer.from('acquisition-fixture-disposable-host-token\n', 'utf8');

function randomId() {
  return crypto.randomBytes(16).toString('hex');
}

async function makeEnvironment() {
  fs.mkdirSync(QA_PARENT, { recursive: true });
  const base = fs.mkdtempSync(path.join(QA_PARENT, 'host-fault-matrix-'));
  const dataRoot = path.join(base, 'allowed-data');
  const workspaceRoot = path.join(base, 'allowed-workspace');
  const configRoot = path.join(base, 'config');
  fs.mkdirSync(dataRoot);
  fs.mkdirSync(workspaceRoot);
  fs.mkdirSync(configRoot);

  const runtimeData = path.join(configRoot, 'runtime');
  const config = {
    schemaVersion: 1,
    instanceId: 'host-fault-matrix-test',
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
  return {
    base,
    dataRoot,
    workspaceRoot,
    configRoot,
    roots: [
      { rootPath: dataRoot, rootIdentity: report.protectedRoots[0].fileIdentity },
      { rootPath: workspaceRoot, rootIdentity: report.protectedRoots[1].fileIdentity }
    ]
  };
}

async function crashDisposableHost(env, crashPoint) {
  const txId = randomId();
  const child = spawn(process.execPath, [FIXTURE], {
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...process.env,
      OBLIVION_HOST_FAULT_DATA_ROOT: env.dataRoot,
      OBLIVION_HOST_FAULT_DATA_ROOT_ID: env.roots[0].rootIdentity,
      OBLIVION_HOST_FAULT_WORKSPACE_ROOT: env.workspaceRoot,
      OBLIVION_HOST_FAULT_WORKSPACE_ROOT_ID: env.roots[1].rootIdentity,
      OBLIVION_HOST_FAULT_CONFIG_ROOT: env.configRoot,
      OBLIVION_HOST_FAULT_TX_ID: txId,
      OBLIVION_HOST_FAULT_POINT: crashPoint
    }
  });
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
  const result = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      try { child.kill(); } catch {}
      reject(new Error('Disposable Host fault fixture timed out at ' + crashPoint + '. ' + stderr));
    }, 45000);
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
    73,
    'Disposable Host did not terminate at requested fault boundary ' + crashPoint +
      '. signal=' + result.signal + ' stdout=' + stdout + ' stderr=' + stderr
  );
  return txId;
}

async function verifyCommittedState(dataRootPath, dbPath, tokenPath, workspacePath) {
  assert.equal(fs.existsSync(dataRootPath), true);
  assert.equal(fs.existsSync(dbPath), true);
  assert.equal(fs.existsSync(tokenPath), true);
  assert.equal(fs.existsSync(workspacePath), true);
  assert.deepEqual(fs.readFileSync(tokenPath), TOKEN_BYTES);
  const { DatabaseSync } = require('node:sqlite');
  const database = new DatabaseSync(dbPath);
  try {
    assert.equal(
      database.prepare('SELECT value FROM runtime_probe WHERE id = 1').get().value,
      'acquisition-fixture-initialized'
    );
    assert.equal(database.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
  } finally {
    database.close();
  }
}

const cases = [
  { point: 'after-begin', owned: 0 },
  { point: 'after-data-intent', owned: 0 },
  { point: 'after-data-create-before-created', owned: 1 },
  { point: 'after-database-create-before-created', owned: 2 },
  { point: 'after-database-created-before-init', owned: 2 },
  { point: 'after-database-initialized', owned: 2 },
  { point: 'after-token-create-before-created', owned: 3 },
  { point: 'after-token-initialized', owned: 3 },
  { point: 'after-workspace-create-before-created', owned: 4 },
  { point: 'after-identity-tracking', owned: 4 },
  { point: 'before-commit', owned: 4 },
  { point: 'after-commit-before-report', committed: true, owned: 4 }
];

test('Disposable Host abrupt-termination matrix recovers every pending stage and preserves COMMIT before report', {
  skip: process.platform !== 'win32'
}, async t => {
  for (const scenario of cases) {
    await t.test(scenario.point, async t => {
      const env = await makeEnvironment();
      t.after(() => fs.rmSync(env.base, { recursive: true, force: true }));
      const txId = await crashDisposableHost(env, scenario.point);
      const dataRootPath = path.join(env.dataRoot, 'hub-instance');
      const databasePath = path.join(dataRootPath, 'hub.sqlite');
      const tokenPath = path.join(dataRootPath, '.hub-token');
      const workspacePath = path.join(env.workspaceRoot, 'default');

      const recovery = await openWindowsAcquisitionJournalRecoverySession({
        allowedRoots: env.roots
      });
      try {
        assert.equal(recovery.blockers.length, 0);
        const preparation = await recovery.observe(txId);
        assert.equal(preparation.plan.blocked, false);

        if (scenario.committed) {
          assert.equal(preparation.plan.state, 'committed');
          assert.equal(preparation.plan.actions.length, 0);
          assert.ok(preparation.plan.entries.every(item => item.action === 'preserve-committed'));
          await verifyCommittedState(dataRootPath, databasePath, tokenPath, workspacePath);
        } else {
          assert.equal(preparation.plan.state, 'pending');
          assert.equal(preparation.plan.actions.length, scenario.owned);
          const receipt = await recovery.apply(txId);
          if (scenario.owned === 0) {
            assert.equal(receipt.noOp, true);
            assert.equal(receipt.deleted.length, 0);
          } else {
            assert.equal(receipt.noOp, false);
            assert.equal(receipt.deleted.length, scenario.owned);
            assert.ok(receipt.deleted.every(item => item.deletedByHandle));
          }
          assert.equal(fs.existsSync(dataRootPath), false);
          assert.equal(fs.existsSync(databasePath), false);
          assert.equal(fs.existsSync(tokenPath), false);
          assert.equal(fs.existsSync(workspacePath), false);
        }
      } finally {
        await recovery.close();
      }
    });
  }
});
