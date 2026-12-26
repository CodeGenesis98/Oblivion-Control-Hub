'use strict';

const { spawn } = require('node:child_process');
const readline = require('node:readline');
const path = require('node:path');
const {
  buildRecoveryPlan,
  inspectJournal,
  parseJournalText
} = require('./acquisition-journal.cjs');

const ROOT_ID_PATTERN = /^[A-F0-9]{16}:[a-f0-9]{32}$/;
const TX_ID_PATTERN = /^[a-f0-9]{32}$/;
const MAX_PROTOCOL_LINE = 4 * 1024 * 1024;

class WindowsAcquisitionJournalRecoveryError extends Error {
  constructor(code, message, details) {
    super(message || code);
    this.name = 'WindowsAcquisitionJournalRecoveryError';
    this.code = code;
    if (details !== undefined) this.details = details;
  }
}

function fail(code, message, details) {
  throw new WindowsAcquisitionJournalRecoveryError(code, message || code, details);
}

function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function exactKeys(value, expected, code) {
  if (!isPlainObject(value)) fail(code);
  const keys = Reflect.ownKeys(value);
  if (keys.some(key => typeof key !== 'string')) fail(code);
  for (const key of keys) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !descriptor.enumerable || !Object.hasOwn(descriptor, 'value')) {
      fail(code + '_ACCESSOR');
    }
    if (!expected.includes(key)) fail(code + '_UNSUPPORTED_FIELD', key);
  }
  if (keys.length !== expected.length || expected.some(key => !Object.hasOwn(value, key))) {
    fail(code + '_FIELDS');
  }
}

function validateRootPath(value) {
  if (typeof value !== 'string' || value.length < 4 ||
      !/^[A-Za-z]:\\/.test(value) || value.startsWith('\\\\') ||
      value.includes('/') || value.endsWith('\\') ||
      path.win32.normalize(value) !== value || value.includes(':', 2)) {
    fail('INVALID_ALLOWED_ROOT_PATH');
  }
  const parts = value.slice(3).split('\\');
  if (parts.some(part => !part || part === '.' || part === '..' ||
      /[<>:"|?*\u0000-\u001f]/.test(part) || /[. ]$/.test(part))) {
    fail('INVALID_ALLOWED_ROOT_PATH');
  }
  return value;
}

function isStrictChild(parent, child) {
  const normalizedParent = parent.replace(/[\\]+$/, '').toLowerCase();
  return child.toLowerCase().startsWith(normalizedParent + '\\');
}

function pathsOverlap(left, right) {
  return left.toLowerCase() === right.toLowerCase() ||
    isStrictChild(left, right) || isStrictChild(right, left);
}

function validateInput(input) {
  exactKeys(input, ['allowedRoots'], 'INVALID_RECOVERY_INPUT');
  if (process.platform !== 'win32') {
    fail('WINDOWS_ACQUISITION_RECOVERY_UNSUPPORTED_PLATFORM');
  }
  if (!Array.isArray(input.allowedRoots) || input.allowedRoots.length < 1 ||
      input.allowedRoots.length > 100) {
    fail('INVALID_ALLOWED_ROOTS');
  }
  const seenIdentity = new Set();
  const roots = input.allowedRoots.map((root, index) => {
    exactKeys(root, ['rootPath', 'rootIdentity'], 'INVALID_ALLOWED_ROOT_' + index);
    const rootPath = validateRootPath(root.rootPath);
    if (typeof root.rootIdentity !== 'string' || !ROOT_ID_PATTERN.test(root.rootIdentity)) {
      fail('INVALID_ALLOWED_ROOT_IDENTITY', String(index));
    }
    if (seenIdentity.has(root.rootIdentity)) fail('DUPLICATE_ALLOWED_ROOT_IDENTITY');
    seenIdentity.add(root.rootIdentity);
    return Object.freeze({ rootPath, rootIdentity: root.rootIdentity });
  });
  for (let i = 0; i < roots.length; i += 1) {
    for (let j = i + 1; j < roots.length; j += 1) {
      if (pathsOverlap(roots[i].rootPath, roots[j].rootPath)) {
        fail('OVERLAPPING_ALLOWED_ROOTS');
      }
    }
  }
  return Object.freeze(roots);
}

function validateReadOnlyFileTargets(targets, roots) {
  if (!Array.isArray(targets) || targets.length > 10000) fail('INVALID_FILE_OBSERVATION_TARGETS');
  const knownRoots = new Map(roots.map(root => [root.rootIdentity, root.rootPath]));
  const seen = new Set();
  return Object.freeze(targets.map((target, index) => {
    exactKeys(target, ['targetId', 'allowedRootIdentity', 'parentPath', 'leafName'],
      'INVALID_FILE_OBSERVATION_TARGET_' + index);
    if (typeof target.targetId !== 'string' || !/^[a-f0-9]{32}$/.test(target.targetId) || seen.has(target.targetId)) {
      fail('FILE_OBSERVATION_TARGET_ID_INVALID_OR_DUPLICATE');
    }
    seen.add(target.targetId);
    if (typeof target.allowedRootIdentity !== 'string' || !knownRoots.has(target.allowedRootIdentity)) {
      fail('FILE_OBSERVATION_TARGET_ROOT_UNKNOWN');
    }
    const parentPath = validateRootPath(target.parentPath);
    const rootPath = knownRoots.get(target.allowedRootIdentity);
    if (parentPath.toLowerCase() !== rootPath.toLowerCase() && !isStrictChild(rootPath, parentPath)) {
      fail('FILE_OBSERVATION_PARENT_OUTSIDE_ALLOWED_ROOT');
    }
    if (typeof target.leafName !== 'string' || target.leafName.length < 1 ||
        target.leafName.length > 255 || target.leafName === '.' || target.leafName === '..' ||
        /[<>:"|?*\/\\\u0000-\u001f]/.test(target.leafName) || /[. ]$/.test(target.leafName)) {
      fail('FILE_OBSERVATION_LEAF_NAME_INVALID');
    }
    return Object.freeze({
      targetId: target.targetId,
      allowedRootIdentity: target.allowedRootIdentity,
      parentPath,
      leafName: target.leafName
    });
  }));
}
function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const key of Reflect.ownKeys(value)) deepFreeze(value[key]);
    Object.freeze(value);
  }
  return value;
}

