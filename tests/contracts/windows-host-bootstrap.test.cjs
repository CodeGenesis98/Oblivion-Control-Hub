'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const api = require('../../packages/runtime-config');

function createFixtureRoot() {
  const testsRoot = path.join(path.parse(__dirname).root, 'OblivionTests');
  fs.mkdirSync(testsRoot, { recursive: true });
  return fs.mkdtempSync(path.join(testsRoot, 'host-bootstrap-'));
}

function createLayout(base) {
  const allowedRoot = path.join(base, 'allowed');
  const protectedRoot = path.join(base, 'protected');
  fs.mkdirSync(allowedRoot, { recursive: true });
  fs.mkdirSync(protectedRoot, { recursive: true });
  return { allowedRoot, protectedRoot };
}

function makeConfig(layout, overrides = {}) {
  const instanceRoot = path.join(layout.allowedRoot, 'instances', 'test-instance-130');
  const dataRoot = path.join(instanceRoot, 'data');
  return {
    schemaVersion: 1,
    instanceId: 'test-instance-130',
    environment: 'test',
    paths: {
      dataRoot,
      databaseFile: path.join(dataRoot, 'hub.sqlite'),
      tokenFile: path.join(dataRoot, '.hub-token'),
      workspaceRoots: [path.join(layout.allowedRoot, 'workspace')]
    },
    network: { host: '127.0.0.1', port: 0 },
    startup: { director: 'disabled' },
    integrations: { workers: 'simulation', psec: 'mock', tunnel: 'mock' },
    inheritProcessEnvironment: false,
    ...overrides
  };
}

function options(layout) {
  return {
    protectedRoots: [layout.protectedRoot],
    allowedRoots: [layout.allowedRoot],
    timeoutMs: 20000
  };
}

test('Windows handle-relative runtime bootstrap lease is held until explicit release', {
  skip: process.platform !== 'win32'
}, async t => {
  const base = createFixtureRoot();
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const layout = createLayout(base);
  const input = makeConfig(layout);

  const lease = await api.acquireWindowsRuntimeLease(input, options(layout));
  assert.equal(lease.report.ok, true);
  assert.match(lease.report.openMethod, /NtCreateFile/);
  assert.match(lease.report.reparsePolicy, /OBJ_DONT_REPARSE/);
  assert.ok(lease.report.handlesPinned >= 10);
  assert.equal(lease.report.databaseOpened, false);
  assert.equal(lease.report.tokenContentsRead, false);
  assert.equal(lease.report.listenerStarted, false);
  assert.equal(lease.report.integrationsStarted, false);
  assert.equal(lease.report.canonicalPaths.dataRoot.created, true);
  assert.equal(lease.report.canonicalPaths.databaseFile.created, true);
  assert.equal(lease.report.canonicalPaths.tokenFile.created, true);
  assert.equal(fs.statSync(input.paths.databaseFile).size, 0);
  assert.equal(fs.statSync(input.paths.tokenFile).size, 0);
  assert.equal(lease.released, false);

  const release = await lease.release();
  assert.equal(release.released, true);
  assert.ok(release.handlesReleased >= lease.report.handlesPinned);
  assert.equal(lease.released, true);
});

