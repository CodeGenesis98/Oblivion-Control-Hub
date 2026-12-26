'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const PACKAGE_VERSION = '0.1.0';
const NEXUS_SCHEMA_VERSION = 1;
const LEDGER_TABLE = 'hub_schema_migrations';

const CORE_OBJECTS = Object.freeze([
  'table:agents',
  'table:approvals',
  'table:authority_profiles',
  'table:events',
  'table:execution_runs',
  'table:governance',
  'table:permissions',
  'table:projects',
  'table:tasks',
  'table:workspace_capabilities',
  'table:workspace_operation_receipts',
  'index:idx_approvals_status',
  'index:idx_events_at',
  'index:idx_runs_task',
  'index:idx_tasks_updated',
  'index:idx_workspace_capabilities',
  'index:idx_workspace_operation_task'
]);

const CHRONICLE_OBJECTS = Object.freeze([
  'table:task_checkpoints',
  'index:idx_task_checkpoints_latest'
]);

const NEXUS_OBJECTS = Object.freeze([
  'table:nexus_queue_messages',
  'table:nexus_queue_schema_meta',
  'index:idx_nexus_queue_inbox',
  'index:idx_nexus_queue_task'
]);

const NEXUS_COLUMNS = Object.freeze([
  'seq', 'message_id', 'schema_version', 'idempotency_key', 'canonical_sha256',
  'conversation_id', 'task_id', 'correlation_id', 'sender', 'recipient',
  'message_type', 'priority', 'created_at', 'expires_at', 'payload_json',
  'status', 'attempts', 'max_attempts', 'available_at', 'claimed_by',
  'claim_token_hash', 'lease_expires_at', 'acknowledged_at', 'last_error',
  'updated_at'
]);

const DIRECTOR_OBJECTS = Object.freeze([
  'table:director_consumer_state',
  'table:director_message_receipts',
  'table:director_task_progress',
  'index:idx_director_receipts_review',
  'index:idx_director_receipts_task',
  'trigger:trg_director_cleanup_task',
  'trigger:trg_director_receipt_cleanup_message'
]);

const DIRECTOR_AUDIT_OBJECTS = Object.freeze([
  'table:director_audit_events',
  'index:idx_director_audit_stream',
  'index:idx_director_audit_task',
  'trigger:trg_director_audit_no_replace',
  'trigger:trg_director_audit_no_update',
  'trigger:trg_director_audit_no_delete'
]);

const CONDUIT_AUDIT_OBJECTS = Object.freeze([
  'table:conduit_audit_events',
  'index:idx_conduit_audit_stream',
  'index:idx_conduit_audit_type',
  'trigger:trg_conduit_audit_no_replace',
  'trigger:trg_conduit_audit_no_update',
  'trigger:trg_conduit_audit_no_delete'
]);

const CONVERSATION_OBJECTS = Object.freeze([
  'table:conversations',
  'table:conversation_participants',
  'table:conversation_messages',
  'table:conversation_runs',
  'index:idx_conversations_updated',
  'index:idx_conversation_participants_availability',
  'index:idx_conversation_messages_sequence',
  'index:idx_conversation_messages_status',
  'index:idx_conversation_runs_message'
]);