function waitForChildClose(child, timeoutMs) {
  if (child.exitCode !== null || child.signalCode !== null) {
    return Promise.resolve({ code: child.exitCode, signal: child.signalCode });
  }
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      try { child.kill(); } catch {}
      reject(new WindowsAcquisitionJournalRecoveryError('RECOVERY_HELPER_CLOSE_TIMEOUT'));
    }, timeoutMs);
    child.once('error', error => {
      clearTimeout(timer);
      reject(new WindowsAcquisitionJournalRecoveryError('RECOVERY_HELPER_PROCESS_ERROR', error.message));
    });
    child.once('close', (code, signal) => {
      clearTimeout(timer);
      resolve({ code, signal });
    });
  });
}

class WindowsAcquisitionJournalRecoverySession {
  constructor(child, roots, options) {
    this._child = child;
    this._rootsInput = roots;
    this._options = options;
    this._responses = [];
    this._waiters = [];
    this._closed = false;
    this._terminalError = null;
    this._journalsById = new Map();
    this._plans = new Map();
    this._observations = new Map();
    this._applied = new Set();
    this.roots = Object.freeze([]);
    this.journals = Object.freeze([]);
    this.blockers = Object.freeze([]);
    this.handleStrategy = null;

    let stderr = '';
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', chunk => {
      if (stderr.length < 32768) stderr += chunk.slice(0, 32768 - stderr.length);
    });
    this._stderr = () => stderr;

    this._reader = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
    this._reader.on('line', line => this._onLine(line));
    this._reader.on('close', () => {
      if (!this._closed && !this._terminalError) {
        this._terminalError = new WindowsAcquisitionJournalRecoveryError(
          'RECOVERY_HELPER_PIPE_CLOSED',
          'Recovery helper closed its protocol pipe unexpectedly.',
          { exitCode: child.exitCode, signalCode: child.signalCode, stderr: this._stderr() }
        );
      }
      this._rejectWaiters(this._terminalError);
    });
    child.on('error', error => {
      this._terminalError = new WindowsAcquisitionJournalRecoveryError('RECOVERY_HELPER_PROCESS_ERROR', error.message);
      this._rejectWaiters(this._terminalError);
    });
    child.on('close', (code, signal) => {
      if (!this._closed && code !== 0 && !this._terminalError) {
        this._terminalError = new WindowsAcquisitionJournalRecoveryError(
          'RECOVERY_HELPER_EXIT',
          'Recovery helper exited before an explicit close.',
          { code, signal, stderr: this._stderr() }
        );
      }
      this._rejectWaiters(this._terminalError);
    });
  }

  _onLine(line) {
    if (!line || line.length > MAX_PROTOCOL_LINE) {
      this._terminalError = new WindowsAcquisitionJournalRecoveryError('RECOVERY_PROTOCOL_LINE_INVALID');
      this._rejectWaiters(this._terminalError);
      try { this._child.kill(); } catch {}
      return;
    }
    let response;
    try {
      response = JSON.parse(line);
    } catch {
      this._terminalError = new WindowsAcquisitionJournalRecoveryError(
        'RECOVERY_PROTOCOL_JSON_INVALID',
        'The recovery helper returned a non-JSON response.',
        { line: line.slice(0, 512), stderr: this._stderr() }
      );
      this._rejectWaiters(this._terminalError);
      try { this._child.kill(); } catch {}
      return;
    }
    const waiter = this._waiters.shift();
    if (waiter) {
      clearTimeout(waiter.timer);
      waiter.resolve(response);
    } else {
      this._responses.push(response);
    }
  }

  _rejectWaiters(error) {
    const failure = error || new WindowsAcquisitionJournalRecoveryError('RECOVERY_HELPER_CLOSED');
    while (this._waiters.length) {
      const waiter = this._waiters.shift();
      clearTimeout(waiter.timer);
      waiter.reject(failure);
    }
  }

  _request(payload) {
    if (this._terminalError) return Promise.reject(this._terminalError);
    if (this._closed || this._child.stdin.destroyed) {
      return Promise.reject(new WindowsAcquisitionJournalRecoveryError('RECOVERY_SESSION_CLOSED'));
    }
    const line = JSON.stringify(payload);
    if (line.length > 262144) {
      return Promise.reject(new WindowsAcquisitionJournalRecoveryError('RECOVERY_REQUEST_TOO_LARGE'));
    }
    const responsePromise = new Promise((resolve, reject) => {
      const waiter = { resolve, reject, timer: null };
      waiter.timer = setTimeout(() => {
        const index = this._waiters.indexOf(waiter);
        if (index >= 0) this._waiters.splice(index, 1);
        reject(new WindowsAcquisitionJournalRecoveryError('RECOVERY_REQUEST_TIMEOUT'));
      }, this._options.timeoutMs);
      this._waiters.push(waiter);
    });
    try {
      this._child.stdin.write(line + '\n');
    } catch (error) {
      const waiter = this._waiters.pop();
      if (waiter) {
        clearTimeout(waiter.timer);
        waiter.reject(new WindowsAcquisitionJournalRecoveryError('RECOVERY_REQUEST_WRITE_FAILED', error.message));
      }
    }
    return responsePromise.then(response => {
      if (!response || response.ok !== true) {
        const detail = response && response.error ? response.error : {};
        throw new WindowsAcquisitionJournalRecoveryError(
          typeof detail.code === 'string' ? detail.code : 'RECOVERY_HELPER_REQUEST_FAILED',
          typeof detail.message === 'string' ? detail.message : 'Recovery helper request failed.',
          detail
        );
      }
      return response;
    });
  }

  _loadReady(ready) {
    if (!Array.isArray(ready.roots) || !Array.isArray(ready.journals) ||
        !Array.isArray(ready.blockers)) {
      fail('RECOVERY_READY_RESPONSE_INVALID');
    }
    const roots = ready.roots.map(root => {
      if (!isPlainObject(root) || typeof root.rootPath !== 'string' ||
          typeof root.rootIdentity !== 'string' || typeof root.canonicalPath !== 'string') {
        fail('RECOVERY_ROOT_RESPONSE_INVALID');
      }
      const expected = this._rootsInput.find(item =>
        item.rootIdentity === root.rootIdentity &&
        item.rootPath.toLowerCase() === root.rootPath.toLowerCase()
      );
      if (!expected) fail('RECOVERY_ROOT_RESPONSE_UNEXPECTED');
      return Object.freeze({
        rootPath: root.rootPath,
        rootIdentity: root.rootIdentity,
        canonicalPath: root.canonicalPath
      });
    });
    if (roots.length !== this._rootsInput.length) fail('RECOVERY_ROOT_RESPONSE_COUNT_MISMATCH');

    const blockers = ready.blockers.map(item => {
      if (!isPlainObject(item) || typeof item.rootIdentity !== 'string' ||
          typeof item.journalName !== 'string' || typeof item.code !== 'string') {
        fail('RECOVERY_BLOCKER_RESPONSE_INVALID');
      }
      return Object.freeze({
        txId: typeof item.txId === 'string' ? item.txId : null,
        rootPath: typeof item.rootPath === 'string' ? item.rootPath : null,
        rootIdentity: item.rootIdentity,
        journalName: item.journalName,
        code: item.code,
        detail: typeof item.detail === 'string' ? item.detail : item.code,
        retryable: item.retryable === true
      });
    });

    const journals = [];
    const seenTx = new Set();
    for (const item of ready.journals) {
      if (!isPlainObject(item) || typeof item.txId !== 'string' || !TX_ID_PATTERN.test(item.txId) ||
          typeof item.rootIdentity !== 'string' || !ROOT_ID_PATTERN.test(item.rootIdentity) ||
          typeof item.rootPath !== 'string' || typeof item.journalName !== 'string' ||
          typeof item.journalFileIdentity !== 'string' || !ROOT_ID_PATTERN.test(item.journalFileIdentity) ||
          typeof item.canonicalRoot !== 'string' || typeof item.canonicalJournalPath !== 'string' ||
          typeof item.textB64 !== 'string') {
        fail('RECOVERY_JOURNAL_RESPONSE_INVALID');
      }
      if (seenTx.has(item.txId)) {
        blockers.push(Object.freeze({
          txId: item.txId,
          rootPath: item.rootPath,
          rootIdentity: item.rootIdentity,
          journalName: item.journalName,
          code: 'DUPLICATE_TRANSACTION_ID_ACROSS_ROOTS',
          detail: 'The same transaction ID was discovered under more than one allowed root.',
          retryable: false
        }));
        continue;
      }
      seenTx.add(item.txId);

      if (item.journalName !== 'acquisition-' + item.txId + '.jsonl') {
        fail('RECOVERY_JOURNAL_NAME_TRANSACTION_MISMATCH');
      }
      const canonicalRoot = roots.find(root => root.rootIdentity === item.rootIdentity);
      if (!canonicalRoot || canonicalRoot.rootPath.toLowerCase() !== item.rootPath.toLowerCase() ||
          canonicalRoot.canonicalPath.toLowerCase() !== item.canonicalRoot.toLowerCase() ||
          !isStrictChild(item.canonicalRoot, item.canonicalJournalPath)) {
        fail('RECOVERY_JOURNAL_CANONICAL_ROOT_MISMATCH');
      }
      const bytes = Buffer.from(item.textB64, 'base64');
      if (bytes.toString('base64') !== item.textB64) fail('RECOVERY_JOURNAL_BASE64_INVALID');
      const journalText = bytes.toString('utf8');
      if (!Buffer.from(journalText, 'utf8').equals(bytes)) fail('RECOVERY_JOURNAL_UTF8_INVALID');
      const records = parseJournalText(journalText);
      const state = inspectJournal(records);
      if (state.txId !== item.txId || state.journalRootIdentity !== item.rootIdentity) {
        fail('RECOVERY_JOURNAL_IDENTITY_BINDING_MISMATCH');
      }
      const beginRoot = state.allowedRoots.find(root => root.identity === item.rootIdentity);
      if (!beginRoot || beginRoot.path.toLowerCase() !== item.rootPath.toLowerCase()) {
        fail('RECOVERY_JOURNAL_ROOT_PATH_BINDING_MISMATCH');
      }
      for (const allowedRoot of state.allowedRoots) {
        const configured = roots.find(root =>
          root.rootIdentity === allowedRoot.identity &&
          root.rootPath.toLowerCase() === allowedRoot.path.toLowerCase()
        );
        if (!configured) {
          blockers.push(Object.freeze({
            txId: item.txId,
            rootPath: item.rootPath,
            rootIdentity: item.rootIdentity,
            journalName: item.journalName,
            code: 'JOURNAL_ALLOWED_ROOT_NOT_CURRENTLY_CONFIGURED',
            detail: 'At least one root recorded by BEGIN is not present with the same path and File ID in the recovery configuration.',
            retryable: false
          }));
        }
      }
      const journal = deepFreeze({
        txId: item.txId,
        rootPath: item.rootPath,
        rootIdentity: item.rootIdentity,
        canonicalRoot: item.canonicalRoot,
        journalName: item.journalName,
        journalFileIdentity: item.journalFileIdentity,
        canonicalJournalPath: item.canonicalJournalPath,
        records,
        state
      });
      journals.push(journal);
      this._journalsById.set(item.txId, journal);
    }

    this.roots = Object.freeze(roots);
    this.journals = Object.freeze(journals);
    this.blockers = Object.freeze(blockers);
    this.handleStrategy = typeof ready.handleStrategy === 'string' ? ready.handleStrategy : null;
  }

  async observe(txId) {
    if (this._closed) fail('RECOVERY_SESSION_CLOSED');
    if (this.blockers.length) fail('RECOVERY_BLOCKED_BY_DISCOVERY_FINDINGS', undefined, this.blockers);
    if (typeof txId !== 'string' || !TX_ID_PATTERN.test(txId)) fail('INVALID_TRANSACTION_ID');
    const journal = this._journalsById.get(txId);
    if (!journal) fail('RECOVERY_JOURNAL_NOT_FOUND');
    if (this._plans.has(txId)) fail('RECOVERY_TRANSACTION_ALREADY_OBSERVED');

    if (journal.state.state === 'committed' || journal.state.state === 'recovered') {
      const plan = buildRecoveryPlan(journal.records, []);
      this._plans.set(txId, plan);
      return deepFreeze({ txId, observations: [], plan });
    }

    const operations = journal.state.operations.map(operation => ({
      operationId: operation.operationId,
      allowedRootIdentity: operation.intent.allowedRootIdentity,
      parentIdentity: operation.intent.parentIdentity,
      parentPath: operation.intent.parentPath,
      leafName: operation.intent.leafName,
      objectType: operation.intent.objectType,
      eaNonce: operation.intent.eaNonce,
      outcome: operation.outcome
    }));
    const response = await this._request({
      op: 'observe',
      txId,
      allowedRoots: journal.state.allowedRoots,
      operations
    });
    if (response.type !== 'observed' || response.txId !== txId ||
        !Array.isArray(response.observations)) {
      fail('RECOVERY_OBSERVATION_RESPONSE_INVALID');
    }
    const plan = buildRecoveryPlan(journal.records, response.observations);
    this._observations.set(txId, deepFreeze(response.observations));
    this._plans.set(txId, plan);
    return deepFreeze({
      txId,
      observations: response.observations,
      plan
    });
  }

  async observeFiles(targets) {
    if (this._closed) fail('RECOVERY_SESSION_CLOSED');
    if (this.blockers.length) fail('RECOVERY_BLOCKED_BY_DISCOVERY_FINDINGS', undefined, this.blockers);
    const normalized = validateReadOnlyFileTargets(targets, this._rootsInput);
    if (normalized.length === 0) return deepFreeze([]);
    const observations = [];
    const batchSize = 32;
    for (let offset = 0; offset < normalized.length; offset += batchSize) {
      const batch = normalized.slice(offset, offset + batchSize);
      const response = await this._request({ op: 'observe-files', targets: batch });
      if (response.type !== 'files-observed' || !Array.isArray(response.observations) ||
          response.observations.length !== batch.length) {
        fail('FILE_OBSERVATION_RESPONSE_INVALID');
      }
      const byId = new Map();
      for (let index = 0; index < response.observations.length; index += 1) {
        const item = response.observations[index];
        exactKeys(item, ['targetId', 'exists', 'parentIdentity', 'objectIdentity', 'size',
          'sha256', 'linkCount', 'isDirectory', 'deletePending'],
          'FILE_OBSERVATION_RESPONSE_INVALID_' + index);
        if (typeof item.targetId !== 'string' || byId.has(item.targetId) ||
            !batch.some(target => target.targetId === item.targetId) || typeof item.exists !== 'boolean') {
          fail('FILE_OBSERVATION_RESPONSE_ID_INVALID');
        }
        if (item.exists) {
          if (typeof item.parentIdentity !== 'string' || !ROOT_ID_PATTERN.test(item.parentIdentity) ||
              typeof item.objectIdentity !== 'string' || !ROOT_ID_PATTERN.test(item.objectIdentity) ||
              !Number.isSafeInteger(item.size) || item.size < 0 ||
              typeof item.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(item.sha256) ||
              !Number.isInteger(item.linkCount) || item.linkCount < 1 ||
              item.isDirectory !== false || typeof item.deletePending !== 'boolean') {
            fail('FILE_OBSERVATION_RESPONSE_FIELDS_INVALID');
          }
        } else if (item.parentIdentity !== null || item.objectIdentity !== null || item.size !== null ||
            item.sha256 !== null || item.linkCount !== null || item.isDirectory !== null ||
            item.deletePending !== null) {
          fail('FILE_OBSERVATION_MISSING_TARGET_HAS_IDENTITY');
        }
        byId.set(item.targetId, item);
      }
      for (const target of batch) {
        const item = byId.get(target.targetId);
        if (!item) fail('FILE_OBSERVATION_TARGET_MISSING');
        observations.push(Object.freeze(item));
      }
    }
    return deepFreeze(observations);
  }
  async apply(txId) {
    if (this._closed) fail('RECOVERY_SESSION_CLOSED');
    if (this.blockers.length) fail('RECOVERY_BLOCKED_BY_DISCOVERY_FINDINGS', undefined, this.blockers);
    if (typeof txId !== 'string' || !TX_ID_PATTERN.test(txId)) fail('INVALID_TRANSACTION_ID');
    if (this._applied.has(txId)) fail('RECOVERY_ALREADY_APPLIED');
    const journal = this._journalsById.get(txId);
    const plan = this._plans.get(txId);
    if (!journal || !plan) fail('RECOVERY_PLAN_NOT_PREPARED');
    if (plan.state !== 'pending' || plan.blocked || plan.canApplyWithoutAmbiguity !== true) {
      fail('RECOVERY_PLAN_NOT_APPLICABLE', undefined, plan);
    }
    if (plan.actions.length === 0) {
      this._applied.add(txId);
      return deepFreeze({ txId, deleted: [], noOp: true, reason: 'NO_OWNED_TARGETS_REMAIN' });
    }
    const response = await this._request({
      op: 'apply',
      txId,
      actions: plan.actions
    });
    if (response.type !== 'applied' || response.txId !== txId || !Array.isArray(response.deleted) ||
        response.deleted.length !== plan.actions.length) {
      fail('RECOVERY_APPLY_RESPONSE_INVALID');
    }
    const expectedObservations = new Map(
      (this._observations.get(txId) || []).map(item => [item.operationId, item.objectIdentity])
    );
    for (let index = 0; index < plan.actions.length; index += 1) {
      const actual = response.deleted[index];
      const expected = plan.actions[index];
      if (!actual || actual.operationId !== expected.operationId ||
          actual.objectIdentity !== expectedObservations.get(expected.operationId) ||
          actual.deletedByHandle !== true) {
        fail('RECOVERY_APPLY_IDENTITY_RECEIPT_MISMATCH');
      }
    }
    this._applied.add(txId);
    return deepFreeze({ txId, deleted: response.deleted, noOp: false });
  }

  async close() {
    if (this._closed) return;
    try {
      const response = await this._request({ op: 'close' });
      if (response.type !== 'closed' || response.handlesReleased !== true) {
        throw new WindowsAcquisitionJournalRecoveryError('RECOVERY_CLOSE_ACK_INVALID');
      }
      const result = await waitForChildClose(this._child, this._options.timeoutMs);
      if (result.code !== 0) {
        throw new WindowsAcquisitionJournalRecoveryError('RECOVERY_CLOSE_EXIT_FAILED', undefined, {
          ...result,
          stderr: this._stderr()
        });
      }
    } catch (error) {
      try { this._child.kill(); } catch {}
      await waitForChildClose(this._child, this._options.timeoutMs).catch(() => undefined);
      throw error;
    } finally {
      this._closed = true;
    }
  }

  async abort() {
    if (this._closed) return;
    this._closed = true;
    try { this._child.kill(); } catch {}
    await waitForChildClose(this._child, this._options.timeoutMs).catch(() => undefined);
  }
}

