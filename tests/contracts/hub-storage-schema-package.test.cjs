'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');

const {
  HubStorageSchemaError,
  getHubStorageMigrationPlan,
  migrateHubStorage,
  verifyHubStorageSchema
} = require('../../packages/hub-storage-schema');

const { createNexusQueue } = require('../../packages/nexus-sqlite-queue');
const { normalizeEnvelope } = require('../../packages/nexus-envelope');

const FIXED_NOW = '2026-12-18T12:00:00.000Z';

function createDatabase() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys=ON;');
  return db;
}

function createNexusEnsureSchema(db, options = {}) {
  const queue = createNexusQueue({
    db,
    normalizeEnvelope,
    clock: () => Date.parse(FIXED_NOW)
  });
  return () => {
    if (options.assertNoOuterTransaction) {
      assert.equal(db.isTransaction, false, 'Nexus package must own its transaction boundary');
    }
    options.before?.(db);
    queue.ensureSchema();
    options.after?.(db);
  };
}

function assertCode(fn, code) {
  assert.throws(fn, error =>
    error instanceof HubStorageSchemaError && error.code === code,
    'Expected HubStorageSchemaError(' + code + ')'
  );
}

function count(db, table) {
  return db.prepare('SELECT COUNT(*) AS count FROM "' + table + '"').get().count;
}

test('migration plan is versioned, checksummed, ordered, and keeps Nexus DDL under the queue package', () => {
  const plan = getHubStorageMigrationPlan();
  assert.deepEqual(plan.map(entry => entry.id), [
    '001-core-v1',
    '002-chronicle-v1',
    '003-nexus-queue-v1',
    '004-director-v1',
    '005-director-audit-v1',
    '006-conversations-v1',
    '007-conduit-audit-v1',
    '008-conduit-audit-message-sent-v1'
  ]);
  assert.equal(plan.length, 8);
  for (const migration of plan) {
    assert.match(migration.checksumSha256, /^[a-f0-9]{64}$/);
    assert.ok(Object.isFrozen(migration));
    assert.ok(Object.isFrozen(migration.expectedObjects));
  }
  assert.equal(plan[2].kind, 'callback');
  assert.equal(plan[2].owner, '@oblivion-control-hub/nexus-sqlite-queue');
  assert.deepEqual(plan[2].expectedObjects, [
    'table:nexus_queue_messages',
    'table:nexus_queue_schema_meta',
    'index:idx_nexus_queue_inbox',
    'index:idx_nexus_queue_task'
  ]);
});

test('fresh in-memory database receives the complete schema with zero private seed rows', () => {
  const db = createDatabase();
  try {
    let nexusCalls = 0;
    const result = migrateHubStorage(db, {
      now: FIXED_NOW,
      ensureNexusQueueSchema: createNexusEnsureSchema(db, {
        assertNoOuterTransaction: true,
        before: () => { nexusCalls += 1; }
      })
    });

    assert.equal(result.status, 'verified');
    assert.equal(result.integrity, 'ok');
    assert.equal(result.foreignKeyViolations, 0);
    assert.equal(result.migrationCount, 8);
    assert.equal(nexusCalls, 1);
    assert.deepEqual(result.applied.map(row => row.result), [
      'applied', 'applied', 'applied', 'applied', 'applied', 'applied', 'applied', 'applied'
    ]);

    for (const table of [
      'projects', 'agents', 'permissions', 'tasks', 'events', 'approvals',
      'governance', 'authority_profiles', 'execution_runs',
      'workspace_capabilities', 'workspace_operation_receipts',
      'task_checkpoints', 'director_message_receipts', 'director_task_progress', 'director_audit_events',
      'conversations', 'conversation_participants', 'conversation_messages', 'conversation_runs'
    ]) {
      assert.equal(count(db, table), 0, table + ' must have no seeded private records');
    }

    assert.equal(count(db, 'director_consumer_state'), 0,
      'Director consumer identity is created only when The Director is explicitly started');
    assert.equal(count(db, 'nexus_queue_schema_meta'), 1,
      'Nexus schema metadata is owned by the Nexus package');
    assert.equal(db.prepare(
      'SELECT schema_version FROM nexus_queue_schema_meta WHERE singleton=1'
    ).get().schema_version, 1);

    const verification = verifyHubStorageSchema(db);
    assert.equal(verification.status, 'verified');
    assert.equal(verification.integrity, 'ok');
    assert.equal(verification.migrations.length, 8);
    assert.ok(verification.objects.includes('table:hub_schema_migrations'));
  } finally {
    db.close();
  }
});

