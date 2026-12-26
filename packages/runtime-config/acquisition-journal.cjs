'use strict';

const crypto = require('node:crypto');
const path = require('node:path');

const JOURNAL_VERSION = 1;
const ZERO_HASH = '0'.repeat(64);
const TX_ID_PATTERN = /^[a-f0-9]{32}$/;
const HASH_PATTERN = /^[a-f0-9]{64}$/;
const IDENTITY_MAX = 512;
const JOURNAL_MAX_BYTES = 1024 * 1024;
const JOURNAL_MAX_RECORDS = 10000;

class AcquisitionJournalError extends Error {
  constructor(code, details) {
    super(code);
    this.name = 'AcquisitionJournalError';
    this.code = code;
    if (details !== undefined) this.details = details;
  }
}

function fail(code, details) {
  throw new AcquisitionJournalError(code, details);
}

function isPlainRecord(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    fail('INVALID_' + label);
  }
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) {
    fail('INVALID_' + label + '_PROTOTYPE');
  }
  const keys = Reflect.ownKeys(value);
  if (keys.some(key => typeof key !== 'string')) fail('INVALID_' + label + '_SYMBOL');
  for (const key of keys) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !descriptor.enumerable || !Object.hasOwn(descriptor, 'value')) {
      fail('INVALID_' + label + '_ACCESSOR');
    }
  }
  return value;
}

function exactKeys(value, expected, label) {
  isPlainRecord(value, label);
  const keys = Object.keys(value);
  if (keys.length !== expected.length || expected.some(key => !Object.hasOwn(value, key))) {
    fail('INVALID_' + label + '_FIELDS');
  }
  if (keys.some(key => !expected.includes(key))) fail('UNSUPPORTED_' + label + '_FIELD');
  return value;
}

function canonicalStringify(value) {
  if (value === null) return 'null';
  if (typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value);
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) fail('NON_FINITE_JOURNAL_NUMBER');
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    const keys = Reflect.ownKeys(value);
    if (keys.some(key => typeof key === 'symbol') ||
        keys.length !== value.length + 1 ||
        !keys.includes('length')) {
      fail('INVALID_JOURNAL_ARRAY');
    }
    const parts = [];
    for (let index = 0; index < value.length; index += 1) {
      const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
      if (!descriptor || !descriptor.enumerable || !Object.hasOwn(descriptor, 'value')) {
        fail('INVALID_JOURNAL_ARRAY');
      }
      parts.push(canonicalStringify(descriptor.value));
    }
    return '[' + parts.join(',') + ']';
  }
  if (typeof value === 'object') {
    isPlainRecord(value, 'JOURNAL_DATA');
    const keys = Object.keys(value).sort();
    return '{' + keys.map(key =>
      JSON.stringify(key) + ':' + canonicalStringify(value[key])
    ).join(',') + '}';
  }
  fail('UNSUPPORTED_JOURNAL_VALUE');
}

function freezeDeep(value) {
  if (!value || typeof value !== 'object' || Object.isFrozen(value)) return value;
  for (const key of Reflect.ownKeys(value)) freezeDeep(value[key]);
  return Object.freeze(value);
}

function readText(value, code, maximum) {
  if (typeof value !== 'string' || value.length < 1 || value.length > maximum ||
      value.includes('\0') || /[\u0001-\u001f\u007f]/.test(value)) {
    fail(code);
  }
  return value;
}

function readIdentity(value, code = 'INVALID_FILE_IDENTITY') {
  return readText(value, code, IDENTITY_MAX);
}

function readUtc(value, code) {
  readText(value, code, 40);
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,7})?Z$/.test(value) ||
      !Number.isFinite(Date.parse(value))) {
    fail(code);
  }
  return value;
}