const TABLE_COLUMNS = Object.freeze({
  agents: ['id','name','kind','status','description','adapter','created_at'],
  approvals: ['id','agent_id','task_id','project_id','scope','resource','summary','parameters','risk','status','requested_at','decided_at','decision_by','decision_note'],
  authority_profiles: ['agent_id','level','can_delegate','notes','updated_at'],
  events: ['id','at','kind','actor','project_id','task_id','message','metadata'],
  execution_runs: ['id','task_id','adapter_id','adapter_version','status','started_at','completed_at','stdout','stderr','summary','artifacts'],
  governance: ['key','value','updated_at'],
  permissions: ['id','agent_id','scope','effect','resource','note'],
  projects: ['id','name','kind','path','description','status','created_at'],
  tasks: ['id','title','project_id','agent_id','description','status','priority','created_at','updated_at','result'],
  workspace_capabilities: ['id','workspace_id','agent_id','token_hash','scopes','created_at','expires_at','last_used_at','revoked_at','created_by'],
  workspace_operation_receipts: ['idempotency_key','workspace_id','task_id','agent_id','operation','relative_path','payload_hash','expected_hash','status','result_json','created_at','updated_at'],
  task_checkpoints: ['checkpoint_id','task_id','sequence','schema_version','checkpoint_type','phase','resume_policy','idempotency_key','source_run_id','state_json','state_sha256','created_by','created_at'],
  director_consumer_state: ['consumer_id','recipient','last_acked_sequence','processed_count','review_count','status','started_at','last_processed_at','last_heartbeat_at','last_error','updated_at'],
  director_message_receipts: ['consumer_id','message_id','sequence','sender','message_type','task_id','outcome','reason','checkpoint_id','payload_json','processed_at'],
  director_task_progress: ['task_id','project_id','checkpoint_id','checkpoint_sequence','message_sequence','checkpoint_type','phase','resume_policy','state_sha256','state_json','updated_at'],
  director_audit_events: ['event_id','stream_id','sequence','event_type','actor_kind','actor_id','subject_task_id','subject_message_id','subject_checkpoint_id','subject_approval_id','occurred_at','source_payload_sha256','previous_event_hash','event_hash','details_json'],
  conduit_audit_events: ['event_id','stream_id','sequence','event_type','actor_kind','actor_id','subject_conversation_id','subject_message_id','subject_nexus_message_id','occurred_at','previous_event_hash','event_hash','details_json'],
  conversations: ['id','title','status','created_by','created_at','updated_at','archived_at'],
  conversation_participants: ['conversation_id','participant_id','participant_kind','display_name','provider_id','model_id','transport_id','availability','collaboration_level','created_at','updated_at','last_seen_at'],
  conversation_messages: ['id','conversation_id','sequence','sender_id','sender_kind','recipient_id','message_kind','content','status','nexus_message_id','correlation_id','provider_id','model_id','input_tokens','output_tokens','latency_ms','error_code','idempotency_key','created_at','updated_at','delivered_at','completed_at'],
  conversation_runs: ['run_id','conversation_id','message_id','provider_id','model_id','route_mode','status','started_at','completed_at','latency_ms','input_tokens','output_tokens','estimated_cost_microunits','retry_count','error_code'],
  nexus_queue_messages: NEXUS_COLUMNS,
  nexus_queue_schema_meta: ['singleton','schema_version','updated_at']
});

const INDEX_COLUMNS = Object.freeze({
  idx_approvals_status: ['status','requested_at'],
  idx_events_at: ['id'],
  idx_runs_task: ['task_id','started_at'],
  idx_tasks_updated: ['updated_at'],
  idx_workspace_capabilities: ['workspace_id','revoked_at','expires_at'],
  idx_workspace_operation_task: ['task_id','created_at'],
  idx_task_checkpoints_latest: ['task_id','sequence'],
  idx_nexus_queue_inbox: ['recipient','status','available_at','seq'],
  idx_nexus_queue_task: ['task_id','seq'],
  idx_director_receipts_review: ['outcome','sequence'],
  idx_director_receipts_task: ['task_id','sequence'],
  idx_director_audit_stream: ['stream_id','sequence'],
  idx_director_audit_task: ['subject_task_id','sequence'],
  idx_conduit_audit_stream: ['stream_id','sequence'],
  idx_conduit_audit_type: ['event_type','occurred_at'],
  idx_conversations_updated: ['status','updated_at','id'],
  idx_conversation_participants_availability: ['conversation_id','availability','participant_id'],
  idx_conversation_messages_sequence: ['conversation_id','sequence'],
  idx_conversation_messages_status: ['status','updated_at'],
  idx_conversation_runs_message: ['message_id','started_at']
});

