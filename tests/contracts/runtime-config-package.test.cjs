'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '../..');
const packageRoot = path.join(root, 'packages', 'runtime-config');
const api = require(packageRoot);
const acquisitionJournal = require(path.join(packageRoot, 'acquisition-journal.cjs'));
const acquisitionJournalStore = require(path.join(packageRoot, 'windows-acquisition-journal-store.cjs'));
const acquisitionJournalRecovery = require(path.join(packageRoot, 'windows-acquisition-journal-recovery.cjs'));
const manifest = JSON.parse(fs.readFileSync(path.join(packageRoot, 'package.json'), 'utf8'));
const canonicalSchema = fs.readFileSync(
  path.join(root, 'schemas', 'hub-runtime-config-v1.schema.json'),
  'utf8'
);
const packagedSchema = fs.readFileSync(
  path.join(packageRoot, 'hub-runtime-config-v1.schema.json'),
  'utf8'
);
const options = Object.freeze({
  protectedRoots: Object.freeze(['C:\\HubTest\\Protected']),
});

function config(overrides = {}) {
  return {
    schemaVersion: 1,
    instanceId: 'test-instance-128',
    environment: 'test',
    paths: {
      dataRoot: 'C:\\HubTest\\Instance\\Data',
      databaseFile: 'C:\\HubTest\\Instance\\Data\\hub.sqlite',
      tokenFile: 'C:\\HubTest\\Instance\\Data\\secrets\\host.token',
      workspaceRoots: ['C:\\HubTest\\Workspace'],
    },
    network: { host: '127.0.0.1', port: 0 },
    startup: { director: 'disabled' },
    integrations: { workers: 'simulation', psec: 'mock', tunnel: 'mock' },
    inheritProcessEnvironment: false,
    ...overrides
  };
}

function assertRejected(input, expectedCode, validationOptions = options) {
  const result = api.validateRuntimeConfig(input, validationOptions);
  assert.equal(result.valid, false);
  assert.equal(result.value, null);
  assert.equal(result.error.code, expectedCode);
}

test('standalone runtime-config package is dependency-free and ships the canonical schema', () => {
  assert.equal(manifest.name, '@oblivion-control-hub/runtime-config');
  assert.equal(manifest.license, 'Apache-2.0');
  assert.equal(manifest.engines.node, '>=22.0.0');
  assert.equal(manifest.dependencies, undefined);
  assert.equal(manifest.devDependencies, undefined);
  assert.match(fs.readFileSync(path.join(packageRoot, 'LICENSE'), 'utf8'), /Apache License/);
  assert.equal(packagedSchema, canonicalSchema);
  assert.equal(typeof api.normalizeRuntimeConfig, 'function');
  assert.equal(typeof api.validateRuntimeConfig, 'function');
  assert.equal(typeof api.RuntimeConfigError, 'function');
  assert.equal(typeof api.WindowsPathInspectionError, 'function');
  assert.equal(typeof api.inspectWindowsRuntimeConfig, 'function');
  assert.ok(manifest.files.includes('windows-inspector.cjs'));
  assert.ok(manifest.files.includes('windows-host-inspector.ps1'));
  assert.ok(manifest.files.includes('windows-bootstrap.cjs'));
  assert.ok(manifest.files.includes('windows-host-bootstrap.ps1'));
  assert.ok(manifest.files.includes('acquisition-journal.cjs'));
  assert.ok(manifest.files.includes('acquisition-journal.d.ts'));
  assert.ok(manifest.files.includes('windows-acquisition-journal-store.cjs'));
  assert.ok(manifest.files.includes('windows-acquisition-journal-store.d.ts'));
  assert.ok(manifest.files.includes('windows-acquisition-journal-store.ps1'));
  assert.equal(manifest.exports['./acquisition-journal-store'].require, './windows-acquisition-journal-store.cjs');
  assert.equal(typeof acquisitionJournalStore.openWindowsAcquisitionJournalStore, 'function');
  assert.equal(manifest.exports['./acquisition-journal'].require, './acquisition-journal.cjs');
  assert.equal(typeof acquisitionJournal.beginAcquisitionJournal, 'function');
  assert.equal(typeof acquisitionJournal.buildRecoveryPlan, 'function');
});

