'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const test = require('node:test');

test('Windows acquisition ownership EA is atomic, survives reopen, and never attaches to existing objects', {
  skip: process.platform !== 'win32'
}, async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'oblivion-acquisition-ea-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const fixture = path.join(__dirname, '../fixtures/windows-acquisition-ea-probe.ps1');
  const child = spawn('powershell.exe', [
    '-NoLogo',
    '-NoProfile',
    '-NonInteractive',
    '-ExecutionPolicy',
    'Bypass',
    '-File',
    fixture
  ], {
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...process.env,
      OBLIVION_ACQ_PROBE_ROOT: root
    }
  });

  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });

  const result = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      try { child.kill(); } catch {}
      reject(new Error('Timed out waiting for the Windows EA probe. ' + stderr));
    }, 30000);

    child.once('error', error => {
      clearTimeout(timer);
      reject(error);
    });
    child.once('close', (code, signal) => {
      clearTimeout(timer);
      resolve({ code, signal });
    });
  });

  assert.equal(
    result.code,
    0,
    'PowerShell EA probe failed. Signal=' + result.signal + '. stdout=' + stdout + ' stderr=' + stderr
  );
  assert.match(stdout, /ATOMIC_EA_CREATE_REOPEN_PASS/);
  assert.match(stdout, /EXISTING_FILE_OPEN_EA_UNCHANGED_PASS/);
  assert.match(stdout, /EA_MARKER_OBJECT_REMOVED_PASS/);
  assert.deepEqual(fs.readdirSync(root), [], 'EA probe must leave no test files or directories behind');
});