const AUDIT_TRIGGER_CONTRACTS = Object.freeze({
  trg_director_audit_no_replace: [
    'BEFORE INSERT ON DIRECTOR_AUDIT_EVENTS',
    'WHEN EXISTS',
    'EVENT_ID=NEW.EVENT_ID',
    'STREAM_ID=NEW.STREAM_ID',
    'SEQUENCE=NEW.SEQUENCE',
    "RAISE(ABORT, 'DIRECTOR_AUDIT_APPEND_ONLY')"
  ],
  trg_director_audit_no_update: [
    'BEFORE UPDATE ON DIRECTOR_AUDIT_EVENTS',
    "RAISE(ABORT, 'DIRECTOR_AUDIT_APPEND_ONLY')"
  ],
  trg_director_audit_no_delete: [
    'BEFORE DELETE ON DIRECTOR_AUDIT_EVENTS',
    "RAISE(ABORT, 'DIRECTOR_AUDIT_APPEND_ONLY')"
  ],
  trg_conduit_audit_no_replace: [
    'BEFORE INSERT ON CONDUIT_AUDIT_EVENTS',
    'WHEN EXISTS',
    'EVENT_ID=NEW.EVENT_ID',
    'STREAM_ID=NEW.STREAM_ID',
    'SEQUENCE=NEW.SEQUENCE',
    "RAISE(ABORT, 'CONDUIT_AUDIT_APPEND_ONLY')"
  ],
  trg_conduit_audit_no_update: [
    'BEFORE UPDATE ON CONDUIT_AUDIT_EVENTS',
    "RAISE(ABORT, 'CONDUIT_AUDIT_APPEND_ONLY')"
  ],
  trg_conduit_audit_no_delete: [
    'BEFORE DELETE ON CONDUIT_AUDIT_EVENTS',
    "RAISE(ABORT, 'CONDUIT_AUDIT_APPEND_ONLY')"
  ]
});

class HubStorageSchemaError extends Error {
  constructor(code, details = undefined) {
    super(code);
    this.name = 'HubStorageSchemaError';
    this.code = code;
    if (details !== undefined) this.details = details;
  }
}

function fail(code, details) {
  throw new HubStorageSchemaError(code, details);
}

function sha256(value) {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

function requireDatabase(db) {
  if (!db || typeof db.exec !== 'function' || typeof db.prepare !== 'function') {
    fail('SQLITE_DATABASE_HANDLE_REQUIRED');
  }
  return db;
}

function readNow(now) {
  const value = now === undefined ? new Date() : (typeof now === 'function' ? now() : now);
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) fail('MIGRATION_CLOCK_INVALID');
  return date.toISOString();
}

function withImmediateTransaction(db, operation) {
  try {
    db.exec('BEGIN IMMEDIATE');
  } catch {
    fail('MIGRATION_TRANSACTION_COULD_NOT_BEGIN');
  }
  try {
    const result = operation();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch {}
    if (error instanceof HubStorageSchemaError) throw error;
    throw error;
  }
}

function readSchemaObjects(db) {
  return db.prepare(
    "SELECT type,name FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type,name"
  ).all().map(row => row.type + ':' + row.name);
}

function objectExists(db, type, name) {
  return !!db.prepare('SELECT 1 FROM sqlite_master WHERE type=? AND name=?').get(type, name);
}

function verifyTableColumns(db, tableName, migrationId) {
  const expected = TABLE_COLUMNS[tableName];
  if (!expected) fail('MIGRATION_TABLE_CONTRACT_MISSING', { migrationId, tableName });
  const actual = db.prepare('PRAGMA table_info("' + tableName + '")').all().map(row => row.name);
  if (actual.length !== expected.length || expected.some((column, index) => actual[index] !== column)) {
    fail('MIGRATION_TABLE_COLUMNS_MISMATCH', { migrationId, tableName, expected, actual });
  }
}

function verifyIndexColumns(db, indexName, migrationId) {
  const expected = INDEX_COLUMNS[indexName];
  if (!expected) fail('MIGRATION_INDEX_CONTRACT_MISSING', { migrationId, indexName });
  const actual = db.prepare('PRAGMA index_info("' + indexName + '")').all().map(row => row.name);
  if (actual.length !== expected.length || expected.some((column, index) => actual[index] !== column)) {
    fail('MIGRATION_INDEX_COLUMNS_MISMATCH', { migrationId, indexName, expected, actual });
  }
}