test('conversation schema stores bounded durable messages, participant routes and model-run usage', () => {
  const db = createDatabase();
  try {
    migrateHubStorage(db, {
      now: FIXED_NOW,
      ensureNexusQueueSchema: createNexusEnsureSchema(db)
    });
    db.prepare(
      'INSERT INTO conversations(id,title,status,created_by,created_at,updated_at) VALUES(?,?,?,?,?,?)'
    ).run('conv_test', 'Architecture discussion', 'ACTIVE', 'owner:local', FIXED_NOW, FIXED_NOW);
    db.prepare(
      'INSERT INTO conversation_participants(conversation_id,participant_id,participant_kind,display_name,' +
      'availability,collaboration_level,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)'
    ).run('conv_test', 'model:ollama-local', 'MODEL', 'Qwen local', 'AVAILABLE', 1, FIXED_NOW, FIXED_NOW);
    db.prepare(
      'INSERT INTO conversation_messages(id,conversation_id,sequence,sender_id,sender_kind,message_kind,' +
      'content,status,idempotency_key,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)'
    ).run('cmsg_user_1', 'conv_test', 1, 'owner:local', 'OWNER', 'TEXT',
      'Review the model adapter boundary.', 'COMPLETED', 'idempotency-user-1', FIXED_NOW, FIXED_NOW);
    db.prepare(
      'INSERT INTO conversation_runs(run_id,conversation_id,message_id,provider_id,model_id,route_mode,status,' +
      'started_at,completed_at,latency_ms,input_tokens,output_tokens,retry_count) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)'
    ).run('mrun_1', 'conv_test', 'cmsg_user_1', 'ollama-local', 'qwen3.5:4b',
      'LOCAL_ONLY', 'COMPLETED', FIXED_NOW, FIXED_NOW, 340, 12, 24, 0);

    assert.equal(count(db, 'conversations'), 1);
    assert.equal(count(db, 'conversation_participants'), 1);
    assert.equal(count(db, 'conversation_messages'), 1);
    assert.equal(count(db, 'conversation_runs'), 1);
    assert.equal(db.prepare('SELECT input_tokens+output_tokens AS total FROM conversation_runs WHERE run_id=?').get('mrun_1').total, 36);
    assert.equal(db.prepare('PRAGMA foreign_key_check').all().length, 0);
    assert.throws(() => db.prepare(
      'INSERT INTO conversation_messages(id,conversation_id,sequence,sender_id,sender_kind,message_kind,' +
      'content,status,idempotency_key,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)'
    ).run('cmsg_user_2', 'conv_test', 1, 'owner:local', 'OWNER', 'TEXT',
      'duplicate sequence', 'COMPLETED', 'idempotency-user-2', FIXED_NOW, FIXED_NOW), /UNIQUE constraint failed/);
    assert.throws(() => db.prepare(
      'INSERT INTO conversation_participants(conversation_id,participant_id,participant_kind,display_name,' +
      'availability,collaboration_level,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)'
    ).run('missing-conversation', 'model:qwen', 'MODEL', 'Qwen', 'AVAILABLE', 1, FIXED_NOW, FIXED_NOW),
    /FOREIGN KEY constraint failed/);
  } finally {
    db.close();
  }
});

test('Director audit ledger is independent and rejects updates/deletes', () => {
  const db = createDatabase();
  try {
    migrateHubStorage(db, {
      now: FIXED_NOW,
      ensureNexusQueueSchema: createNexusEnsureSchema(db)
    });
    db.prepare(
      'INSERT INTO director_audit_events(' +
      'event_id,stream_id,sequence,event_type,actor_kind,actor_id,occurred_at,' +
      'source_payload_sha256,previous_event_hash,event_hash,details_json' +
      ') VALUES(?,?,?,?,?,?,?,?,?,?,?)'
    ).run(
      'evt_' + '1'.repeat(24), 'director', 1, 'MESSAGE_TERMINAL', 'DIRECTOR',
      'director-v1', FIXED_NOW, 'a'.repeat(64), null, 'b'.repeat(64), '{"outcome":"EXPIRED"}'
    );
    assert.equal(db.prepare('PRAGMA foreign_key_list(director_audit_events)').all().length, 0);
    assert.throws(() => db.prepare(
      'UPDATE director_audit_events SET actor_id=? WHERE event_id=?'
    ).run('tampered', 'evt_' + '1'.repeat(24)), /DIRECTOR_AUDIT_APPEND_ONLY/);
    assert.throws(() => db.prepare(
      'DELETE FROM director_audit_events WHERE event_id=?'
    ).run('evt_' + '1'.repeat(24)), /DIRECTOR_AUDIT_APPEND_ONLY/);
    assert.throws(() => db.prepare(
      'INSERT OR REPLACE INTO director_audit_events(' +
      'event_id,stream_id,sequence,event_type,actor_kind,actor_id,occurred_at,' +
      'source_payload_sha256,previous_event_hash,event_hash,details_json' +
      ') VALUES(?,?,?,?,?,?,?,?,?,?,?)'
    ).run(
      'evt_' + '1'.repeat(24), 'director', 1, 'MESSAGE_TERMINAL', 'DIRECTOR',
      'replacement', FIXED_NOW, 'c'.repeat(64), null, 'd'.repeat(64), '{"outcome":"EXPIRED"}'
    ), /DIRECTOR_AUDIT_APPEND_ONLY/);
    assert.equal(count(db, 'director_audit_events'), 1);
  } finally {
    db.close();
  }
});

