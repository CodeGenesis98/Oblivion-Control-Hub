'use strict';

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP_ROOT = path.resolve(HERE, '..');
const COOKIE_NAME = 'oblivion-command-deck-session';
const TASK_STATUSES = Object.freeze({
  QUEUED: 'queuedTasks',
  RUNNING: 'runningTasks',
  REVIEW_REQUIRED: 'reviewRequiredTasks',
  COMPLETED: 'completedTasks',
  FAILED: 'failedTasks',
  CANCELLED: 'cancelledTasks'
});
const AGENT_KINDS = Object.freeze({
  orchestrator: 'SUPERVISOR',
  'coding-agent': 'WORKER',
  'cross-device-agent': 'REASONING',
  native: 'WORKER'
});
const AGENT_STATUSES = Object.freeze({
  CONNECTED_VIA_TUNNEL: 'AVAILABLE',
  REMOTE_TOOL_AVAILABLE: 'AVAILABLE',
  PREFLIGHT_READY: 'AVAILABLE',
  RUNNING: 'RUNNING',
  WAITING_APPROVAL: 'WAITING_APPROVAL',
  PLANNED: 'OFFLINE',
  DEGRADED: 'OFFLINE',
  NOT_INSTALLED: 'DISABLED',
  DISABLED: 'DISABLED'
});
const EVENT_TYPES = Object.freeze({
  TASK_CREATED: 'TASK_CREATED',
  TASK_STATUS: 'TASK_STATUS_CHANGED',
  APPROVAL_REQUEST: 'APPROVAL_REQUESTED',
  APPROVAL_DECISION: 'APPROVAL_DECIDED',
  AGENT_READY: 'PARTICIPANT_CONNECTED',
  AGENT_PREFLIGHT_READY: 'PARTICIPANT_CONNECTED',
  AGENT_BLOCKED: 'PARTICIPANT_DISCONNECTED'
});

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function safeId(value) {
  return typeof value === 'string' &&
    /^[A-Za-z0-9][A-Za-z0-9._:_-]{0,79}$/.test(value);
}