function verifyAuditTriggerDefinition(db, triggerName, migrationId) {
  const required = AUDIT_TRIGGER_CONTRACTS[triggerName];
  if (!required) fail('MIGRATION_TRIGGER_CONTRACT_MISSING', { migrationId, triggerName });
  const row = db.prepare(
    "SELECT sql FROM sqlite_master WHERE type='trigger' AND name=?"
  ).get(triggerName);
  if (!row || typeof row.sql !== 'string') {
    fail('MIGRATION_TRIGGER_DEFINITION_MISSING', { migrationId, triggerName });
  }
  const normalized = row.sql.replace(/\s+/g, ' ').toUpperCase();
  const missing = required.filter(fragment => !normalized.includes(fragment));
  if (missing.length) {
    fail('MIGRATION_TRIGGER_DEFINITION_MISMATCH', {
      migrationId,
      triggerName,
      missingFragments: missing
    });
  }
}

function expectObjects(db, expected, migrationId) {
  const actual = new Set(readSchemaObjects(db));
  const missing = expected.filter(object => !actual.has(object));
  if (missing.length) {
    fail('MIGRATION_SCHEMA_OBJECTS_MISSING', { migrationId, missing });
  }
  for (const object of expected) {
    const separator = object.indexOf(':');
    const type = object.slice(0, separator);
    const name = object.slice(separator + 1);
    if (type === 'table') verifyTableColumns(db, name, migrationId);
    if (type === 'index') verifyIndexColumns(db, name, migrationId);
    if (type === 'trigger' && AUDIT_TRIGGER_CONTRACTS[name]) {
      verifyAuditTriggerDefinition(db, name, migrationId);
    }
  }
}

function readLedgerColumns(db) {
  return db.prepare('PRAGMA table_info("' + LEDGER_TABLE + '")').all().map(row => row.name);
}

function ensureLedger(db) {
  const ledgerExists = objectExists(db, 'table', LEDGER_TABLE);
  if (objectExists(db, 'view', LEDGER_TABLE) || objectExists(db, 'index', LEDGER_TABLE) ||
      objectExists(db, 'trigger', LEDGER_TABLE)) {
    fail('MIGRATION_LEDGER_OBJECT_TYPE_INVALID');
  }

  if (!ledgerExists) {
    withImmediateTransaction(db, () => {
      const current = readSchemaObjects(db);
      if (current.length) {
        fail('UNTRACKED_SCHEMA_OBJECTS_PRESENT', { objects: current });
      }
      db.exec(
        'CREATE TABLE ' + LEDGER_TABLE + ' (' +
        'migration_id TEXT PRIMARY KEY,' +
        'owner TEXT NOT NULL,' +
        'checksum_sha256 TEXT NOT NULL,' +
        "status TEXT NOT NULL CHECK(status IN ('STARTED','APPLIED'))," +
        'started_at TEXT NOT NULL,' +
        'applied_at TEXT' +
        ')'
      );
    });
    return;
  }

  const expectedColumns = [
    'migration_id', 'owner', 'checksum_sha256', 'status', 'started_at', 'applied_at'
  ];
  const actualColumns = readLedgerColumns(db);
  if (actualColumns.length !== expectedColumns.length ||
      expectedColumns.some((column, index) => actualColumns[index] !== column)) {
    fail('MIGRATION_LEDGER_SCHEMA_INVALID', { actualColumns });
  }

  const rows = db.prepare(
    'SELECT migration_id,owner,checksum_sha256,status,started_at,applied_at FROM ' + LEDGER_TABLE
  ).all();

  if (rows.length === 0) {
    const unexpected = readSchemaObjects(db).filter(object => object !== 'table:' + LEDGER_TABLE);
    if (unexpected.length) {
      fail('UNTRACKED_SCHEMA_OBJECTS_PRESENT', { objects: unexpected });
    }
  }

  for (const row of rows) {
    if (!['STARTED', 'APPLIED'].includes(row.status) ||
        typeof row.migration_id !== 'string' ||
        typeof row.checksum_sha256 !== 'string' ||
        !/^[a-f0-9]{64}$/.test(row.checksum_sha256)) {
      fail('MIGRATION_LEDGER_ROW_INVALID', { migrationId: row.migration_id });
    }
  }
}