test('accepts a fully explicit disposable test instance and returns a deeply frozen normalized copy', () => {
  const input = config();
  const result = api.validateRuntimeConfig(input, options);
  assert.equal(result.valid, true, JSON.stringify(result.error));
  assert.equal(result.error, null);
  assert.equal(result.value.paths.databaseFile, input.paths.databaseFile);
  assert.equal(result.value.paths.tokenFile, input.paths.tokenFile);
  assert.equal(result.value.network.port, 0);
  assert.equal(Object.isFrozen(result.value), true);
  assert.equal(Object.isFrozen(result.value.paths), true);
  assert.equal(Object.isFrozen(result.value.paths.workspaceRoots), true);
  assert.throws(() => result.value.paths.workspaceRoots.push('C:\\HubTest\\Workspace2'), TypeError);
  input.paths.workspaceRoots.push('C:\\HubTest\\Workspace2');
  assert.deepEqual(result.value.paths.workspaceRoots, ['C:\\HubTest\\Workspace']);
});

test('accepts explicit production configuration and requires a fixed nonzero listener port', () => {
  const production = config({
    instanceId: 'hub-local-production',
    environment: 'production',
    paths: {
      dataRoot: 'C:\\HubTest\\Production\\Data',
      databaseFile: 'C:\\HubTest\\Production\\Data\\hub.sqlite',
      tokenFile: 'C:\\HubTest\\Production\\Data\\secrets\\host.token',
      workspaceRoots: ['C:\\HubTest\\Production\\Workspace'],
    },
    network: { host: '127.0.0.1', port: 45678 },
    startup: { director: 'automatic' },
    integrations: { workers: 'isolated', psec: 'isolated', tunnel: 'isolated' }
  });
  assert.equal(api.validateRuntimeConfig(production, options).valid, true);
  assertRejected({ ...production, network: { host: '127.0.0.1', port: 0 } }, 'NON_TEST_REQUIRES_FIXED_PORT');
  assertRejected({ ...production, startup: { director: 'manual-simulation' } }, 'SIMULATED_DIRECTOR_IS_TEST_ONLY');
});

test('requires a trusted protected-roots list supplied outside the config', () => {
  const missing = api.validateRuntimeConfig(config());
  assert.equal(missing.valid, false);
  assert.equal(missing.error.code, 'TRUSTED_PROTECTED_ROOTS_REQUIRED');
  assertRejected(config(), 'TRUSTED_PROTECTED_ROOTS_REQUIRED', { protectedRoots: [] });
  assertRejected(config(), 'INVALID_PROTECTED_ROOTS', { protectedRoots: 'not-an-array' });
  assert.equal(api.validateRuntimeConfig(config(), { protectedRoots: ['C:\\HubTest\\Protected'] }).valid, true);
});

test('rejects unknown fields, missing fields and inherited environment configuration', () => {
  assertRejected({ ...config(), credential: 'secret-marker' }, 'UNSUPPORTED_RUNTIME_CONFIG_FIELD');
  assertRejected({ ...config(), inheritProcessEnvironment: true }, 'PROCESS_ENVIRONMENT_INHERITANCE_FORBIDDEN');
  const missing = config();
  delete missing.paths;
  assertRejected(missing, 'MISSING_RUNTIME_CONFIG_FIELD');
});