function safeText(value, maxLength, fallback = '') {
  if (typeof value !== 'string') return fallback;
  return value
    .replace(/\u0000/g, '')
    .replace(/\bBearer\s+[A-Za-z0-9._~+/-]{12,}={0,2}/gi, 'Bearer [REDACTED]')
    .replace(/\b(api[_-]?key|access[_-]?token|refresh[_-]?token|password|secret|authorization)\s*[:=]\s*["']?[^"' \t\r\n,;]+/gi, '$1=[REDACTED]')
    .replace(/\b[A-Za-z]:\\(?:[^\\\s]+\\)*[^\\\s]*/g, '[LOCAL_PATH]')
    .slice(0, maxLength);
}

function isoTimestamp(value) {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const parsed = new Date(value);
  return Number.isFinite(parsed.getTime()) ? parsed.toISOString() : null;
}

function requestId() {
  return 'req-' + crypto.randomUUID();
}

function responseEnvelope(data) {
  return { schemaVersion: 1, requestId: requestId(), data };
}

function errorEnvelope(code, message, retryable = false) {
  return {
    schemaVersion: 1,
    requestId: requestId(),
    error: { code, message, retryable }
  };
}

function parseLimit(url) {
  const values = url.searchParams.getAll('limit');
  if (values.length > 1) return null;
  if (values.length === 0) return 50;
  if (!/^(?:[1-9]\d{0,2})$/.test(values[0])) return null;
  const limit = Number(values[0]);
  return Number.isSafeInteger(limit) && limit >= 1 && limit <= 100 ? limit : null;
}

function hasOnlyPageParams(url) {
  for (const key of url.searchParams.keys()) {
    if (key !== 'limit' && key !== 'cursor') return false;
    if (url.searchParams.getAll(key).length !== 1) return false;
  }
  return true;
}

function mapTask(row) {
  if (!isRecord(row) ||
      !safeId(String(row.id ?? '')) ||
      typeof row.title !== 'string' ||
      !row.title.trim() ||
      !Object.hasOwn(TASK_STATUSES, row.status) ||
      !['LOW', 'NORMAL', 'HIGH', 'CRITICAL'].includes(row.priority)) return null;

  const createdAt = isoTimestamp(row.created_at);
  const updatedAt = isoTimestamp(row.updated_at);
  if (!createdAt || !updatedAt) return null;

  const nullableId = value => value === null || value === undefined
    ? null
    : safeId(String(value)) ? String(value) : undefined;
  const projectId = nullableId(row.project_id);
  const agentId = nullableId(row.agent_id);
  if (projectId === undefined || agentId === undefined) return null;

  return {
    id: String(row.id),
    title: safeText(row.title, 180).trim() || 'Untitled task',
    projectId,
    projectName: row.project_name == null ? null : safeText(String(row.project_name), 120),
    agentId,
    agentName: row.agent_name == null ? null : safeText(String(row.agent_name), 120),
    priority: row.priority,
    status: row.status,
    createdAt,
    updatedAt
  };
}

function mapParticipant(row) {
  if (!isRecord(row) ||
      !safeId(String(row.id ?? '')) ||
      typeof row.name !== 'string' ||
      !row.name.trim() ||
      !Object.hasOwn(AGENT_KINDS, row.kind) ||
      !Object.hasOwn(AGENT_STATUSES, row.status)) return null;

  const role = safeText(String(row.description ?? ''), 180) ||
    safeText(row.name, 120);
  return {
    id: String(row.id),
    name: safeText(row.name, 120),
    kind: AGENT_KINDS[row.kind],
    status: AGENT_STATUSES[row.status],
    role,
    lastSeenAt: null
  };
}

function mapEvent(row) {
  if (!isRecord(row) ||
      !Number.isSafeInteger(Number(row.id)) ||
      Number(row.id) < 1 ||
      typeof row.kind !== 'string' ||
      typeof row.actor !== 'string' ||
      typeof row.message !== 'string') return null;

  const occurredAt = isoTimestamp(row.at);
  if (!occurredAt) return null;
  const taskId = row.task_id == null ? null :
    safeId(String(row.task_id)) ? String(row.task_id) : null;

  return {
    id: String(row.id),
    type: EVENT_TYPES[row.kind] || 'SYSTEM_NOTICE',
    actorLabel: safeText(row.actor, 120) || 'Control Hub',
    message: safeText(row.message, 500) || 'System event',
    taskId,
    occurredAt
  };
}

function groupedCounts(rows, keyMap, outputKeys) {
  const output = Object.fromEntries(outputKeys.map(key => [key, 0]));
  for (const row of rows) {
    if (!isRecord(row) ||
        typeof row.status !== 'string' ||
        !Number.isSafeInteger(Number(row.n)) ||
        Number(row.n) < 0 ||
        !Object.hasOwn(keyMap, row.status)) return null;
    const target = keyMap[row.status];
    if (target) output[target] += Number(row.n);
  }
  return output;
}

function makeCursor(resource, highWater, after, expiry, secret) {
  const payload = Buffer.from(JSON.stringify({
    v: 1, resource, highWater, after, expiry
  })).toString('hex');
  const signature = crypto.createHmac('sha256', secret).update(payload).digest('hex');
  return payload + '.' + signature;
}

function readCursor(value, resource, secret, now) {
  if (typeof value !== 'string' ||
      value.length > 512 ||
      !/^[a-f0-9]{2,400}\.[a-f0-9]{64}$/.test(value)) return null;

  const [payload, signature] = value.split('.');
  const expected = crypto.createHmac('sha256', secret).update(payload).digest();
  const received = Buffer.from(signature, 'hex');
  if (received.length !== expected.length ||
      !crypto.timingSafeEqual(received, expected)) return null;

  try {
    const data = JSON.parse(Buffer.from(payload, 'hex').toString('utf8'));
    if (!isRecord(data) ||
        data.v !== 1 ||
        data.resource !== resource ||
        !Number.isSafeInteger(data.highWater) ||
        data.highWater < 0 ||
        !Number.isSafeInteger(data.after) ||
        data.after < 1 ||
        !Number.isSafeInteger(data.expiry) ||
        data.expiry <= now ||
        data.after > data.highWater + 1) return null;
    return data;
  } catch {
    return null;
  }
}

function pageFromRows(rows, limit, resource, cursorState, secret, now) {
  const hasMore = rows.length > limit;
  const visible = hasMore ? rows.slice(0, limit) : rows;
  const nextCursor = hasMore
    ? makeCursor(resource, cursorState.highWater, Number(visible[visible.length - 1]._cursor_id),
      now + 5 * 60 * 1000, secret)
    : null;
  return {
    items: visible,
    page: { hasMore, nextCursor }
  };
}

function readCookie(request) {
  const raw = request.headers.cookie;
  if (typeof raw !== 'string' || raw.length > 2048) return null;
  for (const item of raw.split(';')) {
    const [name, ...parts] = item.trim().split('=');
    if (name === COOKIE_NAME) return parts.join('=');
  }
  return null;
}

function securityHeaders() {
  return {
    'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
    'Cache-Control': 'no-store'
  };
}

function send(response, status, payload, headers = {}) {
  const body = Buffer.from(typeof payload === 'string' ? payload : JSON.stringify(payload));
  response.writeHead(status, {
    ...securityHeaders(),
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': String(body.length),
    ...headers
  });
  response.end(body);
}

export function createHostBridge({
  dbPath,
  host = '127.0.0.1',
  port = 4175,
  sessionTtlMs = 5 * 60 * 1000,
  now = () => Date.now()
} = {}) {
  if (typeof dbPath !== 'string' || !path.isAbsolute(dbPath) || !fs.existsSync(dbPath)) {
    throw new TypeError('An existing absolute database path must be supplied at host startup.');
  }
  if (host !== '127.0.0.1') {
    throw new TypeError('The Command Deck host bridge may bind only to 127.0.0.1.');
  }
  if (!Number.isSafeInteger(port) || port < 0 || port > 65535) {
    throw new RangeError('The host bridge port must be between 0 and 65535.');
  }
  if (!Number.isSafeInteger(sessionTtlMs) || sessionTtlMs < 1000 || sessionTtlMs > 30 * 60 * 1000) {
    throw new RangeError('Session TTL must be between 1 second and 30 minutes.');
  }

  const resolvedDbPath = path.resolve(dbPath);
  const db = new DatabaseSync(resolvedDbPath, { readOnly: true });
  db.exec('PRAGMA query_only = ON; PRAGMA foreign_keys = ON;');
  const integrity = db.prepare('PRAGMA integrity_check').get()?.integrity_check;
  if (integrity !== 'ok') {
    db.close();
    throw new Error('Hub database integrity check failed.');
  }

  const requiredTables = ['projects', 'agents', 'tasks', 'events', 'approvals'];
  for (const table of requiredTables) {
    const exists = db.prepare(
      "SELECT 1 AS ok FROM sqlite_master WHERE type='table' AND name=?"
    ).get(table);
    if (!exists) {
      db.close();
      throw new Error('Hub database schema is incomplete.');
    }
  }

  const secret = crypto.randomBytes(32);
  const sessions = new Map();
  const origin = 'http://' + host + ':' + port;
  let actualOrigin = origin;
  let closed = false;
  const startedAt = now();

  function purgeSessions() {
    const timestamp = now();
    for (const [hash, entry] of sessions) {
      if (entry.expiresAt <= timestamp) sessions.delete(hash);
    }
  }

  function issueSession() {
    purgeSessions();
    if (sessions.size >= 128) {
      sessions.delete(sessions.keys().next().value);
    }
    const token = crypto.randomBytes(32).toString('hex');
    const hash = crypto.createHash('sha256').update(token).digest('hex');
    sessions.set(hash, { expiresAt: now() + sessionTtlMs });
    return token;
  }

  function sessionValid(request) {
    purgeSessions();
    const token = readCookie(request);
    if (!token || !/^[a-f0-9]{64}$/.test(token)) return false;
    const hash = crypto.createHash('sha256').update(token).digest('hex');
    const entry = sessions.get(hash);
    return !!entry && entry.expiresAt > now();
  }

  function rejectCursor() {
    return errorEnvelope('VALIDATION_ERROR', 'The page cursor is invalid or expired.');
  }

  function taskPage(url) {
    if (!hasOnlyPageParams(url)) {
      return { status: 400, body: errorEnvelope('VALIDATION_ERROR', 'Unsupported task query parameter.') };
    }
    const limit = parseLimit(url);
    if (!limit) return { status: 400, body: errorEnvelope('VALIDATION_ERROR', 'Task page size must be between 1 and 100.') };

    const rawCursor = url.searchParams.get('cursor');
    const cursor = rawCursor === null ? null : readCursor(rawCursor, 'tasks', secret, now());
    if (rawCursor !== null && !cursor) return { status: 400, body: rejectCursor() };

    const highWater = cursor
      ? cursor.highWater
      : Number(db.prepare('SELECT COALESCE(MAX(rowid),0) AS n FROM tasks').get().n);
    const after = cursor ? cursor.after : highWater + 1;
    const rows = db.prepare(
      'SELECT t.rowid AS _cursor_id,t.id,t.title,t.project_id,p.name AS project_name,' +
      't.agent_id,a.name AS agent_name,t.priority,t.status,t.created_at,t.updated_at ' +
      'FROM tasks t LEFT JOIN projects p ON p.id=t.project_id ' +
      'LEFT JOIN agents a ON a.id=t.agent_id ' +
      'WHERE t.rowid<=? AND t.rowid<? ORDER BY t.rowid DESC LIMIT ?'
    ).all(highWater, after, limit + 1);

    const normalized = rows.map(mapTask);
    if (normalized.some(item => item === null)) {
      return { status: 503, body: errorEnvelope('UNAVAILABLE', 'A task record does not match the v1 data contract.', false) };
    }
    const pageRows = rows.map((row, index) => ({
      ...normalized[index],
      _cursor_id: row._cursor_id
    }));
    const page = pageFromRows(pageRows, limit, 'tasks', { highWater }, secret, now());
    page.items = page.items.map(({ _cursor_id, ...item }) => item);
    return { status: 200, body: responseEnvelope(page) };
  }

  function participantPage(url) {
    if (!hasOnlyPageParams(url)) {
      return { status: 400, body: errorEnvelope('VALIDATION_ERROR', 'Unsupported participant query parameter.') };
    }
    const limit = parseLimit(url);
    if (!limit) return { status: 400, body: errorEnvelope('VALIDATION_ERROR', 'Participant page size must be between 1 and 100.') };

    const rawCursor = url.searchParams.get('cursor');
    const cursor = rawCursor === null ? null : readCursor(rawCursor, 'participants', secret, now());
    if (rawCursor !== null && !cursor) return { status: 400, body: rejectCursor() };

    const highWater = cursor
      ? cursor.highWater
      : Number(db.prepare('SELECT COALESCE(MAX(rowid),0) AS n FROM agents').get().n);
    const after = cursor ? cursor.after : highWater + 1;
    const rows = db.prepare(
      'SELECT rowid AS _cursor_id,id,name,kind,status,description ' +
      'FROM agents WHERE rowid<=? AND rowid<? ORDER BY rowid DESC LIMIT ?'
    ).all(highWater, after, limit + 1);

    const normalized = rows.map(mapParticipant);
    if (normalized.some(item => item === null)) {
      return { status: 503, body: errorEnvelope('UNAVAILABLE', 'A participant record does not match the v1 data contract.', false) };
    }
    const pageRows = rows.map((row, index) => ({
      ...normalized[index],
      _cursor_id: row._cursor_id
    }));
    const page = pageFromRows(pageRows, limit, 'participants', { highWater }, secret, now());
    page.items = page.items.map(({ _cursor_id, ...item }) => item);
    return { status: 200, body: responseEnvelope(page) };
  }

  function eventPage(url) {
    if (!hasOnlyPageParams(url)) {
      return { status: 400, body: errorEnvelope('VALIDATION_ERROR', 'Unsupported event query parameter.') };
    }
    const limit = parseLimit(url);
    if (!limit) return { status: 400, body: errorEnvelope('VALIDATION_ERROR', 'Event page size must be between 1 and 100.') };

    const rawCursor = url.searchParams.get('cursor');
    const cursor = rawCursor === null ? null : readCursor(rawCursor, 'events', secret, now());
    if (rawCursor !== null && !cursor) return { status: 400, body: rejectCursor() };

    const highWater = cursor
      ? cursor.highWater
      : Number(db.prepare('SELECT COALESCE(MAX(id),0) AS n FROM events').get().n);
    const after = cursor ? cursor.after : highWater + 1;
    const rows = db.prepare(
      'SELECT id,kind,actor,task_id,message,at FROM events ' +
      'WHERE id<=? AND id<? ORDER BY id DESC LIMIT ?'
    ).all(highWater, after, limit + 1);

    const normalized = rows.map(mapEvent);
    if (normalized.some(item => item === null)) {
      return { status: 503, body: errorEnvelope('UNAVAILABLE', 'An event record does not match the v1 data contract.', false) };
    }
    const pageRows = rows.map((row, index) => ({
      ...normalized[index],
      _cursor_id: row.id
    }));
    const page = pageFromRows(pageRows, limit, 'events', { highWater }, secret, now());
    page.items = page.items.map(({ _cursor_id, ...item }) => item);
    return { status: 200, body: responseEnvelope(page) };
  }

  function overview() {
    const taskGroups = db.prepare(
      'SELECT status,COUNT(*) AS n FROM tasks GROUP BY status'
    ).all();
    const taskCounts = groupedCounts(taskGroups, TASK_STATUSES, Object.values(TASK_STATUSES));
    const participantGroups = db.prepare(
      'SELECT status,COUNT(*) AS n FROM agents GROUP BY status'
    ).all();
    const allowedAgentStates = new Set(Object.keys(AGENT_STATUSES));
    if (!taskCounts || participantGroups.some(row => !allowedAgentStates.has(row.status))) {
      return { status: 503, body: errorEnvelope('UNAVAILABLE', 'Hub status values do not match the v1 contract.', false) };
    }

    const pendingApprovals = Number(db.prepare(
      "SELECT COUNT(*) AS n FROM approvals WHERE status='PENDING'"
    ).get().n);
    if (!Number.isSafeInteger(pendingApprovals) || pendingApprovals < 0) {
      return { status: 503, body: errorEnvelope('UNAVAILABLE', 'Approval summary is unavailable.', false) };
    }

    const onlineParticipants = Number(db.prepare(
      "SELECT COUNT(*) AS n FROM agents WHERE status='CONNECTED_VIA_TUNNEL'"
    ).get().n);

    return {
      status: 200,
      body: responseEnvelope({
        generatedAt: new Date(now()).toISOString(),
        counts: {
          ...taskCounts,
          pendingApprovals,
          onlineParticipants
        }
      })
    };
  }

  let indexHtmlText = fs.readFileSync(path.join(APP_ROOT, 'index.html'), 'utf8');
  const mainScriptTag = 'src="./src/main.js"';
  if (!indexHtmlText.includes(mainScriptTag)) {
    throw new Error('Command Deck HTML entry point is not in the expected shape.');
  }
  indexHtmlText = indexHtmlText.replace(mainScriptTag, 'src="./src/main.js?source=host"');
  const indexHtml = Buffer.from(indexHtmlText, 'utf8');
  const staticFiles = new Map([
    ['/styles.css', { file: path.join(APP_ROOT, 'styles.css'), type: 'text/css; charset=utf-8' }],
    ['/src/main.js', { file: path.join(APP_ROOT, 'src/main.js'), type: 'text/javascript; charset=utf-8', hostQuery: true }],
    ['/src/dom.js', { file: path.join(APP_ROOT, 'src/dom.js'), type: 'text/javascript; charset=utf-8' }],
    ['/src/views.js', { file: path.join(APP_ROOT, 'src/views.js'), type: 'text/javascript; charset=utf-8' }],
    ['/src/mock-api.js', { file: path.join(APP_ROOT, 'src/mock-api.js'), type: 'text/javascript; charset=utf-8' }],
    ['/src/host-api-client.js', { file: path.join(APP_ROOT, 'src/host-api-client.js'), type: 'text/javascript; charset=utf-8' }]
  ]);
  const hostStatus = () => {
    purgeSessions();
    return {
      status: 200,
      body: responseEnvelope({
        state: 'READY',
        mode: 'READ_ONLY_SQLITE',
        uptimeSeconds: Math.max(0, Math.floor((now() - startedAt) / 1000)),
        activeSessions: sessions.size,
        sessionTtlSeconds: Math.floor(sessionTtlMs / 1000)
      })
    };
  };

  const routes = new Map([
    ['/bridge/v1/status', hostStatus],
    ['/bridge/v1/overview', overview],
    ['/bridge/v1/tasks', taskPage],
    ['/bridge/v1/participants', participantPage],
    ['/bridge/v1/events', eventPage],
    ['/bridge/v1/approvals', () => null]
  ]);

  const server = http.createServer((request, response) => {
    const url = new URL(request.url || '/', actualOrigin);
    const fetchSite = request.headers['sec-fetch-site'];
    const requestOrigin = request.headers.origin;
    const expectedHost = host + ':' + (server.address()?.port ?? port);

    if (request.headers.host !== expectedHost) {
      response.writeHead(421, securityHeaders());
      response.end();
      return;
    }
    if (requestOrigin && requestOrigin !== actualOrigin) {
      response.writeHead(403, securityHeaders());
      response.end();
      return;
    }
    if (fetchSite &&
        fetchSite !== 'same-origin' &&
        !(url.pathname === '/' && fetchSite === 'none')) {
      response.writeHead(403, securityHeaders());
      response.end();
      return;
    }
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      response.writeHead(405, { ...securityHeaders(), Allow: 'GET, HEAD' });
      response.end();
      return;
    }

    if (url.pathname === '/favicon.ico') {
      response.writeHead(204, securityHeaders());
      response.end();
      return;
    }

    if (url.pathname === '/' || url.pathname === '/index.html') {
      if (url.search) {
        response.writeHead(400, securityHeaders());
        response.end();
        return;
      }
      const token = issueSession();
      response.writeHead(200, {
        ...securityHeaders(),
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Length': String(indexHtml.length),
        'Set-Cookie': COOKIE_NAME + '=' + token +
          '; HttpOnly; SameSite=Strict; Path=/; Max-Age=' + Math.floor(sessionTtlMs / 1000),
        Vary: 'Cookie'
      });
      response.end(request.method === 'HEAD' ? '' : indexHtml);
      return;
    }

    if (!staticFiles.has(url.pathname) && !routes.has(url.pathname)) {
      response.writeHead(404, securityHeaders());
      response.end();
      return;
    }

    if (!sessionValid(request)) {
      send(response, 401, errorEnvelope('SESSION_EXPIRED', 'The local read-only session expired. Reload this page to reopen the Command Deck.'));
      return;
    }

    const staticFile = staticFiles.get(url.pathname);
    if (staticFile) {
      const expectedQuery = staticFile.hostQuery ? '?source=host' : '';
      if (url.search !== expectedQuery) {
        response.writeHead(400, securityHeaders());
        response.end();
        return;
      }
      const body = fs.readFileSync(staticFile.file);
      response.writeHead(200, {
        ...securityHeaders(),
        'Content-Type': staticFile.type,
        'Content-Length': String(body.length)
      });
      response.end(request.method === 'HEAD' ? '' : body);
      return;
    }

    if (url.pathname.startsWith('/bridge/v1/') && request.method !== 'GET') {
      response.writeHead(405, { ...securityHeaders(), Allow: 'GET' });
      response.end();
      return;
    }

    const handler = routes.get(url.pathname);
    if (url.pathname === '/bridge/v1/status') {
      if (url.search) {
        send(response, 400, errorEnvelope('VALIDATION_ERROR', 'Status does not accept query parameters.'));
        return;
      }
      const result = handler();
      send(response, result.status, result.body);
      return;
    }
    if (url.pathname === '/bridge/v1/overview') {
      if (url.search) {
        send(response, 400, errorEnvelope('VALIDATION_ERROR', 'Overview does not accept query parameters.'));
        return;
      }
      const result = handler();
      send(response, result.status, result.body);
      return;
    }

    if (url.pathname === '/bridge/v1/approvals') {
      if (url.search) {
        send(response, 400, errorEnvelope('VALIDATION_ERROR', 'Approval summary does not accept query parameters.'));
        return;
      }
      send(response, 503, errorEnvelope(
        'UNAVAILABLE',
        'Approval details are withheld until immutable revision, payload hash, policy version, expiry and redacted preview are enforced.'
      ));
      return;
    }

    const result = handler(url);
    send(response, result.status, result.body);
  });

  async function start() {
    if (closed) throw new Error('Host bridge has already been closed.');
    if (server.listening) return { origin: actualOrigin, port: server.address().port };
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, host, resolve);
    });
    const address = server.address();
    actualOrigin = 'http://' + host + ':' + address.port;
    return { origin: actualOrigin, port: address.port };
  }

  async function close() {
    if (closed) return;
    closed = true;
    sessions.clear();
    secret.fill(0);
    if (server.listening) {
      await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    }
    db.close();
  }

  function revokeAllSessions() {
    sessions.clear();
  }

  return Object.freeze({
    server,
    start,
    close,
    revokeAllSessions,
    get origin() { return actualOrigin; },
    get databasePath() { return resolvedDbPath; }
  });
}

