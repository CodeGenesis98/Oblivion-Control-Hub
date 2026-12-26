'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');

const QA_ROOT = process.env.OBLIVION_HUB_ISOLATION_QA_ROOT || '';
const LIVE_DB = process.env.OBLIVION_HUB_ISOLATION_LIVE_DB || '';
const LIVE_RUNTIME = process.env.OBLIVION_HUB_ISOLATION_LIVE_RUNTIME || '';
const PACKAGES_ROOT = process.env.OBLIVION_HUB_ISOLATION_PACKAGES_ROOT || '';
const PROBE = path.join(__dirname, '../fixtures/windows-acquisition-hub-process-probe.cjs');
const BASELINE_DB = process.env.OBLIVION_HUB_ISOLATION_SNAPSHOT_DB || '';
const LIVE_FILE_BASELINE = process.env.OBLIVION_HUB_ISOLATION_LIVE_FILE_BASELINE || '';

function hashFile(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function liveSourceHashes() {
  const baseline = JSON.parse(fs.readFileSync(LIVE_FILE_BASELINE, 'utf8').replace(String.fromCharCode(0xFEFF), ''));
  return baseline.map(item => ({
    name: item.name,
    expected: item.sha256.toLowerCase(),
    actual: hashFile(path.join(path.dirname(LIVE_DB), item.name)).toLowerCase()
  }));
}

function readMetrics(dbPath) {
  const db = new DatabaseSync(dbPath);
  try {
    db.exec('PRAGMA query_only=ON');
    const integrity = db.prepare('PRAGMA integrity_check').get().integrity_check;
    const event = db.prepare(
      'SELECT COUNT(*) AS count,COALESCE(MAX(id),0) AS max_id FROM events'
    ).get();
    const eventSequence = db.prepare(
      "SELECT seq FROM sqlite_sequence WHERE name='events'"
    ).get()?.seq ?? 0;
    const director = db.prepare(
      'SELECT consumer_id,recipient,last_acked_sequence,processed_count,review_count,status ' +
      'FROM director_consumer_state WHERE consumer_id=?'
    ).get('director-v1');
    const queue = db.prepare(
      'SELECT COUNT(*) AS count,COALESCE(MAX(seq),0) AS max_seq FROM nexus_queue_messages'
    ).get();
    const queueSequence = db.prepare(
      "SELECT seq FROM sqlite_sequence WHERE name='nexus_queue_messages'"
    ).get()?.seq ?? 0;
    const receipts = db.prepare(
      'SELECT COUNT(*) AS count FROM director_message_receipts'
    ).get().count;
    const progress = db.prepare(
      'SELECT COUNT(*) AS count FROM director_task_progress'
    ).get().count;
    const checkpoints = db.prepare(
      'SELECT COUNT(*) AS count FROM task_checkpoints'
    ).get().count;
    const sectionProbes = db.prepare(
      "SELECT COUNT(*) AS count FROM events WHERE kind='DIRECTOR_MESSAGE_PROCESSED'"
    ).get().count;
    const queueProbeRows = db.prepare(
      "SELECT COUNT(*) AS count FROM nexus_queue_messages WHERE sender='acquisition-fixture-fixture'"
    ).get().count;
    return {
      integrity,
      events: {
        count: Number(event.count),
        maxId: Number(event.max_id),
        highWater: Number(eventSequence)
      },
      director: {
        consumerId: director.consumer_id,
        recipient: director.recipient,
        cursor: Number(director.last_acked_sequence),
        processed: Number(director.processed_count),
        review: Number(director.review_count),
        status: director.status
      },
      queue: {
        count: Number(queue.count),
        maxSequence: Number(queue.max_seq),
        highWater: Number(queueSequence),
        probeRows: Number(queueProbeRows)
      },
      receipts: Number(receipts),
      progress: Number(progress),
      checkpoints: Number(checkpoints),
      sectionProbeEvents: Number(sectionProbes)
    };
  } finally {
    db.close();
  }
}

function cloneSnapshot(label) {
  const directory = path.join(QA_ROOT, label);
  fs.mkdirSync(directory, { recursive: true });
  const database = path.join(directory, 'fixture.sqlite');
  fs.copyFileSync(BASELINE_DB, database);
  const baselineWal = BASELINE_DB + '-wal';
  const baselineShm = BASELINE_DB + '-shm';
  if (fs.existsSync(baselineWal)) fs.copyFileSync(baselineWal, database + '-wal');
  if (fs.existsSync(baselineShm)) fs.copyFileSync(baselineShm, database + '-shm');
  return { directory, database };
}

function runHubChild(trial, taskId, messageKey, mode, timeOffsetMs = 0) {
  const child = spawnSync(process.execPath, [PROBE], {
    windowsHide: true,
    encoding: 'utf8',
    timeout: 30000,
    env: {
      ...process.env,
      OBLIVION_HUB_TEST_DB: trial.database,
      OBLIVION_HUB_LIVE_DB: LIVE_DB,
      OBLIVION_HUB_PACKAGES_ROOT: PACKAGES_ROOT,
      OBLIVION_HUB_RUNTIME_ROOT: LIVE_RUNTIME,
      OBLIVION_HUB_TEST_QA_ROOT: QA_ROOT,
      OBLIVION_HUB_TEST_MODE: mode,
      OBLIVION_HUB_TEST_TIME_OFFSET_MS: String(timeOffsetMs),
      OBLIVION_HUB_TEST_TASK_ID: taskId,
      OBLIVION_HUB_TEST_MESSAGE_KEY: messageKey
    }
  });
  assert.equal(child.error, undefined, 'Hub child spawn failed: ' + (child.error && child.error.message));
  return {
    status: child.status,
    signal: child.signal,
    stdout: child.stdout || '',
    stderr: child.stderr || ''
  };
}

function sameLiveFiles() {
  const results = liveSourceHashes();
  assert.ok(results.every(item => item.expected === item.actual),
    'The source Hub DB/WAL/SHM bytes changed: ' + JSON.stringify(results));
}

test('disposable Hub Director process crashes roll back or commit atomically while source DB event high-water and Director cursor stay unchanged', {
  skip: process.platform !== 'win32' || !QA_ROOT || !LIVE_DB || !LIVE_RUNTIME || !PACKAGES_ROOT || !BASELINE_DB || !LIVE_FILE_BASELINE
}, async t => {
  const baselineHashSet = liveSourceHashes();
  assert.ok(baselineHashSet.every(item => item.expected === item.actual),
    'Live DB source changed between snapshot and test start.');
  sameLiveFiles();

  const baseline = readMetrics(BASELINE_DB);
  assert.equal(baseline.integrity, 'ok');
  assert.equal(baseline.director.consumerId, 'director-v1');
  assert.equal(baseline.events.highWater, 1544);
  assert.equal(baseline.director.cursor, 223);

  await t.test('abrupt owner death inside Director processing transaction rolls back receipt, ACK, cursor and event; restart replays once', async t => {
    const trial = cloneSnapshot('before-ack-crash');
    const taskId = 'acquisition-fixture-' + crypto.randomBytes(12).toString('hex');
    const messageKey = crypto.createHash('sha256').update(taskId).digest('hex');
    t.after(() => fs.rmSync(trial.directory, { recursive: true, force: true }));

    const crashed = runHubChild(trial, taskId, messageKey, 'crash-before-ack');
    assert.equal(crashed.status, 73, crashed.stdout + crashed.stderr);
    assert.equal(crashed.signal, null);

    const afterCrash = readMetrics(trial.database);
    assert.equal(afterCrash.integrity, 'ok');
    assert.equal(afterCrash.events.count, baseline.events.count);
    assert.equal(afterCrash.events.maxId, baseline.events.maxId);
    assert.equal(afterCrash.events.highWater, baseline.events.highWater);
    assert.equal(afterCrash.director.cursor, baseline.director.cursor);
    assert.equal(afterCrash.director.processed, baseline.director.processed);
    assert.equal(afterCrash.receipts, baseline.receipts);
    assert.equal(afterCrash.progress, baseline.progress);
    assert.equal(afterCrash.checkpoints, baseline.checkpoints);
    assert.equal(afterCrash.sectionProbeEvents, 0);
    assert.equal(afterCrash.queue.probeRows, 1);

    const message = new DatabaseSync(trial.database);
    let status;
    try {
      status = message.prepare(
        'SELECT status,seq FROM nexus_queue_messages WHERE idempotency_key=?'
      ).get(messageKey);
    } finally {
      message.close();
    }
    assert.equal(status.status, 'CLAIMED');

    const replay = runHubChild(trial, taskId, messageKey, 'normal', 20000);
    assert.equal(replay.status, 0, replay.stdout + replay.stderr);
    const afterReplay = readMetrics(trial.database);
    assert.equal(afterReplay.integrity, 'ok');
    assert.equal(afterReplay.events.count, baseline.events.count + 1);
    assert.equal(afterReplay.events.maxId, baseline.events.maxId + 1);
    assert.equal(afterReplay.events.highWater, baseline.events.highWater + 1);
    assert.equal(afterReplay.director.cursor, status.seq);
    assert.equal(afterReplay.director.processed, baseline.director.processed + 1);
    assert.equal(afterReplay.receipts, baseline.receipts + 1);
    assert.equal(afterReplay.sectionProbeEvents, 1);
    assert.equal(afterReplay.queue.probeRows, 1);

    const duplicateReplay = runHubChild(trial, taskId, messageKey, 'normal', 40000);
    assert.equal(duplicateReplay.status, 0, duplicateReplay.stdout + duplicateReplay.stderr);
    const afterDuplicate = readMetrics(trial.database);
    assert.deepEqual(afterDuplicate, afterReplay);
  });

  await t.test('owner death after COMMIT but before response retains one receipt/event/cursor advance and replay is idempotent', async t => {
    const trial = cloneSnapshot('after-commit-crash');
    const taskId = 'acquisition-fixture-' + crypto.randomBytes(12).toString('hex');
    const messageKey = crypto.createHash('sha256').update(taskId).digest('hex');
    t.after(() => fs.rmSync(trial.directory, { recursive: true, force: true }));

    const crashed = runHubChild(trial, taskId, messageKey, 'after-commit-before-report');
    assert.equal(crashed.status, 74, crashed.stdout + crashed.stderr);
    assert.equal(crashed.signal, null);

    const afterCommit = readMetrics(trial.database);
    assert.equal(afterCommit.integrity, 'ok');
    assert.equal(afterCommit.events.count, baseline.events.count + 1);
    assert.equal(afterCommit.events.maxId, baseline.events.maxId + 1);
    assert.equal(afterCommit.events.highWater, baseline.events.highWater + 1);
    assert.equal(afterCommit.director.cursor, baseline.queue.highWater + 1);
    assert.equal(afterCommit.director.processed, baseline.director.processed + 1);
    assert.equal(afterCommit.receipts, baseline.receipts + 1);
    assert.equal(afterCommit.sectionProbeEvents, 1);
    assert.equal(afterCommit.queue.probeRows, 1);

    const replay = runHubChild(trial, taskId, messageKey, 'normal', 20000);
    assert.equal(replay.status, 0, replay.stdout + replay.stderr);
    const afterReplay = readMetrics(trial.database);
    assert.deepEqual(afterReplay, afterCommit);
  });

  sameLiveFiles();
  const afterLive = readMetrics(BASELINE_DB);
  assert.deepEqual(afterLive, baseline);
  assert.ok(liveSourceHashes().every(item => item.expected === item.actual));
});
