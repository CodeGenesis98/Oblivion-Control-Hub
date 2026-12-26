'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const PACKAGE_VERSION = '0.1.0';
const MAX_STATE_BYTES = 256 * 1024;
const MAX_VALUE_BYTES = 64 * 1024;
const MAX_JSON_DEPTH = 8;
const PLUGIN_ID_RE = /^[a-z0-9][a-z0-9._-]{1,63}$/;
const STATE_KEY_RE = /^[a-z][a-z0-9._-]{0,63}$/;
const SECRET_KEY_RE = /(?:api[_-]?key|password|passwd|secret|cookie|authorization|access[_-]?token|refresh[_-]?token|private[_-]?key|ssh[_-]?key|credential)/i;
const SECRET_VALUE_RE = /\bBearer\s+[A-Za-z0-9._~+/-]{20,}|-----BEGIN [A-Z ]*PRIVATE KEY-----/i;

const PRIVATE_PLUGIN_CAPABILITIES = Object.freeze([
  'hub.read.projects',
  'hub.read.tasks',
  'hub.read.events',
  'hub.read.checkpoints',
  'hub.read.nexus.inbox',
  'hub.read.director.progress'
]);
const CAPABILITY_SET = new Set(PRIVATE_PLUGIN_CAPABILITIES);

class PersonalLocalLayerError extends Error {
  constructor(code, details) {
    super(code);
    this.name = 'PersonalLocalLayerError';
    this.code = code;
    this.details = details || null;
  }
}

function fail(code, details) {
  throw new PersonalLocalLayerError(code, details);
}

function ownRecord(value, code) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail(code);
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) fail(code);
  const entries = [];
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== 'string') fail(code);
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !descriptor.enumerable ||
        !Object.prototype.hasOwnProperty.call(descriptor, 'value')) fail(code);
    entries.push([key, descriptor.value]);
  }
  return new Map(entries);
}

function ensureDirectoryChain(target) {
  const absolute = path.resolve(target);
  const root = path.parse(absolute).root;
  if (!root) fail('PROFILE_ROOT_MUST_BE_ABSOLUTE');
  if (process.platform === 'win32' &&
      (!/^[A-Za-z]:\\$/.test(root) || absolute.startsWith('\\\\'))) {
    fail('PROFILE_ROOT_MUST_BE_LOCAL_DRIVE');
  }
  let current = root;
  const components = absolute.slice(root.length).split(path.sep).filter(Boolean);
  for (const component of components) {
    current = path.join(current, component);
    let stat;
    try {
      stat = fs.lstatSync(current);
    } catch (error) {
      if (!error || error.code !== 'ENOENT') throw error;
      try {
        fs.mkdirSync(current, { mode: 0o700 });
      } catch (mkdirError) {
        if (!mkdirError || mkdirError.code !== 'EEXIST') throw mkdirError;
      }
      stat = fs.lstatSync(current);
    }
    if (stat.isSymbolicLink() || !stat.isDirectory()) {
      fail('PROFILE_PATH_REPARSE_OR_NOT_DIRECTORY', current);
    }
  }
  return absolute;
}

function safeFileStat(filePath) {
  let stat;
  try {
    stat = fs.lstatSync(filePath);
  } catch (error) {
    if (error && error.code === 'ENOENT') return null;
    throw error;
  }
  if (stat.isSymbolicLink() || !stat.isFile()) {
    fail('PROFILE_FILE_REPARSE_OR_NOT_REGULAR', filePath);
  }
  return stat;
}

function atomicWriteJson(filePath, value) {
  const serialized = JSON.stringify(value, null, 2) + '\n';
  const bytes = Buffer.byteLength(serialized, 'utf8');
  if (bytes > MAX_STATE_BYTES) fail('PROFILE_DOCUMENT_TOO_LARGE');
  const tempPath = filePath + '.' + crypto.randomBytes(12).toString('hex') + '.tmp';
  let fd = null;
  try {
    fd = fs.openSync(tempPath, 'wx', 0o600);
    fs.writeFileSync(fd, serialized, 'utf8');
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = null;
    fs.renameSync(tempPath, filePath);
  } catch (error) {
    if (fd !== null) {
      try { fs.closeSync(fd); } catch {}
    }
    try { fs.unlinkSync(tempPath); } catch {}
    throw error;
  }
}