test('SQLite Win32 VFS opens and safely uses a DB while the Windows runtime lease is held', {
  skip: process.platform !== 'win32'
}, async () => {
  const base = createFixtureRoot();
  const layout = createLayout(base);
  const input = makeConfig(layout);
  let lease = null;
  let dbA = null;
  let dbB = null;

  try {
    lease = await api.acquireWindowsRuntimeLease(input, options(layout));
    assert.equal(lease.report.ok, true);
    assert.ok(lease.report.handlesPinned >= 10);
    assert.equal(fs.statSync(input.paths.databaseFile).size, 0);

    dbA = new DatabaseSync(input.paths.databaseFile);
    dbA.exec('PRAGMA busy_timeout=250;');
    dbA.exec(
      "CREATE TABLE probe_records (id INTEGER PRIMARY KEY, value TEXT NOT NULL);" +
      "INSERT INTO probe_records(value) VALUES ('before-wal');"
    );
    assert.equal(dbA.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');

    dbB = new DatabaseSync(input.paths.databaseFile);
    dbB.exec('PRAGMA busy_timeout=250;');
    assert.equal(
      dbB.prepare('SELECT value FROM probe_records WHERE id=1').get().value,
      'before-wal'
    );

    dbA.exec('BEGIN IMMEDIATE');
    let lockError = null;
    try {
      dbB.exec('BEGIN IMMEDIATE');
    } catch (error) {
      lockError = error;
    }
    assert.ok(lockError, 'a second SQLite writer must respect the first connection lock');
    assert.equal(lockError.errcode, 5);
    assert.match(lockError.errstr, /SQLITE_BUSY|database is locked/i);

    dbA.exec("INSERT INTO probe_records(value) VALUES ('writer-a');");
    dbA.exec('COMMIT');
    dbB.exec('BEGIN IMMEDIATE');
    dbB.exec("INSERT INTO probe_records(value) VALUES ('writer-b');");
    dbB.exec('COMMIT');

    const walMode = dbA.prepare('PRAGMA journal_mode=WAL').get().journal_mode;
    assert.equal(String(walMode).toLowerCase(), 'wal');
    dbA.exec("INSERT INTO probe_records(value) VALUES ('wal-mode');");
    assert.equal(dbB.prepare('SELECT COUNT(*) AS n FROM probe_records').get().n, 4);
    const checkpoint = dbA.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get();
    assert.equal(Number(checkpoint.busy), 0);

    dbB.close();
    dbB = null;
    dbA.close();
    dbA = null;

    dbA = new DatabaseSync(input.paths.databaseFile);
    const deleteMode = dbA.prepare('PRAGMA journal_mode=DELETE').get().journal_mode;
    assert.equal(String(deleteMode).toLowerCase(), 'delete');
    assert.equal(dbA.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
    assert.equal(dbA.prepare('SELECT COUNT(*) AS n FROM probe_records').get().n, 4);
    assert.equal(lease.released, false);

    dbA.close();
    dbA = null;
    const renamedPath = path.join(path.dirname(input.paths.databaseFile), 'hub-lease-released.sqlite');
    assert.throws(() => fs.renameSync(input.paths.databaseFile, renamedPath));
    assert.throws(() => fs.unlinkSync(input.paths.databaseFile));
    assert.equal(fs.existsSync(input.paths.databaseFile), true);

    const release = await lease.release();
    lease = null;
    assert.equal(release.released, true);
    assert.ok(release.handlesReleased >= 10);
    fs.renameSync(input.paths.databaseFile, renamedPath);
    assert.equal(fs.existsSync(renamedPath), true);
  } finally {
    if (dbB) dbB.close();
    if (dbA) dbA.close();
    if (lease) {
      const release = await lease.release();
      assert.equal(release.released, true);
      assert.ok(release.handlesReleased >= lease.report.handlesPinned);
    }
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('Windows bootstrap reports an unverified newly-created DB when File ID capture fails', {
  skip: process.platform !== 'win32'
}, async t => {
  const base = createFixtureRoot();
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const layout = createLayout(base);
  const input = makeConfig(layout);
  const sourcePackage = path.resolve(__dirname, '../../packages/runtime-config');
  const copiedPackage = path.join(base, 'runtime-config-fault-injection');
  fs.cpSync(sourcePackage, copiedPackage, { recursive: true });

  const helperPath = path.join(copiedPackage, 'windows-host-bootstrap.ps1');
  const helper = fs.readFileSync(helperPath, 'utf8');
  const newline = helper.includes('\r\n') ? '\r\n' : '\n';
  const originalCheck = [
    'if (!GetFileInformationByHandleEx(handle, FileIdInfo, idBuffer, 24))',
    '                throw new NtLeaseException("FILE_ID_INFO_UNAVAILABLE", inputPath + " Win32=" + Marshal.GetLastWin32Error(), 0);'
  ].join(newline);
  const injectedCheck = [
    'if (inputPath.EndsWith("hub.sqlite", StringComparison.OrdinalIgnoreCase) ||',
    '                !GetFileInformationByHandleEx(handle, FileIdInfo, idBuffer, 24))',
    '                throw new NtLeaseException("FILE_ID_INFO_UNAVAILABLE", inputPath + " injected-or-native failure", 0);'
  ].join(newline);
  assert.equal(helper.split(originalCheck).length - 1, 1, 'fault injection anchor must match once');
  fs.writeFileSync(helperPath, helper.replace(originalCheck, injectedCheck), 'utf8');

  const copiedApi = require(path.join(copiedPackage, 'index.cjs'));
  await assert.rejects(
    copiedApi.acquireWindowsRuntimeLease(input, options(layout)),
    error => {
      assert.ok(error instanceof copiedApi.WindowsRuntimeBootstrapError);
      assert.equal(error.code, 'FILE_ID_INFO_UNAVAILABLE');
      assert.equal(error.report.cleanupComplete, false);
      assert.ok(error.report.cleanupErrors.some(item =>
        String(item).includes('ROLLBACK_IDENTITY_UNAVAILABLE')
      ));
      return true;
    }
  );

  // The helper refuses to guess-delete a path whose identity it could not capture.
  // The disposable fixture is removed by t.after once the helper has exited.
  assert.equal(fs.existsSync(input.paths.databaseFile), true);
  assert.equal(fs.statSync(input.paths.databaseFile).size, 0);
});

test('Windows bootstrap rolls back a created DB when canonical-path tracking fails after File ID capture', {
  skip: process.platform !== 'win32'
}, async t => {
  const base = createFixtureRoot();
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const layout = createLayout(base);
  const input = makeConfig(layout, {
    instanceId: 'track-canonical-failure',
    paths: {
      dataRoot: path.join(layout.allowedRoot, 'instances', 'track-canonical', 'data'),
      databaseFile: path.join(layout.allowedRoot, 'instances', 'track-canonical', 'data', 'hub.sqlite'),
      tokenFile: path.join(layout.allowedRoot, 'instances', 'track-canonical', 'data', '.hub-token'),
      workspaceRoots: [path.join(layout.allowedRoot, 'instances', 'track-canonical', 'workspace')]
    }
  });

  const sourcePackage = path.resolve(__dirname, '../../packages/runtime-config');
  const copiedPackage = path.join(base, 'runtime-config-track-canonical');
  fs.cpSync(sourcePackage, copiedPackage, { recursive: true });
  const helperPath = path.join(copiedPackage, 'windows-host-bootstrap.ps1');
  const helper = fs.readFileSync(helperPath, 'utf8');
  const newline = helper.includes('\r\n') ? '\r\n' : '\n';
  const originalTrack = [
    'knownIdentity = volumeText + ":" + idText;',
    '            NtLeaseEntry entry = new NtLeaseEntry'
  ].join(newline);
  const injectedTrack = [
    'knownIdentity = volumeText + ":" + idText;',
    '            if (created && inputPath.EndsWith("hub.sqlite", StringComparison.OrdinalIgnoreCase))',
    '                throw new NtLeaseException("CANONICAL_PATH_UNAVAILABLE", inputPath + " injected after File ID", 0);',
    '            NtLeaseEntry entry = new NtLeaseEntry'
  ].join(newline);
  assert.equal(helper.split(originalTrack).length - 1, 1, 'Track injection anchor must match once');
  fs.writeFileSync(helperPath, helper.replace(originalTrack, injectedTrack), 'utf8');

  const copiedApi = require(path.join(copiedPackage, 'index.cjs'));
  await assert.rejects(
    copiedApi.acquireWindowsRuntimeLease(input, options(layout)),
    error => {
      assert.ok(error instanceof copiedApi.WindowsRuntimeBootstrapError);
      assert.equal(error.code, 'CANONICAL_PATH_UNAVAILABLE');
      assert.equal(error.report.cleanupComplete, true, JSON.stringify(error.report));
      assert.deepEqual(error.report.cleanupErrors, []);
      return true;
    }
  );

  assert.equal(fs.existsSync(input.paths.databaseFile), false);
  assert.equal(fs.existsSync(input.paths.tokenFile), false);
  assert.equal(fs.existsSync(input.paths.dataRoot), false);
});

test('Windows bootstrap rolls back parent directories when child DB creation is denied', {
  skip: process.platform !== 'win32'
}, async t => {
  const base = createFixtureRoot();
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const layout = createLayout(base);
  const input = makeConfig(layout, {
    instanceId: 'db-create-denied'
  });

  const sourcePackage = path.resolve(__dirname, '../../packages/runtime-config');
  const copiedPackage = path.join(base, 'runtime-config-db-create-denied');
  fs.cpSync(sourcePackage, copiedPackage, { recursive: true });
  const helperPath = path.join(copiedPackage, 'windows-host-bootstrap.ps1');
  const helper = fs.readFileSync(helperPath, 'utf8');
  const newline = helper.includes('\r\n') ? '\r\n' : '\n';
  const originalCreate = [
    '            NtLeaseIoStatusBlock ioStatus;',
    '            IntPtr rawHandle;'
  ].join(newline);
  const injectedCreate = [
    '            if (String.Equals(name, "hub.sqlite", StringComparison.OrdinalIgnoreCase) && disposition == FILE_CREATE)',
    '            {',
    '                result = null;',
    '                return STATUS_ACCESS_DENIED;',
    '            }',
    '            NtLeaseIoStatusBlock ioStatus;',
    '            IntPtr rawHandle;'
  ].join(newline);
  assert.equal(helper.split(originalCreate).length - 1, 1, 'CreateRelative injection anchor must match once');
  fs.writeFileSync(helperPath, helper.replace(originalCreate, injectedCreate), 'utf8');

  const copiedApi = require(path.join(copiedPackage, 'index.cjs'));
  await assert.rejects(
    copiedApi.acquireWindowsRuntimeLease(input, options(layout)),
    error => {
      assert.ok(error instanceof copiedApi.WindowsRuntimeBootstrapError);
      assert.equal(error.code, 'HOST_PATH_ACCESS_DENIED');
      assert.equal(error.report.cleanupComplete, true);
      assert.deepEqual(error.report.cleanupErrors, []);
      return true;
    }
  );

  const instanceRoot = path.dirname(input.paths.dataRoot);
  assert.equal(fs.existsSync(input.paths.databaseFile), false);
  assert.equal(fs.existsSync(input.paths.tokenFile), false);
  assert.equal(fs.existsSync(input.paths.dataRoot), false);
  assert.equal(fs.existsSync(instanceRoot), false);
  assert.equal(fs.existsSync(path.dirname(instanceRoot)), false);
});

test('Windows bootstrap preserves an existing token when its relative open is denied', {
  skip: process.platform !== 'win32'
}, async t => {
  const base = createFixtureRoot();
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const layout = createLayout(base);
  const input = makeConfig(layout, {
    instanceId: 'existing-token-open-denied'
  });
  fs.mkdirSync(input.paths.dataRoot, { recursive: true });
  const tokenBytes = Buffer.from('synthetic-existing-token-must-survive');
  fs.writeFileSync(input.paths.tokenFile, tokenBytes);

  const sourcePackage = path.resolve(__dirname, '../../packages/runtime-config');
  const copiedPackage = path.join(base, 'runtime-config-existing-token-open-denied');
  fs.cpSync(sourcePackage, copiedPackage, { recursive: true });
  const helperPath = path.join(copiedPackage, 'windows-host-bootstrap.ps1');
  const helper = fs.readFileSync(helperPath, 'utf8');
  const newline = helper.includes('\r\n') ? '\r\n' : '\n';
  const originalOpen = [
    '            NtLeaseIoStatusBlock ioStatus;',
    '            IntPtr rawHandle;'
  ].join(newline);
  const injectedOpen = [
    '            if (String.Equals(name, ".hub-token", StringComparison.OrdinalIgnoreCase) && disposition == FILE_OPEN)',
    '            {',
    '                result = null;',
    '                return STATUS_ACCESS_DENIED;',
    '            }',
    '            NtLeaseIoStatusBlock ioStatus;',
    '            IntPtr rawHandle;'
  ].join(newline);
  assert.equal(helper.split(originalOpen).length - 1, 1, 'CreateRelative open-injection anchor must match once');
  fs.writeFileSync(helperPath, helper.replace(originalOpen, injectedOpen), 'utf8');

  const copiedApi = require(path.join(copiedPackage, 'index.cjs'));
  await assert.rejects(
    copiedApi.acquireWindowsRuntimeLease(input, options(layout)),
    error => {
      assert.ok(error instanceof copiedApi.WindowsRuntimeBootstrapError);
      assert.equal(error.code, 'HOST_PATH_ACCESS_DENIED');
      assert.equal(error.report.cleanupComplete, true);
      assert.deepEqual(error.report.cleanupErrors, []);
      return true;
    }
  );

  assert.equal(fs.existsSync(input.paths.databaseFile), false);
  assert.deepEqual(fs.readFileSync(input.paths.tokenFile), tokenBytes);
  assert.equal(fs.existsSync(input.paths.dataRoot), true);
  assert.equal(fs.existsSync(path.dirname(input.paths.dataRoot)), true);
});

test('Windows bootstrap reports rollback failure when the relative delete reopen is denied', {
  skip: process.platform !== 'win32'
}, async t => {
  const base = createFixtureRoot();
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const layout = createLayout(base);
  const junction = path.join(layout.allowedRoot, 'workspace-junction');
  fs.symlinkSync(layout.protectedRoot, junction, 'junction');
  const input = makeConfig(layout, {
    instanceId: 'rollback-reopen-denied',
    paths: {
      dataRoot: path.join(layout.allowedRoot, 'instances', 'reopen-denied', 'data'),
      databaseFile: path.join(layout.allowedRoot, 'instances', 'reopen-denied', 'data', 'hub.sqlite'),
      tokenFile: path.join(layout.allowedRoot, 'instances', 'reopen-denied', 'data', '.hub-token'),
      workspaceRoots: [path.join(junction, 'workspace')]
    }
  });

  const sourcePackage = path.resolve(__dirname, '../../packages/runtime-config');
  const copiedPackage = path.join(base, 'runtime-config-reopen-denied');
  fs.cpSync(sourcePackage, copiedPackage, { recursive: true });
  const helperPath = path.join(copiedPackage, 'windows-host-bootstrap.ps1');
  const helper = fs.readFileSync(helperPath, 'utf8');
  const newline = helper.includes('\r\n') ? '\r\n' : '\n';
  const originalCall = [
    '        int status = CreateRelative(',
    '            original.Parent.Handle,',
    '            original.Name,',
    '            DELETE | FILE_READ_ATTRIBUTES | SYNCHRONIZE,'
  ].join(newline);
  const injectedCall = [
    '        if (original.InputPath.EndsWith("hub.sqlite", StringComparison.OrdinalIgnoreCase))',
    '            ThrowStatus(STATUS_ACCESS_DENIED, original.InputPath);',
    originalCall
  ].join(newline);
  assert.equal(helper.split(originalCall).length - 1, 1, 'rollback-reopen injection anchor must match once');
  fs.writeFileSync(helperPath, helper.replace(originalCall, injectedCall), 'utf8');

  const copiedApi = require(path.join(copiedPackage, 'index.cjs'));
  let caught;
  try {
    await copiedApi.acquireWindowsRuntimeLease(input, options(layout));
    assert.fail('Injected rollback reopen denial must reject bootstrap.');
  } catch (error) {
    caught = error;
  }

  assert.ok(caught instanceof copiedApi.WindowsRuntimeBootstrapError);
  assert.equal(caught.code, 'REPARSE_POINT_REJECTED');
  assert.equal(caught.report.cleanupComplete, false);
  assert.ok(caught.report.cleanupErrors.some(item =>
    String(item).includes('HOST_PATH_ACCESS_DENIED') &&
    String(item).includes('NTSTATUS=0xC0000022')
  ));
  assert.equal(fs.existsSync(input.paths.databaseFile), true);
  assert.equal(fs.statSync(input.paths.databaseFile).size, 0);
});

test('Windows bootstrap reports rollback failure when file disposition is rejected', {
  skip: process.platform !== 'win32'
}, async t => {
  const base = createFixtureRoot();
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const layout = createLayout(base);
  const junction = path.join(layout.allowedRoot, 'workspace-junction');
  fs.symlinkSync(layout.protectedRoot, junction, 'junction');
  const input = makeConfig(layout, {
    instanceId: 'delete-disposition-failure',
    paths: {
      dataRoot: path.join(layout.allowedRoot, 'instances', 'delete-failure', 'data'),
      databaseFile: path.join(layout.allowedRoot, 'instances', 'delete-failure', 'data', 'hub.sqlite'),
      tokenFile: path.join(layout.allowedRoot, 'instances', 'delete-failure', 'data', '.hub-token'),
      workspaceRoots: [path.join(junction, 'workspace')]
    }
  });

  const sourcePackage = path.resolve(__dirname, '../../packages/runtime-config');
  const copiedPackage = path.join(base, 'runtime-config-delete-disposition-failure');
  fs.cpSync(sourcePackage, copiedPackage, { recursive: true });
  const helperPath = path.join(copiedPackage, 'windows-host-bootstrap.ps1');
  const helper = fs.readFileSync(helperPath, 'utf8');
  const newline = helper.includes('\r\n') ? '\r\n' : '\n';
  const originalCall = [
    '                    NtLeaseIoStatusBlock ioStatus;',
    '                    int deleteStatus = NtSetInformationFile(',
    '                        deleteEntry.Handle,',
    '                        out ioStatus,',
    '                        ref disposition,',
    '                        (uint)Marshal.SizeOf(typeof(NtLeaseFileDispositionInfo)),',
    '                        FileDispositionInfo);'
  ].join(newline);
  const injectedCall = '                    int deleteStatus = STATUS_ACCESS_DENIED;';
  assert.equal(helper.split(originalCall).length - 1, 1, 'delete-disposition injection anchor must match once');
  fs.writeFileSync(helperPath, helper.replace(originalCall, injectedCall), 'utf8');

  const copiedApi = require(path.join(copiedPackage, 'index.cjs'));
  let caught;
  try {
    await copiedApi.acquireWindowsRuntimeLease(input, options(layout));
    assert.fail('Injected delete-disposition failure must reject bootstrap.');
  } catch (error) {
    caught = error;
  }

  assert.ok(caught instanceof copiedApi.WindowsRuntimeBootstrapError);
  assert.equal(caught.report.cleanupComplete, false, JSON.stringify({ code: caught.code, report: caught.report, diagnostic: caught.diagnostic, message: caught.message }));
  assert.ok(caught.report.cleanupErrors.length >= 1, JSON.stringify({ report: caught.report, diagnostic: caught.diagnostic }));
  assert.ok(caught.report.cleanupErrors.some(item =>
    String(item).includes('NTSTATUS=0xC0000022')
  ));
  assert.equal(fs.existsSync(input.paths.databaseFile), true);
  assert.equal(fs.existsSync(input.paths.tokenFile), true);
  assert.equal(fs.statSync(input.paths.databaseFile).size, 0);
});

test('Windows rollback refuses to delete a replacement file after its name is rebound', {
  skip: process.platform !== 'win32'
}, async t => {
  const base = createFixtureRoot();
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const layout = createLayout(base);
  const junction = path.join(layout.allowedRoot, 'workspace-junction');
  fs.symlinkSync(layout.protectedRoot, junction, 'junction');
  const input = makeConfig(layout, {
    instanceId: 'identity-swap-test',
    paths: {
      dataRoot: path.join(layout.allowedRoot, 'instances', 'identity-swap', 'data'),
      databaseFile: path.join(layout.allowedRoot, 'instances', 'identity-swap', 'data', 'hub.sqlite'),
      tokenFile: path.join(layout.allowedRoot, 'instances', 'identity-swap', 'data', '.hub-token'),
      workspaceRoots: [path.join(junction, 'workspace')]
    }
  });
  const sourcePackage = path.resolve(__dirname, '../../packages/runtime-config');
  const copiedPackage = path.join(base, 'runtime-config-identity-swap');
  fs.cpSync(sourcePackage, copiedPackage, { recursive: true });

  const helperPath = path.join(copiedPackage, 'windows-host-bootstrap.ps1');
  const helper = fs.readFileSync(helperPath, 'utf8');
  const newline = helper.includes('\r\n') ? '\r\n' : '\n';
  const originalCall = '                    deleteEntry = OpenRollbackDeleteHandle(original);';
  const injectedCall = [
    '                    if (original.InputPath.EndsWith("hub.sqlite", StringComparison.OrdinalIgnoreCase))',
    '                    {',
    '                        string displacedPath = original.InputPath + ".replace-transaction-displaced";',
    '                        System.IO.File.Move(original.InputPath, displacedPath);',
    '                        using (System.IO.FileStream replacement = new System.IO.FileStream(',
    '                            original.InputPath, System.IO.FileMode.CreateNew, System.IO.FileAccess.ReadWrite, System.IO.FileShare.ReadWrite)) { }',
    '                    }',
    originalCall
  ].join(newline);
  assert.equal(helper.split(originalCall).length - 1, 1, 'identity-swap injection anchor must match once');
  fs.writeFileSync(helperPath, helper.replace(originalCall, injectedCall), 'utf8');

  const copiedApi = require(path.join(copiedPackage, 'index.cjs'));
  let caught;
  try {
    await copiedApi.acquireWindowsRuntimeLease(input, options(layout));
    assert.fail('The injected replacement-identity race must reject bootstrap.');
  } catch (error) {
    caught = error;
  }
  assert.ok(caught instanceof copiedApi.WindowsRuntimeBootstrapError);
  assert.equal(caught.report.cleanupComplete, false);
  assert.ok(caught.report.cleanupErrors.some(item =>
    String(item).includes('ROLLBACK_TARGET_IDENTITY_CHANGED')
  ));

  const displacedPath = input.paths.databaseFile + '.replace-transaction-displaced';
  assert.equal(fs.existsSync(input.paths.databaseFile), true, 'replacement must remain at the configured name');
  assert.equal(fs.existsSync(displacedPath), true, 'original newly-created object must not be deleted by name-based rollback');
  assert.equal(fs.statSync(input.paths.databaseFile).size, 0);
});

test('Windows runtime helper releases held handles when the owning Node process is terminated', {
  skip: process.platform !== 'win32'
}, async t => {
  const base = createFixtureRoot();
  const layout = createLayout(base);
  const input = makeConfig(layout);
  let owner = null;
  let helperPid = null;

  t.after(async () => {
    if (owner && owner.exitCode === null && owner.signalCode === null) {
      try { owner.kill(); } catch {}
      await new Promise(resolve => owner.once('close', resolve));
    }
    if (helperPid !== null) {
      try {
        process.kill(helperPid, 'SIGTERM');
      } catch {}
    }
    fs.rmSync(base, { recursive: true, force: true });
  });

  const packagePath = path.resolve(__dirname, '../../packages/runtime-config');
  const childSource = [
    "'use strict';",
    "const api = require(" + JSON.stringify(packagePath) + ");",
    "const input = " + JSON.stringify(input) + ";",
    "const options = " + JSON.stringify(options(layout)) + ";",
    "api.acquireWindowsRuntimeLease(input, options).then(lease => {",
    "  process.stdout.write(JSON.stringify({ ready: true, helperPid: lease.pid }) + '\\n');",
    "  setInterval(() => {}, 1000);",
    "}).catch(error => { console.error(error.stack || error.message); process.exit(1); });"
  ].join('\n');

  owner = spawn(process.execPath, ['-e', childSource], {
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe']
  });

  let stderr = '';
  let buffer = '';
  const ready = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      try { owner.kill(); } catch {}
      reject(new Error('Timed out waiting for lease-owning Node process. ' + stderr));
    }, 20000);

    owner.stdout.setEncoding('utf8');
    owner.stderr.setEncoding('utf8');
    owner.stdout.on('data', chunk => {
      buffer += chunk;
      const newline = buffer.indexOf('\n');
      if (newline < 0) return;
      clearTimeout(timer);
      try {
        resolve(JSON.parse(buffer.slice(0, newline).replace(/\r$/, '')));
      } catch (error) {
        reject(error);
      }
    });
    owner.stderr.on('data', chunk => { stderr += chunk.slice(0, 4096 - stderr.length); });
    owner.once('error', error => {
      clearTimeout(timer);
      reject(error);
    });
    owner.once('close', code => {
      if (buffer.length === 0) {
        clearTimeout(timer);
        reject(new Error('Lease owner exited before readiness. Exit=' + code + '. ' + stderr));
      }
    });
  });

  assert.equal(ready.ready, true);
  assert.ok(Number.isInteger(ready.helperPid) && ready.helperPid > 0);
  helperPid = ready.helperPid;

  const renamedPath = path.join(path.dirname(input.paths.databaseFile), 'after-owner-crash.sqlite');
  assert.throws(() => fs.renameSync(input.paths.databaseFile, renamedPath));

  owner.kill();
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Timed out waiting for lease-owning Node process to exit.')), 10000);
    owner.once('close', () => {
      clearTimeout(timer);
      resolve();
    });
  });

  const deadline = Date.now() + 10000;
  let renamed = false;
  while (Date.now() < deadline && !renamed) {
    let helperAlive = true;
    try {
      process.kill(helperPid, 0);
    } catch (error) {
      if (error.code === 'ESRCH') helperAlive = false;
      else throw error;
    }

    if (!helperAlive) {
      try {
        fs.renameSync(input.paths.databaseFile, renamedPath);
        renamed = true;
      } catch {
        await new Promise(resolve => setTimeout(resolve, 50));
      }
    } else {
      await new Promise(resolve => setTimeout(resolve, 50));
    }
  }

  assert.equal(renamed, true, 'PowerShell helper must exit and release OS handles after parent-pipe EOF');
  assert.equal(fs.existsSync(renamedPath), true);
  assert.equal(fs.existsSync(input.paths.databaseFile), false);
  helperPid = null;
});