test('audit append-only trigger definitions are verified, not trusted by name alone', () => {
  const db = createDatabase();
  try {
    migrateHubStorage(db, {
      now: FIXED_NOW,
      ensureNexusQueueSchema: createNexusEnsureSchema(db)
    });
    db.exec('DROP TRIGGER trg_director_audit_no_delete;');
    db.exec(
      'CREATE TRIGGER trg_director_audit_no_delete BEFORE DELETE ON director_audit_events ' +
      'BEGIN SELECT 1; END;'
    );
    assertCode(() => verifyHubStorageSchema(db), 'MIGRATION_TRIGGER_DEFINITION_MISMATCH');
  } finally {
    db.close();
  }
});

test('second invocation is idempotent and preserves application data', () => {
  const db = createDatabase();
  try {
    let nexusCalls = 0;
    const callback = createNexusEnsureSchema(db, {
      before: () => { nexusCalls += 1; }
    });
    migrateHubStorage(db, { now: FIXED_NOW, ensureNexusQueueSchema: callback });

    db.prepare(
      'INSERT INTO projects(id,name,kind,path,description,status,created_at) VALUES(?,?,?,?,?,?,?)'
    ).run('synthetic-project', 'Synthetic project', 'test', null, 'test only', 'ACTIVE', FIXED_NOW);

    const second = migrateHubStorage(db, { now: FIXED_NOW, ensureNexusQueueSchema: callback });
    assert.equal(second.status, 'verified');
    assert.deepEqual(second.applied.map(row => row.result), [
      'already-applied', 'already-applied', 'already-applied', 'already-applied',
      'already-applied', 'already-applied', 'already-applied', 'already-applied'
    ]);
    assert.equal(count(db, 'projects'), 1);
    assert.equal(nexusCalls, 1, 'an APPLIED Nexus migration does not rerun its owner callback');
  } finally {
    db.close();
  }
});

test('missing Nexus owner callback is rejected before any database mutation', () => {
  const db = createDatabase();
  try {
    assertCode(() => migrateHubStorage(db), 'NEXUS_QUEUE_SCHEMA_CALLBACK_REQUIRED');
    assert.deepEqual(db.prepare(
      "SELECT name FROM sqlite_master WHERE name NOT LIKE 'sqlite_%'"
    ).all(), []);
  } finally {
    db.close();
  }
});

test('untracked legacy schema is refused before creating a migration ledger or changing data', () => {
  const db = createDatabase();
  try {
    db.exec('CREATE TABLE projects(id TEXT PRIMARY KEY, private_marker TEXT);');
    db.prepare('INSERT INTO projects(id,private_marker) VALUES(?,?)')
      .run('legacy-row', 'preserve-me');

    assertCode(
      () => migrateHubStorage(db, {
        now: FIXED_NOW,
        ensureNexusQueueSchema: createNexusEnsureSchema(db)
      }),
      'UNTRACKED_SCHEMA_OBJECTS_PRESENT'
    );
    assert.equal(objectCount(db, 'hub_schema_migrations'), 0);
    assert.equal(count(db, 'projects'), 1);
    assert.equal(db.prepare('SELECT private_marker FROM projects WHERE id=?').get('legacy-row').private_marker, 'preserve-me');
  } finally {
    db.close();
  }
});

