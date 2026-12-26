'use strict';

const { spawn } = require('node:child_process');
const path = require('node:path');

class WindowsRuntimeBootstrapError extends Error {
  constructor(report, diagnostic) {
    const error = report && report.error ? report.error : {};
    super(typeof error.message === 'string'
      ? error.message
      : 'Windows runtime bootstrap failed.');
    this.name = 'WindowsRuntimeBootstrapError';
    this.code = typeof error.code === 'string'
      ? error.code
      : 'WINDOWS_RUNTIME_BOOTSTRAP_FAILED';
    this.statusCode = 409;
    this.report = report || null;
    this.diagnostic = diagnostic || '';
  }
}

function createLineChannel(child, maxLineLength = 2 * 1024 * 1024) {
  let buffer = '';
  let closed = false;
  let exit = null;
  let streamError = null;
  const lines = [];
  const readers = [];
  const closers = [];

  function deliver(line) {
    if (line.length === 0) return;
    const waiter = readers.shift();
    if (waiter) {
      clearTimeout(waiter.timer);
      waiter.resolve(line);
    } else {
      lines.push(line);
    }
  }

  function failReaders(error) {
    while (readers.length > 0) {
      const waiter = readers.shift();
      clearTimeout(waiter.timer);
      waiter.reject(error);
    }
  }

  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  let stderr = '';

  child.stdout.on('data', chunk => {
    buffer += chunk;
    if (buffer.length > maxLineLength) {
      streamError = new Error('Windows bootstrap output exceeded the configured limit.');
      child.kill();
      failReaders(streamError);
      return;
    }
    while (true) {
      const newline = buffer.indexOf('\n');
      if (newline < 0) break;
      deliver(buffer.slice(0, newline).replace(/\r$/, ''));
      buffer = buffer.slice(newline + 1);
    }
  });

  child.stderr.on('data', chunk => {
    if (stderr.length < 32768) {
      stderr += chunk.slice(0, 32768 - stderr.length);
    }
  });

  child.on('error', error => {
    streamError = error;
    failReaders(error);
  });

  child.on('close', (code, signal) => {
    closed = true;
    exit = { code, signal };
    if (buffer.trim()) deliver(buffer.trim());
    buffer = '';
    failReaders(streamError || new Error(
      'Windows bootstrap process exited before the expected response. Exit=' +
      code + ', signal=' + signal + '. ' + stderr.slice(0, 2048)
    ));
    while (closers.length > 0) {
      const waiter = closers.shift();
      clearTimeout(waiter.timer);
      waiter.resolve(exit);
    }
  });

  return {
    get closed() { return closed; },
    get exit() { return exit; },
    get stderr() { return stderr; },

    next(timeoutMs) {
      if (lines.length > 0) return Promise.resolve(lines.shift());
      if (closed) {
        return Promise.reject(streamError || new Error(
          'Windows bootstrap process is already closed. ' + stderr.slice(0, 2048)
        ));
      }
      return new Promise((resolve, reject) => {
        const waiter = { resolve, reject, timer: null };
        waiter.timer = setTimeout(() => {
          const index = readers.indexOf(waiter);
          if (index >= 0) readers.splice(index, 1);
          reject(new Error('Timed out waiting for Windows bootstrap response.'));
        }, timeoutMs);
        readers.push(waiter);
      });
    },

    waitClosed(timeoutMs) {
      if (closed) return Promise.resolve(exit);
      return new Promise((resolve, reject) => {
        const waiter = {
          resolve,
          reject,
          timer: null
        };
        waiter.timer = setTimeout(() => {
          const index = closers.indexOf(waiter);
          if (index >= 0) closers.splice(index, 1);
          reject(new Error('Timed out waiting for Windows bootstrap process to close.'));
        }, timeoutMs);
        closers.push(waiter);
      });
    }
  };
}

function resolvePowerShellPath() {
  const systemRoot = process.env.SystemRoot || process.env.WINDIR || 'C:\\Windows';
  return {
    systemRoot,
    executable: path.win32.join(
      systemRoot,
      'System32',
      'WindowsPowerShell',
      'v1.0',
      'powershell.exe'
    )
  };
}

function createMinimalEnvironment(systemRoot) {
  const temp = process.env.TEMP || path.win32.join(systemRoot, 'Temp');
  return {
    SystemRoot: systemRoot,
    WINDIR: systemRoot,
    PATH: path.win32.join(systemRoot, 'System32'),
    TEMP: temp,
    TMP: process.env.TMP || temp,
    ComSpec: path.win32.join(systemRoot, 'System32', 'cmd.exe'),
    PATHEXT: '.COM;.EXE;.BAT;.CMD'
  };
}