function validateDedicatedWindowsPath(value, code) {
  readText(value, code, 1024);
  if (!/^[A-Za-z]:\\/.test(value) || value.startsWith('\\\\') || value.includes('/')) {
    fail(code);
  }
  const components = value.slice(3).split('\\');
  if (components.some(part => part === '.' || part === '..' || part === '' ||
      /[<>:"|?*\u0000-\u001f]/.test(part) || /[. ]$/.test(part))) {
    fail(code);
  }
  const normalized = path.win32.normalize(value);
  if (normalized !== value || normalized.endsWith('\\')) fail(code);
  return value;
}

function isStrictWindowsChild(parent, child) {
  const relative = path.win32.relative(parent, child);
  return relative !== '' && relative !== '..' &&
    !relative.startsWith('..\\') && !path.win32.isAbsolute(relative);
}

function validateTxId(value) {
  if (typeof value !== 'string' || !TX_ID_PATTERN.test(value)) fail('INVALID_TRANSACTION_ID');
  return value;
}

function validateHash(value, code = 'INVALID_JOURNAL_HASH') {
  if (typeof value !== 'string' || !HASH_PATTERN.test(value)) fail(code);
  return value;
}

function validateOperationId(value) {
  if (typeof value !== 'string' || !TX_ID_PATTERN.test(value)) fail('INVALID_OPERATION_ID');
  return value;
}

function validateNonce(value) {
  if (typeof value !== 'string' || !TX_ID_PATTERN.test(value)) fail('INVALID_OBJECT_EA_NONCE');
  return value;
}

function readIdentityArray(value, code) {
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype ||
      value.length < 1 || value.length > 20) fail(code);
  const keys = Reflect.ownKeys(value);
  if (keys.some(key => typeof key === 'symbol') ||
      keys.length !== value.length + 1 || !keys.includes('length')) fail(code);
  const result = [];
  const unique = new Set();
  for (let index = 0; index < value.length; index += 1) {
    const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
    if (!descriptor || !descriptor.enumerable || !Object.hasOwn(descriptor, 'value')) fail(code);
    const identity = readIdentity(descriptor.value, code);
    if (unique.has(identity)) fail('DUPLICATE_COMMIT_WORKSPACE_IDENTITY');
    unique.add(identity);
    result.push(identity);
  }
  return result;
}

function readRecoveryOperationResults(value) {
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype ||
      value.length > JOURNAL_MAX_RECORDS) fail('INVALID_RECOVERY_OPERATION_RESULTS');
  const keys = Reflect.ownKeys(value);
  if (keys.some(key => typeof key === 'symbol') ||
      keys.length !== value.length + 1 || !keys.includes('length')) fail('INVALID_RECOVERY_OPERATION_RESULTS');
  const result = [];
  const seen = new Set();
  const allowedStatuses = new Set(['deleted', 'already-absent', 'preserved-existing', 'preserved-committed']);
  for (let index = 0; index < value.length; index += 1) {
    const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
    if (!descriptor || !descriptor.enumerable || !Object.hasOwn(descriptor, 'value')) {
      fail('INVALID_RECOVERY_OPERATION_RESULTS');
    }
    const item = descriptor.value;
    exactKeys(item, ['operationId', 'status', 'objectIdentity'], 'RECOVERY_OPERATION_RESULT');
    const operationId = validateOperationId(item.operationId);
    if (seen.has(operationId)) fail('DUPLICATE_RECOVERY_OPERATION_RESULT');
    if (!allowedStatuses.has(item.status)) fail('INVALID_RECOVERY_OPERATION_STATUS');
    const objectIdentity = item.objectIdentity === null
      ? null
      : readIdentity(item.objectIdentity, 'INVALID_RECOVERY_OBJECT_IDENTITY');
    if (item.status === 'deleted' && objectIdentity === null) fail('RECOVERY_DELETED_IDENTITY_REQUIRED');
    result.push({ operationId, status: item.status, objectIdentity });
    seen.add(operationId);
  }
  return result;
}

function pathsOverlapWindows(left, right) {
  return left.toLowerCase() === right.toLowerCase() ||
    isStrictWindowsChild(left, right) || isStrictWindowsChild(right, left);
}

function readAllowedRoots(value) {
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype ||
      value.length < 1 || value.length > 100) fail('INVALID_ALLOWED_ROOTS');
  const keys = Reflect.ownKeys(value);
  if (keys.some(key => typeof key === 'symbol') ||
      keys.length !== value.length + 1 || !keys.includes('length')) fail('INVALID_ALLOWED_ROOTS');
  const roots = [];
  const identities = new Set();
  for (let index = 0; index < value.length; index += 1) {
    const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
    if (!descriptor || !descriptor.enumerable || !Object.hasOwn(descriptor, 'value')) {
      fail('INVALID_ALLOWED_ROOTS');
    }
    const item = descriptor.value;
    exactKeys(item, ['path', 'identity'], 'ALLOWED_ROOT');
    const rootPath = validateDedicatedWindowsPath(item.path, 'INVALID_ALLOWED_ROOT_PATH');
    const identity = readIdentity(item.identity, 'INVALID_ALLOWED_ROOT_IDENTITY');
    if (identities.has(identity)) fail('DUPLICATE_ALLOWED_ROOT_IDENTITY');
    if (roots.some(root => pathsOverlapWindows(root.path, rootPath))) fail('ALLOWED_ROOTS_OVERLAP');
    identities.add(identity);
    roots.push({ path: rootPath, identity });
  }
  return roots;
}