function migrationPlan() {
  const readSql = name => {
    const file = path.join(__dirname, 'migrations', name);
    let value;
    try {
      value = fs.readFileSync(file, 'utf8');
    } catch {
      fail('MIGRATION_ASSET_UNAVAILABLE', { fileName: name });
    }
    if (!value.trim()) fail('MIGRATION_ASSET_EMPTY', { fileName: name });
    return value;
  };

  const coreSql = readSql('001-core.sql');
  const chronicleSql = readSql('002-chronicle.sql');
  const directorSql = readSql('004-director.sql');
  const directorAuditSql = readSql('005-director-audit.sql');
  const conversationsSql = readSql('006-conversations.sql');
  const conduitAuditSql = readSql('007-conduit-audit.sql');
  const conduitAuditMessageSentSql = readSql('008-conduit-audit-message-sent.sql');
  const nexusDescriptor = JSON.stringify({
    owner: '@oblivion-control-hub/nexus-sqlite-queue',
    packageVersion: '0.1.0',
    schemaVersion: NEXUS_SCHEMA_VERSION,
    objects: NEXUS_OBJECTS
  });

  return Object.freeze([
    Object.freeze({
      id: '001-core-v1',
      owner: 'oblivion-control-hub/hub-storage-schema',
      kind: 'sql',
      checksumSha256: sha256(coreSql),
      expectedObjects: CORE_OBJECTS,
      sql: coreSql
    }),
    Object.freeze({
      id: '002-chronicle-v1',
      owner: 'oblivion-control-hub/hub-storage-schema',
      kind: 'sql',
      checksumSha256: sha256(chronicleSql),
      expectedObjects: CHRONICLE_OBJECTS,
      sql: chronicleSql
    }),
    Object.freeze({
      id: '003-nexus-queue-v1',
      owner: '@oblivion-control-hub/nexus-sqlite-queue',
      kind: 'callback',
      checksumSha256: sha256(nexusDescriptor),
      expectedObjects: NEXUS_OBJECTS,
      sql: null
    }),
    Object.freeze({
      id: '004-director-v1',
      owner: 'oblivion-control-hub/hub-storage-schema',
      kind: 'sql',
      checksumSha256: sha256(directorSql),
      expectedObjects: DIRECTOR_OBJECTS,
      sql: directorSql
    }),
    Object.freeze({
      id: '005-director-audit-v1',
      owner: 'oblivion-control-hub/hub-storage-schema',
      kind: 'sql',
      checksumSha256: sha256(directorAuditSql),
      expectedObjects: DIRECTOR_AUDIT_OBJECTS,
      sql: directorAuditSql
    }),
    Object.freeze({
      id: '006-conversations-v1',
      owner: 'oblivion-control-hub/hub-storage-schema',
      kind: 'sql',
      checksumSha256: sha256(conversationsSql),
      expectedObjects: CONVERSATION_OBJECTS,
      sql: conversationsSql
    }),
    Object.freeze({
      id: '007-conduit-audit-v1',
      owner: 'oblivion-control-hub/hub-storage-schema',
      kind: 'sql',
      checksumSha256: sha256(conduitAuditSql),
      expectedObjects: CONDUIT_AUDIT_OBJECTS,
      sql: conduitAuditSql
    }),
    Object.freeze({
      id: '008-conduit-audit-message-sent-v1',
      owner: 'oblivion-control-hub/hub-storage-schema',
      kind: 'sql',
      checksumSha256: sha256(conduitAuditMessageSentSql),
      expectedObjects: CONDUIT_AUDIT_OBJECTS,
      sql: conduitAuditMessageSentSql
    })
  ]);
}

function readMigrationRow(db, migrationId) {
  return db.prepare(
    'SELECT migration_id,owner,checksum_sha256,status,started_at,applied_at ' +
    'FROM ' + LEDGER_TABLE + ' WHERE migration_id=?'
  ).get(migrationId) || null;
}

