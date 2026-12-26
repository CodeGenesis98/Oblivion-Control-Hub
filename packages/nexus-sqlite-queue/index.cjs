'use strict';

const crypto = require('node:crypto');

const SCHEMA_VERSION = 1;
const STATUSES = Object.freeze(['QUEUED', 'CLAIMED', 'ACKNOWLEDGED', 'DEAD_LETTER', 'EXPIRED']);
const STATUS_SET = new Set(STATUSES);
const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9:_-]{0,79}$/;
const SECRET_ASSIGNMENT_RE = /(?:api[_-]?key|password|passwd|secret|cookie|authorization|access[_-]?token|refresh[_-]?token|private[_-]?key|ssh[_-]?key|credential)\s*[:=]/i;
const BEARER_RE = /\bBearer\s+[A-Za-z0-9._~+/-]{20,}/i;
const PRIVATE_KEY_RE = /-----BEGIN [A-Z ]*PRIVATE KEY-----/i;

class NexusQueueError extends Error {
  constructor(code, statusCode = 400) {
    super(code);
    this.name = 'NexusQueueError';
    this.code = code;
    this.statusCode = statusCode;
  }
}
function fail(code, statusCode = 400) { throw new NexusQueueError(code, statusCode); }

function asTimestamp(value) {
  let milliseconds;
  if (typeof value === 'number') milliseconds = value;
  else if (typeof value === 'string') milliseconds = Date.parse(value);
  else if (value instanceof Date) milliseconds = Date.prototype.getTime.call(value);
  else milliseconds = NaN;
  if (!Number.isFinite(milliseconds)) fail('NEXUS_QUEUE_INVALID_TIME');
  const date = new Date(milliseconds);
  if (!Number.isFinite(date.getTime())) fail('NEXUS_QUEUE_INVALID_TIME');
  return { milliseconds, iso: date.toISOString() };
}
function boundedInteger(value, fallback, min, max, code) {
  const resolved = value === undefined ? fallback : Number(value);
  if (!Number.isSafeInteger(resolved) || resolved < min || resolved > max) fail(code);
  return resolved;
}
function safeRecipient(value) {
  if (typeof value !== 'string' || !NAME_RE.test(value)) fail('INVALID_NEXUS_RECIPIENT');
  return value;
}
function claimTokenHash(token) {
  if (typeof token !== 'string' || token.length < 32 || token.length > 100) {
    fail('NEXUS_CLAIM_TOKEN_INVALID', 403);
  }
  return crypto.createHash('sha256').update(token, 'utf8').digest('hex');
}
function safeReleaseReason(reason) {
  if (typeof reason !== 'string') return 'CONSUMER_RELEASED';
  const value = reason.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 120);
  if (!value) return 'CONSUMER_RELEASED';
  if (SECRET_ASSIGNMENT_RE.test(value) || BEARER_RE.test(value) || PRIVATE_KEY_RE.test(value)) {
    return 'UNSAFE_RELEASE_REASON_REDACTED';
  }
  return value;
}
function copyWithExpiry(input, expiry) {
  const copy = Object.create(null);
  for (const key of Reflect.ownKeys(input)) {
    const descriptor = Object.getOwnPropertyDescriptor(input, key);
    if (!descriptor || !descriptor.enumerable ||
        !Object.prototype.hasOwnProperty.call(descriptor, 'value')) fail('INVALID_NEXUS_ENVELOPE');
    Object.defineProperty(copy, key, {
      value: descriptor.value, enumerable: true, configurable: true, writable: true,
    });
  }
  Object.defineProperty(copy, 'expires_at', {
    value: expiry, enumerable: true, configurable: true, writable: true,
  });
  return copy;
}
function withImmediateTransaction(db, operation) {
  const ownsTransaction = db.isTransaction !== true;
  if (ownsTransaction) db.exec('BEGIN IMMEDIATE');
  try {
    const result = operation();
    if (ownsTransaction) db.exec('COMMIT');
    return result;
  } catch (error) {
    if (ownsTransaction) {
      try { db.exec('ROLLBACK'); } catch {}
    }
    throw error;
  }
}
function view(row, extra = {}) {
  if (!row) return null;
  const result = {
    sequence: row.seq,
    message_id: row.message_id,
    schema_version: row.schema_version,
    idempotency_key: row.idempotency_key,
    conversation_id: row.conversation_id,
    task_id: row.task_id,
    correlation_id: row.correlation_id,
    from: row.sender,
    to: row.recipient,
    type: row.message_type,
    priority: row.priority,
    created_at: row.created_at,
    expires_at: row.expires_at,
    payload: JSON.parse(row.payload_json),
    status: row.status,
    attempts: row.attempts,
    max_attempts: row.max_attempts,
    available_at: row.available_at,
    claimed_by: row.claimed_by,
    lease_expires_at: row.lease_expires_at,
    acknowledged_at: row.acknowledged_at,
    last_error: row.last_error,
  };
  if (extra.claim_token !== undefined) result.claim_token = extra.claim_token;
  if (extra.replayed !== undefined) result.replayed = extra.replayed;
  return result;
}

