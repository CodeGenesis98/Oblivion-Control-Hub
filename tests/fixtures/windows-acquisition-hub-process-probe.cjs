'use strict';

const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

const dbPath = path.resolve(process.env.OBLIVION_HUB_TEST_DB || '');
const liveDbPath = path.resolve(process.env.OBLIVION_HUB_LIVE_DB || '');
const packagesRoot = path.resolve(process.env.OBLIVION_HUB_PACKAGES_ROOT || '');
const mode = process.env.OBLIVION_HUB_TEST_MODE || 'normal';
const timeOffsetMs = Number(process.env.OBLIVION_HUB_TEST_TIME_OFFSET_MS || 0);
const taskId = process.env.OBLIVION_HUB_TEST_TASK_ID || '';
const messageKey = process.env.OBLIVION_HUB_TEST_MESSAGE_KEY || '';
const qaRoot = path.resolve(process.env.OBLIVION_HUB_TEST_QA_ROOT || '');

function fail(code) {
  process.stderr.write(code + '\n');
  process.exit(90);
}

if (!dbPath || !liveDbPath || !packagesRoot || !qaRoot ||
    dbPath.toLowerCase() === liveDbPath.toLowerCase() ||
    !dbPath.toLowerCase().startsWith(qaRoot.toLowerCase() + path.sep) ||
    !packagesRoot.toLowerCase().endsWith(path.join('Public', 'Oblivion-Control-Hub', 'packages').toLowerCase()) ||
    !/^[a-zA-Z0-9_-]{1,120}$/.test(taskId) || !/^[a-f0-9]{64}$/.test(messageKey)) {
  fail('HUB_PROCESS_FIXTURE_ISOLATION_GUARD_FAILED');
}

process.env.OBLIVION_HUB_PACKAGES_ROOT = packagesRoot;
const Nexus = require(path.resolve(process.env.OBLIVION_HUB_RUNTIME_ROOT, 'nexus-message-bus.js'));
const Director = require(path.resolve(process.env.OBLIVION_HUB_RUNTIME_ROOT, 'director-consumer.js'));

const db = new DatabaseSync(dbPath);
const baseNowMs = Date.now() + timeOffsetMs;
const now = () => new Date(baseNowMs).toISOString();

function appendEvent(kind, actor, message, projectId = null, taskId = null, metadata = {}) {
  db.prepare(
    'INSERT INTO events(at,kind,actor,project_id,task_id,message,metadata) VALUES(?,?,?,?,?,?,?)'
  ).run(now(), kind, actor, projectId, taskId, message, JSON.stringify(metadata));
}

try {
  Nexus.ensureSchema(db);
  Director.ensureSchema(db);

  db.prepare(
    'INSERT OR IGNORE INTO tasks(id,title,project_id,agent_id,description,status,priority,created_at,updated_at,result) ' +
    'VALUES(?,?,?,NULL,?,?,?, ?,?,?)'
  ).run(
    taskId,
    'Disposable Acquisition fixture Hub isolation probe',
    'control-hub',
    'QA-only; never dispatched',
    'QUEUED',
    'LOW',
    now(),
    now(),
    ''
  );

  const message = Nexus.enqueue(db, {
    schema_version: 1,
    idempotency_key: messageKey,
    conversation_id: taskId,
    task_id: taskId,
    correlation_id: taskId,
    from: 'acquisition-fixture-fixture',
    to: 'director',
    type: 'SYSTEM_NOTICE',
    priority: 'LOW',
    max_attempts: 3,
    payload: { kind: 'HOST_PROCESS_ISOLATION_PROBE', probe_id: taskId }
  }, now);

  let commitArmed = false;
  if (mode === 'after-commit-before-report') {
    const originalExec = db.exec.bind(db);
    db.exec = function patchedExec(sql) {
      const result = originalExec(sql);
      if (commitArmed && String(sql).trim().toUpperCase() === 'COMMIT') {
        process.exit(74);
      }
      return result;
    };
  }

  const result = Director.processBatch(db, {
    now,
    appendEvent,
    batchSize: 1,
    leaseSeconds: 10,
    beforeAcknowledge() {
      if (mode === 'crash-before-ack') process.exit(73);
      if (mode === 'after-commit-before-report') commitArmed = true;
    }
  });

  if (mode === 'crash-before-ack') fail('EXPECTED_CRASH_BOUNDARY_NOT_REACHED');
  if (mode === 'after-commit-before-report') fail('EXPECTED_POST_COMMIT_CRASH_NOT_REACHED');

  process.stdout.write(JSON.stringify({
    ok: true,
    mode,
    taskId,
    messageId: message.message_id,
    messageSequence: message.sequence,
    result,
    stats: Director.stats(db)
  }) + '\n');
} finally {
  if (mode === 'normal') db.close();
}