function assertMigrationRow(row, descriptor) {
  if (!row) return null;
  if (row.owner !== descriptor.owner) {
    fail('MIGRATION_OWNER_MISMATCH', { migrationId: descriptor.id });
  }
  if (row.checksum_sha256 !== descriptor.checksumSha256) {
    fail('MIGRATION_CHECKSUM_MISMATCH', {
      migrationId: descriptor.id,
      expected: descriptor.checksumSha256,
      actual: row.checksum_sha256
    });
  }
  if (!['STARTED', 'APPLIED'].includes(row.status)) {
    fail('MIGRATION_STATUS_INVALID', { migrationId: descriptor.id });
  }
  return row;
}

function assertNoUnknownMigrationRows(db, plan) {
  const allowed = new Set(plan.map(entry => entry.id));
  const rows = db.prepare(
    'SELECT migration_id FROM ' + LEDGER_TABLE + ' ORDER BY migration_id'
  ).all();
  const unknown = rows.map(row => row.migration_id).filter(id => !allowed.has(id));
  if (unknown.length) fail('UNKNOWN_MIGRATION_IDS_PRESENT', { migrationIds: unknown });
}

function startMigration(db, descriptor, now) {
  return withImmediateTransaction(db, () => {
    const existing = readMigrationRow(db, descriptor.id);
    assertMigrationRow(existing, descriptor);
    if (existing) return existing.status;
    db.prepare(
      'INSERT INTO ' + LEDGER_TABLE +
      "(migration_id,owner,checksum_sha256,status,started_at,applied_at) " +
      "VALUES(?,?,?,'STARTED',?,NULL)"
    ).run(descriptor.id, descriptor.owner, descriptor.checksumSha256, now);
    return 'STARTED';
  });
}

function markMigrationApplied(db, descriptor, now) {
  withImmediateTransaction(db, () => {
    const row = assertMigrationRow(readMigrationRow(db, descriptor.id), descriptor);
    if (!row) fail('MIGRATION_LEDGER_ROW_MISSING', { migrationId: descriptor.id });
    if (row.status === 'APPLIED') return;
    db.prepare(
      'UPDATE ' + LEDGER_TABLE + " SET status='APPLIED',applied_at=? " +
      "WHERE migration_id=? AND status='STARTED'"
    ).run(now, descriptor.id);
  });
}

function applySqlMigration(db, descriptor, now) {
  const state = startMigration(db, descriptor, now);
  if (state === 'APPLIED') {
    expectObjects(db, descriptor.expectedObjects, descriptor.id);
    return 'already-applied';
  }

  withImmediateTransaction(db, () => {
    const current = assertMigrationRow(readMigrationRow(db, descriptor.id), descriptor);
    if (!current || current.status !== 'STARTED') {
      fail('MIGRATION_START_RECORD_MISSING', { migrationId: descriptor.id });
    }
    db.exec(descriptor.sql);
    expectObjects(db, descriptor.expectedObjects, descriptor.id);
    db.prepare(
      'UPDATE ' + LEDGER_TABLE + " SET status='APPLIED',applied_at=? " +
      "WHERE migration_id=? AND status='STARTED'"
    ).run(now, descriptor.id);
  });
  return 'applied';
}

function verifyNexusQueueSchema(db, descriptor) {
  expectObjects(db, descriptor.expectedObjects, descriptor.id);

  verifyTableColumns(db, 'nexus_queue_schema_meta', descriptor.id);
  const actualColumns = db.prepare('PRAGMA table_info(nexus_queue_messages)').all().map(row => row.name);
  if (actualColumns.length !== NEXUS_COLUMNS.length ||
      NEXUS_COLUMNS.some((column, index) => actualColumns[index] !== column)) {
    fail('NEXUS_QUEUE_SCHEMA_COLUMNS_MISMATCH', {
      expected: NEXUS_COLUMNS,
      actual: actualColumns
    });
  }

  const meta = db.prepare(
    'SELECT schema_version FROM nexus_queue_schema_meta WHERE singleton=1'
  ).get();
  if (!meta || meta.schema_version !== NEXUS_SCHEMA_VERSION) {
    fail('NEXUS_QUEUE_SCHEMA_VERSION_MISMATCH', {
      expected: NEXUS_SCHEMA_VERSION,
      actual: meta ? meta.schema_version : null
    });
  }
}