function validateCommitTargets(data, knownObjects, begin) {
  const instanceId = readText(data.instanceId, 'INVALID_COMMIT_INSTANCE_ID', 64);
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{2,63}$/.test(instanceId)) fail('INVALID_COMMIT_INSTANCE_ID');
  const dataRootIdentity = readIdentity(data.dataRootIdentity, 'INVALID_COMMIT_DATA_ROOT_IDENTITY');
  const databaseFileIdentity = readIdentity(data.databaseFileIdentity, 'INVALID_COMMIT_DATABASE_IDENTITY');
  const tokenFileIdentity = readIdentity(data.tokenFileIdentity, 'INVALID_COMMIT_TOKEN_IDENTITY');
  const workspaceRootIdentities = readIdentityArray(data.workspaceRootIdentities, 'INVALID_COMMIT_WORKSPACE_IDENTITIES');

  const dataRoot = knownObjects.get(dataRootIdentity);
  const database = knownObjects.get(databaseFileIdentity);
  const token = knownObjects.get(tokenFileIdentity);
  const rootsByIdentity = new Map(begin.allowedRoots.map(root => [root.identity, root]));
  if (!dataRoot || dataRoot.objectType !== 'directory') fail('COMMIT_DATA_ROOT_IDENTITY_NOT_TRACKED_DIRECTORY');
  if (!database || database.objectType !== 'file') fail('COMMIT_DATABASE_IDENTITY_NOT_TRACKED_FILE');
  if (!token || token.objectType !== 'file') fail('COMMIT_TOKEN_IDENTITY_NOT_TRACKED_FILE');
  if (new Set([dataRootIdentity, databaseFileIdentity, tokenFileIdentity]).size !== 3) {
    fail('COMMIT_RUNTIME_IDENTITY_COLLISION');
  }

  const dataRootAnchor = rootsByIdentity.get(dataRoot.allowedRootIdentity);
  if (!dataRootAnchor || dataRoot.allowedRootIdentity !== begin.journalRootIdentity) {
    fail('COMMIT_DATA_ROOT_NOT_UNDER_JOURNAL_ROOT');
  }
  if (!isStrictWindowsChild(dataRootAnchor.path, dataRoot.path)) {
    fail('COMMIT_DATA_ROOT_OUTSIDE_ALLOWED_ROOT');
  }
  if (database.allowedRootIdentity !== dataRoot.allowedRootIdentity ||
      token.allowedRootIdentity !== dataRoot.allowedRootIdentity ||
      !isStrictWindowsChild(dataRoot.path, database.path) ||
      !isStrictWindowsChild(dataRoot.path, token.path)) {
    fail('COMMIT_DATABASE_TOKEN_OUTSIDE_DATA_ROOT');
  }
  if (pathsOverlapWindows(database.path, token.path)) fail('COMMIT_DATABASE_TOKEN_PATH_COLLISION');

  const workspacePaths = [];
  for (const identity of workspaceRootIdentities) {
    const workspace = knownObjects.get(identity);
    if (!workspace || workspace.objectType !== 'directory') fail('COMMIT_WORKSPACE_IDENTITY_NOT_TRACKED_DIRECTORY');
    const workspaceAnchor = rootsByIdentity.get(workspace.allowedRootIdentity);
    if (!workspaceAnchor || !isStrictWindowsChild(workspaceAnchor.path, workspace.path)) {
      fail('COMMIT_WORKSPACE_OUTSIDE_ALLOWED_ROOT');
    }
    if (pathsOverlapWindows(workspace.path, dataRoot.path) ||
        pathsOverlapWindows(workspace.path, database.path) ||
        pathsOverlapWindows(workspace.path, token.path) ||
        workspacePaths.some(existing => pathsOverlapWindows(existing, workspace.path))) {
      fail('COMMIT_WORKSPACE_PATH_OVERLAP');
    }
    workspacePaths.push(workspace.path);
  }

  return {
    committedAtUtc: readUtc(data.committedAtUtc, 'INVALID_COMMIT_TIMESTAMP'),
    instanceId,
    dataRootIdentity,
    databaseFileIdentity,
    tokenFileIdentity,
    workspaceRootIdentities
  };
}
function validateRuntimeReadyTargets(data, knownObjects, begin) {
  exactKeys(data, [
    'readyAtUtc', 'instanceId', 'databaseSchemaVersion',
    'dataRootIdentity', 'databaseFileIdentity', 'tokenFileIdentity',
    'workspaceRootIdentities', 'tokenSha256', 'tokenLengthBytes',
    'sqliteIntegrity', 'sqliteJournalMode', 'sqliteReopenedJournalMode',
    'databaseReopened', 'tokenReadbackVerified'
  ], 'RUNTIME_READY_DATA');

  if (data.databaseSchemaVersion !== 1) fail('RUNTIME_READY_DATABASE_SCHEMA_UNSUPPORTED');
  if (data.tokenLengthBytes !== 64) fail('RUNTIME_READY_TOKEN_LENGTH_INVALID');
  if (data.sqliteIntegrity !== 'ok') fail('RUNTIME_READY_SQLITE_INTEGRITY_REQUIRED');
  if (data.sqliteJournalMode !== 'memory') fail('RUNTIME_READY_SQLITE_JOURNAL_MODE_REQUIRED');
  if (data.sqliteReopenedJournalMode !== 'delete') fail('RUNTIME_READY_SQLITE_REOPEN_JOURNAL_MODE_REQUIRED');
  if (data.databaseReopened !== true) fail('RUNTIME_READY_DATABASE_REOPEN_REQUIRED');
  if (data.tokenReadbackVerified !== true) fail('RUNTIME_READY_TOKEN_READBACK_REQUIRED');

  const targets = validateCommitTargets({
    committedAtUtc: data.readyAtUtc,
    instanceId: data.instanceId,
    dataRootIdentity: data.dataRootIdentity,
    databaseFileIdentity: data.databaseFileIdentity,
    tokenFileIdentity: data.tokenFileIdentity,
    workspaceRootIdentities: data.workspaceRootIdentities
  }, knownObjects, begin);

  return {
    ...targets,
    readyAtUtc: targets.committedAtUtc,
    databaseSchemaVersion: data.databaseSchemaVersion,
    tokenSha256: validateHash(data.tokenSha256, 'RUNTIME_READY_TOKEN_HASH_INVALID'),
    tokenLengthBytes: data.tokenLengthBytes,
    sqliteIntegrity: data.sqliteIntegrity,
    sqliteJournalMode: data.sqliteJournalMode,
    sqliteReopenedJournalMode: data.sqliteReopenedJournalMode,
    databaseReopened: data.databaseReopened,
    tokenReadbackVerified: data.tokenReadbackVerified
  };
}

