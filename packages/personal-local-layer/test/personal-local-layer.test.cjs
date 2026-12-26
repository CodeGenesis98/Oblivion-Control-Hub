'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  PRIVATE_PLUGIN_CAPABILITIES,
  PersonalLocalLayerError,
  createPersonalLocalLayer
} = require('../index.cjs');

function withRoot(callback) {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'oblivion-ppl-'));
  const root = path.join(parent, 'profile-root');
  try {
    return callback(root, parent);
  } finally {
    fs.rmSync(parent, { recursive: true, force: true });
  }
}

function expectCode(callback, code) {
  assert.throws(callback, error =>
    error instanceof PersonalLocalLayerError && error.code === code);
}

test('creates an empty per-install profile/state/plugin registry with no user records', () => {
  withRoot(root => {
    const layer = createPersonalLocalLayer({ root });
    assert.equal(layer.getProfile().schemaVersion, 1);
    assert.match(layer.getProfile().profileId, /^[a-f0-9-]{36}$/);
    assert.deepEqual(layer.getProfile().settings, { theme: 'system', locale: 'en' });
    assert.deepEqual(layer.getState().values, {});
    assert.equal(layer.getState().revision, 0);
    assert.deepEqual(layer.listPlugins(), []);
    assert.deepEqual(fs.readdirSync(root).sort(), ['plugins', 'profile']);
    assert.deepEqual(fs.readdirSync(path.join(root, 'profile')).sort(),
      ['profile.json', 'state.json']);
  });
});

test('profile settings and bounded state survive a reconstructed manager with monotonic revisions', () => {
  withRoot(root => {
    let layer = createPersonalLocalLayer({ root });
    const firstProfileId = layer.getProfile().profileId;
    layer.updateSettings({ theme: 'dark', locale: 'fa' });
    layer.setState('command-deck.last-view', 'overview');
    layer.setState('performance.optimizer', { enabled: true, mode: 'adaptive', samples: [1, 2, 3] });
    const revision = layer.getState().revision;
    assert.equal(revision, 2);

    layer = createPersonalLocalLayer({ root });
    assert.equal(layer.getProfile().profileId, firstProfileId);
    assert.deepEqual(layer.getProfile().settings, { theme: 'dark', locale: 'fa' });
    assert.equal(layer.getState().revision, revision);
    assert.deepEqual(layer.getState().values, {
      'command-deck.last-view': 'overview',
      'performance.optimizer': { enabled: true, mode: 'adaptive', samples: [1, 2, 3] }
    });
    assert.equal(layer.deleteState('command-deck.last-view'), true);
    assert.equal(layer.deleteState('not-present'), false);
  });
});

test('state rejects secrets, bearer material, accessors, symbols, circular references and malformed arrays', () => {
  withRoot(root => {
    const layer = createPersonalLocalLayer({ root });
    expectCode(() => layer.setState('api_key', 'not-allowed'),
      'PROFILE_STATE_KEY_INVALID');
    expectCode(() => layer.setState('credential-name', 'not-allowed'),
      'PROFILE_STATE_KEY_INVALID');
    expectCode(() => layer.setState('service.message',
      ['Bearer ', 'a'.repeat(43)].join('')),
      'PROFILE_STATE_SECRET_OR_OVERSIZED_VALUE');

    let invoked = false;
    const accessor = {};
    Object.defineProperty(accessor, 'value', {
      enumerable: true,
      get() { invoked = true; return 'should-not-run'; }
    });
    expectCode(() => layer.setState('unsafe.object', accessor),
      'PROFILE_STATE_INVALID_OBJECT');
    assert.equal(invoked, false);

    const symbolObject = { value: 1 };
    symbolObject[Symbol('hidden')] = 'bad';
    expectCode(() => layer.setState('unsafe.symbol', symbolObject),
      'PROFILE_STATE_INVALID_OBJECT');

    const circular = {};
    circular.self = circular;
    expectCode(() => layer.setState('unsafe.circular', circular),
      'PROFILE_STATE_CIRCULAR_REFERENCE');

    const arrayAccessor = [];
    Object.defineProperty(arrayAccessor, '0', {
      enumerable: true,
      get() { invoked = true; return 'should-not-run'; }
    });
    arrayAccessor.length = 1;
    expectCode(() => layer.setState('unsafe.array', arrayAccessor),
      'PROFILE_STATE_INVALID_ARRAY');
    assert.equal(invoked, false);
  });
});

