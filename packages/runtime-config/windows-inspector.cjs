'use strict';

const { spawn } = require('node:child_process');
const path = require('node:path');

class WindowsPathInspectionError extends Error {
  constructor(report) {
    const error = report && report.error ? report.error : {};
    super(typeof error.message === 'string' ? error.message : 'Windows path inspection failed.');
    this.name = 'WindowsPathInspectionError';
    this.code = typeof error.code === 'string' ? error.code : 'WINDOWS_PATH_INSPECTION_FAILED';
    this.statusCode = 409;
    this.report = report || null;
  }
}

function inspectNormalizedWindowsConfig(normalizedConfig, protectedRoots, timeoutMs = 15000) {
  if (process.platform !== 'win32') {
    return Promise.reject(new WindowsPathInspectionError({
      ok: false,
      error: {
        code: 'WINDOWS_HOST_INSPECTOR_UNSUPPORTED_PLATFORM',
        message: 'The Windows host inspector can only run on Windows.'
      }
    }));
  }

  const systemRoot = process.env.SystemRoot || process.env.WINDIR || 'C:\\Windows';
  const powershellPath = path.win32.join(
    systemRoot,
    'System32',
    'WindowsPowerShell',
    'v1.0',
    'powershell.exe'
  );
  const scriptPath = path.join(__dirname, 'windows-host-inspector.ps1');
  const request = JSON.stringify({
    schemaVersion: 1,
    paths: normalizedConfig.paths,
    protectedRoots
  });

  // The helper receives only the OS variables required to launch Windows PowerShell.
  // The Hub runtime itself must still use an explicitly constructed environment.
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

  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(
        powershellPath,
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
          env: childEnv,
          windowsHide: true,
          shell: false,
          stdio: ['pipe', 'pipe', 'pipe']
        }
      );
    } catch (error) {
      reject(new WindowsPathInspectionError({
        ok: false,
        error: {
          code: 'WINDOWS_INSPECTOR_LAUNCH_FAILED',
          message: error.message
        }
      }));
      return;
    }

    let stdout = '';
    let stderr = '';
    let settled = false;
    const maxStdout = 2 * 1024 * 1024;
    const maxStderr = 32 * 1024;

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill();
      reject(new WindowsPathInspectionError({
        ok: false,
        error: {
          code: 'WINDOWS_INSPECTOR_TIMEOUT',
          message: 'Windows path inspection exceeded its time limit.'
        }
      }));
    }, timeoutMs);

    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', chunk => {
      stdout += chunk;
      if (stdout.length > maxStdout && !settled) {
        settled = true;
        clearTimeout(timer);
        child.kill();
        reject(new WindowsPathInspectionError({
          ok: false,
          error: {
            code: 'WINDOWS_INSPECTOR_OUTPUT_LIMIT',
            message: 'Windows path inspector output exceeded the configured limit.'
          }
        }));
      }
    });
    child.stderr.on('data', chunk => {
      if (stderr.length < maxStderr) stderr += chunk.slice(0, maxStderr - stderr.length);
    });
    child.on('error', error => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new WindowsPathInspectionError({
        ok: false,
        error: {
          code: 'WINDOWS_INSPECTOR_LAUNCH_FAILED',
          message: error.message
        }
      }));
    });
    child.on('close', exitCode => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);

      let report;
      try {
        report = JSON.parse(stdout.trim());
      } catch {
        reject(new WindowsPathInspectionError({
          ok: false,
          error: {
            code: 'WINDOWS_INSPECTOR_INVALID_OUTPUT',
            message: 'The Windows inspector did not return valid JSON.',
            diagnostic: stderr.slice(0, 2048)
          }
        }));
        return;
      }

      if (exitCode !== 0 || !report || report.ok !== true) {
        reject(new WindowsPathInspectionError(report));
        return;
      }

      resolve(Object.freeze({
        ...report,
        normalizedConfig
      }));
    });

    child.stdin.on('error', error => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.kill();
      reject(new WindowsPathInspectionError({
        ok: false,
        error: {
          code: 'WINDOWS_INSPECTOR_INPUT_FAILED',
          message: error.message
        }
      }));
    });
    child.stdin.end(request, 'utf8');
  });
}

module.exports = {
  WindowsPathInspectionError,
  inspectNormalizedWindowsConfig
};
