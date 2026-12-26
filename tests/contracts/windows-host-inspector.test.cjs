'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const api = require('../../packages/runtime-config');

function createFixtureRoot() {
  const testsRoot = path.join(path.parse(__dirname).root, 'OblivionTests');
  fs.mkdirSync(testsRoot, { recursive: true });
  return fs.mkdtempSync(path.join(testsRoot, 'host-inspection-'));
}

function makeConfig(base, overrides = {}) {
  const dataRoot = path.join(base, 'instance', 'data');
  const workspaceRoot = path.join(base, 'workspace');
  const defaultPaths = {
    dataRoot,
    databaseFile: path.join(dataRoot, 'hub.sqlite'),
    tokenFile: path.join(dataRoot, '.hub-token'),
    workspaceRoots: [workspaceRoot]
  };
  return {
    schemaVersion: 1,
    instanceId: 'test-instance-129',
    environment: 'test',
    network: { host: '127.0.0.1', port: 0 },
    startup: { director: 'disabled' },
    integrations: { workers: 'simulation', psec: 'mock', tunnel: 'mock' },
    inheritProcessEnvironment: false,
    ...overrides,
    paths: { ...defaultPaths, ...(overrides.paths || {}) }
  };
}

function inspectionOptions(protectedRoots) {
  return { protectedRoots, timeoutMs: 20000 };
}

