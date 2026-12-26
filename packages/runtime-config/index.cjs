'use strict';

const path = require('node:path');
const {
  WindowsPathInspectionError,
  inspectNormalizedWindowsConfig
} = require('./windows-inspector.cjs');
const {
  WindowsRuntimeBootstrapError,
  WindowsRuntimeLease,
  acquireNormalizedWindowsRuntimeLease
} = require('./windows-bootstrap.cjs');

const ENVIRONMENTS = Object.freeze(['production', 'development', 'test']);
const DIRECTOR_MODES = Object.freeze(['disabled', 'manual-simulation', 'manual', 'automatic']);
const WORKER_MODES = Object.freeze(['disabled', 'simulation', 'isolated']);
const EXTERNAL_MODES = Object.freeze(['disabled', 'mock', 'isolated']);

const ROOT_KEYS = Object.freeze([
  'schemaVersion', 'instanceId', 'environment', 'paths', 'network',
  'startup', 'integrations', 'inheritProcessEnvironment'
]);
const PATH_KEYS = Object.freeze(['dataRoot', 'databaseFile', 'tokenFile', 'workspaceRoots']);
const NETWORK_KEYS = Object.freeze(['host', 'port']);
const STARTUP_KEYS = Object.freeze(['director']);
const INTEGRATION_KEYS = Object.freeze(['workers', 'psec', 'tunnel']);

class RuntimeConfigError extends TypeError {
  constructor(code, details) {
    super(code);
    this.name = 'RuntimeConfigError';
    this.code = code;
    this.statusCode = 400;
    if (details) this.details = details;
  }
}

function fail(code, details) {
  throw new RuntimeConfigError(code, details);
}

function ownRecord(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    fail('INVALID_' + label);
  }
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) {
    fail('INVALID_' + label + '_PROTOTYPE');
  }

  const entries = new Map();
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== 'string') fail('INVALID_' + label + '_SYMBOL');
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !descriptor.enumerable || !Object.hasOwn(descriptor, 'value')) {
      fail('INVALID_' + label + '_ACCESSOR');
    }
    entries.set(key, descriptor.value);
  }
  return entries;
}

function readRecord(value, expectedKeys, label) {
  const entries = ownRecord(value, label);
  const expected = new Set(expectedKeys);
  for (const key of entries.keys()) {
    if (!expected.has(key)) fail('UNSUPPORTED_' + label + '_FIELD', key);
  }
  for (const key of expectedKeys) {
    if (!entries.has(key)) fail('MISSING_' + label + '_FIELD', key);
  }
  return entries;
}

function readOptions(options) {
  if (options === undefined) fail('TRUSTED_PROTECTED_ROOTS_REQUIRED');
  const entries = readRecord(options, ['protectedRoots'], 'VALIDATION_OPTIONS');
  const roots = entries.get('protectedRoots');
  if (!Array.isArray(roots) || Object.getPrototypeOf(roots) !== Array.prototype) {
    fail('INVALID_PROTECTED_ROOTS');
  }
  if (roots.length < 1 || roots.length > 100) fail('TRUSTED_PROTECTED_ROOTS_REQUIRED');
  const keys = Reflect.ownKeys(roots);
  if (keys.some(key => typeof key === 'symbol') ||
      keys.length !== roots.length + 1 ||
      !keys.includes('length')) {
    fail('INVALID_PROTECTED_ROOTS');
  }
  const result = [];
  for (let i = 0; i < roots.length; i += 1) {
    const descriptor = Object.getOwnPropertyDescriptor(roots, String(i));
    if (!descriptor || !descriptor.enumerable || !Object.hasOwn(descriptor, 'value')) {
      fail('INVALID_PROTECTED_ROOTS');
    }
    result.push(descriptor.value);
  }
  return result;
}

function exactString(value, code, pattern, maximum) {
  if (typeof value !== 'string' || value.length === 0 || value.length > maximum ||
      (pattern && !pattern.test(value))) {
    fail(code);
  }
  return value;
}

