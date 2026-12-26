'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Ajv2020 = require('ajv/dist/2020');

const root = path.resolve(__dirname, '../..');
const schema = JSON.parse(fs.readFileSync(
  path.join(root, 'schemas/hub-runtime-config-v1.schema.json'),
  'utf8'
));
const ajv = new Ajv2020({ allErrors: true, strict: true });
ajv.addKeyword({ keyword: 'x-contract-constraints', schemaType: 'object', valid: true });
ajv.addSchema(schema);
const validate = ajv.getSchema(schema.$id);

function testConfig(overrides = {}) {
  return {
    schemaVersion: 1,
    instanceId: 'test-instance-126',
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

test('Runtime Config v1 is strict Draft 2020-12 and makes isolation invariants explicit', () => {
  assert.equal(schema.$schema, 'https://json-schema.org/draft/2020-12/schema');
  assert.match(schema.$id, /hub-runtime-config-v1\.schema\.json$/);
  assert.equal(typeof validate, 'function');
  assert.equal(schema['x-contract-constraints'].database_and_token_paths_must_be_distinct, true);
  assert.equal(schema['x-contract-constraints'].data_root_must_not_resolve_to_or_overlap_the_active_instance_root, true);
  assert.equal(schema['x-contract-constraints'].test_environment_requires_ephemeral_port_and_no_real_director_worker_psec_or_tunnel, true);
  assert.equal(schema['x-contract-constraints'].process_environment_must_be_constructed_from_an_allowlist, true);
});

test('accepts a fully explicit disposable test instance', () => {
  const config = testConfig();
  assert.equal(validate(config), true, JSON.stringify(validate.errors));
});

test('accepts explicit development and production configurations on loopback', () => {
  const base = testConfig();
  const production = {
    ...base,
    instanceId: 'hub-local-production',
    environment: 'production',
    paths: {
      dataRoot: 'C:\\HubTest\\Instance\\Data',
      databaseFile: 'C:\\HubTest\\Instance\\Data\\hub.sqlite',
      tokenFile: 'C:\\HubTest\\Instance\\Data\\secrets\\host.token',
      workspaceRoots: ['C:\\HubTest\\Workspace'],
    },
    network: { host: '127.0.0.1', port: 45678 },
    startup: { director: 'automatic' },
    integrations: { workers: 'isolated', psec: 'isolated', tunnel: 'isolated' }
  };
  assert.equal(validate(production), true, JSON.stringify(validate.errors));
  assert.equal(validate({ ...production, network: { host: '127.0.0.1', port: 0 } }), false);
  assert.equal(validate({ ...production, environment: 'development', network: { host: '127.0.0.1', port: 0 } }), false);
});

test('rejects unknown fields and inherited process environment', () => {
  assert.equal(validate(testConfig({ inherited: true })), false);
  assert.equal(validate(testConfig({ inheritProcessEnvironment: true })), false);
  assert.equal(validate(testConfig({ token: 'secret-marker' })), false);
});

test('rejects non-loopback hosts and non-ephemeral test ports', () => {
  assert.equal(validate(testConfig({ network: { host: '0.0.0.0', port: 0 } })), false);
  assert.equal(validate(testConfig({ network: { host: '127.0.0.1', port: 45678 } })), false);
});

test('test mode permits only disabled or explicitly simulated manual Director startup', () => {
  assert.equal(validate(testConfig({ startup: { director: 'manual-simulation' } })), true);
  assert.equal(validate(testConfig({ startup: { director: 'manual' } })), false);
  assert.equal(validate(testConfig({ startup: { director: 'automatic' } })), false);
});

test('test mode rejects real worker, PSEC or Tunnel modes', () => {
  assert.equal(validate(testConfig({
    integrations: { workers: 'isolated', psec: 'mock', tunnel: 'mock' }
  })), false);
  assert.equal(validate(testConfig({
    integrations: { workers: 'simulation', psec: 'isolated', tunnel: 'mock' }
  })), false);
  assert.equal(validate(testConfig({
    integrations: { workers: 'simulation', psec: 'mock', tunnel: 'isolated' }
  })), false);
});

test('rejects relative, malformed and missing storage/workspace paths', () => {
  assert.equal(validate(testConfig({
    databaseFile: 'C:\\HubTest\\Instance\\Data\\hub.sqlite',
  })), false);
  assert.equal(validate(testConfig({
    tokenFile: 'C:\\HubTest\\Instance\\Data\\secrets\\host.token',
  })), false);
  assert.equal(validate(testConfig({
    paths: { ...testConfig().paths, workspaceRoots: ['C:\\HubTest\\Workspace', 'C:\\HubTest\\Workspace'] }
  })), false);
});

test('bounds workspace grants and rejects duplicate roots and reserved path shapes', () => {
  assert.equal(validate(testConfig({
    paths: { ...testConfig().paths, workspaceRoots: ['C:\\HubTest\\Workspace', 'C:\\HubTest\\Workspace'] }
  })), false);
  assert.equal(validate(testConfig({
    paths: { ...testConfig().paths, workspaceRoots: Array.from({ length: 21 }, (_, i) => 'C:\\HubTest\\Workspace-' + i) }
  })), false);
  assert.equal(validate(testConfig({
    dataRoot: 'C:\\HubTest\\Instance\\Data',
  })), false);
});

test('bounds instance identity and explicit integration modes', () => {
  assert.equal(validate(testConfig({ instanceId: 'bad' })), false);
  assert.equal(validate(testConfig({ startup: { director: 'always' } })), false);
  assert.equal(validate(testConfig({
    integrations: { workers: 'automatic', psec: 'mock', tunnel: 'mock' }
  })), false);
});
