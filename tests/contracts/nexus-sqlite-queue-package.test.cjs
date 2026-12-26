'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const { normalizeEnvelope } = require('../../packages/nexus-envelope');
const {
  SCHEMA_VERSION,
  NexusQueueError,
  createNexusQueue,
} = require('../../packages/nexus-sqlite-queue');

function hash(value) {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

function makeHarness(options = {}) {
  const db = options.db || new DatabaseSync(':memory:');
  let milliseconds = options.startAt ?? Date.parse('2026-12-17T00:00:00.000Z');
  const queue = createNexusQueue({
    db,
    normalizeEnvelope,
    clock: () => milliseconds,
    ...(options.randomBytes ? { randomBytes: options.randomBytes } : {}),
  });
  return {
    db,
    queue,
    now: () => milliseconds,
    advance: millisecondsToAdd => { milliseconds += millisecondsToAdd; },
  };
}

function envelope(label, overrides = {}) {
  const base = {
    schema_version: 1,
    idempotency_key: hash('nexus-sqlite-queue|' + label),
    conversation_id: 'task_queue_test',
    task_id: 'task_queue_test',
    correlation_id: 'queue-test-run',
    from: 'chatgpt',
    to: 'director',
    type: 'SYSTEM_NOTICE',
    priority: 'NORMAL',
    max_attempts: 5,
    payload: { label, purpose: 'synthetic queue test' },
  };
  return { ...base, ...overrides };
}

function expectCode(fn, code, statusCode = 400) {
  assert.throws(fn, error =>
    error instanceof NexusQueueError &&
    error.code === code &&
    error.statusCode === statusCode
  );
}

function withQueue(fn, options = {}) {
  const harness = makeHarness(options);
  harness.queue.ensureSchema();
  try {
    fn(harness);
  } finally {
    try { harness.db.close(); } catch {}
  }
}

test('standalone package metadata is dependency-free and schema version is stable', () => {
  const packageJson = require('../../packages/nexus-sqlite-queue/package.json');
  assert.equal(packageJson.name, '@oblivion-control-hub/nexus-sqlite-queue');
  assert.equal(packageJson.version, '0.1.0');
  assert.equal(packageJson.license, 'Apache-2.0');
  assert.deepEqual(packageJson.dependencies, undefined);
  assert.equal(SCHEMA_VERSION, 1);
});

test('the queue module has no filesystem, network, process or SQLite runtime import', () => {
  const source = fs.readFileSync(
    path.join(__dirname, '../../packages/nexus-sqlite-queue/index.cjs'), 'utf8'
  );
  assert.match(source, /require\(['"]node:crypto['"]\)/);
  assert.doesNotMatch(
    source,
    /require\(['"](?:node:)?(?:fs|path|os|http|https|net|tls|dns|dgram|child_process|sqlite|worker_threads)['"]\)/
  );
  assert.doesNotMatch(source, /\bfetch\s*\(/);
  assert.doesNotMatch(source, /\bprocess\.(?:env|kill|cwd|chdir)\b/);
});

test('schema setup is versioned, idempotent and namespaced', () => withQueue(({ db, queue }) => {
  assert.deepEqual(queue.ensureSchema(), { schema_version: 1 });
  assert.deepEqual(queue.ensureSchema(), { schema_version: 1 });
  assert.equal(
    db.prepare('SELECT schema_version FROM nexus_queue_schema_meta WHERE singleton=1').get().schema_version,
    1
  );
  assert.ok(db.prepare(
    "SELECT name FROM sqlite_master WHERE type='table' AND name='nexus_queue_messages'"
  ).get());
  assert.equal(db.prepare(
    "SELECT name FROM sqlite_master WHERE type='table' AND name='nexus_messages'"
  ).get(), undefined, 'the package must not adopt the legacy local table implicitly');
}));

test('future schema versions fail closed', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(
      'CREATE TABLE nexus_queue_schema_meta(singleton INTEGER PRIMARY KEY,schema_version INTEGER NOT NULL,updated_at TEXT NOT NULL);' +
      "INSERT INTO nexus_queue_schema_meta VALUES(1,99,'2026-12-17T00:00:00.000Z');"
    );
    const queue = createNexusQueue({ db, normalizeEnvelope });
    expectCode(() => queue.ensureSchema(), 'NEXUS_QUEUE_SCHEMA_VERSION_UNSUPPORTED', 409);
  } finally {
    db.close();
  }
});

test('schema setup rolls back a failed initial migration and can be retried safely', () => {
  const db = new DatabaseSync(':memory:');
  const queue = createNexusQueue({ db, normalizeEnvelope });
  try {
    db.exec('CREATE TABLE nexus_queue_messages(id INTEGER PRIMARY KEY);');
    assert.throws(() => queue.ensureSchema(), /no such column: recipient/);
    assert.equal(
      db.prepare('SELECT schema_version FROM nexus_queue_schema_meta WHERE singleton=1').get().schema_version,
      0,
      'failed schema creation must not advance the version'
    );
    assert.deepEqual(
      db.prepare('PRAGMA table_info(nexus_queue_messages)').all().map(row => row.name),
      ['id'],
      'the conflicting pre-existing table must remain intact'
    );
    db.exec('DROP TABLE nexus_queue_messages');
    assert.deepEqual(queue.ensureSchema(), { schema_version: 1 });
    assert.equal(
      db.prepare('SELECT schema_version FROM nexus_queue_schema_meta WHERE singleton=1').get().schema_version,
      1
    );
  } finally {
    db.close();
  }
});

test('database and canonical envelope dependencies are mandatory', () => {
  expectCode(() => createNexusQueue({ normalizeEnvelope }), 'NEXUS_QUEUE_DATABASE_HANDLE_REQUIRED');
  expectCode(() => createNexusQueue({ db: {}, normalizeEnvelope }), 'NEXUS_QUEUE_DATABASE_HANDLE_REQUIRED');
  expectCode(() => createNexusQueue({ db: new DatabaseSync(':memory:') }), 'NEXUS_QUEUE_ENVELOPE_NORMALIZER_REQUIRED');
});

test('enqueue stores canonical messages and exact idempotent replay survives clock advancement', () => withQueue(({ queue, advance }) => {
  const input = envelope('idempotent-replay');
  const first = queue.enqueue(input);
  assert.equal(first.status, 'QUEUED');
  assert.equal(first.replayed, false);
  assert.match(first.message_id, /^msg_[a-f0-9]{24}$/);
  assert.ok(first.expires_at);
  advance(60 * 60 * 1000);

  const replay = queue.enqueue(input);
  assert.equal(replay.message_id, first.message_id);
  assert.equal(replay.replayed, true);
  assert.equal(replay.expires_at, first.expires_at);
  assert.equal(queue.stats().total, 1);
}));

test('reusing an idempotency key with changed content or explicit expiry conflicts', () => withQueue(({ queue }) => {
  const firstInput = envelope('idempotency-conflict');
  queue.enqueue(firstInput);
  expectCode(() => queue.enqueue({
    ...firstInput,
    payload: { label: 'changed payload' },
  }), 'NEXUS_IDEMPOTENCY_CONFLICT', 409);
  expectCode(() => queue.enqueue({
    ...firstInput,
    expires_at: '2026-12-19T00:00:00.000Z',
  }), 'NEXUS_IDEMPOTENCY_CONFLICT', 409);
}));

test('the public envelope validator rejects getters without executing them', () => withQueue(({ queue }) => {
  let invoked = false;
  const input = envelope('getter-rejected');
  Object.defineProperty(input.payload, 'danger', {
    enumerable: true,
    get() { invoked = true; return 'should-not-run'; },
  });
  assert.throws(() => queue.enqueue(input), error =>
    error.code === 'NEXUS_PAYLOAD_NON_JSON_PROPERTY'
  );
  assert.equal(invoked, false);
  assert.equal(queue.stats().total, 0);
}));

test('list pagination uses recipient scope and sequence cursor', () => withQueue(({ queue }) => {
  const first = queue.enqueue(envelope('page-1'));
  const second = queue.enqueue(envelope('page-2'));
  const page = queue.list('director', { afterSequence: 0, limit: 1 });
  assert.equal(page.items.length, 1);
  assert.equal(page.items[0].message_id, first.message_id);
  assert.equal(page.next_sequence, first.sequence);
  assert.equal(page.has_more, true);
  const next = queue.list('director', { afterSequence: page.next_sequence, limit: 10 });
  assert.deepEqual(next.items.map(item => item.message_id), [second.message_id]);
  assert.equal(queue.list('other-consumer').items.length, 0);
  expectCode(() => queue.list('bad/recipient'), 'INVALID_NEXUS_RECIPIENT');
  expectCode(() => queue.list('director', { afterSequence: -1 }), 'INVALID_NEXUS_CURSOR');
}));

test('batch claims prioritize only within the batch while claimNext preserves strict recipient sequence', () => withQueue(({ queue }) => {
  const low = queue.enqueue(envelope('fifo-low', { priority: 'LOW' }));
  const high = queue.enqueue(envelope('fifo-high', { priority: 'CRITICAL' }));
  const priorityClaim = queue.claim('director', { limit: 1, leaseSeconds: 30 });
  assert.equal(priorityClaim.length, 1);
  assert.equal(priorityClaim[0].message_id, high.message_id);
  assert.equal(typeof priorityClaim[0].claim_token, 'string');

  const strict = queue.claimNext('director', 0, { leaseSeconds: 30 });
  assert.equal(strict.state, 'CLAIMED');
  assert.equal(strict.message.message_id, low.message_id);
}));

test('ACK is conditional on the exact active claim and composes inside a caller transaction', () => withQueue(({ db, queue }) => {
  const message = queue.enqueue(envelope('atomic-ack'));
  const delivery = queue.claimNext('director', 0, { leaseSeconds: 30 });
  assert.equal(delivery.state, 'CLAIMED');

  db.exec('CREATE TABLE director_test_receipts(message_id TEXT PRIMARY KEY,outcome TEXT NOT NULL)');
  db.exec('BEGIN IMMEDIATE');
  try {
    const ack = queue.acknowledge(
      message.message_id, 'director', delivery.message.claim_token
    );
    db.prepare('INSERT INTO director_test_receipts(message_id,outcome) VALUES(?,?)')
      .run(message.message_id, 'APPLIED');
    assert.equal(ack.status, 'ACKNOWLEDGED');
    db.exec('COMMIT');
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch {}
    throw error;
  }

  assert.equal(db.prepare('SELECT outcome FROM director_test_receipts WHERE message_id=?')
    .get(message.message_id).outcome, 'APPLIED');
  expectCode(() => queue.acknowledge(message.message_id, 'director', delivery.message.claim_token),
    'NEXUS_CLAIM_NOT_ACTIVE', 409);
}));

test('wrong recipient and wrong token cannot acknowledge a message', () => withQueue(({ queue }) => {
  const message = queue.enqueue(envelope('wrong-claim'));
  const delivery = queue.claimNext('director', 0);
  assert.equal(delivery.state, 'CLAIMED');
  expectCode(() => queue.acknowledge(message.message_id, 'other-consumer', delivery.message.claim_token),
    'NEXUS_CLAIM_NOT_ACTIVE', 409);
  expectCode(() => queue.acknowledge(message.message_id, 'director', 'wrong-claim-token'),
    'NEXUS_CLAIM_TOKEN_INVALID', 403);
  assert.equal(queue.list('director').items[0].status, 'CLAIMED');
}));

test('release applies bounded retry backoff and redacts secret-shaped reasons', () => withQueue(({ queue, advance, now }) => {
  const message = queue.enqueue(envelope('release-retry', { max_attempts: 2 }));
  const first = queue.claimNext('director', 0, { leaseSeconds: 30 });
  assert.equal(first.state, 'CLAIMED');
  const released = queue.release(
    message.message_id, 'director', first.message.claim_token,
    ['Bearer ', 'd'.repeat(43)].join('')
  );
  assert.equal(released.status, 'QUEUED');
  assert.equal(released.last_error, 'UNSAFE_RELEASE_REASON_REDACTED');
  assert.ok(Date.parse(released.available_at) > now());
}));

test('dead-letter release reasons remove control characters and stay bounded', () => withQueue(({ queue }) => {
  const message = queue.enqueue(envelope('bounded-release-reason', { max_attempts: 1 }));
  const delivery = queue.claimNext('director', 0);
  assert.equal(delivery.state, 'CLAIMED');
  const released = queue.release(
    message.message_id, 'director', delivery.message.claim_token,
    'diagnostic '.repeat(30) + '\u0000\r\n'
  );
  assert.equal(released.status, 'DEAD_LETTER');
  assert.ok(released.last_error.length <= 160);
  assert.doesNotMatch(released.last_error, /[\u0000-\u001f\u007f]/);
}));

test('retry exhaustion transitions to dead letter', () => withQueue(({ queue, advance }) => {
  const message = queue.enqueue(envelope('dead-letter', { max_attempts: 1 }));
  const first = queue.claimNext('director', 0, { leaseSeconds: 10 });
  assert.equal(first.state, 'CLAIMED');
  advance(11000);
  const next = queue.claimNext('director', 0, { leaseSeconds: 10 });
  assert.equal(next.state, 'TERMINAL');
  assert.equal(next.message.status, 'DEAD_LETTER');
  assert.equal(queue.stats().by_status.DEAD_LETTER, 1);
}));

test('message TTL expiration is terminal and does not issue a claim', () => withQueue(({ queue, advance }) => {
  const expiresAt = new Date(Date.parse('2026-12-17T00:00:00.000Z') + 61000).toISOString();
  const message = queue.enqueue(envelope('ttl-expiry', { expires_at: expiresAt }));
  advance(62000);
  const result = queue.claimNext('director', 0);
  assert.equal(result.state, 'TERMINAL');
  assert.equal(result.message.message_id, message.message_id);
  assert.equal(result.message.status, 'EXPIRED');
}));

test('an expired lease can be reclaimed with a new token and the old token cannot ACK or release it', () => {
  const tempRoot = process.env.OBLIVION_TEST_TMP || os.tmpdir();
  const dir = fs.mkdtempSync(path.join(tempRoot, 'nexus-queue-two-connection-'));
  const file = path.join(dir, 'queue.sqlite');
  const dbA = new DatabaseSync(file);
  const dbB = new DatabaseSync(file);
  let milliseconds = Date.parse('2026-12-17T00:00:00.000Z');
  const create = db => createNexusQueue({
    db, normalizeEnvelope, clock: () => milliseconds,
  });
  const a = create(dbA);
  const b = create(dbB);

  try {
    a.ensureSchema();
    b.ensureSchema();
    const message = a.enqueue(envelope('two-connection-reclaim'));
    const first = a.claimNext('director', 0, { leaseSeconds: 10 });
    assert.equal(first.state, 'CLAIMED');
    const oldToken = first.message.claim_token;

    milliseconds += 11000;
    const second = b.claimNext('director', 0, { leaseSeconds: 30 });
    assert.equal(second.state, 'CLAIMED');
    assert.equal(second.message.message_id, message.message_id);
    assert.equal(second.message.attempts, 2);
    assert.notEqual(second.message.claim_token, oldToken);

    expectCode(() => a.acknowledge(message.message_id, 'director', oldToken),
      'NEXUS_CLAIM_NOT_ACTIVE', 409);
    expectCode(() => a.release(message.message_id, 'director', oldToken, 'STALE_RELEASE'),
      'NEXUS_CLAIM_NOT_ACTIVE', 409);
    const stillClaimed = b.list('director').items[0];
    assert.equal(stillClaimed.status, 'CLAIMED');
    assert.equal(stillClaimed.claimed_by, 'director');

    const ack = b.acknowledge(message.message_id, 'director', second.message.claim_token);
    assert.equal(ack.status, 'ACKNOWLEDGED');
  } finally {
    dbA.close();
    dbB.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('release serializes with a reclaim that wins immediately before its write transaction', () => {
  const dir = fs.mkdtempSync(path.join(process.env.OBLIVION_TEST_TMP || os.tmpdir(), 'nexus-queue-release-race-'));
  const file = path.join(dir, 'queue.sqlite');
  const rawA = new DatabaseSync(file);
  const dbB = new DatabaseSync(file);
  let milliseconds = Date.parse('2026-12-17T00:00:00.000Z');
  const b = createNexusQueue({ db: dbB, normalizeEnvelope, clock: () => milliseconds });
  let raceOnNextBegin = false;
  let interleaved = false;
  let replacement = null;
  const dbA = {
    exec(sql) {
      // The queue uses BEGIN IMMEDIATE. Let the competing connection reclaim
      // before A obtains the write lock; a write cannot interleave once A owns it.
      if (raceOnNextBegin && sql === 'BEGIN IMMEDIATE') {
        raceOnNextBegin = false;
        interleaved = true;
        milliseconds += 11000;
        replacement = b.claimNext('director', 0, { leaseSeconds: 30 });
      }
      return rawA.exec(sql);
    },
    prepare(sql) {
      const statement = rawA.prepare(sql);
      return {
        run(...parameters) { return statement.run(...parameters); },
        all(...parameters) { return statement.all(...parameters); },
        get(...parameters) { return statement.get(...parameters); }
      };
    }
  };
  const a = createNexusQueue({ db: dbA, normalizeEnvelope, clock: () => milliseconds });
  try {
    a.ensureSchema();
    b.ensureSchema();
    const message = a.enqueue(envelope('release-select-update-race'));
    const first = a.claimNext('director', 0, { leaseSeconds: 10 });
    assert.equal(first.state, 'CLAIMED');

    // B wins the lease-reclaim race before A begins release's serialized write.
    raceOnNextBegin = true;
    expectCode(() => a.release(
      message.message_id, 'director', first.message.claim_token, 'STALE_RELEASE'
    ), 'NEXUS_CLAIM_NOT_ACTIVE', 409);
    assert.equal(interleaved, true);
    assert.equal(replacement.state, 'CLAIMED');
    assert.notEqual(replacement.message.claim_token, first.message.claim_token);
    assert.equal(b.list('director').items[0].status, 'CLAIMED');
    assert.equal(b.acknowledge(
      message.message_id, 'director', replacement.message.claim_token
    ).status, 'ACKNOWLEDGED');
  } finally {
    rawA.close();
    dbB.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('statistics never expose plaintext or stored claim-token hashes', () => withQueue(({ queue, db }) => {
  const message = queue.enqueue(envelope('stats-secret'));
  const delivery = queue.claimNext('director', 0);
  assert.equal(delivery.state, 'CLAIMED');
  const row = db.prepare('SELECT claim_token_hash FROM nexus_queue_messages WHERE message_id=?')
    .get(message.message_id);
  assert.equal(typeof row.claim_token_hash, 'string');
  assert.notEqual(row.claim_token_hash, delivery.message.claim_token);
  const stats = queue.stats();
  assert.equal(stats.by_status.CLAIMED, 1);
  assert.equal(JSON.stringify(stats).includes('claim_token'), false);
  assert.equal(JSON.stringify(queue.list('director')).includes('claim_token_hash'), false);
}));

test('enqueue captures the injected clock once', () => {
  const db = new DatabaseSync(':memory:');
  let calls = 0;
  let milliseconds = Date.parse('2026-12-17T00:00:00.000Z');
  const queue = createNexusQueue({
    db,
    normalizeEnvelope,
    clock: () => { calls += 1; milliseconds += calls === 1 ? 0 : 60000; return milliseconds; },
  });
  try {
    queue.ensureSchema();
    queue.enqueue(envelope('single-clock-read'));
    assert.equal(calls, 2, 'one clock read for schema creation and one for the enqueue');
  } finally {
    db.close();
  }
});