function isWindowsAbsolute(value) {
  return /^[A-Za-z]:[\\/]/.test(value);
}

function canonicalLocalPath(value, label, allowVolumeRoot = false) {
  exactString(value, 'INVALID_' + label, null, 1024);
  if (value.includes('\0') || /[\u0001-\u001f\u007f]/.test(value)) {
    fail('INVALID_' + label + '_CONTROL_CHARACTER');
  }

  let flavor;
  let api;
  if (isWindowsAbsolute(value)) {
    flavor = 'win32';
    api = path.win32;
    if (value.startsWith('//') || value.startsWith('\\\\')) {
      fail('INVALID_' + label + '_UNC_OR_DEVICE_PATH');
    }
  } else if (value.startsWith('/') && !value.startsWith('//')) {
    flavor = 'posix';
    api = path.posix;
    if (value.includes('\\')) fail('INVALID_' + label + '_SEPARATOR');
  } else {
    fail('ABSOLUTE_LOCAL_PATH_REQUIRED', label);
  }

  const withoutRoot = flavor === 'win32' ? value.slice(3) : value.slice(1);
  const segments = withoutRoot.split(/[\\/]+/).filter(Boolean);
  for (const segment of segments) {
    if (segment === '.' || segment === '..') fail('PATH_TRAVERSAL_REJECTED', label);
    if (flavor === 'win32') {
      if (/[<>:"|?*]/.test(segment) || /[. ]$/.test(segment)) {
        fail('INVALID_' + label + '_WINDOWS_COMPONENT', segment);
      }
      const deviceBase = segment.split('.')[0];
      if (/^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i.test(deviceBase)) {
        fail('INVALID_' + label + '_RESERVED_DEVICE', segment);
      }
    }
  }

  const normalized = api.normalize(value);
  if (!allowVolumeRoot && api.dirname(normalized) === normalized) {
    fail('DEDICATED_DIRECTORY_REQUIRED', label);
  }
  const compare = flavor === 'win32' ? normalized.toLowerCase() : normalized;
  return Object.freeze({ value: normalized, compare, flavor, api });
}

function isSameOrChild(parent, candidate) {
  if (parent.flavor !== candidate.flavor) return false;
  const relative = parent.api.relative(parent.value, candidate.value);
  return relative === '' ||
    (!relative.startsWith('..' + parent.api.sep) &&
     relative !== '..' &&
     !parent.api.isAbsolute(relative));
}

function pathsOverlap(left, right) {
  return left.flavor === right.flavor &&
    (isSameOrChild(left, right) || isSameOrChild(right, left));
}

function mustBeChild(parent, candidate, label) {
  if (parent.flavor !== candidate.flavor || !isSameOrChild(parent, candidate) ||
      parent.compare === candidate.compare) {
    fail('PATH_MUST_BE_STRICT_CHILD', label);
  }
}

function normalizeRuntimeConfig(input, options) {
  const trustedProtectedRoots = readOptions(options);
  const root = readRecord(input, ROOT_KEYS, 'RUNTIME_CONFIG');

  if (root.get('schemaVersion') !== 1) fail('UNSUPPORTED_RUNTIME_CONFIG_SCHEMA');
  const instanceId = exactString(
    root.get('instanceId'),
    'INVALID_INSTANCE_ID',
    /^[a-z][a-z0-9-]+$/,
    64
  );
  if (instanceId.length < 8) fail('INVALID_INSTANCE_ID');

  const environment = root.get('environment');
  if (!ENVIRONMENTS.includes(environment)) fail('INVALID_RUNTIME_ENVIRONMENT');

  const pathsInput = readRecord(root.get('paths'), PATH_KEYS, 'RUNTIME_PATHS');
  const dataRoot = canonicalLocalPath(pathsInput.get('dataRoot'), 'DATA_ROOT');
  const databaseFile = canonicalLocalPath(pathsInput.get('databaseFile'), 'DATABASE_FILE');
  const tokenFile = canonicalLocalPath(pathsInput.get('tokenFile'), 'TOKEN_FILE');
  mustBeChild(dataRoot, databaseFile, 'DATABASE_FILE');
  mustBeChild(dataRoot, tokenFile, 'TOKEN_FILE');
  if (pathsOverlap(databaseFile, tokenFile)) fail('DATABASE_TOKEN_PATH_COLLISION');

  const workspaceInput = pathsInput.get('workspaceRoots');
  if (!Array.isArray(workspaceInput) || Object.getPrototypeOf(workspaceInput) !== Array.prototype ||
      workspaceInput.length < 1 || workspaceInput.length > 20) {
    fail('INVALID_WORKSPACE_ROOTS');
  }
  const workspaceKeys = Reflect.ownKeys(workspaceInput);
  if (workspaceKeys.some(key => typeof key === 'symbol') ||
      workspaceKeys.length !== workspaceInput.length + 1 ||
      !workspaceKeys.includes('length')) {
    fail('INVALID_WORKSPACE_ROOTS');
  }
  const workspaceRoots = [];
  for (let index = 0; index < workspaceInput.length; index += 1) {
    const descriptor = Object.getOwnPropertyDescriptor(workspaceInput, String(index));
    if (!descriptor || !descriptor.enumerable || !Object.hasOwn(descriptor, 'value')) {
      fail('INVALID_WORKSPACE_ROOTS');
    }
    workspaceRoots.push(canonicalLocalPath(descriptor.value, 'WORKSPACE_ROOT'));
  }
  if (workspaceRoots.some(item => item.flavor !== dataRoot.flavor)) {
    fail('PATH_FLAVOR_MISMATCH');
  }

  for (let i = 0; i < workspaceRoots.length; i += 1) {
    if (pathsOverlap(dataRoot, workspaceRoots[i]) ||
        pathsOverlap(databaseFile, workspaceRoots[i]) ||
        pathsOverlap(tokenFile, workspaceRoots[i])) {
      fail('WORKSPACE_PROTECTED_PATH_OVERLAP', workspaceRoots[i].value);
    }
    for (let j = i + 1; j < workspaceRoots.length; j += 1) {
      if (pathsOverlap(workspaceRoots[i], workspaceRoots[j])) {
        fail('WORKSPACE_ROOTS_OVERLAP', workspaceRoots[j].value);
      }
    }
  }

  const protectedRoots = trustedProtectedRoots.map((value, index) =>
    canonicalLocalPath(value, 'PROTECTED_ROOT_' + index, true)
  );
  if (protectedRoots.some(item => item.flavor !== dataRoot.flavor)) {
    fail('PROTECTED_ROOT_FLAVOR_MISMATCH');
  }
  const allConfiguredRoots = [dataRoot, ...workspaceRoots];
  for (const protectedRoot of protectedRoots) {
    for (const configuredRoot of allConfiguredRoots) {
      if (pathsOverlap(protectedRoot, configuredRoot)) {
        fail('PROTECTED_ROOT_OVERLAP', configuredRoot.value);
      }
    }
  }

  const networkInput = readRecord(root.get('network'), NETWORK_KEYS, 'RUNTIME_NETWORK');
  if (networkInput.get('host') !== '127.0.0.1') fail('LOOPBACK_HOST_REQUIRED');
  const port = networkInput.get('port');
  if (!Number.isInteger(port) || port < 0 || port > 65535) fail('INVALID_RUNTIME_PORT');
  if (environment === 'test' && port !== 0) fail('TEST_REQUIRES_EPHEMERAL_PORT');
  if (environment !== 'test' && port === 0) fail('NON_TEST_REQUIRES_FIXED_PORT');

  const startupInput = readRecord(root.get('startup'), STARTUP_KEYS, 'RUNTIME_STARTUP');
  const director = startupInput.get('director');
  if (!DIRECTOR_MODES.includes(director)) fail('INVALID_DIRECTOR_MODE');
  if (environment === 'test' && !['disabled', 'manual-simulation'].includes(director)) {
    fail('TEST_DIRECTOR_MUST_BE_SIMULATED');
  }
  if (environment !== 'test' && director === 'manual-simulation') {
    fail('SIMULATED_DIRECTOR_IS_TEST_ONLY');
  }

  const integrationsInput = readRecord(
    root.get('integrations'),
    INTEGRATION_KEYS,
    'RUNTIME_INTEGRATIONS'
  );
  const workers = integrationsInput.get('workers');
  const psec = integrationsInput.get('psec');
  const tunnel = integrationsInput.get('tunnel');
  if (!WORKER_MODES.includes(workers)) fail('INVALID_WORKER_MODE');
  if (!EXTERNAL_MODES.includes(psec)) fail('INVALID_PSEC_MODE');
  if (!EXTERNAL_MODES.includes(tunnel)) fail('INVALID_TUNNEL_MODE');

  if (environment === 'test') {
    if (!['disabled', 'simulation'].includes(workers)) fail('TEST_WORKER_MUST_BE_SIMULATED');
    if (!['disabled', 'mock'].includes(psec)) fail('TEST_PSEC_MUST_BE_MOCKED');
    if (!['disabled', 'mock'].includes(tunnel)) fail('TEST_TUNNEL_MUST_BE_MOCKED');
  }

  if (root.get('inheritProcessEnvironment') !== false) {
    fail('PROCESS_ENVIRONMENT_INHERITANCE_FORBIDDEN');
  }

  const normalized = {
    schemaVersion: 1,
    instanceId,
    environment,
    paths: {
      dataRoot: dataRoot.value,
      databaseFile: databaseFile.value,
      tokenFile: tokenFile.value,
      workspaceRoots: workspaceRoots.map(item => item.value)
    },
    network: { host: '127.0.0.1', port },
    startup: { director },
    integrations: { workers, psec, tunnel },
    inheritProcessEnvironment: false
  };

  return deepFreeze(normalized);
}

function deepFreeze(value) {
  if (!value || typeof value !== 'object' || Object.isFrozen(value)) return value;
  for (const key of Reflect.ownKeys(value)) deepFreeze(value[key]);
  return Object.freeze(value);
}

function validateRuntimeConfig(input, options) {
  try {
    return Object.freeze({
      valid: true,
      value: normalizeRuntimeConfig(input, options),
      error: null
    });
  } catch (error) {
    if (!(error instanceof RuntimeConfigError)) throw error;
    return Object.freeze({
      valid: false,
      value: null,
      error: Object.freeze({
        name: error.name,
        code: error.code,
        statusCode: error.statusCode,
        details: error.details ?? null
      })
    });
  }
}

function inspectWindowsRuntimeConfig(input, options) {
  const entries = ownRecord(options, 'WINDOWS_INSPECTION_OPTIONS');
  const allowed = new Set(['protectedRoots', 'timeoutMs']);
  for (const key of entries.keys()) {
    if (!allowed.has(key)) fail('UNSUPPORTED_WINDOWS_INSPECTION_OPTION', key);
  }
  if (!entries.has('protectedRoots')) fail('TRUSTED_PROTECTED_ROOTS_REQUIRED');

  const suppliedProtectedRoots = readOptions({ protectedRoots: entries.get('protectedRoots') });
  const protectedRoots = suppliedProtectedRoots.map((value, index) =>
    canonicalLocalPath(value, 'PROTECTED_ROOT_' + index, true).value
  );
  const timeoutMs = entries.has('timeoutMs') ? entries.get('timeoutMs') : 15000;
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 60000) {
    fail('INVALID_WINDOWS_INSPECTION_TIMEOUT');
  }

  const normalized = normalizeRuntimeConfig(input, { protectedRoots });
  return inspectNormalizedWindowsConfig(normalized, protectedRoots, timeoutMs).then(report =>
    deepFreeze(report)
  );
}

