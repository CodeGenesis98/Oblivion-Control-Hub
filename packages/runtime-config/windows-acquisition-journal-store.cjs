'use strict';

const { spawn } = require('node:child_process');
const readline = require('node:readline');
const path = require('node:path');
const {
  JOURNAL_MAX_BYTES,
  AcquisitionJournalError,
  inspectJournal,
  parseJournalText,
  serializeJournal
} = require('./acquisition-journal.cjs');

const TX_ID_PATTERN = /^[a-f0-9]{32}$/;
const ROOT_ID_PATTERN = /^[A-F0-9]{16}:[a-f0-9]{32}$/;
const MAX_PROTOCOL_LINE = JOURNAL_MAX_BYTES * 2;

class WindowsAcquisitionJournalStoreError extends Error {
  constructor(code, message, details) {
    super(message || code);
    this.name = 'WindowsAcquisitionJournalStoreError';
    this.code = code;
    if (details !== undefined) this.details = details;
  }
}

function exactInput(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
      (Object.getPrototypeOf(input) !== Object.prototype && Object.getPrototypeOf(input) !== null)) {
    throw new WindowsAcquisitionJournalStoreError('INVALID_STORE_INPUT');
  }
  const expected = ['rootPath', 'rootIdentity', 'txId', 'mode'];
  const keys = Reflect.ownKeys(input);
  if (keys.some(key => typeof key !== 'string')) {
    throw new WindowsAcquisitionJournalStoreError('INVALID_STORE_INPUT');
  }
  for (const key of keys) {
    const descriptor = Object.getOwnPropertyDescriptor(input, key);
    if (!descriptor || !descriptor.enumerable || !Object.hasOwn(descriptor, 'value')) {
      throw new WindowsAcquisitionJournalStoreError('INVALID_STORE_INPUT_ACCESSOR');
    }
    if (!expected.includes(key)) {
      throw new WindowsAcquisitionJournalStoreError('UNSUPPORTED_STORE_INPUT_FIELD', key);
    }
  }
  if (keys.length !== expected.length || expected.some(key => !Object.hasOwn(input, key))) {
    throw new WindowsAcquisitionJournalStoreError('INVALID_STORE_INPUT_FIELDS');
  }

  if (process.platform !== 'win32') {
    throw new WindowsAcquisitionJournalStoreError('WINDOWS_JOURNAL_STORE_UNSUPPORTED_PLATFORM');
  }
  const rootPath = input.rootPath;
  if (typeof rootPath !== 'string' || !/^[A-Za-z]:\\/.test(rootPath) ||
      rootPath.startsWith('\\\\') || rootPath.includes('/') ||
      path.win32.normalize(rootPath) !== rootPath || rootPath.endsWith('\\') ||
      rootPath.includes(':', 2)) {
    throw new WindowsAcquisitionJournalStoreError('INVALID_JOURNAL_ROOT_PATH');
  }
  if (rootPath.slice(3).split('\\').some(part =>
    !part || part === '.' || part === '..' || /[<>:"|?*\u0000-\u001f]/.test(part) || /[. ]$/.test(part)
  )) {
    throw new WindowsAcquisitionJournalStoreError('INVALID_JOURNAL_ROOT_PATH');
  }
  if (typeof input.rootIdentity !== 'string' || !ROOT_ID_PATTERN.test(input.rootIdentity)) {
    throw new WindowsAcquisitionJournalStoreError('INVALID_JOURNAL_ROOT_IDENTITY');
  }
  if (typeof input.txId !== 'string' || !TX_ID_PATTERN.test(input.txId)) {
    throw new WindowsAcquisitionJournalStoreError('INVALID_TRANSACTION_ID');
  }
  if (input.mode !== 'create' && input.mode !== 'open') {
    throw new WindowsAcquisitionJournalStoreError('INVALID_JOURNAL_STORE_MODE');
  }

  return Object.freeze({
    rootPath,
    rootIdentity: input.rootIdentity,
    txId: input.txId,
    mode: input.mode
  });
}

function waitForChildClose(child, timeoutMs) {
  if (child.exitCode !== null || child.signalCode !== null) {
    return Promise.resolve({ code: child.exitCode, signal: child.signalCode });
  }
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      try { child.kill(); } catch {}
      reject(new WindowsAcquisitionJournalStoreError('JOURNAL_STORE_CLOSE_TIMEOUT'));
    }, timeoutMs);
    child.once('error', error => {
      clearTimeout(timer);
      reject(new WindowsAcquisitionJournalStoreError('JOURNAL_STORE_PROCESS_ERROR', error.message));
    });
    child.once('close', (code, signal) => {
      clearTimeout(timer);
      resolve({ code, signal });
    });
  });
}