test('rejects accessors, symbols, non-enumerable properties and custom prototypes without invoking getters', () => {
  let getterCalls = 0;
  const accessor = config();
  Object.defineProperty(accessor, 'instanceId', {
    enumerable: true,
    get() { getterCalls += 1; return 'test-instance-128'; }
  });
  assertRejected(accessor, 'INVALID_RUNTIME_CONFIG_ACCESSOR');
  assert.equal(getterCalls, 0);

  const symbol = config();
  symbol[Symbol('extra')] = true;
  assertRejected(symbol, 'INVALID_RUNTIME_CONFIG_SYMBOL');

  const hidden = config();
  Object.defineProperty(hidden, 'hidden', { value: true, enumerable: false });
  assertRejected(hidden, 'INVALID_RUNTIME_CONFIG_ACCESSOR');

  const custom = Object.assign(Object.create({ inherited: true }), config());
  assertRejected(custom, 'INVALID_RUNTIME_CONFIG_PROTOTYPE');
});

test('rejects non-loopback, invalid ports and test mode with a fixed port', () => {
  assertRejected(config({ network: { host: '0.0.0.0', port: 0 } }), 'LOOPBACK_HOST_REQUIRED');
  assertRejected(config({ network: { host: '127.0.0.1', port: 45678 } }), 'TEST_REQUIRES_EPHEMERAL_PORT');
  assertRejected(config({ network: { host: '127.0.0.1', port: -1 } }), 'INVALID_RUNTIME_PORT');
  assertRejected(config({ network: { host: '127.0.0.1', port: 65536 } }), 'INVALID_RUNTIME_PORT');
  assertRejected(config({ network: { host: '127.0.0.1', port: 1.5 } }), 'INVALID_RUNTIME_PORT');
});

test('test mode accepts only disabled or manual-simulation Director startup', () => {
  assert.equal(api.validateRuntimeConfig(config({ startup: { director: 'manual-simulation' } }), options).valid, true);
  assertRejected(config({ startup: { director: 'manual' } }), 'TEST_DIRECTOR_MUST_BE_SIMULATED');
  assertRejected(config({ startup: { director: 'automatic' } }), 'TEST_DIRECTOR_MUST_BE_SIMULATED');
});

test('test mode accepts only disabled/simulation Worker and disabled/mock PSEC and Tunnel adapters', () => {
  assertRejected(config({
    integrations: { workers: 'isolated', psec: 'mock', tunnel: 'mock' }
  }), 'TEST_WORKER_MUST_BE_SIMULATED');
  assertRejected(config({
    integrations: { workers: 'simulation', psec: 'isolated', tunnel: 'mock' }
  }), 'TEST_PSEC_MUST_BE_MOCKED');
  assertRejected(config({
    integrations: { workers: 'simulation', psec: 'mock', tunnel: 'isolated' }
  }), 'TEST_TUNNEL_MUST_BE_MOCKED');
});

test('rejects relative, UNC, device, traversal, ADS, reserved and malformed local paths', () => {
  const base = config();
  assertRejected(config({ paths: { ...base.paths, dataRoot: 'relative\\data' } }), 'ABSOLUTE_LOCAL_PATH_REQUIRED');
  assertRejected(config({ paths: { ...base.paths, dataRoot: '\\\\server\\share\\data' } }), 'ABSOLUTE_LOCAL_PATH_REQUIRED');
  assertRejected(config({ paths: { ...base.paths, dataRoot: 'C:\\HubTest\\Instance\\Data\\..\\Outside' } }), 'PATH_TRAVERSAL_REJECTED');
  assertRejected(config({ paths: { ...base.paths, tokenFile: 'C:\\HubTest\\Instance\\Data\\secrets\\host.token.' } }), 'INVALID_TOKEN_FILE_WINDOWS_COMPONENT');
  assertRejected(config({ paths: { ...base.paths, tokenFile: 'C:\\HubTest\\Instance\\Data\\secrets\\CON' } }), 'INVALID_TOKEN_FILE_RESERVED_DEVICE');
  assertRejected(config({ paths: { ...base.paths, dataRoot: 'C:\\' } }), 'DEDICATED_DIRECTORY_REQUIRED');
});