function createNexusQueue(options = {}) {
  const db = options.db;
  const normalizeEnvelope = options.normalizeEnvelope;
  const clock = options.clock || (() => Date.now());
  const randomBytes = options.randomBytes || crypto.randomBytes;
  const onTransition = options.onTransition === undefined ? null : options.onTransition;
  if (onTransition !== null && typeof onTransition !== 'function') fail('NEXUS_QUEUE_TRANSITION_OBSERVER_INVALID');
  if (!db || typeof db.exec !== 'function' || typeof db.prepare !== 'function') {
    fail('NEXUS_QUEUE_DATABASE_HANDLE_REQUIRED');
  }
  if (typeof normalizeEnvelope !== 'function') fail('NEXUS_QUEUE_ENVELOPE_NORMALIZER_REQUIRED');
  if (typeof clock !== 'function' || typeof randomBytes !== 'function') fail('NEXUS_QUEUE_INVALID_DEPENDENCY');
  const readTime = override => asTimestamp(override === undefined ? clock() : override);

  function notifyTransition(transition) {
    if (!onTransition) return;
    const result = onTransition(Object.freeze({ ...transition }));
    if (result && typeof result.then === 'function') {
      fail('NEXUS_QUEUE_TRANSITION_OBSERVER_MUST_BE_SYNCHRONOUS', 500);
    }
  }

  function makeClaim(row, recipient, now, leaseSeconds) {
    const token = randomBytes(32).toString('base64url');
    if (typeof token !== 'string' || token.length < 32) fail('NEXUS_QUEUE_RANDOM_SOURCE_INVALID');
    const tokenHash = crypto.createHash('sha256').update(token, 'utf8').digest('hex');
    const updated = db.prepare(
      "UPDATE nexus_queue_messages SET status='CLAIMED',attempts=attempts+1,claimed_by=?," +
      'claim_token_hash=?,lease_expires_at=?,updated_at=? ' +
      "WHERE message_id=? AND status='QUEUED' RETURNING *"
    ).get(
      recipient, tokenHash, new Date(now.milliseconds + leaseSeconds * 1000).toISOString(),
      now.iso, row.message_id,
    );
    if (!updated) fail('NEXUS_CLAIM_RACE', 409);
    return view(updated, { claim_token: token });
  }

  function ensureSchema() {
    const now = readTime();
    db.exec(
      'CREATE TABLE IF NOT EXISTS nexus_queue_schema_meta (' +
      'singleton INTEGER PRIMARY KEY CHECK(singleton=1),' +
      'schema_version INTEGER NOT NULL,updated_at TEXT NOT NULL);'
    );
    db.prepare(
      'INSERT OR IGNORE INTO nexus_queue_schema_meta(singleton,schema_version,updated_at) VALUES(1,0,?)'
    ).run(now.iso);
    const meta = db.prepare(
      'SELECT schema_version FROM nexus_queue_schema_meta WHERE singleton=1'
    ).get();
    if (!meta || meta.schema_version > SCHEMA_VERSION) fail('NEXUS_QUEUE_SCHEMA_VERSION_UNSUPPORTED', 409);

    withImmediateTransaction(db, () => {
      db.exec(
        'CREATE TABLE IF NOT EXISTS nexus_queue_messages (' +
        'seq INTEGER PRIMARY KEY AUTOINCREMENT,' +
        'message_id TEXT NOT NULL UNIQUE,' +
        'schema_version INTEGER NOT NULL,' +
        'idempotency_key TEXT NOT NULL UNIQUE,' +
        'canonical_sha256 TEXT NOT NULL,' +
        'conversation_id TEXT NOT NULL,task_id TEXT,correlation_id TEXT,' +
        'sender TEXT NOT NULL,recipient TEXT NOT NULL,message_type TEXT NOT NULL,priority TEXT NOT NULL,' +
        'created_at TEXT NOT NULL,expires_at TEXT NOT NULL,payload_json TEXT NOT NULL,' +
        "status TEXT NOT NULL CHECK(status IN ('QUEUED','CLAIMED','ACKNOWLEDGED','DEAD_LETTER','EXPIRED'))," +
        'attempts INTEGER NOT NULL DEFAULT 0 CHECK(attempts>=0),' +
        'max_attempts INTEGER NOT NULL CHECK(max_attempts BETWEEN 1 AND 10),' +
        'available_at TEXT NOT NULL,claimed_by TEXT,claim_token_hash TEXT,lease_expires_at TEXT,' +
        'acknowledged_at TEXT,last_error TEXT,updated_at TEXT NOT NULL);' +
        'CREATE INDEX IF NOT EXISTS idx_nexus_queue_inbox ON nexus_queue_messages(recipient,status,available_at,seq);' +
        'CREATE INDEX IF NOT EXISTS idx_nexus_queue_task ON nexus_queue_messages(task_id,seq);'
      );
      db.prepare(
        'UPDATE nexus_queue_schema_meta SET schema_version=?,updated_at=? WHERE singleton=1'
      ).run(SCHEMA_VERSION, now.iso);
    });
    return { schema_version: SCHEMA_VERSION };
  }

  function enqueue(input) {
    const now = readTime();
    let normalized = normalizeEnvelope(input, now.milliseconds);
    if (!normalized || typeof normalized.idempotencyKey !== 'string' ||
        typeof normalized.canonicalHash !== 'string' ||
        typeof normalized.payloadJson !== 'string' ||
        typeof normalized.expiresAt !== 'string') fail('NEXUS_QUEUE_NORMALIZER_RESULT_INVALID');
    const expiryDescriptor = Object.getOwnPropertyDescriptor(input, 'expires_at');

    return withImmediateTransaction(db, () => {
      const existing = db.prepare(
        'SELECT * FROM nexus_queue_messages WHERE idempotency_key=?'
      ).get(normalized.idempotencyKey);
      if (existing) {
        if (!expiryDescriptor) {
          normalized = normalizeEnvelope(
            copyWithExpiry(input, existing.expires_at), Date.parse(existing.created_at)
          );
        }
        if (existing.canonical_sha256 !== normalized.canonicalHash) {
          fail('NEXUS_IDEMPOTENCY_CONFLICT', 409);
        }
        return view(existing, { replayed: true });
      }

      const messageId = 'msg_' + randomBytes(12).toString('hex');
      if (!/^msg_[a-f0-9]{24}$/.test(messageId)) fail('NEXUS_QUEUE_RANDOM_SOURCE_INVALID');
      const inserted = db.prepare(
        'INSERT INTO nexus_queue_messages (' +
        'message_id,schema_version,idempotency_key,canonical_sha256,conversation_id,task_id,correlation_id,' +
        'sender,recipient,message_type,priority,created_at,expires_at,payload_json,status,attempts,max_attempts,' +
        'available_at,claimed_by,claim_token_hash,lease_expires_at,acknowledged_at,last_error,updated_at' +
        ') VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) RETURNING *'
      ).get(
        messageId, normalized.schemaVersion, normalized.idempotencyKey, normalized.canonicalHash,
        normalized.conversationId, normalized.taskId, normalized.correlationId,
        normalized.sender, normalized.recipient, normalized.type, normalized.priority,
        now.iso, normalized.expiresAt, normalized.payloadJson, 'QUEUED', 0,
        normalized.maxAttempts, now.iso, null, null, null, null, null, now.iso,
      );
      return view(inserted, { replayed: false });
    });
  }

  function list(recipient, options = {}) {
    safeRecipient(recipient);
    const after = boundedInteger(options.afterSequence, 0, 0, Number.MAX_SAFE_INTEGER, 'INVALID_NEXUS_CURSOR');
    const limit = boundedInteger(options.limit, 30, 1, 100, 'INVALID_NEXUS_LIMIT');
    const status = options.status ?? null;
    if (status !== null && !STATUS_SET.has(status)) fail('INVALID_NEXUS_STATUS');
    const rows = status
      ? db.prepare('SELECT * FROM nexus_queue_messages WHERE recipient=? AND seq>? AND status=? ORDER BY seq LIMIT ?')
        .all(recipient, after, status, limit)
      : db.prepare('SELECT * FROM nexus_queue_messages WHERE recipient=? AND seq>? ORDER BY seq LIMIT ?')
        .all(recipient, after, limit);
    return {
      items: rows.map(row => view(row)),
      next_sequence: rows.length ? rows[rows.length - 1].seq : after,
      has_more: rows.length === limit,
    };
  }

  function claim(recipient, options = {}) {
    safeRecipient(recipient);
    const limit = boundedInteger(options.limit, 5, 1, 20, 'INVALID_NEXUS_CLAIM_LIMIT');
    const leaseSeconds = boundedInteger(options.leaseSeconds, 60, 10, 300, 'INVALID_NEXUS_LEASE');
    const now = readTime();
    return withImmediateTransaction(db, () => {
      const expiredMessages = db.prepare(
        "SELECT message_id,conversation_id,seq,attempts,payload_json FROM nexus_queue_messages " +
        "WHERE recipient=? AND status IN ('QUEUED','CLAIMED') AND expires_at<=?"
      ).all(recipient, now.iso);
      db.prepare(
        "UPDATE nexus_queue_messages SET status='EXPIRED',claimed_by=NULL,claim_token_hash=NULL," +
        "lease_expires_at=NULL,updated_at=? WHERE recipient=? AND status IN ('QUEUED','CLAIMED') AND expires_at<=?"
      ).run(now.iso, recipient, now.iso);
      for (const row of expiredMessages) {
        const payload = JSON.parse(row.payload_json);
        notifyTransition({
          kind: 'MESSAGE_EXPIRED', recipient,
          messageId: row.message_id, conversationId: row.conversation_id,
          conversationMessageId: payload && payload.message_id,
          sequence: row.seq, attempts: row.attempts,
          status: 'EXPIRED', reasonCode: 'MESSAGE_TTL_EXPIRED', at: now.iso
        });
      }
      const expiredClaims = db.prepare(
        "SELECT message_id,conversation_id,seq,attempts,max_attempts,payload_json FROM nexus_queue_messages " +
        "WHERE recipient=? AND status='CLAIMED' AND lease_expires_at<=?"
      ).all(recipient, now.iso);
      for (const row of expiredClaims) {
        const dead = row.attempts >= row.max_attempts;
        db.prepare(
          'UPDATE nexus_queue_messages SET status=?,available_at=?,claimed_by=NULL,claim_token_hash=NULL,' +
          'lease_expires_at=NULL,last_error=?,updated_at=? WHERE message_id=? AND status=\'CLAIMED\''
        ).run(
          dead ? 'DEAD_LETTER' : 'QUEUED', now.iso,
          dead ? 'DELIVERY_ATTEMPTS_EXHAUSTED' : 'CLAIM_LEASE_EXPIRED',
          now.iso, row.message_id,
        );
        const payload = JSON.parse(row.payload_json);
        notifyTransition({
          kind: 'LEASE_EXPIRED', recipient,
          messageId: row.message_id, conversationId: row.conversation_id,
          conversationMessageId: payload && payload.message_id,
          sequence: row.seq, attempts: row.attempts,
          status: dead ? 'DEAD_LETTER' : 'QUEUED',
          reasonCode: 'LEASE_EXPIRED', at: now.iso
        });
      }
      const ready = db.prepare(
        "SELECT * FROM nexus_queue_messages WHERE recipient=? AND status='QUEUED' " +
        'AND available_at<=? AND expires_at>? ' +
        "ORDER BY CASE priority WHEN 'CRITICAL' THEN 0 WHEN 'HIGH' THEN 1 WHEN 'NORMAL' THEN 2 ELSE 3 END,seq LIMIT ?"
      ).all(recipient, now.iso, now.iso, limit);
      const claimed = ready.map(row => makeClaim(row, recipient, now, leaseSeconds));
      for (const item of claimed) {
        notifyTransition({
          kind: 'CLAIMED',
          recipient,
          messageId: item.message_id,
          conversationId: item.conversation_id,
          conversationMessageId: item.payload && item.payload.message_id,
          sequence: item.sequence,
          attempts: item.attempts,
          at: now.iso
        });
      }
      return claimed;
    });
  }

  function claimNext(recipient, afterSequence = 0, options = {}) {
    safeRecipient(recipient);
    const cursor = boundedInteger(Number(afterSequence), 0, 0, Number.MAX_SAFE_INTEGER, 'INVALID_NEXUS_CURSOR');
    const leaseSeconds = boundedInteger(options.leaseSeconds, 60, 10, 300, 'INVALID_NEXUS_LEASE');
    const now = readTime();
    return withImmediateTransaction(db, () => {
      let row = db.prepare(
        'SELECT * FROM nexus_queue_messages WHERE recipient=? AND seq>? ORDER BY seq LIMIT 1'
      ).get(recipient, cursor);
      if (!row) return { state: 'EMPTY', cursor };
      if (['ACKNOWLEDGED', 'DEAD_LETTER', 'EXPIRED'].includes(row.status)) {
        return { state: 'TERMINAL', message: view(row) };
      }
      if (Date.parse(row.expires_at) <= now.milliseconds) {
        db.prepare(
          "UPDATE nexus_queue_messages SET status='EXPIRED',claimed_by=NULL,claim_token_hash=NULL," +
          "lease_expires_at=NULL,last_error=?,updated_at=? WHERE message_id=? AND status IN ('QUEUED','CLAIMED')"
        ).run('MESSAGE_EXPIRED_BEFORE_CONSUMER_PROCESSING', now.iso, row.message_id);
        row = db.prepare('SELECT * FROM nexus_queue_messages WHERE message_id=?').get(row.message_id);
        return { state: 'TERMINAL', message: view(row) };
      }
      if (row.status === 'CLAIMED') {
        if (Date.parse(row.lease_expires_at) > now.milliseconds) {
          return { state: 'BLOCKED', reason: 'ACTIVE_CLAIM_LEASE', sequence: row.seq };
        }
        const exhausted = row.attempts >= row.max_attempts;
        if (exhausted) {
          db.prepare(
            "UPDATE nexus_queue_messages SET status='DEAD_LETTER',claimed_by=NULL,claim_token_hash=NULL," +
            "lease_expires_at=NULL,last_error=?,updated_at=? WHERE message_id=? AND status='CLAIMED'"
          ).run('CONSUMER_CLAIM_LEASE_EXPIRED_ATTEMPTS_EXHAUSTED', now.iso, row.message_id);
          row = db.prepare('SELECT * FROM nexus_queue_messages WHERE message_id=?').get(row.message_id);
          return { state: 'TERMINAL', message: view(row) };
        }
        db.prepare(
          "UPDATE nexus_queue_messages SET status='QUEUED',available_at=?,claimed_by=NULL," +
          "claim_token_hash=NULL,lease_expires_at=NULL,last_error=?,updated_at=? " +
          "WHERE message_id=? AND status='CLAIMED'"
        ).run(now.iso, 'CONSUMER_CLAIM_LEASE_EXPIRED_REQUEUED', now.iso, row.message_id);
        row = db.prepare('SELECT * FROM nexus_queue_messages WHERE message_id=?').get(row.message_id);
      }
      if (row.status !== 'QUEUED') fail('INVALID_NEXUS_DELIVERY_STATE', 409);
      if (Date.parse(row.available_at) > now.milliseconds) {
        return { state: 'DEFERRED', sequence: row.seq, available_at: row.available_at };
      }
      const message = makeClaim(row, recipient, now, leaseSeconds);
      return { state: 'CLAIMED', message };
    });
  }

  function acknowledge(messageId, recipient, token, at) {
    safeRecipient(recipient);
    const now = readTime(at);
    const tokenHash = claimTokenHash(token);
    return withImmediateTransaction(db, () => {
      const row = db.prepare(
        "UPDATE nexus_queue_messages SET status='ACKNOWLEDGED',acknowledged_at=?,claimed_by=NULL," +
        "claim_token_hash=NULL,lease_expires_at=NULL,updated_at=? " +
        "WHERE message_id=? AND status='CLAIMED' AND claimed_by=? AND claim_token_hash=? " +
        'AND lease_expires_at>? RETURNING *'
      ).get(now.iso, now.iso, messageId, recipient, tokenHash, now.iso);
      if (!row) fail('NEXUS_CLAIM_NOT_ACTIVE', 409);
      const payload = JSON.parse(row.payload_json);
      notifyTransition({
        kind: 'ACKNOWLEDGED', recipient, messageId: row.message_id,
        conversationId: row.conversation_id,
        conversationMessageId: payload && payload.message_id,
        attempts: row.attempts, at: now.iso
      });
      return view(row);
    });
  }

  function release(messageId, recipient, token, reason, at) {
    safeRecipient(recipient);
    const now = readTime(at);
    const tokenHash = claimTokenHash(token);
    const safeReason = safeReleaseReason(reason);
    return withImmediateTransaction(db, () => {
      const claimed = db.prepare(
        "SELECT attempts,max_attempts FROM nexus_queue_messages WHERE message_id=? AND status='CLAIMED' " +
        'AND claimed_by=? AND claim_token_hash=? AND lease_expires_at>?'
      ).get(messageId, recipient, tokenHash, now.iso);
      if (!claimed) fail('NEXUS_CLAIM_NOT_ACTIVE', 409);
      const dead = claimed.attempts >= claimed.max_attempts;
      const delay = Math.min(3600, 5 * (2 ** Math.max(0, claimed.attempts - 1)));
      const availableAt = dead ? now.iso : new Date(now.milliseconds + delay * 1000).toISOString();
      const row = db.prepare(
        'UPDATE nexus_queue_messages SET status=?,available_at=?,claimed_by=NULL,claim_token_hash=NULL,' +
        'lease_expires_at=NULL,last_error=?,updated_at=? ' +
        "WHERE message_id=? AND status='CLAIMED' AND claimed_by=? AND claim_token_hash=? " +
        'AND lease_expires_at>? AND attempts=? RETURNING *'
      ).get(
        dead ? 'DEAD_LETTER' : 'QUEUED', availableAt,
        dead ? 'DELIVERY_ATTEMPTS_EXHAUSTED: ' + safeReason : safeReason,
        now.iso, messageId, recipient, tokenHash, now.iso, claimed.attempts,
      );
      if (!row) fail('NEXUS_CLAIM_NOT_ACTIVE', 409);
      const payload = JSON.parse(row.payload_json);
      notifyTransition({
        kind: 'RELEASED', recipient, messageId: row.message_id,
        conversationId: row.conversation_id,
        conversationMessageId: payload && payload.message_id,
        attempts: row.attempts, status: row.status,
        reasonCode: safeReason, at: now.iso
      });
      return view(row);
    });
  }

  function stats(recipient) {
    if (recipient !== undefined) safeRecipient(recipient);
    const rows = recipient === undefined
      ? db.prepare('SELECT status,COUNT(*) AS count FROM nexus_queue_messages GROUP BY status').all()
      : db.prepare('SELECT status,COUNT(*) AS count FROM nexus_queue_messages WHERE recipient=? GROUP BY status').all(recipient);
    const counts = Object.fromEntries(STATUSES.map(status => [status, 0]));
    for (const row of rows) if (STATUS_SET.has(row.status)) counts[row.status] = Number(row.count);
    return { total: Object.values(counts).reduce((sum, count) => sum + count, 0), by_status: counts };
  }

  return Object.freeze({ ensureSchema, enqueue, list, claim, claimNext, acknowledge, release, stats });
}

module.exports = { SCHEMA_VERSION, STATUSES, NexusQueueError, createNexusQueue };