function validateRecoveryCompletion(data, operations, committed) {
  exactKeys(data, ['completedAtUtc', 'outcome', 'operationResults'], 'RECOVERY_COMPLETE_DATA');
  const completedAtUtc = readUtc(data.completedAtUtc, 'INVALID_RECOVERY_COMPLETION_TIMESTAMP');
  const operationResults = readRecoveryOperationResults(data.operationResults);
  const byId = new Map(operationResults.map(item => [item.operationId, item]));
  if (byId.size !== operations.size || [...operations.keys()].some(operationId => !byId.has(operationId))) {
    fail('RECOVERY_COMPLETION_OPERATION_SET_MISMATCH');
  }

  if (committed) {
    if (data.outcome !== 'committed-preserved') fail('RECOVERY_COMPLETION_OUTCOME_MISMATCH');
    for (const [operationId, operation] of operations) {
      const result = byId.get(operationId);
      if (operation.outcome === 'pending' || result.status !== 'preserved-committed' ||
          result.objectIdentity !== operation.objectIdentity) {
        fail('RECOVERY_COMMITTED_PRESERVATION_MISMATCH', operationId);
      }
    }
  } else {
    if (data.outcome !== 'rolled-back') fail('RECOVERY_COMPLETION_OUTCOME_MISMATCH');
    for (const [operationId, operation] of operations) {
      const result = byId.get(operationId);
      const identityMatches = result.objectIdentity === operation.objectIdentity;
      if (operation.outcome === 'existing') {
        if (!identityMatches || !['preserved-existing', 'already-absent'].includes(result.status)) {
          fail('RECOVERY_EXISTING_OBJECT_COMPLETION_MISMATCH', operationId);
        }
      } else if (operation.outcome === 'created') {
        if (!identityMatches || !['deleted', 'already-absent'].includes(result.status)) {
          fail('RECOVERY_CREATED_OBJECT_COMPLETION_MISMATCH', operationId);
        }
      } else if (operation.outcome === 'pending') {
        if (!['deleted', 'already-absent'].includes(result.status) ||
            (result.status === 'deleted' && result.objectIdentity === null) ||
            (result.status === 'already-absent' && result.objectIdentity !== null)) {
          fail('RECOVERY_PENDING_CREATE_COMPLETION_MISMATCH', operationId);
        }
      } else {
        fail('RECOVERY_OPERATION_OUTCOME_INVALID', operationId);
      }
    }
  }

  return { completedAtUtc, outcome: data.outcome, operationResults };
}