test('database and token must be distinct strict descendants of the instance data root', () => {
  const base = config();
  assertRejected(config({
    paths: { ...base.paths, databaseFile: 'C:\\HubTest\\Elsewhere\\hub.sqlite' }
  }), 'PATH_MUST_BE_STRICT_CHILD');
  assertRejected(config({
    paths: { ...base.paths, tokenFile: base.paths.databaseFile }
  }), 'DATABASE_TOKEN_PATH_COLLISION');
});

test('workspace roots cannot overlap protected data, database or token roots or one another', () => {
  const base = config();
  assertRejected(config({
    paths: { ...base.paths, workspaceRoots: ['C:\\HubTest\\Instance\\Data'] }
  }), 'WORKSPACE_PROTECTED_PATH_OVERLAP');
  assertRejected(config({
    paths: {
      ...base.paths,
      workspaceRoots: [
        'C:\\HubTest\\Workspace',
        'C:\\HubTest\\Workspace\\Nested'
      ]
    }
  }), 'WORKSPACE_ROOTS_OVERLAP');
});

test('trusted protected roots reject exact, parent and child overlap on Windows case-insensitively', () => {
  assertRejected(config(), 'PROTECTED_ROOT_OVERLAP', {
    protectedRoots: ['C:\\HubTest\\Instance\\Data']
  });
  assertRejected(config(), 'PROTECTED_ROOT_OVERLAP', {
    protectedRoots: ['C:\\HubTest\\Instance']
  });
  assertRejected(config(), 'PROTECTED_ROOT_OVERLAP', {
    protectedRoots: ['C:\\HubTest\\Instance\\Data\\secrets']
  });
  assertRejected(config(), 'PROTECTED_ROOT_OVERLAP', {
    protectedRoots: ['C:\\HubTest\\Workspace']
  });
});

test('separate POSIX lexical roots are accepted and mixed path flavours are rejected', () => {
  const posix = config({
    paths: {
      dataRoot: '/tmp/oblivion-test-128/data',
      databaseFile: '/tmp/oblivion-test-128/data/hub.sqlite',
      tokenFile: '/tmp/oblivion-test-128/data/.hub-token',
      workspaceRoots: ['/tmp/oblivion-test-128/workspace']
    }
  });
  const posixOptions = { protectedRoots: ['/var/lib/oblivion/protected-live'] };
  assert.equal(api.validateRuntimeConfig(posix, posixOptions).valid, true);
  assertRejected(config({
    paths: {
      ...config().paths,
      workspaceRoots: ['/tmp/oblivion-test-128/workspace']
    }
  }), 'PATH_FLAVOR_MISMATCH');
});

test('non-throwing validation and throwing normalization report stable errors', () => {
  const input = config({ instanceId: 'bad' });
  const result = api.validateRuntimeConfig(input, options);
  assert.equal(result.valid, false);
  assert.equal(result.error.code, 'INVALID_INSTANCE_ID');
  assert.throws(
    () => api.normalizeRuntimeConfig(input, options),
    error => error instanceof api.RuntimeConfigError && error.code === 'INVALID_INSTANCE_ID'
  );
});


test('Windows inspector validates strict host options and timeout bounds before launching PowerShell', () => {
  assert.throws(
    () => api.inspectWindowsRuntimeConfig(config(), {
      protectedRoots: options.protectedRoots,
      timeoutMs: 999
    }),
    error => error instanceof api.RuntimeConfigError &&
      error.code === 'INVALID_WINDOWS_INSPECTION_TIMEOUT'
  );
  assert.throws(
    () => api.inspectWindowsRuntimeConfig(config(), {
      protectedRoots: options.protectedRoots,
      timeoutMs: 15000,
      launchAnything: true
    }),
    error => error instanceof api.RuntimeConfigError &&
      error.code === 'UNSUPPORTED_WINDOWS_INSPECTION_OPTION'
  );
  assert.throws(
    () => api.inspectWindowsRuntimeConfig(config(), {
      timeoutMs: 15000
    }),
    error => error instanceof api.RuntimeConfigError &&
      error.code === 'TRUSTED_PROTECTED_ROOTS_REQUIRED'
  );
});