class WindowsRuntimeLease {
  constructor(child, channel, report, releaseTimeoutMs) {
    this.report = report;
    this.pid = child.pid || null;
    this._child = child;
    this._channel = channel;
    this._releaseTimeoutMs = releaseTimeoutMs;
    this._releasePromise = null;
    this._closed = false;
    child.once('close', () => {
      this._closed = true;
    });
  }

  get released() {
    return this._closed;
  }

  release() {
    if (this._releasePromise) return this._releasePromise;
    this._releasePromise = this._releaseInternal();
    return this._releasePromise;
  }

  async _releaseInternal() {
    if (this._closed || this._channel.closed) {
      this._closed = true;
      return Object.freeze({ released: true, alreadyClosed: true });
    }

    try {
      const responsePromise = this._channel.next(this._releaseTimeoutMs);
      this._child.stdin.write(JSON.stringify({ command: 'release' }) + '\n');
      const line = await responsePromise;

      let response;
      try {
        response = JSON.parse(line);
      } catch {
        throw new Error('Windows bootstrap returned an invalid release acknowledgement.');
      }
      if (!response || response.released !== true) {
        throw new Error('Windows bootstrap did not confirm handle release.');
      }

      this._child.stdin.end();
      await this._channel.waitClosed(this._releaseTimeoutMs);
      this._closed = true;
      return Object.freeze(response);
    } catch (error) {
      try { this._child.kill(); } catch { /* process may already be closed */ }
      this._closed = this._channel.closed;
      throw new WindowsRuntimeBootstrapError({
        error: {
          code: 'WINDOWS_RUNTIME_LEASE_RELEASE_FAILED',
          message: error.message
        }
      }, this._channel.stderr);
    }
  }
}

function acquireNormalizedWindowsRuntimeLease(
  normalizedConfig,
  protectedRoots,
  allowedRoots,
  timeoutMs = 20000
) {
  if (process.platform !== 'win32') {
    return Promise.reject(new WindowsRuntimeBootstrapError({
      ok: false,
      error: {
        code: 'WINDOWS_RUNTIME_BOOTSTRAP_UNSUPPORTED_PLATFORM',
        message: 'A Windows runtime lease can only be acquired on Windows.'
      }
    }));
  }

  const { systemRoot, executable } = resolvePowerShellPath();
  const scriptPath = path.join(__dirname, 'windows-host-bootstrap.ps1');
  const request = JSON.stringify({
    schemaVersion: 1,
    instanceId: normalizedConfig.instanceId,
    paths: normalizedConfig.paths,
    protectedRoots,
    allowedRoots
  });

  let child;
  try {
    child = spawn(
      executable,
      [
        '-NoLogo',
        '-NoProfile',
        '-NonInteractive',
        '-ExecutionPolicy',
        'Bypass',
        '-File',
        scriptPath
      ],
      {
        cwd: path.dirname(scriptPath),
        env: createMinimalEnvironment(systemRoot),
        windowsHide: true,
        shell: false,
        stdio: ['pipe', 'pipe', 'pipe']
      }
    );
  } catch (error) {
    return Promise.reject(new WindowsRuntimeBootstrapError({
      ok: false,
      error: {
        code: 'WINDOWS_BOOTSTRAP_LAUNCH_FAILED',
        message: error.message
      }
    }));
  }

  const channel = createLineChannel(child);
  return (async () => {
    try {
      const responsePromise = channel.next(timeoutMs);
      child.stdin.write(request + '\n');
      const line = await responsePromise;

      let report;
      try {
        report = JSON.parse(line);
      } catch {
        child.kill();
        throw new WindowsRuntimeBootstrapError({
          ok: false,
          error: {
            code: 'WINDOWS_BOOTSTRAP_INVALID_OUTPUT',
            message: 'The Windows Host bootstrap did not return valid JSON.'
          }
        }, channel.stderr);
      }

      if (!report || report.ok !== true) {
        try { await channel.waitClosed(3000); } catch { child.kill(); }
        throw new WindowsRuntimeBootstrapError(report, channel.stderr);
      }

      return new WindowsRuntimeLease(
        child,
        channel,
        Object.freeze({
          ...report,
          normalizedConfig
        }),
        Math.min(timeoutMs, 15000)
      );
    } catch (error) {
      if (child && !channel.closed) {
        try { child.kill(); } catch { /* process may already be closed */ }
      }
      if (error instanceof WindowsRuntimeBootstrapError) throw error;
      throw new WindowsRuntimeBootstrapError({
        ok: false,
        error: {
          code: 'WINDOWS_BOOTSTRAP_START_FAILED',
          message: error.message
        }
      }, channel.stderr);
    }
  })();
}

module.exports = {
  WindowsRuntimeBootstrapError,
  WindowsRuntimeLease,
  acquireNormalizedWindowsRuntimeLease
};