test('Windows bootstrap rejects a junction and rolls back only paths created by the failed attempt', {
  skip: process.platform !== 'win32'
}, async t => {
  const base = createFixtureRoot();
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const layout = createLayout(base);
  const junction = path.join(layout.allowedRoot, 'workspace-junction');
  fs.symlinkSync(layout.protectedRoot, junction, 'junction');

  const input = makeConfig(layout, {
    instanceId: 'test-instance-130b',
    paths: {
      dataRoot: path.join(layout.allowedRoot, 'instances', 'rollback-test', 'data'),
      databaseFile: path.join(layout.allowedRoot, 'instances', 'rollback-test', 'data', 'hub.sqlite'),
      tokenFile: path.join(layout.allowedRoot, 'instances', 'rollback-test', 'data', '.hub-token'),
      workspaceRoots: [path.join(junction, 'workspace')]
    }
  });

  await assert.rejects(
    api.acquireWindowsRuntimeLease(input, options(layout)),
    error => error instanceof api.WindowsRuntimeBootstrapError &&
      error.code === 'REPARSE_POINT_REJECTED'
  );

  assert.equal(fs.existsSync(path.dirname(input.paths.dataRoot)), false);
  assert.equal(fs.existsSync(input.paths.dataRoot), false);
  assert.equal(fs.existsSync(input.paths.databaseFile), false);
  assert.equal(fs.existsSync(input.paths.tokenFile), false);
  assert.equal(fs.lstatSync(junction).isSymbolicLink(), true);
});