function readJson(filePath, defaultValue) {
  const stat = safeFileStat(filePath);
  if (!stat) return defaultValue;
  if (stat.size > MAX_STATE_BYTES) fail('PROFILE_DOCUMENT_TOO_LARGE');
  const source = fs.readFileSync(filePath, 'utf8');
  let parsed;
  try {
    parsed = JSON.parse(source);
  } catch {
    fail('PROFILE_DOCUMENT_INVALID_JSON', filePath);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    fail('PROFILE_DOCUMENT_INVALID_SHAPE', filePath);
  }
  return parsed;
}

function validateJsonValue(value, depth = 0, ancestors = new Set()) {
  if (depth > MAX_JSON_DEPTH) fail('PROFILE_STATE_TOO_DEEP');
  if (value === null || typeof value === 'boolean') return value;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) fail('PROFILE_STATE_INVALID_NUMBER');
    return value;
  }
  if (typeof value === 'string') {
    if (Buffer.byteLength(value, 'utf8') > MAX_VALUE_BYTES || SECRET_VALUE_RE.test(value)) {
      fail('PROFILE_STATE_SECRET_OR_OVERSIZED_VALUE');
    }
    return value;
  }
  if (Array.isArray(value)) {
    const ownKeys = Reflect.ownKeys(value);
    if (Object.getPrototypeOf(value) !== Array.prototype ||
        Object.keys(value).length !== value.length ||
        ownKeys.length !== value.length + 1 ||
        ownKeys.some(key => typeof key === 'symbol' || (key !== 'length' &&
          !/^(?:0|[1-9][0-9]*)$/.test(key)))) {
      fail('PROFILE_STATE_INVALID_ARRAY');
    }
    if (ancestors.has(value)) fail('PROFILE_STATE_CIRCULAR_REFERENCE');
    ancestors.add(value);
    const result = [];
    for (let index = 0; index < value.length; index += 1) {
      const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
      if (!descriptor || !descriptor.enumerable ||
          !Object.prototype.hasOwnProperty.call(descriptor, 'value')) {
        fail('PROFILE_STATE_INVALID_ARRAY');
      }
      result.push(validateJsonValue(descriptor.value, depth + 1, ancestors));
    }
    ancestors.delete(value);
    return result;
  }
  const entries = ownRecord(value, 'PROFILE_STATE_INVALID_OBJECT');
  if (entries.size > 128) fail('PROFILE_STATE_OBJECT_TOO_LARGE');
  if (ancestors.has(value)) fail('PROFILE_STATE_CIRCULAR_REFERENCE');
  ancestors.add(value);
  const result = {};
  for (const [key, nested] of entries) {
    if (key.length > 64 || SECRET_KEY_RE.test(key)) {
      fail('PROFILE_STATE_SECRET_FIELD_REJECTED');
    }
    Object.defineProperty(result, key, {
      value: validateJsonValue(nested, depth + 1, ancestors),
      enumerable: true,
      configurable: true,
      writable: true
    });
  }
  ancestors.delete(value);
  return result;
}

function validateProfile(profile) {
  const fields = ownRecord(profile, 'PROFILE_DOCUMENT_INVALID');
  const expected = ['schemaVersion', 'profileId', 'createdAt', 'updatedAt', 'settings'];
  if (fields.size !== expected.length || expected.some(key => !fields.has(key))) {
    fail('PROFILE_DOCUMENT_SCHEMA_MISMATCH');
  }
  if (fields.get('schemaVersion') !== 1 ||
      typeof fields.get('profileId') !== 'string' ||
      !/^[a-f0-9-]{36}$/.test(fields.get('profileId')) ||
      typeof fields.get('createdAt') !== 'string' ||
      typeof fields.get('updatedAt') !== 'string') {
    fail('PROFILE_DOCUMENT_INVALID');
  }
  const settings = ownRecord(fields.get('settings'), 'PROFILE_SETTINGS_INVALID');
  const allowedSettings = new Set(['theme', 'locale']);
  for (const key of settings.keys()) if (!allowedSettings.has(key)) {
    fail('PROFILE_SETTING_UNSUPPORTED', key);
  }
  if (!['system', 'dark', 'light'].includes(settings.get('theme')) ||
      !['en', 'fa', 'nl'].includes(settings.get('locale'))) {
    fail('PROFILE_SETTINGS_INVALID');
  }
  return {
    schemaVersion: 1,
    profileId: fields.get('profileId'),
    createdAt: fields.get('createdAt'),
    updatedAt: fields.get('updatedAt'),
    settings: { theme: settings.get('theme'), locale: settings.get('locale') }
  };
}