test('a started Nexus migration is reconciled after the owner callback commits but before the ledger is marked applied', () => {
  const db = createDatabase();
  try {
    let firstCall = true;
    const interruptedCallback = createNexusEnsureSchema(db, {
      assertNoOuterTransaction: true,
      after: () => {
        if (firstCall) {
          firstCall = false;
          throw new Error('SIMULATED_OWNER_DIED_AFTER_NEXUS_COMMIT');
        }
      }
    });

    assert.throws(
      () => migrateHubStorage(db, { now: FIXED_NOW, ensureNexusQueueSchema: interruptedCallback }),
      /SIMULATED_OWNER_DIED_AFTER_NEXUS_COMMIT/
    );

    const nexusLedger = db.prepare(
      'SELECT status FROM hub_schema_migrations WHERE migration_id=?'
    ).get('003-nexus-queue-v1');
    assert.equal(nexusLedger.status, 'STARTED');
    assert.equal(objectCount(db, 'nexus_queue_messages', 'table'), 1);
    assert.equal(objectCount(db, 'director_consumer_state', 'table'), 0,
      'Director migration must not run while Nexus reconciliation is pending');

    const resumed = migrateHubStorage(db, {
      now: FIXED_NOW,
      ensureNexusQueueSchema: createNexusEnsureSchema(db, { assertNoOuterTransaction: true })
    });
    assert.equal(resumed.status, 'verified');
    assert.deepEqual(resumed.applied.map(row => row.id), [
      '001-core-v1', '002-chronicle-v1', '003-nexus-queue-v1', '004-director-v1',
      '005-director-audit-v1', '006-conversations-v1', '007-conduit-audit-v1',
      '008-conduit-audit-message-sent-v1'
    ]);
    assert.equal(db.prepare(
      'SELECT status FROM hub_schema_migrations WHERE migration_id=?'
    ).get('003-nexus-queue-v1').status, 'APPLIED');
    assert.equal(count(db, 'director_consumer_state'), 0);
  } finally {
    db.close();
  }
});

test('a partially initialized Nexus schema metadata table is completed on retry', () => {
  const db = createDatabase();
  try {
    assert.throws(
      () => migrateHubStorage(db, {
        now: FIXED_NOW,
        ensureNexusQueueSchema: target => {
          target.exec('CREATE TABLE nexus_queue_schema_meta(singleton INTEGER PRIMARY KEY CHECK(singleton=1),schema_version INTEGER NOT NULL,updated_at TEXT NOT NULL);');
          target.prepare('INSERT INTO nexus_queue_schema_meta(singleton,schema_version,updated_at) VALUES(1,0,?)').run(FIXED_NOW);
          throw new Error('SIMULATED_CRASH_AFTER_NEXUS_META');
        }
      }),
      /SIMULATED_CRASH_AFTER_NEXUS_META/
    );
    assert.equal(db.prepare(
      'SELECT status FROM hub_schema_migrations WHERE migration_id=?'
    ).get('003-nexus-queue-v1').status, 'STARTED');
    assert.equal(objectCount(db, 'nexus_queue_messages', 'table'), 0);

    const result = migrateHubStorage(db, {
      now: FIXED_NOW,
      ensureNexusQueueSchema: createNexusEnsureSchema(db, { assertNoOuterTransaction: true })
    });
    assert.equal(result.status, 'verified');
    assert.equal(db.prepare(
      'SELECT schema_version FROM nexus_queue_schema_meta WHERE singleton=1'
    ).get().schema_version, 1);
  } finally {
    db.close();
  }
});

test('index definition drift is rejected even when the expected index name remains present', () => {
  const db = createDatabase();
  try {
    migrateHubStorage(db, {
      now: FIXED_NOW,
      ensureNexusQueueSchema: createNexusEnsureSchema(db)
    });
    db.exec('DROP INDEX idx_tasks_updated; CREATE INDEX idx_tasks_updated ON tasks(status);');
    assertCode(() => verifyHubStorageSchema(db), 'MIGRATION_INDEX_COLUMNS_MISMATCH');
  } finally {
    db.close();
  }
});

test('migration checksum drift blocks schema verification', () => {
  const db = createDatabase();
  try {
    migrateHubStorage(db, {
      now: FIXED_NOW,
      ensureNexusQueueSchema: createNexusEnsureSchema(db)
    });
    db.prepare(
      'UPDATE hub_schema_migrations SET checksum_sha256=? WHERE migration_id=?'
    ).run('f'.repeat(64), '001-core-v1');

    assertCode(() => verifyHubStorageSchema(db), 'MIGRATION_CHECKSUM_MISMATCH');
  } finally {
    db.close();
  }
});