class WindowsAcquisitionJournalStore {
  constructor(child, options) {
    this._child = child;
    this._options = options;
    this._responses = [];
    this._responseWaiters = [];
    this._writeChain = Promise.resolve();
    this._terminalError = null;
    this._closed = false;
    this._poisoned = false;
    this._records = Object.freeze([]);
    this.journalName = 'acquisition-' + options.txId + '.jsonl';
    this.journalFileIdentity = null;

    this._readline = readline.createInterface({
      input: child.stdout,
      crlfDelay: Infinity
    });
    this._readline.on('line', line => this._onLine(line));
    this._readline.on('close', () => {
      if (!this._closed && !this._terminalError) {
        this._terminalError = new WindowsAcquisitionJournalStoreError('JOURNAL_STORE_PIPE_CLOSED', 'Journal helper closed its output pipe before an explicit close.', { exitCode: child.exitCode, signalCode: child.signalCode, stderr: this._stderr() });
      }
      this._rejectWaiters(this._terminalError);
    });

    let stderr = '';
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', chunk => {
      if (stderr.length < 32768) stderr += chunk.slice(0, 32768 - stderr.length);
    });
    this._stderr = () => stderr;

    child.on('error', error => {
      this._terminalError = new WindowsAcquisitionJournalStoreError('JOURNAL_STORE_PROCESS_ERROR', error.message);
      this._rejectWaiters(this._terminalError);
    });
    child.on('close', (code, signal) => {
      if (!this._closed && code !== 0 && !this._terminalError) {
        this._terminalError = new WindowsAcquisitionJournalStoreError(
          'JOURNAL_STORE_HELPER_EXIT',
          'Journal helper exited before an explicit close.',
          { code, signal, stderr: this._stderr() }
        );
      }
      this._rejectWaiters(this._terminalError);
    });
  }

  _onLine(line) {
    if (line.length === 0 || line.length > MAX_PROTOCOL_LINE) {
      this._terminalError = new WindowsAcquisitionJournalStoreError('JOURNAL_STORE_PROTOCOL_LINE_INVALID');
      this._rejectWaiters(this._terminalError);
      try { this._child.kill(); } catch {}
      return;
    }
    let response;
    try {
      response = JSON.parse(line);
    } catch {
      this._terminalError = new WindowsAcquisitionJournalStoreError(
        'JOURNAL_STORE_PROTOCOL_JSON_INVALID',
        'The journal helper returned a non-JSON protocol line.',
        { line: line.slice(0, 512), stderr: this._stderr() }
      );
      this._rejectWaiters(this._terminalError);
      try { this._child.kill(); } catch {}
      return;
    }
    const waiter = this._responseWaiters.shift();
    if (waiter) {
      clearTimeout(waiter.timer);
      waiter.resolve(response);
    } else {
      this._responses.push(response);
    }
  }

  _rejectWaiters(error) {
    if (!error) return;
    while (this._responseWaiters.length) {
      const waiter = this._responseWaiters.shift();
      clearTimeout(waiter.timer);
      waiter.reject(error);
    }
  }

  _nextResponse(timeoutMs) {
    if (this._terminalError) {
      return { promise: Promise.reject(this._terminalError), cancel() {} };
    }
    if (this._responses.length) {
      return { promise: Promise.resolve(this._responses.shift()), cancel() {} };
    }
    let waiter;
    const promise = new Promise((resolve, reject) => {
      waiter = {
        resolve,
        reject,
        timer: setTimeout(() => {
          const index = this._responseWaiters.indexOf(waiter);
          if (index >= 0) this._responseWaiters.splice(index, 1);
          reject(new WindowsAcquisitionJournalStoreError('JOURNAL_STORE_RESPONSE_TIMEOUT'));
          try { this._child.kill(); } catch {}
        }, timeoutMs)
      };
      this._responseWaiters.push(waiter);
    });
    return {
      promise,
      cancel: reason => {
        const index = this._responseWaiters.indexOf(waiter);
        if (index < 0) return;
        this._responseWaiters.splice(index, 1);
        clearTimeout(waiter.timer);
        waiter.reject(reason || new WindowsAcquisitionJournalStoreError('JOURNAL_STORE_RESPONSE_CANCELLED'));
      }
    };
  }

  _writeCommand(command) {
    if (this._terminalError) return Promise.reject(this._terminalError);
    if (this._closed) {
      return Promise.reject(new WindowsAcquisitionJournalStoreError('JOURNAL_STORE_CLOSED'));
    }
    const line = JSON.stringify(command) + '\n';
    return new Promise((resolve, reject) => {
      this._child.stdin.write(line, 'utf8', error => {
        if (error) reject(new WindowsAcquisitionJournalStoreError('JOURNAL_STORE_PIPE_WRITE_FAILED', error.message));
        else resolve();
      });
    });
  }

  _request(command) {
    const operation = this._writeChain.then(async () => {
      const responseWait = this._nextResponse(this._options.timeoutMs);
      try {
        await this._writeCommand(command);
        const response = await responseWait.promise;
        if (!response || response.ok !== true) {
          const error = new WindowsAcquisitionJournalStoreError(
            response && typeof response.code === 'string' ? response.code : 'JOURNAL_STORE_COMMAND_FAILED',
            response && typeof response.message === 'string' ? response.message : 'Journal helper command failed.',
            response || null
          );
          this._poisoned = true;
          throw error;
        }
        return response;
      } catch (error) {
        // A pipe-write error or missing acknowledgement leaves the append outcome
        // unknown. Cancel the outstanding waiter and forbid every further request.
        this._poisoned = true;
        responseWait.cancel(error);
        responseWait.promise.catch(() => undefined);
        throw error;
      }
    });
    this._writeChain = operation.catch(() => undefined);
    return operation;
  }

  async append(records) {
    if (this._poisoned) throw new WindowsAcquisitionJournalStoreError('JOURNAL_STORE_POISONED');
    inspectJournal(records);
    if (records.length !== this._records.length + 1) {
      throw new WindowsAcquisitionJournalStoreError('JOURNAL_STORE_APPEND_SEQUENCE_MISMATCH');
    }
    const candidateText = serializeJournal(records);
    const normalizedRecords = parseJournalText(candidateText);
    const previousText = this._records.length ? serializeJournal(this._records) : '';
    const prefix = normalizedRecords.length > 1 ? serializeJournal(normalizedRecords.slice(0, -1)) : '';
    if (prefix !== previousText || !candidateText.startsWith(prefix)) {
      throw new WindowsAcquisitionJournalStoreError('JOURNAL_STORE_APPEND_PREFIX_MISMATCH');
    }
    const appendText = candidateText.slice(prefix.length);
    if (!appendText.endsWith('\n') || appendText.slice(0, -1).includes('\n') ||
        appendText.includes('\r')) {
      throw new WindowsAcquisitionJournalStoreError('JOURNAL_STORE_APPEND_LINE_INVALID');
    }
    const line = appendText.slice(0, -1);
    const response = await this._request({
      op: 'append',
      lineB64: Buffer.from(line, 'utf8').toString('base64')
    });
    if (response.recordCount !== records.length ||
        response.lastHash !== records[records.length - 1].hash) {
      this._poisoned = true;
      throw new WindowsAcquisitionJournalStoreError('JOURNAL_STORE_APPEND_ACK_MISMATCH');
    }
    this._records = normalizedRecords;
    return Object.freeze({
      recordCount: response.recordCount,
      bytesWritten: response.bytesWritten,
      flushed: response.flushed === true
    });
  }

  async read() {
    if (this._poisoned) throw new WindowsAcquisitionJournalStoreError('JOURNAL_STORE_POISONED');
    const response = await this._request({ op: 'read' });
    const text = Buffer.from(response.textB64 || '', 'base64').toString('utf8');
    const records = text.length ? parseJournalText(text) : Object.freeze([]);
    if (records.length !== response.recordCount) {
      this._poisoned = true;
      throw new WindowsAcquisitionJournalStoreError('JOURNAL_STORE_READ_COUNT_MISMATCH');
    }
    if (this._records.length && serializeJournal(this._records) !== text) {
      this._poisoned = true;
      throw new WindowsAcquisitionJournalStoreError('JOURNAL_STORE_READ_CONTENT_CHANGED');
    }
    this._records = records;
    return records;
  }

  get records() {
    return this._records;
  }

  get summary() {
    return this._records.length ? inspectJournal(this._records) : null;
  }

  async close() {
    if (this._closed) return;
    if (this._terminalError) {
      this._closed = true;
      try { this._child.kill(); } catch {}
      await waitForChildClose(this._child, this._options.timeoutMs).catch(() => undefined);
      return;
    }
    try {
      await this._request({ op: 'close' });
      this._closed = true;
      this._child.stdin.end();
      const result = await waitForChildClose(this._child, this._options.timeoutMs);
      if (result.code !== 0) {
        throw new WindowsAcquisitionJournalStoreError('JOURNAL_STORE_CLOSE_FAILED', undefined, {
          ...result,
          stderr: this._stderr()
        });
      }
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

async function openWindowsAcquisitionJournalStore(input, options = {}) {
  const validated = exactInput(input);
  if (!options || typeof options !== 'object' || Array.isArray(options)) {
    throw new WindowsAcquisitionJournalStoreError('INVALID_STORE_OPTIONS');
  }
  const optionPrototype = Object.getPrototypeOf(options);
  if (optionPrototype !== Object.prototype && optionPrototype !== null) {
    throw new WindowsAcquisitionJournalStoreError('INVALID_STORE_OPTIONS_PROTOTYPE');
  }
  const optionKeys = Reflect.ownKeys(options);
  if (optionKeys.some(key => typeof key !== 'string')) {
    throw new WindowsAcquisitionJournalStoreError('INVALID_STORE_OPTIONS');
  }
  for (const key of optionKeys) {
    const descriptor = Object.getOwnPropertyDescriptor(options, key);
    if (!descriptor || !descriptor.enumerable || !Object.hasOwn(descriptor, 'value')) {
      throw new WindowsAcquisitionJournalStoreError('INVALID_STORE_OPTIONS_ACCESSOR');
    }
    if (key !== 'timeoutMs') {
      throw new WindowsAcquisitionJournalStoreError('UNSUPPORTED_STORE_OPTION', key);
    }
  }
  const timeoutMs = options.timeoutMs === undefined ? 15000 : options.timeoutMs;
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 60000) {
    throw new WindowsAcquisitionJournalStoreError('INVALID_STORE_TIMEOUT');
  }

  const systemRoot = process.env.SystemRoot || process.env.WINDIR || 'C:\\Windows';
  const powershellPath = path.win32.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const scriptPath = path.join(__dirname, 'windows-acquisition-journal-store.ps1');
  const temp = process.env.TEMP || path.win32.join(systemRoot, 'Temp');
  const childEnv = {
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
      powershellPath,
      ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', scriptPath],
      {
        cwd: path.dirname(scriptPath),
        env: childEnv,
        windowsHide: true,
        shell: false,
        stdio: ['pipe', 'pipe', 'pipe']
      }
    );
  } catch (error) {
    throw new WindowsAcquisitionJournalStoreError('JOURNAL_STORE_LAUNCH_FAILED', error.message);
  }

  const store = new WindowsAcquisitionJournalStore(child, { ...validated, timeoutMs });
  try {
    const ready = await store._request({
      op: 'init',
      ...validated
    });
    if (ready.type !== 'ready' ||
        ready.rootIdentity !== validated.rootIdentity ||
        ready.journalName !== store.journalName ||
        typeof ready.journalFileIdentity !== 'string') {
      throw new WindowsAcquisitionJournalStoreError('JOURNAL_STORE_READY_RESPONSE_INVALID');
    }
    store.journalFileIdentity = ready.journalFileIdentity;
    const initialText = Buffer.from(ready.initialTextB64 || '', 'base64').toString('utf8');
    store._records = initialText.length ? parseJournalText(initialText) : Object.freeze([]);
    if (store._records.length && store._records[0].txId !== validated.txId) {
      throw new WindowsAcquisitionJournalStoreError('JOURNAL_STORE_TRANSACTION_ID_MISMATCH');
    }
    if (ready.recordCount !== store._records.length) {
      throw new WindowsAcquisitionJournalStoreError('JOURNAL_STORE_INITIAL_COUNT_MISMATCH');
    }
    return store;
  } catch (error) {
    await store.abort();
    throw error;
  }
}

module.exports = {
  WindowsAcquisitionJournalStoreError,
  WindowsAcquisitionJournalStore,
  openWindowsAcquisitionJournalStore
};