function validatePluginManifest(input, expectedId) {
  const fields = ownRecord(input, 'PRIVATE_PLUGIN_MANIFEST_INVALID');
  const keys = ['schemaVersion', 'id', 'name', 'version', 'entrypoint', 'capabilities'];
  if (fields.size !== keys.length || keys.some(key => !fields.has(key))) {
    fail('PRIVATE_PLUGIN_MANIFEST_SCHEMA_MISMATCH');
  }
  const id = fields.get('id');
  const name = fields.get('name');
  const version = fields.get('version');
  const entrypoint = fields.get('entrypoint');
  const capabilities = fields.get('capabilities');
  if (fields.get('schemaVersion') !== 1 ||
      typeof id !== 'string' || !PLUGIN_ID_RE.test(id) || id !== expectedId ||
      typeof name !== 'string' || name.trim().length < 2 || name.length > 80 ||
      typeof version !== 'string' || !/^\d+\.\d+\.\d+(?:-[a-z0-9.-]+)?$/.test(version) ||
      typeof entrypoint !== 'string' || !/^[a-zA-Z0-9._-]+\.(?:cjs|mjs|js)$/.test(entrypoint) ||
      !Array.isArray(capabilities) || capabilities.length > PRIVATE_PLUGIN_CAPABILITIES.length) {
    fail('PRIVATE_PLUGIN_MANIFEST_INVALID');
  }
  const unique = new Set();
  for (const capability of capabilities) {
    if (typeof capability !== 'string' || !CAPABILITY_SET.has(capability) || unique.has(capability)) {
      fail('PRIVATE_PLUGIN_CAPABILITY_UNSUPPORTED');
    }
    unique.add(capability);
  }
  return Object.freeze({
    schemaVersion: 1,
    id,
    name: name.trim(),
    version,
    entrypoint,
    capabilities: Object.freeze([...unique])
  });
}