function validateRecordData(type, data) {
  switch (type) {
case 'BEGIN': {
      exactKeys(data, ['journalRootIdentity', 'allowedRoots', 'createdAtUtc'], 'BEGIN_DATA');
      const allowedRoots = readAllowedRoots(data.allowedRoots);
      const journalRootIdentity = readIdentity(data.journalRootIdentity, 'INVALID_JOURNAL_ROOT_IDENTITY');
      if (!allowedRoots.some(root => root.identity === journalRootIdentity)) fail('JOURNAL_ROOT_NOT_ALLOWED');
      const createdAtUtc = readUtc(data.createdAtUtc, 'INVALID_JOURNAL_TIMESTAMP');
      return { journalRootIdentity, allowedRoots, createdAtUtc };
    }
    case 'CREATE_INTENT': {
      exactKeys(data, [
        'operationId', 'allowedRootIdentity', 'parentIdentity', 'parentPath', 'leafName', 'objectType', 'eaNonce'
      ], 'CREATE_INTENT_DATA');
      const operationId = validateOperationId(data.operationId);
      const allowedRootIdentity = readIdentity(data.allowedRootIdentity, 'INVALID_ALLOWED_ROOT_IDENTITY');
      const parentIdentity = readIdentity(data.parentIdentity, 'INVALID_PARENT_IDENTITY');
      const parentPath = validateDedicatedWindowsPath(data.parentPath, 'INVALID_PARENT_PATH');
      const leafName = readText(data.leafName, 'INVALID_CHILD_NAME', 255);
      if (leafName === '.' || leafName === '..' || /[\\/:<>:"|?*\u0000-\u001f]/.test(leafName) ||
          /[. ]$/.test(leafName)) {
        fail('INVALID_CHILD_NAME');
      }
      if (data.objectType !== 'directory' && data.objectType !== 'file') {
        fail('INVALID_OBJECT_TYPE');
      }
      const eaNonce = validateNonce(data.eaNonce);
      return { operationId, allowedRootIdentity, parentIdentity, parentPath, leafName, objectType: data.objectType, eaNonce };
    }
    case 'CREATE_CREATED':
    case 'CREATE_COLLISION': {
      exactKeys(data, ['operationId', 'objectIdentity'], type + '_DATA');
      return {
        operationId: validateOperationId(data.operationId),
        objectIdentity: readIdentity(data.objectIdentity, 'INVALID_OBJECT_IDENTITY')
      };
    }
    case 'RUNTIME_READY':
      return {
        readyAtUtc: readUtc(data.readyAtUtc, 'INVALID_RUNTIME_READY_TIMESTAMP'),
        instanceId: data.instanceId,
        databaseSchemaVersion: data.databaseSchemaVersion,
        dataRootIdentity: data.dataRootIdentity,
        databaseFileIdentity: data.databaseFileIdentity,
        tokenFileIdentity: data.tokenFileIdentity,
        workspaceRootIdentities: data.workspaceRootIdentities,
        tokenSha256: data.tokenSha256,
        tokenLengthBytes: data.tokenLengthBytes,
        sqliteIntegrity: data.sqliteIntegrity,
        sqliteJournalMode: data.sqliteJournalMode,
        sqliteReopenedJournalMode: data.sqliteReopenedJournalMode,
        databaseReopened: data.databaseReopened,
        tokenReadbackVerified: data.tokenReadbackVerified
      };
    case 'COMMIT': {
      exactKeys(data, [
        'committedAtUtc', 'instanceId', 'dataRootIdentity', 'databaseFileIdentity',
        'tokenFileIdentity', 'workspaceRootIdentities'
      ], 'COMMIT_DATA');
      return {
        committedAtUtc: readUtc(data.committedAtUtc, 'INVALID_COMMIT_TIMESTAMP'),
        instanceId: data.instanceId,
        dataRootIdentity: data.dataRootIdentity,
        databaseFileIdentity: data.databaseFileIdentity,
        tokenFileIdentity: data.tokenFileIdentity,
        workspaceRootIdentities: data.workspaceRootIdentities
      };
    }
    case 'RECOVERY_COMPLETE': {
      exactKeys(data, ['completedAtUtc', 'outcome', 'operationResults'], 'RECOVERY_COMPLETE_DATA');
      return {
        completedAtUtc: readUtc(data.completedAtUtc, 'INVALID_RECOVERY_COMPLETION_TIMESTAMP'),
        outcome: data.outcome,
        operationResults: readRecoveryOperationResults(data.operationResults)
      };
    }
    default:
      fail('UNSUPPORTED_JOURNAL_RECORD_TYPE', type);
  }
}

function makeRecord(txId, sequence, type, data, previousHash) {
  const normalizedData = validateRecordData(type, data);
  const unsigned = {
    version: JOURNAL_VERSION,
    txId,
    seq: sequence,
    type,
    data: normalizedData,
    prevHash: previousHash
  };
  const hash = crypto.createHash('sha256')
    .update(canonicalStringify(unsigned), 'utf8')
    .digest('hex');
  return freezeDeep({ ...unsigned, hash });
}

function beginAcquisitionJournal(input) {
  exactKeys(input, ['txId', 'journalRootIdentity', 'allowedRoots', 'createdAtUtc'], 'JOURNAL_BEGIN');
  const txId = validateTxId(input.txId);
  const data = {
    journalRootIdentity: input.journalRootIdentity,
    allowedRoots: input.allowedRoots,
    createdAtUtc: input.createdAtUtc
  };
  return Object.freeze([
    makeRecord(txId, 0, 'BEGIN', data, ZERO_HASH)
  ]);
}

function inspectJournal(records) {
  if (!Array.isArray(records) || Object.getPrototypeOf(records) !== Array.prototype ||
      records.length < 1 || records.length > JOURNAL_MAX_RECORDS) {
    fail('INVALID_JOURNAL_RECORDS');
  }
  const arrayKeys = Reflect.ownKeys(records);
  if (arrayKeys.some(key => typeof key === 'symbol') ||
      arrayKeys.length !== records.length + 1 || !arrayKeys.includes('length')) {
    fail('INVALID_JOURNAL_RECORDS');
  }

  const operations = new Map();
  const operationIds = new Set();
  const nonces = new Set();
  const knownDirectories = new Map();
  const knownObjects = new Map();
  let txId = null;
  let previousHash = ZERO_HASH;
  let terminal = null;
  let recoveryComplete = null;
  let runtimeReady = null;
  let begin = null;

  for (let index = 0; index < records.length; index += 1) {
    const descriptor = Object.getOwnPropertyDescriptor(records, String(index));
    if (!descriptor || !descriptor.enumerable || !Object.hasOwn(descriptor, 'value')) {
      fail('INVALID_JOURNAL_RECORDS');
    }
    const record = descriptor.value;
    exactKeys(record, ['version', 'txId', 'seq', 'type', 'data', 'prevHash', 'hash'], 'JOURNAL_RECORD');

    if (record.version !== JOURNAL_VERSION) fail('UNSUPPORTED_JOURNAL_VERSION');
    validateTxId(record.txId);
    if (index === 0) txId = record.txId;
    if (record.txId !== txId) fail('JOURNAL_TRANSACTION_ID_MISMATCH');
    if (!Number.isSafeInteger(record.seq) || record.seq !== index) fail('JOURNAL_SEQUENCE_GAP');
    validateHash(record.prevHash, 'JOURNAL_PREVIOUS_HASH_INVALID');
    if (record.prevHash !== previousHash) fail('JOURNAL_HASH_CHAIN_BROKEN');

    const normalizedData = validateRecordData(record.type, record.data);
    const unsigned = {
      version: record.version,
      txId: record.txId,
      seq: record.seq,
      type: record.type,
      data: normalizedData,
      prevHash: record.prevHash
    };
    const expectedHash = crypto.createHash('sha256')
      .update(canonicalStringify(unsigned), 'utf8')
      .digest('hex');
    validateHash(record.hash);
    if (record.hash !== expectedHash) fail('JOURNAL_RECORD_HASH_INVALID');

    if (index === 0) {
      if (record.type !== 'BEGIN') fail('JOURNAL_BEGIN_REQUIRED');
      begin = normalizedData;
      for (const root of begin.allowedRoots) {
        knownDirectories.set(root.identity, {
          path: root.path,
          allowedRootIdentity: root.identity
        });
        knownObjects.set(root.identity, {
          path: root.path,
          objectType: 'directory',
          allowedRootIdentity: root.identity
        });
      }
    } else {
      if (recoveryComplete || terminal === 'recovered' ||
          (terminal === 'committed' && record.type !== 'RECOVERY_COMPLETE')) {
        fail('JOURNAL_RECORD_AFTER_TERMINAL');
      }
      if (runtimeReady && record.type !== 'COMMIT' && record.type !== 'RECOVERY_COMPLETE') {
        fail('JOURNAL_RECORD_AFTER_RUNTIME_READY');
      }
      if (record.type === 'BEGIN') fail('DUPLICATE_JOURNAL_BEGIN');

      if (record.type === 'RECOVERY_COMPLETE') {
        const committed = terminal === 'committed';
        recoveryComplete = validateRecoveryCompletion(normalizedData, operations, committed);
        if (!committed) terminal = 'recovered';
      } else if (record.type === 'CREATE_INTENT') {
        const op = normalizedData;
        if (operationIds.has(op.operationId)) fail('DUPLICATE_JOURNAL_OPERATION');
        if (nonces.has(op.eaNonce)) fail('DUPLICATE_OBJECT_EA_NONCE');
        const root = begin.allowedRoots.find(item => item.identity === op.allowedRootIdentity);
        if (!root) fail('UNKNOWN_ALLOWED_ROOT_IDENTITY');
        if (!knownDirectories.has(op.parentIdentity)) fail('UNKNOWN_PARENT_IDENTITY');
        const knownParent = knownDirectories.get(op.parentIdentity);
        if (op.parentPath.toLowerCase() !== knownParent.path.toLowerCase()) fail('PARENT_PATH_IDENTITY_MISMATCH');
        if (knownParent.allowedRootIdentity !== op.allowedRootIdentity) fail('PARENT_ALLOWED_ROOT_IDENTITY_MISMATCH');
        if (op.parentPath.toLowerCase() !== root.path.toLowerCase() &&
            !isStrictWindowsChild(root.path, op.parentPath)) {
          fail('PARENT_OUTSIDE_ALLOWED_ROOT');
        }

        const objectPath = path.win32.join(op.parentPath, op.leafName);
        if (!isStrictWindowsChild(root.path, objectPath)) fail('CREATE_TARGET_OUTSIDE_ALLOWED_ROOT');
        operationIds.add(op.operationId);
        nonces.add(op.eaNonce);
        operations.set(op.operationId, {
          intent: op,
          objectPath,
          outcome: 'pending',
          objectIdentity: null,
          intentSequence: record.seq
        });


      } else if (record.type === 'CREATE_CREATED' || record.type === 'CREATE_COLLISION') {
        const op = operations.get(normalizedData.operationId);
        if (!op || op.outcome !== 'pending') fail('JOURNAL_OPERATION_NOT_PENDING');
        if (knownObjects.has(normalizedData.objectIdentity) ||
            [...operations.values()].some(item => item.objectIdentity === normalizedData.objectIdentity)) {
          fail('DUPLICATE_OBJECT_IDENTITY');
        }
        op.outcome = record.type === 'CREATE_CREATED' ? 'created' : 'existing';
        op.objectIdentity = normalizedData.objectIdentity;
        op.resultSequence = record.seq;
        knownObjects.set(op.objectIdentity, { path: op.objectPath, objectType: op.intent.objectType, allowedRootIdentity: op.intent.allowedRootIdentity });
        if (op.intent.objectType === 'directory') knownDirectories.set(op.objectIdentity, { path: path.win32.join(op.intent.parentPath, op.intent.leafName), allowedRootIdentity: op.intent.allowedRootIdentity });
      } else if (record.type === 'RUNTIME_READY') {
        for (const op of operations.values()) {
          if (op.outcome === 'pending') fail('RUNTIME_READY_WITH_PENDING_CREATE');
        }
        if (runtimeReady) fail('DUPLICATE_RUNTIME_READY_RECORD');
        runtimeReady = validateRuntimeReadyTargets(normalizedData, knownObjects, begin);
      } else if (record.type === 'COMMIT') {
        for (const op of operations.values()) {
          if (op.outcome === 'pending') fail('JOURNAL_COMMIT_WITH_PENDING_CREATE');
        }
        const commit = validateCommitTargets(normalizedData, knownObjects, begin);
        if (runtimeReady && (
          runtimeReady.instanceId !== commit.instanceId ||
          runtimeReady.dataRootIdentity !== commit.dataRootIdentity ||
          runtimeReady.databaseFileIdentity !== commit.databaseFileIdentity ||
          runtimeReady.tokenFileIdentity !== commit.tokenFileIdentity ||
          JSON.stringify(runtimeReady.workspaceRootIdentities) !== JSON.stringify(commit.workspaceRootIdentities)
        )) {
          fail('RUNTIME_READY_COMMIT_TARGET_MISMATCH');
        }
        terminal = 'committed';
      }
    }

    previousHash = record.hash;
  }

  return freezeDeep({
    txId,
    state: terminal || 'pending',
    recoveryComplete,
    runtimeReady,
    journalRootIdentity: begin.journalRootIdentity,
    allowedRoots: begin.allowedRoots,
    createdAtUtc: begin.createdAtUtc,
    lastSequence: records.length - 1,
    lastHash: previousHash,
    operations: [...operations.entries()].map(([operationId, item]) => ({
      operationId,
      intent: item.intent,
      outcome: item.outcome,
      objectIdentity: item.objectIdentity,
      intentSequence: item.intentSequence,
      resultSequence: item.resultSequence ?? null
    }))
  });
}

function appendJournalRecord(records, type, data) {
  const snapshot = Array.from(records);
  const state = inspectJournal(snapshot);
  if (state.state === 'recovered' || state.recoveryComplete) fail('JOURNAL_ALREADY_TERMINAL');
  if (state.state === 'committed' && type !== 'RECOVERY_COMPLETE') fail('JOURNAL_ALREADY_COMMITTED');
  const last = snapshot[snapshot.length - 1];
  const next = makeRecord(state.txId, snapshot.length, type, data, last.hash);
  const updated = [...snapshot, next];
  inspectJournal(updated);
  return Object.freeze(updated);
}

function serializeCanonicalRecord(record) {
  const data = validateRecordData(record.type, record.data);
  return JSON.stringify({
    version: record.version,
    txId: record.txId,
    seq: record.seq,
    type: record.type,
    data,
    prevHash: record.prevHash,
    hash: record.hash
  });
}

function serializeJournal(records) {
  inspectJournal(records);
  const text = records.map(serializeCanonicalRecord).join('\n') + '\n';
  if (Buffer.byteLength(text, 'utf8') > JOURNAL_MAX_BYTES) fail('JOURNAL_TOO_LARGE');
  return text;
}

function parseJournalText(text) {
  if (typeof text !== 'string' || text.length === 0) fail('EMPTY_JOURNAL');
  if (Buffer.byteLength(text, 'utf8') > JOURNAL_MAX_BYTES) fail('JOURNAL_TOO_LARGE');
  if (text.charCodeAt(0) === 0xfeff) fail('JOURNAL_BOM_FORBIDDEN');
  if (text.includes('\r')) fail('JOURNAL_LF_ONLY');
  if (!text.endsWith('\n')) fail('JOURNAL_FINAL_NEWLINE_REQUIRED');
  const lines = text.slice(0, -1).split('\n');
  if (lines.some(line => line.length === 0)) fail('JOURNAL_EMPTY_LINE');
  if (lines.length > JOURNAL_MAX_RECORDS) fail('JOURNAL_TOO_MANY_RECORDS');

  const records = lines.map((line, index) => {
    let value;
    try {
      value = JSON.parse(line);
    } catch {
      fail('JOURNAL_JSON_INVALID', index);
    }
    return value;
  });
  inspectJournal(records);

  // The byte representation is canonical and append-only. This also rejects duplicate JSON keys,
  // reordered record fields, hidden whitespace and other ambiguous serializations.
  const canonicalText = serializeJournal(records);
  if (canonicalText !== text) fail('JOURNAL_SERIALIZATION_NOT_CANONICAL');
  return freezeDeep(records);
}

function normalizeRecoveryObservations(observedObjects) {
  if (!Array.isArray(observedObjects) ||
      Object.getPrototypeOf(observedObjects) !== Array.prototype ||
      observedObjects.length > JOURNAL_MAX_RECORDS) {
    fail('INVALID_RECOVERY_OBSERVATIONS');
  }
  const keys = Reflect.ownKeys(observedObjects);
  if (keys.some(key => typeof key === 'symbol') ||
      keys.length !== observedObjects.length + 1 || !keys.includes('length')) {
    fail('INVALID_RECOVERY_OBSERVATIONS');
  }
  const items = [];
  for (let index = 0; index < observedObjects.length; index += 1) {
    const descriptor = Object.getOwnPropertyDescriptor(observedObjects, String(index));
    if (!descriptor || !descriptor.enumerable || !Object.hasOwn(descriptor, 'value')) {
      fail('INVALID_RECOVERY_OBSERVATIONS');
    }
    items.push(descriptor.value);
  }
  return items;
}

function buildRecoveryPlan(records, observedObjects) {
  const state = inspectJournal(records);
  const observationItems = normalizeRecoveryObservations(observedObjects);
  const observed = new Map();
  for (const item of observationItems) {
    exactKeys(item, [
      'operationId', 'exists', 'parentIdentity', 'objectIdentity', 'eaTxId', 'eaNonce'
    ], 'RECOVERY_OBSERVATION');
    const operationId = validateOperationId(item.operationId);
    if (observed.has(operationId)) fail('DUPLICATE_RECOVERY_OBSERVATION');
    if (typeof item.exists !== 'boolean') fail('INVALID_RECOVERY_EXISTENCE');
    const normalized = {
      operationId,
      exists: item.exists,
      parentIdentity: item.parentIdentity === null ? null : readIdentity(item.parentIdentity, 'INVALID_PARENT_IDENTITY'),
      objectIdentity: item.objectIdentity === null ? null : readIdentity(item.objectIdentity, 'INVALID_OBJECT_IDENTITY'),
      eaTxId: item.eaTxId === null ? null : validateTxId(item.eaTxId),
      eaNonce: item.eaNonce === null ? null : validateNonce(item.eaNonce)
    };
    if (!normalized.exists && (
      normalized.parentIdentity !== null || normalized.objectIdentity !== null ||
      normalized.eaTxId !== null || normalized.eaNonce !== null
    )) {
      fail('MISSING_OBJECT_HAS_IDENTITY');
    }
    if (normalized.exists && (
      normalized.parentIdentity === null || normalized.objectIdentity === null
    )) {
      fail('EXISTING_OBJECT_IDENTITY_REQUIRED');
    }
    observed.set(operationId, normalized);
  }

  const byId = new Map(state.operations.map(item => [item.operationId, item]));
  for (const operationId of observed.keys()) {
    if (!byId.has(operationId)) fail('OBSERVATION_FOR_UNKNOWN_OPERATION');
  }

  if (state.state === 'recovered') {
    const actionByStatus = {
      deleted: ['already-absent', 'RECOVERY_COMPLETED_DELETE'],
      'already-absent': ['already-absent', 'RECOVERY_TARGET_ALREADY_ABSENT'],
      'preserved-existing': ['preserve-existing', 'PREEXISTING_TARGET_PRESERVED'],
      'preserved-committed': ['preserve-committed', 'COMMIT_RECORD_PRESENT']
    };
    return freezeDeep({
      txId: state.txId,
      state: 'recovered',
      blocked: false,
      canApplyWithoutAmbiguity: false,
      actions: [],
      entries: state.recoveryComplete.operationResults.map(item => ({
        operationId: item.operationId,
        action: actionByStatus[item.status][0],
        reason: actionByStatus[item.status][1]
      })).reverse()
    });
  }

  if (state.state === 'committed') {
    return freezeDeep({
      txId: state.txId,
      state: 'committed',
      blocked: false,
      canApplyWithoutAmbiguity: false,
      actions: [],
      entries: state.operations.map(item => ({
        operationId: item.operationId,
        action: 'preserve-committed',
        reason: 'COMMIT_RECORD_PRESENT'
      })).reverse()
    });
  }

  for (const operation of state.operations) {
    if (!observed.has(operation.operationId)) {
      fail('RECOVERY_OBSERVATION_REQUIRED', operation.operationId);
    }
  }

  const entries = [];
  let blocked = false;
  for (const operation of [...state.operations].reverse()) {
    const evidence = observed.get(operation.operationId);

    if (!evidence.exists) {
      entries.push({
        operationId: operation.operationId,
        action: 'already-absent',
        reason: 'TARGET_NOT_PRESENT'
      });
      continue;
    }

    const parentMatches = evidence.parentIdentity === operation.intent.parentIdentity;
    if (!parentMatches) {
      blocked = true;
      entries.push({
        operationId: operation.operationId,
        action: 'preserve-blocked',
        reason: 'PARENT_IDENTITY_CHANGED'
      });
      continue;
    }

    if (operation.outcome === 'existing') {
      if (evidence.objectIdentity === operation.objectIdentity &&
          (evidence.eaTxId === null && evidence.eaNonce === null)) {
        entries.push({
          operationId: operation.operationId,
          action: 'preserve-existing',
          reason: 'FILE_CREATE_COLLISION_RECORDED'
        });
      } else {
        blocked = true;
        entries.push({
          operationId: operation.operationId,
          action: 'preserve-blocked',
          reason: 'PREEXISTING_OBJECT_IDENTITY_OR_MARKER_CHANGED'
        });
      }
      continue;
    }

    const markerMatches =
      evidence.eaTxId === state.txId &&
      evidence.eaNonce === operation.intent.eaNonce;
    const identityMatches =
      operation.objectIdentity === null ||
      evidence.objectIdentity === operation.objectIdentity;
    if (markerMatches && identityMatches) {
      entries.push({
        operationId: operation.operationId,
        action: 'delete-owned',
        reason: operation.outcome === 'created'
          ? 'RECORDED_IDENTITY_AND_EA_MATCH'
          : 'PENDING_CREATE_EA_AND_PARENT_MATCH'
      });
    } else {
      blocked = true;
      entries.push({
        operationId: operation.operationId,
        action: 'preserve-blocked',
        reason: !markerMatches ? 'OBJECT_EA_MARKER_MISMATCH' : 'OBJECT_IDENTITY_CHANGED'
      });
    }
  }

  return freezeDeep({
    txId: state.txId,
    state: 'pending',
    blocked,
    canApplyWithoutAmbiguity: !blocked,
    actions: blocked ? [] : entries.filter(item => item.action === 'delete-owned'),
    entries
  });
}

module.exports = {
  JOURNAL_VERSION,
  JOURNAL_MAX_BYTES,
  JOURNAL_MAX_RECORDS,
  AcquisitionJournalError,
  beginAcquisitionJournal,
  appendJournalRecord,
  inspectJournal,
  serializeJournal,
  parseJournalText,
  buildRecoveryPlan
};
