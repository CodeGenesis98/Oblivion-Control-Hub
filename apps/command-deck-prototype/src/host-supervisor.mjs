import { spawn as spawnProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP_ROOT = path.resolve(HERE, '..');
const BRIDGE_ENTRY = path.join(HERE, 'host-bridge.mjs');

function requiredFile(value, label) {
  if (typeof value !== 'string' || !path.isAbsolute(value)) {
    throw new Error(label + ' must be an absolute path.');
  }
  const resolved = path.resolve(value);
  let stat;
  try { stat = fs.statSync(resolved); } catch { throw new Error(label + ' does not exist.'); }
  if (!stat.isFile()) throw new Error(label + ' must be a file.');
  return resolved;
}

function safeLine(value) {
  return String(value).replace(/[\r\n\0]/g, ' ').slice(0, 500);
}

export function createHostSupervisor(options = {}) {
  const dbPath = requiredFile(options.dbPath ?? process.env.OBLIVION_HUB_DB, 'OBLIVION_HUB_DB');
  const bridgeScript = requiredFile(options.bridgeScript ?? BRIDGE_ENTRY, 'Host bridge entry');
  const nodePath = requiredFile(options.nodePath ?? process.execPath, 'Node executable');
  const host = options.host ?? '127.0.0.1';
  const port = Number(options.port ?? process.env.COMMAND_DECK_PORT ?? 4175);
  if (host !== '127.0.0.1') throw new Error('Command Deck host must bind only to 127.0.0.1.');
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('Command Deck port must be between 1 and 65535.');
  }

  const spawnImpl = options.spawnImpl ?? spawnProcess;
  const output = options.output ?? (line => process.stdout.write(line + '\n'));
  const errorOutput = options.errorOutput ?? (line => process.stderr.write(line + '\n'));
  const maxAutoRestarts = options.maxAutoRestarts ?? 2;
  const restartWindowMs = options.restartWindowMs ?? 60000;
  const restartDelayMs = options.restartDelayMs ?? 300;
  const readyTimeoutMs = options.readyTimeoutMs ?? 10000;
  const stopTimeoutMs = options.stopTimeoutMs ?? 3000;
  if (!Number.isInteger(maxAutoRestarts) || maxAutoRestarts < 0 || maxAutoRestarts > 5) {
    throw new Error('Automatic restart limit must be between 0 and 5.');
  }

  const childEnv = {
    OBLIVION_HUB_DB: dbPath,
    COMMAND_DECK_HOST: host,
    COMMAND_DECK_PORT: String(port)
  };
  for (const key of ['SystemRoot', 'WINDIR', 'TEMP', 'TMP']) {
    if (process.env[key]) childEnv[key] = process.env[key];
  }

  let state = 'STOPPED';
  let child = null;
  let intentionalExit = false;
  let supervisorStopping = false;
  let restartTimer = null;
  let restartTimes = [];
  let autoRestartCount = 0;

  function status() {
    return Object.freeze({
      state,
      pid: child?.pid ?? null,
      host,
      port,
      mode: 'READ_ONLY_SQLITE',
      databasePathConfigured: true,
      autoRestartCount
    });
  }

  function handleExit(exitedChild, code, signal) {
    if (child !== exitedChild) return;
    child = null;
    if (intentionalExit || supervisorStopping) {
      state = 'STOPPED';
      return;
    }

    const timestamp = Date.now();
    restartTimes = restartTimes.filter(value => timestamp - value <= restartWindowMs);
    restartTimes.push(timestamp);
    if (restartTimes.length > maxAutoRestarts) {
      state = 'FAILED';
      errorOutput('Command Deck sidecar stopped; automatic restart limit reached. Use "restart" to retry manually.');
      return;
    }

    autoRestartCount += 1;
    state = 'RESTARTING';
    output('Command Deck sidecar exited unexpectedly (code=' + code + ', signal=' + signal + '); bounded restart ' + autoRestartCount + '/' + maxAutoRestarts + '.');
    restartTimer = setTimeout(() => {
      restartTimer = null;
      if (supervisorStopping) return;
      startChild().catch(error => errorOutput('Command Deck restart failed: ' + safeLine(error.message)));
    }, restartDelayMs);
  }

  function startChild() {
    if (child) throw new Error('Command Deck sidecar is already running.');
    state = 'STARTING';
    intentionalExit = false;
    const current = spawnImpl(nodePath, [bridgeScript], {
      cwd: APP_ROOT,
      shell: false,
      detached: false,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...childEnv }
    });
    child = current;

    return new Promise((resolve, reject) => {
      let settled = false;
      let buffer = '';
      const settleReady = value => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        resolve(value);
      };
      const settleError = error => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        reject(error);
      };
      const timeout = setTimeout(() => {
        settleError(new Error('Command Deck sidecar did not become ready before the timeout.'));
        try { current.kill(); } catch {}
      }, readyTimeoutMs);

      current.stdout?.setEncoding?.('utf8');
      current.stderr?.setEncoding?.('utf8');
      current.stdout?.on('data', chunk => {
        buffer += chunk;
        let newline;
        while ((newline = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, newline).trim();
          buffer = buffer.slice(newline + 1);
          if (!line) continue;
          let record = null;
          try { record = JSON.parse(line); } catch {}
          if (record?.status === 'READY' && record.mode === 'READ_ONLY_SQLITE') {
            state = 'RUNNING';
            settleReady(status());
            output('Command Deck sidecar READY at ' + safeLine(record.origin) + ' (read-only).');
          } else {
            output('[Command Deck] ' + safeLine(line));
          }
        }
      });
      current.stderr?.on('data', chunk => errorOutput('[Command Deck] ' + safeLine(chunk)));
      current.once('error', error => {
        settleError(new Error('Could not start Command Deck sidecar: ' + safeLine(error.message)));
        handleExit(current, null, 'spawn-error');
      });
      current.once('exit', (code, signal) => {
        settleError(new Error('Command Deck sidecar exited before READY (code=' + code + ').'));
        handleExit(current, code, signal);
      });
    });
  }

  async function stopChild() {
    const current = child;
    if (!current) return;
    intentionalExit = true;
    await new Promise(resolve => {
      let finished = false;
      const finish = () => {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        if (child === current) child = null;
        state = 'STOPPED';
        resolve();
      };
      const timer = setTimeout(() => {
        try { current.kill(); } catch {}
        finish();
      }, stopTimeoutMs);
      current.once('exit', finish);
      try {
        if (current.stdin?.writable) current.stdin.write('STOP\n');
        else current.kill();
      } catch {
        try { current.kill(); } catch {}
      }
    });
  }

  async function start() {
    if (state === 'RUNNING' || state === 'STARTING') return status();
    supervisorStopping = false;
    restartTimes = [];
    autoRestartCount = 0;
    return startChild();
  }

  async function restart() {
    supervisorStopping = false;
    if (restartTimer) clearTimeout(restartTimer);
    restartTimer = null;
    await stopChild();
    restartTimes = [];
    autoRestartCount = 0;
    return startChild();
  }

  async function stop() {
    supervisorStopping = true;
    if (restartTimer) clearTimeout(restartTimer);
    restartTimer = null;
    await stopChild();
    state = 'STOPPED';
    return status();
  }

  return Object.freeze({ start, stop, restart, status });
}