test('unknown migration IDs block schema verification', () => {
  const db = createDatabase();
  try {
    migrateHubStorage(db, {
      now: FIXED_NOW,
      ensureNexusQueueSchema: createNexusEnsureSchema(db)
    });
    db.prepare(
      'INSERT INTO hub_schema_migrations(migration_id,owner,checksum_sha256,status,started_at,applied_at) ' +
      "VALUES(?,?,?,'APPLIED',?,?)"
    ).run('999-unknown', 'foreign-owner', 'a'.repeat(64), FIXED_NOW, FIXED_NOW);

    assertCode(() => verifyHubStorageSchema(db), 'UNKNOWN_MIGRATION_IDS_PRESENT');
  } finally {
    db.close();
  }
});

test('malformed migration ledger is refused without replacing it', () => {
  const db = createDatabase();
  try {
    db.exec('CREATE TABLE hub_schema_migrations(unexpected TEXT);');
    assertCode(
      () => migrateHubStorage(db, {
        now: FIXED_NOW,
        ensureNexusQueueSchema: createNexusEnsureSchema(db)
      }),
      'MIGRATION_LEDGER_SCHEMA_INVALID'
    );
    assert.deepEqual(db.prepare('PRAGMA table_info(hub_schema_migrations)').all().map(row => row.name), ['unexpected']);
  } finally {
    db.close();
  }
});

test('Nexus schema column drift is refused when it does not match the queue package contract', () => {
  const db = createDatabase();
  try {
    assertCode(() => migrateHubStorage(db, {
      now: FIXED_NOW,
      ensureNexusQueueSchema: target => {
        target.exec('CREATE TABLE nexus_queue_schema_meta(singleton INTEGER PRIMARY KEY,schema_version INTEGER NOT NULL,updated_at TEXT NOT NULL);');
        target.prepare('INSERT INTO nexus_queue_schema_meta(singleton,schema_version,updated_at) VALUES(1,1,?)').run(FIXED_NOW);
        target.exec('CREATE TABLE nexus_queue_messages(message_id TEXT PRIMARY KEY);');
        target.exec('CREATE INDEX idx_nexus_queue_inbox ON nexus_queue_messages(message_id);');
        target.exec('CREATE INDEX idx_nexus_queue_task ON nexus_queue_messages(message_id);');
      }
    }), 'MIGRATION_TABLE_COLUMNS_MISMATCH');
  } finally {
    db.close();
  }
});

test('migration timestamps are validated before the ledger is created', () => {
  const db = createDatabase();
  try {
    assertCode(
      () => migrateHubStorage(db, {
        now: 'not-a-date',
        ensureNexusQueueSchema: createNexusEnsureSchema(db)
      }),
      'MIGRATION_CLOCK_INVALID'
    );
    assert.deepEqual(db.prepare(
      "SELECT name FROM sqlite_master WHERE name NOT LIKE 'sqlite_%'"
    ).all(), []);
  } finally {
    db.close();
  }
});

test('schema remains valid with SQLite foreign-key checks enabled', () => {
  const db = createDatabase();
  try {
    db.exec('PRAGMA foreign_keys=ON;');
    migrateHubStorage(db, {
      now: FIXED_NOW,
      ensureNexusQueueSchema: createNexusEnsureSchema(db)
    });
    assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
    assert.equal(db.prepare('PRAGMA foreign_key_check').all().length, 0);
  } finally {
    db.close();
  }
});

function objectCount(db, name, type = undefined) {
  if (type) {
    return db.prepare('SELECT COUNT(*) AS count FROM sqlite_master WHERE type=? AND name=?').get(type, name).count;
  }
  return db.prepare('SELECT COUNT(*) AS count FROM sqlite_master WHERE name=?').get(name).count;
}

test('package exports every package-owned SQL migration and omits the Nexus-owned callback migration file', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const manifest = require('../../packages/hub-storage-schema/package.json');
  const packageRoot = path.join(__dirname, '../../packages/hub-storage-schema');
  const ownedFiles = [
    '001-core.sql',
    '002-chronicle.sql',
    '004-director.sql',
    '005-director-audit.sql',
    '006-conversations.sql',
    '007-conduit-audit.sql',
    '008-conduit-audit-message-sent.sql'
  ];

  for (const filename of ownedFiles) {
    const subpath = './migrations/' + filename;
    assert.equal(manifest.exports[subpath], subpath, subpath + ' must be exported');
    assert.equal(
      fs.existsSync(path.join(packageRoot, 'migrations', filename)),
      true,
      filename + ' must exist in the package'
    );
  }

  assert.equal(manifest.exports['./migrations/003-nexus-queue.sql'], undefined);
  assert.equal(fs.existsSync(path.join(packageRoot, 'migrations', '003-nexus-queue.sql')), false);
});