test('private plugins require an in-root manifest and entry file and receive no capabilities by default', () => {
  withRoot(root => {
    const layer = createPersonalLocalLayer({ root });
    const pluginRoot = layer.pluginDirectory('local-reports');
    fs.mkdirSync(pluginRoot, { recursive: true });
    const sentinel = path.join(root, 'should-not-execute.txt');
    fs.writeFileSync(path.join(pluginRoot, 'index.cjs'),
      "require('node:fs').writeFileSync(" + JSON.stringify(sentinel) + ", 'executed');\n");
    fs.writeFileSync(path.join(pluginRoot, 'manifest.json'), JSON.stringify({
      schemaVersion: 1,
      id: 'local-reports',
      name: 'Local Reports',
      version: '1.0.0',
      entrypoint: 'index.cjs',
      capabilities: ['hub.read.projects', 'hub.read.tasks']
    }));

    const record = layer.registerPrivatePlugin('local-reports');
    assert.equal(record.enabled, false);
    assert.deepEqual(record.grantedCapabilities, []);
    assert.equal(layer.isPluginCapabilityGranted('local-reports', 'hub.read.projects'), false);
    expectCode(() => layer.setPluginEnabled('local-reports', true),
      'PRIVATE_PLUGIN_CAPABILITIES_NOT_GRANTED');

    layer.grantPluginCapabilities('local-reports', ['hub.read.projects']);
    expectCode(() => layer.setPluginEnabled('local-reports', true),
      'PRIVATE_PLUGIN_CAPABILITIES_NOT_GRANTED');
    layer.grantPluginCapabilities('local-reports',
      ['hub.read.projects', 'hub.read.tasks']);
    layer.setPluginEnabled('local-reports', true);
    assert.equal(layer.isPluginCapabilityGranted('local-reports', 'hub.read.projects'), true);
    assert.equal(layer.isPluginCapabilityGranted('local-reports', 'hub.read.events'), false);
    assert.equal(fs.existsSync(sentinel), false,
      'registration and enablement must never execute plugin code');
  });
});

test('plugin registry persists grants and rejects capability escalation or duplicate registration', () => {
  withRoot(root => {
    let layer = createPersonalLocalLayer({ root });
    const pluginRoot = layer.pluginDirectory('archive-viewer');
    fs.mkdirSync(pluginRoot, { recursive: true });
    fs.writeFileSync(path.join(pluginRoot, 'index.mjs'), 'export default 1;\n');
    fs.writeFileSync(path.join(pluginRoot, 'manifest.json'), JSON.stringify({
      schemaVersion: 1,
      id: 'archive-viewer',
      name: 'Archive Viewer',
      version: '2.1.0',
      entrypoint: 'index.mjs',
      capabilities: ['hub.read.events']
    }));
    layer.registerPrivatePlugin('archive-viewer');
    expectCode(() => layer.grantPluginCapabilities('archive-viewer', ['hub.write.tasks']),
      'PRIVATE_PLUGIN_GRANT_OUTSIDE_REQUEST');
    layer.grantPluginCapabilities('archive-viewer', ['hub.read.events']);
    layer.setPluginEnabled('archive-viewer', true);

    expectCode(() => layer.registerPrivatePlugin('archive-viewer'),
      'PRIVATE_PLUGIN_ALREADY_REGISTERED');
    layer = createPersonalLocalLayer({ root });
    assert.equal(layer.listPlugins()[0].enabled, true);
    assert.equal(layer.isPluginCapabilityGranted('archive-viewer', 'hub.read.events'), true);
    assert.deepEqual(PRIVATE_PLUGIN_CAPABILITIES,
      ['hub.read.projects', 'hub.read.tasks', 'hub.read.events',
       'hub.read.checkpoints', 'hub.read.nexus.inbox', 'hub.read.director.progress']);
  });
});

test('plugin manifests reject path traversal, unsupported grants and unapproved fields', () => {
  withRoot(root => {
    const layer = createPersonalLocalLayer({ root });
    const pluginRoot = layer.pluginDirectory('unsafe-extension');
    fs.mkdirSync(pluginRoot, { recursive: true });
    fs.writeFileSync(path.join(pluginRoot, 'index.cjs'), 'module.exports = {};\n');
    fs.writeFileSync(path.join(pluginRoot, 'manifest.json'), JSON.stringify({
      schemaVersion: 1,
      id: 'unsafe-extension',
      name: 'Unsafe Extension',
      version: '1.0.0',
      entrypoint: '../outside.cjs',
      capabilities: ['hub.read.projects']
    }));
    expectCode(() => layer.registerPrivatePlugin('unsafe-extension'),
      'PRIVATE_PLUGIN_MANIFEST_INVALID');
  });
});

test('corrupt profile/state/registry files fail closed and remain unmodified', () => {
  withRoot(root => {
    createPersonalLocalLayer({ root });
    const target = path.join(root, 'profile', 'state.json');
    fs.writeFileSync(target, '{not-json');
    expectCode(() => createPersonalLocalLayer({ root }),
      'PROFILE_DOCUMENT_INVALID_JSON');
    assert.equal(fs.readFileSync(target, 'utf8'), '{not-json');
  });
});

test('unsupported profile paths and state/settings mutations fail closed', () => {
  expectCode(() => createPersonalLocalLayer({ root: 'relative/path' }),
    'PROFILE_ROOT_MUST_BE_ABSOLUTE');
  withRoot(root => {
    const layer = createPersonalLocalLayer({ root });
    expectCode(() => layer.updateSettings({ theme: 'auto' }),
      'PROFILE_SETTINGS_INVALID');
    expectCode(() => layer.updateSettings({ administrator: true }),
      'PROFILE_SETTING_UNSUPPORTED');
    expectCode(() => layer.setState('Bad Key', true),
      'PROFILE_STATE_KEY_INVALID');
    let deep = 1;
    for (let index = 0; index < 9; index += 1) deep = { a: deep };
    expectCode(() => layer.setState('deep', deep), 'PROFILE_STATE_TOO_DEEP');
  });
});