function applyNexusMigration(db, descriptor, ensureNexusQueueSchema, now) {
  const state = startMigration(db, descriptor, now);
  if (state === 'APPLIED') {
    verifyNexusQueueSchema(db, descriptor);
    return 'already-applied';
  }

  // This callback owns its own SQLite transaction. Never wrap it in a caller transaction.
  ensureNexusQueueSchema(db);
  verifyNexusQueueSchema(db, descriptor);
  markMigrationApplied(db, descriptor, now);
  return 'applied';
}

function summarizeMigration(row) {
  return Object.freeze({
    id: row.migration_id,
    owner: row.owner,
    checksumSha256: row.checksum_sha256,
    status: row.status,
    startedAt: row.started_at,
    appliedAt: row.applied_at
  });
}

function verifyHubStorageSchema(db) {
  requireDatabase(db);
  if (!objectExists(db, 'table', LEDGER_TABLE)) {
    fail('MIGRATION_LEDGER_MISSING');
  }
  ensureLedger(db);
  const plan = migrationPlan();
  assertNoUnknownMigrationRows(db, plan);
  const migrations = [];
  for (const descriptor of plan) {
    const row = assertMigrationRow(readMigrationRow(db, descriptor.id), descriptor);
    if (!row || row.status !== 'APPLIED') {
      fail('HUB_STORAGE_SCHEMA_INCOMPLETE', { migrationId: descriptor.id });
    }
    expectObjects(db, descriptor.expectedObjects, descriptor.id);
    if (descriptor.id === '003-nexus-queue-v1') verifyNexusQueueSchema(db, descriptor);
    migrations.push(summarizeMigration(row));
  }
  const integrity = db.prepare('PRAGMA integrity_check').get();
  const violations = db.prepare('PRAGMA foreign_key_check').all();
  if (!integrity || integrity.integrity_check !== 'ok') fail('HUB_STORAGE_INTEGRITY_CHECK_FAILED');
  if (violations.length) fail('HUB_STORAGE_FOREIGN_KEY_CHECK_FAILED', { count: violations.length });

  return Object.freeze({
    status: 'verified',
    packageVersion: PACKAGE_VERSION,
    schemaVersion: 1,
    integrity: 'ok',
    foreignKeyViolations: 0,
    migrationCount: migrations.length,
    migrations: Object.freeze(migrations),
    objects: Object.freeze(readSchemaObjects(db))
  });
}

/**
 * Apply the first-install Hub storage schema to a fresh database.
 *
 * The caller owns SQLite configuration, path validation, database lifecycle,
 * token storage, listener startup and all runtime integrations. This function
 * performs no path discovery, filesystem writes, network calls or seeding.
 *
 * Nexus queue DDL is applied only through the injected package-owned callback,
 * because that package controls its own transaction boundary.
 */
function migrateHubStorage(db, options = {}) {
  requireDatabase(db);
  const ensureNexusQueueSchema = options.ensureNexusQueueSchema;
  if (typeof ensureNexusQueueSchema !== 'function') {
    fail('NEXUS_QUEUE_SCHEMA_CALLBACK_REQUIRED');
  }
  const now = readNow(options.now);
  const plan = migrationPlan();

  ensureLedger(db);
  assertNoUnknownMigrationRows(db, plan);

  const results = [];
  for (const descriptor of plan) {
    const result = descriptor.kind === 'callback'
      ? applyNexusMigration(db, descriptor, ensureNexusQueueSchema, now)
      : applySqlMigration(db, descriptor, now);
    results.push(Object.freeze({ id: descriptor.id, result }));
  }

  const verified = verifyHubStorageSchema(db);
  return Object.freeze({
    ...verified,
    applied: Object.freeze(results)
  });
}

function getHubStorageMigrationPlan() {
  return Object.freeze(migrationPlan().map(descriptor => Object.freeze({
    id: descriptor.id,
    owner: descriptor.owner,
    kind: descriptor.kind,
    checksumSha256: descriptor.checksumSha256,
    expectedObjects: Object.freeze([...descriptor.expectedObjects])
  })));
}

module.exports = {
  PACKAGE_VERSION,
  NEXUS_SCHEMA_VERSION,
  HubStorageSchemaError,
  getHubStorageMigrationPlan,
  migrateHubStorage,
  verifyHubStorageSchema
};