function acquireWindowsRuntimeLease(input, options) {
  const entries = ownRecord(options, 'WINDOWS_BOOTSTRAP_OPTIONS');
  const allowed = new Set(['protectedRoots', 'allowedRoots', 'timeoutMs']);
  for (const key of entries.keys()) {
    if (!allowed.has(key)) fail('UNSUPPORTED_WINDOWS_BOOTSTRAP_OPTION', key);
  }
  if (!entries.has('protectedRoots') || !entries.has('allowedRoots')) {
    fail('TRUSTED_PROTECTED_AND_ALLOWED_ROOTS_REQUIRED');
  }

  const suppliedProtectedRoots = readOptions({ protectedRoots: entries.get('protectedRoots') });
  const suppliedAllowedRoots = readOptions({ protectedRoots: entries.get('allowedRoots') });
  const protectedRoots = suppliedProtectedRoots.map((value, index) =>
    canonicalLocalPath(value, 'PROTECTED_ROOT_' + index, true).value
  );
  const allowedRoots = suppliedAllowedRoots.map((value, index) => {
    const descriptor = canonicalLocalPath(value, 'ALLOWED_ROOT_' + index);
    if (descriptor.flavor !== 'win32') fail('WINDOWS_ALLOWED_ROOT_REQUIRED', value);
    return descriptor.value;
  });

  const timeoutMs = entries.has('timeoutMs') ? entries.get('timeoutMs') : 20000;
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 60000) {
    fail('INVALID_WINDOWS_BOOTSTRAP_TIMEOUT');
  }

  if (process.platform !== 'win32') {
    fail('WINDOWS_RUNTIME_BOOTSTRAP_UNSUPPORTED_PLATFORM');
  }

  const normalized = normalizeRuntimeConfig(input, { protectedRoots });
  const allRoots = [normalized.paths.dataRoot, ...normalized.paths.workspaceRoots];
  const descriptors = allowedRoots.map(value => canonicalLocalPath(value, 'ALLOWED_ROOT'));
  for (let i = 0; i < descriptors.length; i += 1) {
    if (descriptors[i].flavor !== 'win32') fail('WINDOWS_ALLOWED_ROOT_REQUIRED');
    for (let j = i + 1; j < descriptors.length; j += 1) {
      if (pathsOverlap(descriptors[i], descriptors[j])) {
        fail('TRUSTED_ALLOWED_ROOTS_OVERLAP', allowedRoots[j]);
      }
    }
  }

  for (const target of allRoots) {
    const candidate = canonicalLocalPath(target, 'RUNTIME_TARGET');
    const matches = descriptors.filter(anchor =>
      anchor.flavor === candidate.flavor &&
      isSameOrChild(anchor, candidate) &&
      anchor.compare !== candidate.compare
    );
    if (matches.length !== 1) {
      fail('PATH_OUTSIDE_TRUSTED_ALLOWED_ROOT', target);
    }
  }

  return acquireNormalizedWindowsRuntimeLease(
    normalized,
    protectedRoots,
    allowedRoots,
    timeoutMs
  ).then(lease => {
    lease.report = deepFreeze(lease.report);
    return lease;
  });
}

module.exports = {
  ENVIRONMENTS,
  DIRECTOR_MODES,
  WORKER_MODES,
  EXTERNAL_MODES,
  RuntimeConfigError,
  normalizeRuntimeConfig,
  validateRuntimeConfig,
  WindowsPathInspectionError,
  inspectWindowsRuntimeConfig,
  WindowsRuntimeBootstrapError,
  WindowsRuntimeLease,
  acquireWindowsRuntimeLease
};