test('Windows bootstrap rolls back database and token when workspace creation is denied', {
  skip: process.platform !== 'win32'
}, async t => {
  const base = createFixtureRoot();
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const layout = createLayout(base);
  const input = makeConfig(layout, {
    instanceId: 'workspace-create-denied'
  });

  const sourcePackage = path.resolve(__dirname, '../../packages/runtime-config');
  const copiedPackage = path.join(base, 'runtime-config-workspace-create-denied');
  fs.cpSync(sourcePackage, copiedPackage, { recursive: true });
  const helperPath = path.join(copiedPackage, 'windows-host-bootstrap.ps1');
  const helper = fs.readFileSync(helperPath, 'utf8');
  const newline = helper.includes('\r\n') ? '\r\n' : '\n';
  const originalCreate = [
    '            NtLeaseIoStatusBlock ioStatus;',
    '            IntPtr rawHandle;'
  ].join(newline);
  const injectedCreate = [
    '            if (String.Equals(name, "workspace", StringComparison.OrdinalIgnoreCase) && disposition == FILE_CREATE)',
    '            {',
    '                result = null;',
    '                return STATUS_ACCESS_DENIED;',
    '            }',
    '            NtLeaseIoStatusBlock ioStatus;',
    '            IntPtr rawHandle;'
  ].join(newline);
  assert.equal(helper.split(originalCreate).length - 1, 1, 'workspace-create injection anchor must match once');
  fs.writeFileSync(helperPath, helper.replace(originalCreate, injectedCreate), 'utf8');

  const copiedApi = require(path.join(copiedPackage, 'index.cjs'));
  await assert.rejects(
    copiedApi.acquireWindowsRuntimeLease(input, options(layout)),
    error => {
      assert.ok(error instanceof copiedApi.WindowsRuntimeBootstrapError);
      assert.equal(error.code, 'HOST_PATH_ACCESS_DENIED');
      assert.equal(error.report.cleanupComplete, true, JSON.stringify(error.report));
      assert.deepEqual(error.report.cleanupErrors, []);
      return true;
    }
  );

  const instanceRoot = path.dirname(input.paths.dataRoot);
  assert.equal(fs.existsSync(input.paths.databaseFile), false);
  assert.equal(fs.existsSync(input.paths.tokenFile), false);
  assert.equal(fs.existsSync(input.paths.dataRoot), false);
  assert.equal(fs.existsSync(input.paths.workspaceRoots[0]), false);
  assert.equal(fs.existsSync(instanceRoot), false);
  assert.equal(fs.existsSync(path.dirname(instanceRoot)), false);
  assert.equal(fs.existsSync(layout.allowedRoot), true);
  assert.equal(fs.existsSync(layout.protectedRoot), true);
});