async function openWindowsAcquisitionJournalRecoverySession(input, options = {}) {
  const roots = validateInput(input);
  if (!isPlainObject(options)) fail('INVALID_RECOVERY_OPTIONS');
  for (const key of Reflect.ownKeys(options)) {
    if (typeof key !== 'string' || key !== 'timeoutMs') fail('RECOVERY_OPTION_UNSUPPORTED');
    const descriptor = Object.getOwnPropertyDescriptor(options, key);
    if (!descriptor || !descriptor.enumerable || !Object.hasOwn(descriptor, 'value')) {
      fail('RECOVERY_OPTION_ACCESSOR');
    }
  }
  const timeoutMs = options.timeoutMs === undefined ? 20000 : options.timeoutMs;
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 60000) {
    fail('INVALID_RECOVERY_TIMEOUT');
  }

  const systemRoot = process.env.SystemRoot || process.env.WINDIR || 'C:\\Windows';
  const executable = path.win32.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const scriptPath = path.join(__dirname, 'windows-acquisition-journal-recovery.ps1');
  const temp = process.env.TEMP || path.win32.join(systemRoot, 'Temp');
  const env = {
    SystemRoot: systemRoot,
    WINDIR: systemRoot,
    PATH: path.win32.join(systemRoot, 'System32'),
    TEMP: temp,
    TMP: process.env.TMP || temp,
    ComSpec: path.win32.join(systemRoot, 'System32', 'cmd.exe'),
    PATHEXT: '.COM;.EXE;.BAT;.CMD'
  };

  let child;
  try {
    child = spawn(
      executable,
      ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', scriptPath],
      {
        cwd: path.dirname(scriptPath),
        env,
        windowsHide: true,
        shell: false,
        stdio: ['pipe', 'pipe', 'pipe']
      }
    );
  } catch (error) {
    fail('RECOVERY_HELPER_LAUNCH_FAILED', error.message);
  }

  const session = new WindowsAcquisitionJournalRecoverySession(child, roots, { timeoutMs });
  try {
    const ready = await session._request({ op: 'init', allowedRoots: roots });
    session._loadReady(ready);
    return session;
  } catch (error) {
    await session.abort();
    throw error;
  }
}

module.exports = {
  WindowsAcquisitionJournalRecoveryError,
  WindowsAcquisitionJournalRecoverySession,
  openWindowsAcquisitionJournalRecoverySession
};