async function runFromEnvironment() {
  const dbPath = process.env.OBLIVION_HUB_DB;
  const host = process.env.COMMAND_DECK_HOST || '127.0.0.1';
  const port = Number(process.env.COMMAND_DECK_PORT || 4175);
  const bridge = createHostBridge({ dbPath, host, port });
  const result = await bridge.start();
  process.stdout.write(JSON.stringify({
    status: 'READY',
    origin: result.origin,
    mode: 'READ_ONLY_SQLITE',
    databasePathConfigured: true,
    browserCredential: 'HTTP_ONLY_SHORT_LIVED_SESSION',
    allowedRoutes: [
      '/bridge/v1/status',
      '/bridge/v1/overview',
      '/bridge/v1/tasks',
      '/bridge/v1/participants',
      '/bridge/v1/events',
      '/bridge/v1/approvals'
    ]
  }) + '\n');

  let stopping = false;
  const stop = async () => {
    if (stopping) return;
    stopping = true;
    await bridge.close();
    process.exit(0);
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  if (!process.stdin.isTTY) {
    process.stdin.setEncoding('utf8');
    let controlBuffer = '';
    process.stdin.on('data', chunk => {
      controlBuffer += chunk;
      let newline;
      while ((newline = controlBuffer.indexOf(String.fromCharCode(10))) >= 0) {
        const command = controlBuffer.slice(0, newline).trim();
        controlBuffer = controlBuffer.slice(newline + 1);
        if (command === 'STOP') void stop();
      }
      if (controlBuffer.length > 32) controlBuffer = '';
    });
  }
}

const invokedPath = process.argv[1] ? pathToFileURL(path.resolve(process.argv[1])).href : null;
if (invokedPath === import.meta.url) {
  runFromEnvironment().catch(error => {
    process.stderr.write('Command Deck host bridge failed: ' +
      String(error?.message || error).slice(0, 300) + '\n');
    process.exitCode = 1;
  });
}