test('Windows runtime helper releases handles but reports partial paths after owner pipe closes mid-bootstrap', {
  skip: process.platform !== 'win32'
}, async t => {
  const stages = [
    {
      name: 'database',
      anchor: "    $databaseFile = Open-TargetPath $Request.paths.databaseFile $dataRoot.InputPath $dataRoot 'file'"
    },
    {
      name: 'token',
      anchor: "    $tokenFile = Open-TargetPath $Request.paths.tokenFile $dataRoot.InputPath $dataRoot 'file'"
    }
  ];

  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  const isProcessAlive = pid => {
    try {
      process.kill(pid, 0);
      return true;
    } catch (error) {
      if (error.code === 'ESRCH') return false;
      throw error;
    }
  };

  for (const stage of stages) {
    const base = createFixtureRoot();
    const layout = createLayout(base);
    const input = makeConfig(layout, {
      instanceId: 'pipe-close-' + stage.name,
      paths: {
        dataRoot: path.join(layout.allowedRoot, 'instances\\pipe-close-' + stage.name, 'data'),
        databaseFile: path.join(layout.allowedRoot, 'instances\\pipe-close-' + stage.name, 'data', 'hub.sqlite'),
        tokenFile: path.join(layout.allowedRoot, 'instances\\pipe-close-' + stage.name, 'data', '.hub-token'),
        workspaceRoots: [path.join(layout.allowedRoot, 'instances\\pipe-close-' + stage.name, 'workspace')]
      }
    });
    const copiedPackage = path.join(base, 'runtime-config-pipe-close-' + stage.name);
    const sourcePackage = path.resolve(__dirname, '../../packages/runtime-config');
    let owner = null;
    let helperPid = null;

    try {
      fs.cpSync(sourcePackage, copiedPackage, { recursive: true });

      const helperPath = path.join(copiedPackage, 'windows-host-bootstrap.ps1');
      const helper = fs.readFileSync(helperPath, 'utf8');
      const newline = helper.includes('\r\n') ? '\r\n' : '\n';
      const injected = [
        stage.anchor,
        "    [System.IO.File]::WriteAllText([System.IO.Path]::Combine($Request.allowedRoots[0], 'pipe-recovery-pipe-" + stage.name + ".marker'), [string]$PID)",
        '    Start-Sleep -Seconds 3'
      ].join(newline);
      assert.equal(helper.split(stage.anchor).length - 1, 1, stage.name + ' interruption anchor must match once');
      fs.writeFileSync(helperPath, helper.replace(stage.anchor, injected), 'utf8');

      const childSource = [
        "'use strict';",
        "const api = require(" + JSON.stringify(path.join(copiedPackage, 'index.cjs')) + ");",
        "const input = " + JSON.stringify(input) + ";",
        "const options = " + JSON.stringify(options(layout)) + ";",
        "api.acquireWindowsRuntimeLease(input, options).then(lease => {",
        "  process.stdout.write(JSON.stringify({ ready: true, helperPid: lease.pid }) + '\\\\n');",
        "  setInterval(() => {}, 1000);",
        "}).catch(error => { console.error(error.stack || error.message); process.exit(1); });"
      ].join('\n');

      owner = spawn(process.execPath, ['-e', childSource], {
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe']
      });

      const markerPath = path.join(layout.allowedRoot, 'pipe-recovery-pipe-' + stage.name + '.marker');
      const markerDeadline = Date.now() + 20000;
      while (!fs.existsSync(markerPath) && Date.now() < markerDeadline) await sleep(25);
      assert.equal(fs.existsSync(markerPath), true, stage.name + ' stage marker was not reached');
      helperPid = Number(fs.readFileSync(markerPath, 'utf8'));
      assert.ok(Number.isInteger(helperPid) && helperPid > 0);

      owner.kill();
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(stage.name + ': owner process did not close')), 10000);
        owner.once('close', () => {
          clearTimeout(timer);
          resolve();
        });
      });
      owner = null;

      const helperDeadline = Date.now() + 15000;
      while (isProcessAlive(helperPid) && Date.now() < helperDeadline) await sleep(50);

      const remnants = [
        input.paths.dataRoot,
        input.paths.databaseFile,
        input.paths.tokenFile,
        ...input.paths.workspaceRoots
      ].filter(item => fs.existsSync(item));
      const expectedRemnants = stage.name === 'database'
        ? [input.paths.dataRoot, input.paths.databaseFile]
        : [input.paths.dataRoot, input.paths.databaseFile, input.paths.tokenFile];
      assert.deepEqual(remnants.sort(), expectedRemnants.sort(), stage.name + ': unexpected partial bootstrap paths');
      for (const target of [input.paths.databaseFile, input.paths.tokenFile]) {
        if (!fs.existsSync(target)) continue;
        const moved = target + '.after-owner-pipe-close';
        const unlockDeadline = Date.now() + 15000;
        let unlocked = false;
        while (!unlocked && Date.now() < unlockDeadline) {
          try {
            fs.renameSync(target, moved);
            fs.renameSync(moved, target);
            unlocked = true;
          } catch (error) {
            if (!['EBUSY', 'EPERM', 'EACCES'].includes(error.code)) throw error;
            await sleep(50);
          }
        }
        assert.equal(unlocked, true, stage.name + ': helper retained a database/token handle after owner exit');
      }
      assert.equal(isProcessAlive(helperPid), false, stage.name + ': helper did not exit after releasing handles');
      assert.equal(fs.existsSync(layout.allowedRoot), true);
      assert.equal(fs.existsSync(layout.protectedRoot), true);
    } finally {
      if (owner && owner.exitCode === null && owner.signalCode === null) {
        try { owner.kill(); } catch {}
        await new Promise(resolve => owner.once('close', resolve));
      }
      if (helperPid !== null && isProcessAlive(helperPid)) {
        try { process.kill(helperPid, 'SIGTERM'); } catch {}
      }
      fs.rmSync(base, { recursive: true, force: true });
    }
  }
});