test('Windows host path inspection is fail-closed and has no application side effects', {
  skip: process.platform !== 'win32'
}, async t => {
  const base = createFixtureRoot();
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));

  const protectedDirectory = path.join(base, 'protected-directory');
  fs.mkdirSync(protectedDirectory, { recursive: true });

  await t.test('canonicalizes existing ancestors and describes missing targets without creating them', async () => {
    const input = makeConfig(base);
    const report = await api.inspectWindowsRuntimeConfig(
      input,
      inspectionOptions([protectedDirectory.replaceAll('\\', '/')])
    );

    assert.equal(report.ok, true);
    assert.equal(report.platform, 'win32');
    assert.match(report.pathResolution, /CreateFileW/);
    assert.match(report.fileIdentitySource, /FileIdInfo/);
    assert.equal(report.reparsePointsRejected, true);
    assert.ok(report.handlesPinnedDuringScan > 0);
    assert.match(report.raceBoundary, /No handle lease survives/);
    assert.equal(report.remoteAndUnsupportedDrivesRejected, true);
    assert.equal(report.applicationTargetFilesystemMutations, 0);
    assert.equal(report.databaseOpens, 0);
    assert.equal(report.tokenOperations, 0);
    assert.equal(report.listenerOperations, 0);
    assert.equal(report.integrationsStarted, 0);

    const dataRoot = report.configuredPaths.dataRoot;
    assert.equal(dataRoot.exists, false);
    assert.equal(dataRoot.fileIdentity, null);
    assert.ok(dataRoot.nearestExistingAncestor);
    assert.deepEqual(dataRoot.missingComponents, ['instance', 'data']);
    assert.equal(fs.existsSync(input.paths.dataRoot), false);
    assert.equal(fs.existsSync(input.paths.databaseFile), false);
    assert.equal(fs.existsSync(input.paths.tokenFile), false);
  });

  await t.test('returns handle-derived identity for existing directories and files', async () => {
    const input = makeConfig(base, {
      instanceId: 'test-instance-129b',
      paths: {
        dataRoot: path.join(base, 'existing-instance', 'data'),
        databaseFile: path.join(base, 'existing-instance', 'data', 'hub.sqlite'),
        tokenFile: path.join(base, 'existing-instance', 'data', '.hub-token'),
        workspaceRoots: [path.join(base, 'existing-workspace')]
      }
    });
    fs.mkdirSync(input.paths.dataRoot, { recursive: true });
    fs.mkdirSync(input.paths.workspaceRoots[0], { recursive: true });
    fs.writeFileSync(input.paths.databaseFile, 'disposable-db-marker');
    fs.writeFileSync(input.paths.tokenFile, 'disposable-token-marker');

    const report = await api.inspectWindowsRuntimeConfig(
      input,
      inspectionOptions([protectedDirectory])
    );

    assert.equal(report.configuredPaths.dataRoot.exists, true);
    assert.equal(report.configuredPaths.dataRoot.isDirectory, true);
    assert.equal(report.configuredPaths.databaseFile.exists, true);
    assert.equal(report.configuredPaths.databaseFile.isDirectory, false);
    assert.match(report.configuredPaths.databaseFile.fileIdentity, /^[0-9A-F]{16}:[0-9a-f]{32}$/);
    assert.notEqual(
      report.configuredPaths.databaseFile.fileIdentity,
      report.configuredPaths.tokenFile.fileIdentity
    );
  });

  await t.test('rejects a junction at the configured workspace leaf', async () => {
    const junction = path.join(base, 'workspace-junction');
    fs.symlinkSync(protectedDirectory, junction, 'junction');
    const input = makeConfig(base, {
      instanceId: 'test-instance-129c',
      paths: { workspaceRoots: [junction] }
    });

    await assert.rejects(
      api.inspectWindowsRuntimeConfig(input, inspectionOptions([protectedDirectory])),
      error => error instanceof api.WindowsPathInspectionError &&
        error.code === 'REPARSE_POINT_REJECTED'
    );
  });

  await t.test('rejects a junction in an intermediate component, not only the leaf', async () => {
    const junction = path.join(base, 'redirect-parent');
    fs.symlinkSync(protectedDirectory, junction, 'junction');
    const input = makeConfig(base, {
      instanceId: 'test-instance-129d',
      paths: { workspaceRoots: [path.join(junction, 'child-workspace')] }
    });

    await assert.rejects(
      api.inspectWindowsRuntimeConfig(input, inspectionOptions([protectedDirectory])),
      error => error instanceof api.WindowsPathInspectionError &&
        error.code === 'REPARSE_POINT_REJECTED'
    );
  });

  await t.test('detects hard-link aliases to exact host-protected files by file identity', async () => {
    const input = makeConfig(base, {
      instanceId: 'test-instance-129e',
      paths: {
        dataRoot: path.join(base, 'hardlink-instance', 'data'),
        databaseFile: path.join(base, 'hardlink-instance', 'data', 'hub.sqlite'),
        tokenFile: path.join(base, 'hardlink-instance', 'data', '.hub-token'),
        workspaceRoots: [path.join(base, 'hardlink-workspace')]
      }
    });
    fs.mkdirSync(input.paths.dataRoot, { recursive: true });
    fs.mkdirSync(input.paths.workspaceRoots[0], { recursive: true });
    const protectedFile = path.join(base, 'protected-live.sqlite');
    fs.writeFileSync(protectedFile, 'protected-marker');
    fs.linkSync(protectedFile, input.paths.databaseFile);
    fs.writeFileSync(input.paths.tokenFile, 'disposable-token-marker');

    await assert.rejects(
      api.inspectWindowsRuntimeConfig(
        input,
        inspectionOptions([protectedDirectory, protectedFile])
      ),
      error => error instanceof api.WindowsPathInspectionError &&
        error.code === 'PROTECTED_FILE_IDENTITY_COLLISION'
    );
  });

  await t.test('detects hard-link collisions between the configured database and token targets', async () => {
    const input = makeConfig(base, {
      instanceId: 'test-instance-129f',
      paths: {
        dataRoot: path.join(base, 'same-id-instance', 'data'),
        databaseFile: path.join(base, 'same-id-instance', 'data', 'hub.sqlite'),
        tokenFile: path.join(base, 'same-id-instance', 'data', '.hub-token'),
        workspaceRoots: [path.join(base, 'same-id-workspace')]
      }
    });
    fs.mkdirSync(input.paths.dataRoot, { recursive: true });
    fs.mkdirSync(input.paths.workspaceRoots[0], { recursive: true });
    fs.writeFileSync(input.paths.databaseFile, 'shared-file-marker');
    fs.linkSync(input.paths.databaseFile, input.paths.tokenFile);

    await assert.rejects(
      api.inspectWindowsRuntimeConfig(input, inspectionOptions([protectedDirectory])),
      error => error instanceof api.WindowsPathInspectionError &&
        error.code === 'CONFIGURED_TARGET_IDENTITY_COLLISION'
    );
  });

  await t.test('uses handle-normalized canonical names for case aliases', async () => {
    const workspace = path.join(base, 'CaseSensitiveLookingWorkspace');
    fs.mkdirSync(workspace, { recursive: true });
    const input = makeConfig(base, {
      instanceId: 'test-instance-129g',
      paths: {
        workspaceRoots: [workspace.toUpperCase()]
      }
    });

    const report = await api.inspectWindowsRuntimeConfig(
      input,
      inspectionOptions([protectedDirectory])
    );

    const originalCaseInput = makeConfig(base, {
      instanceId: 'test-instance-129h',
      paths: { workspaceRoots: [workspace] }
    });
    const originalCaseReport = await api.inspectWindowsRuntimeConfig(
      originalCaseInput,
      inspectionOptions([protectedDirectory])
    );
    assert.equal(
      report.configuredPaths.workspaceRoots[0].canonicalPath,
      originalCaseReport.configuredPaths.workspaceRoots[0].canonicalPath
    );
    assert.equal(
      report.configuredPaths.workspaceRoots[0].fileIdentity,
      originalCaseReport.configuredPaths.workspaceRoots[0].fileIdentity
    );
    assert.equal(report.configuredPaths.workspaceRoots[0].exists, true);
    assert.ok(report.configuredPaths.workspaceRoots[0].fileIdentity);
  });
});