async function runCli() {
  const supervisor = createHostSupervisor({
    dbPath: process.env.OBLIVION_HUB_DB,
    host: process.env.COMMAND_DECK_HOST || '127.0.0.1',
    port: Number(process.env.COMMAND_DECK_PORT || 4175)
  });

  await supervisor.start();
  process.stdout.write('Supervisor active. Local commands: status | restart | stop\n');

  const terminal = readline.createInterface({ input: process.stdin, output: process.stdout });
  let closing = false;
  const shutdown = async () => {
    if (closing) return;
    closing = true;
    terminal.close();
    await supervisor.stop();
    process.stdin.pause();
    process.stdin.unref?.();
    process.stdin.destroy();
    process.stdout.write('Command Deck sidecar stopped.\n');
  };
  process.once('SIGINT', () => { void shutdown(); });
  process.once('SIGTERM', () => { void shutdown(); });

  terminal.on('line', async value => {
    const command = value.trim().toLowerCase();
    try {
      if (command === 'status' || command === 'health') {
        process.stdout.write(JSON.stringify(supervisor.status()) + '\n');
      } else if (command === 'restart') {
        const result = await supervisor.restart();
        process.stdout.write('Command Deck sidecar restarted: ' + JSON.stringify(result) + '\n');
      } else if (command === 'stop') {
        await shutdown();
      } else if (command) {
        process.stdout.write('Use: status | restart | stop\n');
      }
    } catch (error) {
      errorOutput('Command Deck lifecycle error: ' + safeLine(error.message));
    }
  });
}

const invokedPath = process.argv[1] ? pathToFileURL(path.resolve(process.argv[1])).href : null;
if (invokedPath === import.meta.url) {
  runCli().catch(error => {
    process.stderr.write('Command Deck supervisor failed: ' + safeLine(error.message) + '\n');
    process.exitCode = 1;
  });
}