function createPersonalLocalLayer(options = {}) {
  const entries = ownRecord(options, 'PERSONAL_LOCAL_LAYER_OPTIONS_INVALID');
  for (const key of entries.keys()) {
    if (!['root', 'clock', 'randomUUID'].includes(key)) {
      fail('PERSONAL_LOCAL_LAYER_OPTION_UNSUPPORTED', key);
    }
  }
  const rootInput = entries.get('root');
  if (typeof rootInput !== 'string' || !path.isAbsolute(rootInput)) {
    fail('PROFILE_ROOT_MUST_BE_ABSOLUTE');
  }
  const clock = entries.get('clock') || (() => Date.now());
  const randomUUID = entries.get('randomUUID') || crypto.randomUUID;
  if (typeof clock !== 'function' || typeof randomUUID !== 'function') {
    fail('PERSONAL_LOCAL_LAYER_CLOCK_OR_ID_PROVIDER_INVALID');
  }

  const root = ensureDirectoryChain(rootInput);
  const profileDir = ensureDirectoryChain(path.join(root, 'profile'));
  const pluginsDir = ensureDirectoryChain(path.join(root, 'plugins'));
  const profilePath = path.join(profileDir, 'profile.json');
  const statePath = path.join(profileDir, 'state.json');
  const registryPath = path.join(pluginsDir, 'registry.json');

  function now() {
    const time = Number(clock());
    if (!Number.isFinite(time)) fail('PERSONAL_LOCAL_LAYER_CLOCK_INVALID');
    return new Date(time).toISOString();
  }

  const timestamp = now();
  const defaultProfile = {
    schemaVersion: 1,
    profileId: randomUUID(),
    createdAt: timestamp,
    updatedAt: timestamp,
    settings: { theme: 'system', locale: 'en' }
  };
  let profile = readJson(profilePath, null);
  if (profile === null) {
    profile = defaultProfile;
    atomicWriteJson(profilePath, profile);
  } else {
    profile = validateProfile(profile);
  }

  let state = readJson(statePath, null);
  if (state === null) {
    state = { schemaVersion: 1, revision: 0, updatedAt: timestamp, values: {} };
    atomicWriteJson(statePath, state);
  } else {
    const fields = ownRecord(state, 'PROFILE_STATE_INVALID');
    if (fields.size !== 4 || fields.get('schemaVersion') !== 1 ||
        !Number.isSafeInteger(fields.get('revision')) || fields.get('revision') < 0 ||
        typeof fields.get('updatedAt') !== 'string' ||
        !fields.has('values')) fail('PROFILE_STATE_SCHEMA_MISMATCH');
    state = {
      schemaVersion: 1,
      revision: fields.get('revision'),
      updatedAt: fields.get('updatedAt'),
      values: validateJsonValue(fields.get('values'))
    };
  }

  let registry = readJson(registryPath, null);
  if (registry === null) {
    registry = [];
    atomicWriteJson(registryPath, { schemaVersion: 1, plugins: registry });
  } else {
    const fields = ownRecord(registry, 'PRIVATE_PLUGIN_REGISTRY_INVALID');
    if (fields.size !== 2 || fields.get('schemaVersion') !== 1 ||
        !Array.isArray(fields.get('plugins'))) fail('PRIVATE_PLUGIN_REGISTRY_SCHEMA_MISMATCH');
    const pluginIds = new Set();
    registry = fields.get('plugins').map(record => {
      const row = ownRecord(record, 'PRIVATE_PLUGIN_RECORD_INVALID');
      const required = ['id', 'name', 'version', 'entrypoint', 'requestedCapabilities',
        'grantedCapabilities', 'enabled', 'registeredAt'];
      if (row.size !== required.length || required.some(key => !row.has(key))) {
        fail('PRIVATE_PLUGIN_RECORD_SCHEMA_MISMATCH');
      }
      const manifest = validatePluginManifest({
        schemaVersion: 1,
        id: row.get('id'),
        name: row.get('name'),
        version: row.get('version'),
        entrypoint: row.get('entrypoint'),
        capabilities: row.get('requestedCapabilities')
      }, row.get('id'));
      if (pluginIds.has(manifest.id)) fail('PRIVATE_PLUGIN_RECORD_DUPLICATE');
      pluginIds.add(manifest.id);
      const granted = row.get('grantedCapabilities');
      if (!Array.isArray(granted) || granted.some(value =>
        !manifest.capabilities.includes(value)) || new Set(granted).size !== granted.length ||
        typeof row.get('enabled') !== 'boolean' ||
        (row.get('enabled') && manifest.capabilities.some(value => !granted.includes(value)))) {
        fail('PRIVATE_PLUGIN_RECORD_INVALID');
      }
      return {
        id: manifest.id,
        name: manifest.name,
        version: manifest.version,
        entrypoint: manifest.entrypoint,
        requestedCapabilities: [...manifest.capabilities],
        grantedCapabilities: [...granted],
        enabled: row.get('enabled'),
        registeredAt: row.get('registeredAt')
      };
    });
  }

  function saveRegistry() {
    atomicWriteJson(registryPath, { schemaVersion: 1, plugins: registry });
  }

  function getProfile() {
    return Object.freeze(JSON.parse(JSON.stringify(profile)));
  }

  function updateSettings(input) {
    const settings = ownRecord(input, 'PROFILE_SETTINGS_INVALID');
    for (const key of settings.keys()) {
      if (key !== 'theme' && key !== 'locale') fail('PROFILE_SETTING_UNSUPPORTED', key);
    }
    const next = {
      theme: settings.has('theme') ? settings.get('theme') : profile.settings.theme,
      locale: settings.has('locale') ? settings.get('locale') : profile.settings.locale
    };
    if (!['system', 'dark', 'light'].includes(next.theme) ||
        !['en', 'fa', 'nl'].includes(next.locale)) fail('PROFILE_SETTINGS_INVALID');
    profile = {
      ...profile,
      updatedAt: now(),
      settings: next
    };
    atomicWriteJson(profilePath, profile);
    return getProfile();
  }

  function getState() {
    return Object.freeze(JSON.parse(JSON.stringify(state)));
  }

  function setState(key, value) {
    if (typeof key !== 'string' || !STATE_KEY_RE.test(key) || SECRET_KEY_RE.test(key)) {
      fail('PROFILE_STATE_KEY_INVALID');
    }
    const clean = validateJsonValue(value);
    const serialized = JSON.stringify(clean);
    if (Buffer.byteLength(serialized, 'utf8') > MAX_VALUE_BYTES) {
      fail('PROFILE_STATE_VALUE_TOO_LARGE');
    }
    const values = { ...state.values, [key]: clean };
    const next = {
      schemaVersion: 1,
      revision: state.revision + 1,
      updatedAt: now(),
      values
    };
    if (Buffer.byteLength(JSON.stringify(next), 'utf8') > MAX_STATE_BYTES) {
      fail('PROFILE_DOCUMENT_TOO_LARGE');
    }
    atomicWriteJson(statePath, next);
    state = next;
    return getState();
  }

  function deleteState(key) {
    if (typeof key !== 'string' || !Object.hasOwn(state.values, key)) return false;
    const values = { ...state.values };
    delete values[key];
    const next = {
      schemaVersion: 1,
      revision: state.revision + 1,
      updatedAt: now(),
      values
    };
    atomicWriteJson(statePath, next);
    state = next;
    return true;
  }

  function pluginDirectory(id) {
    if (typeof id !== 'string' || !PLUGIN_ID_RE.test(id)) fail('PRIVATE_PLUGIN_ID_INVALID');
    return path.join(pluginsDir, id);
  }

  function listPlugins() {
    return Object.freeze(registry.map(record => Object.freeze({
      ...record,
      requestedCapabilities: Object.freeze([...record.requestedCapabilities]),
      grantedCapabilities: Object.freeze([...record.grantedCapabilities])
    })));
  }

  function registerPrivatePlugin(id) {
    const folder = pluginDirectory(id);
    let folderStat = null;
    try { folderStat = fs.lstatSync(folder); } catch (error) {
      if (!error || error.code !== 'ENOENT') throw error;
    }
    if (folderStat && (folderStat.isSymbolicLink() || !folderStat.isDirectory())) {
      fail('PRIVATE_PLUGIN_DIRECTORY_REPARSE_OR_NOT_DIRECTORY');
    }
    ensureDirectoryChain(folder);
    const manifestPath = path.join(folder, 'manifest.json');
    const manifest = validatePluginManifest(readJson(manifestPath, null), id);
    const entryPath = path.join(folder, manifest.entrypoint);
    const entryStat = safeFileStat(entryPath);
    if (!entryStat || entryStat.size > 4 * 1024 * 1024) {
      fail('PRIVATE_PLUGIN_ENTRYPOINT_MISSING_OR_TOO_LARGE');
    }
    if (registry.some(record => record.id === id)) fail('PRIVATE_PLUGIN_ALREADY_REGISTERED');
    const record = {
      id: manifest.id,
      name: manifest.name,
      version: manifest.version,
      entrypoint: manifest.entrypoint,
      requestedCapabilities: [...manifest.capabilities],
      grantedCapabilities: [],
      enabled: false,
      registeredAt: now()
    };
    registry.push(record);
    saveRegistry();
    return listPlugins().find(item => item.id === id);
  }

  function grantPluginCapabilities(id, capabilities) {
    const record = registry.find(item => item.id === id);
    if (!record) fail('PRIVATE_PLUGIN_NOT_REGISTERED');
    if (!Array.isArray(capabilities) || new Set(capabilities).size !== capabilities.length ||
        capabilities.some(capability =>
          !record.requestedCapabilities.includes(capability) ||
          !CAPABILITY_SET.has(capability))) {
      fail('PRIVATE_PLUGIN_GRANT_OUTSIDE_REQUEST');
    }
    record.grantedCapabilities = [...capabilities];
    if (record.enabled && record.requestedCapabilities.some(capability =>
      !record.grantedCapabilities.includes(capability))) {
      record.enabled = false;
    }
    saveRegistry();
    return listPlugins().find(item => item.id === id);
  }

  function setPluginEnabled(id, enabled) {
    const record = registry.find(item => item.id === id);
    if (!record) fail('PRIVATE_PLUGIN_NOT_REGISTERED');
    if (typeof enabled !== 'boolean') fail('PRIVATE_PLUGIN_ENABLED_FLAG_INVALID');
    if (enabled && record.requestedCapabilities.some(capability =>
      !record.grantedCapabilities.includes(capability))) {
      fail('PRIVATE_PLUGIN_CAPABILITIES_NOT_GRANTED');
    }
    record.enabled = enabled;
    saveRegistry();
    return listPlugins().find(item => item.id === id);
  }

  function isPluginCapabilityGranted(id, capability) {
    const record = registry.find(item => item.id === id);
    return Boolean(record && record.enabled &&
      CAPABILITY_SET.has(capability) &&
      record.grantedCapabilities.includes(capability));
  }

  function removePrivatePlugin(id) {
    const index = registry.findIndex(item => item.id === id);
    if (index < 0) return false;
    registry.splice(index, 1);
    saveRegistry();
    return true;
  }

  return Object.freeze({
    packageVersion: PACKAGE_VERSION,
    root,
    getProfile,
    updateSettings,
    getState,
    setState,
    deleteState,
    pluginDirectory,
    listPlugins,
    registerPrivatePlugin,
    grantPluginCapabilities,
    setPluginEnabled,
    isPluginCapabilityGranted,
    removePrivatePlugin
  });
}

module.exports = {
  PACKAGE_VERSION,
  PRIVATE_PLUGIN_CAPABILITIES,
  PersonalLocalLayerError,
  createPersonalLocalLayer
};
