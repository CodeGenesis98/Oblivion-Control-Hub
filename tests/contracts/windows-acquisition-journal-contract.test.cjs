'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const journalApi = require('../../packages/runtime-config/acquisition-journal.cjs');

const TX_ID = 'a'.repeat(32);
const ROOT_PATH = 'C:\\HubTest\\AcquisitionRoot';
const ROOT_ID = 'volume-guid-01|root-file-id';
const ROOT2_PATH = 'E:\\OblivionTests\\workspace-allowed';
const ROOT2_ID = 'volume-guid-02|workspace-root-id';

function begin() {
  return journalApi.beginAcquisitionJournal({
    txId: TX_ID,
    journalRootIdentity: ROOT_ID,
    allowedRoots: [
      { path: ROOT_PATH, identity: ROOT_ID },
      { path: ROOT2_PATH, identity: ROOT2_ID }
    ],
    createdAtUtc: '2026-12-18T12:00:00.000Z'
  });
}

function intent(records, {
  operationId,
  allowedRootIdentity = ROOT_ID,
  parentIdentity = ROOT_ID,
  parentPath = ROOT_PATH,
  leafName,
  objectType = 'directory',
  eaNonce
}) {
  return journalApi.appendJournalRecord(records, 'CREATE_INTENT', {
    operationId,
    allowedRootIdentity,
    parentIdentity,
    parentPath,
    leafName,
    objectType,
    eaNonce
  });
}

function created(records, operationId, objectIdentity) {
  return journalApi.appendJournalRecord(records, 'CREATE_CREATED', {
    operationId,
    objectIdentity
  });
}

function collision(records, operationId, objectIdentity) {
  return journalApi.appendJournalRecord(records, 'CREATE_COLLISION', {
    operationId,
    objectIdentity
  });
}

function runtimeReady(records, overrides = {}) {
  return journalApi.appendJournalRecord(records, 'RUNTIME_READY', {
    readyAtUtc: '2026-12-18T12:00:30.000Z',
    instanceId: 'hub-test-instance-133',
    databaseSchemaVersion: 1,
    dataRootIdentity: 'volume-guid-01|data-id',
    databaseFileIdentity: 'volume-guid-01|database-id',
    tokenFileIdentity: 'volume-guid-01|token-id',
    workspaceRootIdentities: ['volume-guid-01|workspace-id'],
    tokenSha256: 'f'.repeat(64),
    tokenLengthBytes: 64,
    sqliteIntegrity: 'ok',
    sqliteJournalMode: 'memory',
    sqliteReopenedJournalMode: 'delete',
    databaseReopened: true,
    tokenReadbackVerified: true,
    ...overrides
  });
}

function committed(records) {
  return journalApi.appendJournalRecord(records, 'COMMIT', {
    committedAtUtc: '2026-12-18T12:01:00.000Z',
    instanceId: 'hub-test-instance-133',
    dataRootIdentity: 'volume-guid-01|data-id',
    databaseFileIdentity: 'volume-guid-01|database-id',
    tokenFileIdentity: 'volume-guid-01|token-id',
    workspaceRootIdentities: ['volume-guid-01|workspace-id']
  });
}

function fullPendingJournal() {
  let records = begin();

  records = intent(records, {
    operationId: '1'.repeat(32),
    leafName: 'instances',
    objectType: 'directory',
    eaNonce: 'b'.repeat(32)
  });
  records = created(records, '1'.repeat(32), 'volume-guid-01|instances-id');

  records = intent(records, {
    operationId: '2'.repeat(32),
    parentIdentity: 'volume-guid-01|instances-id',
    parentPath: ROOT_PATH + '\\instances',
    leafName: 'data',
    objectType: 'directory',
    eaNonce: 'c'.repeat(32)
  });
  records = created(records, '2'.repeat(32), 'volume-guid-01|data-id');

  records = intent(records, {
    operationId: '3'.repeat(32),
    parentIdentity: 'volume-guid-01|data-id',
    parentPath: ROOT_PATH + '\\instances\\data',
    leafName: 'hub.sqlite',
    objectType: 'file',
    eaNonce: 'd'.repeat(32)
  });
  records = created(records, '3'.repeat(32), 'volume-guid-01|database-id');

  records = intent(records, {
    operationId: '4'.repeat(32),
    parentIdentity: 'volume-guid-01|data-id',
    parentPath: ROOT_PATH + '\\instances\\data',
    leafName: '.hub-token',
    objectType: 'file',
    eaNonce: 'e'.repeat(32)
  });
  records = created(records, '4'.repeat(32), 'volume-guid-01|token-id');

  records = intent(records, {
    operationId: '5'.repeat(32),
    leafName: 'workspace',
    objectType: 'directory',
    eaNonce: 'f'.repeat(32)
  });
  records = created(records, '5'.repeat(32), 'volume-guid-01|workspace-id');

  return records;
}

function observation(operationId, {
  exists = true,
  parentIdentity,
  objectIdentity,
  eaTxId = TX_ID,
  eaNonce
}) {
  return {
    operationId,
    exists,
    parentIdentity: exists ? parentIdentity : null,
    objectIdentity: exists ? objectIdentity : null,
    eaTxId: exists ? eaTxId : null,
    eaNonce: exists ? eaNonce : null
  };
}

test('creates a deterministic append-only journal and round-trips the canonical JSONL format', () => {
  const records = committed(fullPendingJournal());
  const summary = journalApi.inspectJournal(records);
  const text = journalApi.serializeJournal(records);
  const parsed = journalApi.parseJournalText(text);

  assert.equal(summary.txId, TX_ID);
  assert.equal(summary.state, 'committed');
  assert.equal(summary.operations.length, 5);
  assert.equal(text.endsWith('\n'), true);
  assert.equal(text.includes('\r'), false);
  assert.deepEqual(parsed, records);
  assert.equal(Object.isFrozen(parsed), true);
  assert.equal(Object.isFrozen(parsed[0]), true);
  assert.equal(Object.isFrozen(parsed[0].data), true);
  assert.throws(() => { parsed[0].data.journalRootIdentity = 'replacement'; }, TypeError);
  assert.equal(journalApi.serializeJournal(parsed), text);
});

test('records RUNTIME_READY separately before COMMIT and preserves the readiness evidence in the journal summary', () => {
  const readyRecords = runtimeReady(fullPendingJournal());
  const readySummary = journalApi.inspectJournal(readyRecords);

  assert.equal(readySummary.state, 'pending');
  assert.equal(readySummary.runtimeReady.instanceId, 'hub-test-instance-133');
  assert.equal(readySummary.runtimeReady.databaseSchemaVersion, 1);
  assert.equal(readySummary.runtimeReady.sqliteIntegrity, 'ok');
  assert.equal(readySummary.runtimeReady.sqliteJournalMode, 'memory');
  assert.equal(readySummary.runtimeReady.sqliteReopenedJournalMode, 'delete');
  assert.equal(readySummary.runtimeReady.databaseReopened, true);
  assert.equal(readySummary.runtimeReady.tokenReadbackVerified, true);
  assert.equal(readyRecords.at(-1).type, 'RUNTIME_READY');

  const committedRecords = committed(readyRecords);
  const committedSummary = journalApi.inspectJournal(committedRecords);
  assert.equal(committedSummary.state, 'committed');
  assert.equal(committedSummary.runtimeReady.tokenSha256, 'f'.repeat(64));
  assert.deepEqual(
    journalApi.parseJournalText(journalApi.serializeJournal(committedRecords)),
    committedRecords
  );
});

test('rejects invalid RUNTIME_READY claims and any further mutation before COMMIT', () => {
  const records = fullPendingJournal();

  assert.throws(
    () => runtimeReady(records, { sqliteIntegrity: 'corrupt' }),
    error => error.code === 'RUNTIME_READY_SQLITE_INTEGRITY_REQUIRED'
  );
  assert.throws(
    () => runtimeReady(records, { sqliteJournalMode: 'wal' }),
    error => error.code === 'RUNTIME_READY_SQLITE_JOURNAL_MODE_REQUIRED'
  );
  assert.throws(
    () => runtimeReady(records, { sqliteReopenedJournalMode: 'memory' }),
    error => error.code === 'RUNTIME_READY_SQLITE_REOPEN_JOURNAL_MODE_REQUIRED'
  );
  assert.throws(
    () => runtimeReady(records, { databaseReopened: false }),
    error => error.code === 'RUNTIME_READY_DATABASE_REOPEN_REQUIRED'
  );
  assert.throws(
    () => runtimeReady(records, { tokenLengthBytes: 32 }),
    error => error.code === 'RUNTIME_READY_TOKEN_LENGTH_INVALID'
  );

  const readyRecords = runtimeReady(records);
  assert.throws(
    () => intent(readyRecords, {
      operationId: '9'.repeat(32),
      leafName: 'late-create',
      objectType: 'directory',
      eaNonce: '9'.repeat(32)
    }),
    error => error.code === 'JOURNAL_RECORD_AFTER_RUNTIME_READY'
  );

  assert.throws(
    () => runtimeReady(readyRecords),
    error => error.code === 'JOURNAL_RECORD_AFTER_RUNTIME_READY'
  );
});

test('requires COMMIT to reference the exact targets attested by RUNTIME_READY', () => {
  const readyRecords = runtimeReady(fullPendingJournal());
  assert.throws(
    () => journalApi.appendJournalRecord(readyRecords, 'COMMIT', {
      committedAtUtc: '2026-12-18T12:01:00.000Z',
      instanceId: 'hub-test-instance-133',
      dataRootIdentity: 'volume-guid-01|data-id',
      databaseFileIdentity: 'volume-guid-01|database-id',
      tokenFileIdentity: 'volume-guid-01|token-id',
      workspaceRootIdentities: ['volume-guid-02|different-workspace']
    }),
    error => error.code === 'COMMIT_WORKSPACE_IDENTITY_NOT_TRACKED_DIRECTORY'
  );
});

test('rejects altered record payloads, broken previous hashes and non-monotonic sequence values', () => {
  const records = fullPendingJournal();

  const payloadTamper = records.map(record => ({ ...record }));
  payloadTamper[1] = {
    ...payloadTamper[1],
    data: { ...payloadTamper[1].data, leafName: 'replacement' }
  };
  assert.throws(
    () => journalApi.inspectJournal(payloadTamper),
    error => error.code === 'JOURNAL_RECORD_HASH_INVALID'
  );

  const previousHashTamper = records.map(record => ({ ...record }));
  previousHashTamper[2] = {
    ...previousHashTamper[2],
    prevHash: 'f'.repeat(64)
  };
  assert.throws(
    () => journalApi.inspectJournal(previousHashTamper),
    error => error.code === 'JOURNAL_HASH_CHAIN_BROKEN'
  );

  const sequenceTamper = records.map(record => ({ ...record }));
  sequenceTamper[1] = { ...sequenceTamper[1], seq: 9 };
  assert.throws(
    () => journalApi.inspectJournal(sequenceTamper),
    error => error.code === 'JOURNAL_SEQUENCE_GAP'
  );
});

test('rejects non-canonical or incomplete journal text before recovery can be planned', () => {
  const text = journalApi.serializeJournal(fullPendingJournal());
  assert.throws(
    () => journalApi.parseJournalText(text.slice(0, -1)),
    error => error.code === 'JOURNAL_FINAL_NEWLINE_REQUIRED'
  );
  assert.throws(
    () => journalApi.parseJournalText(text.replace(/\n/g, '\r\n')),
    error => error.code === 'JOURNAL_LF_ONLY'
  );
  assert.throws(
    () => journalApi.parseJournalText(text.replace('\n', '\n\n')),
    error => error.code === 'JOURNAL_EMPTY_LINE'
  );

  const lines = text.trimEnd().split('\n');
  const first = JSON.parse(lines[0]);
  lines[0] = JSON.stringify({
    hash: first.hash,
    prevHash: first.prevHash,
    data: first.data,
    type: first.type,
    seq: first.seq,
    txId: first.txId,
    version: first.version
  });
  assert.throws(
    () => journalApi.parseJournalText(lines.join('\n') + '\n'),
    error => error.code === 'JOURNAL_SERIALIZATION_NOT_CANONICAL'
  );
});

test('supports independent workspace roots while pinning the journal to the data-root anchor', () => {
  let records = fullPendingJournal();
  records = intent(records, {
    operationId: '6'.repeat(32),
    allowedRootIdentity: ROOT2_ID,
    parentIdentity: ROOT2_ID,
    parentPath: ROOT2_PATH,
    leafName: 'workspace-secondary',
    objectType: 'directory',
    eaNonce: '1'.repeat(32)
  });
  records = created(records, '6'.repeat(32), 'volume-guid-02|workspace-secondary-id');
  records = journalApi.appendJournalRecord(records, 'COMMIT', {
    committedAtUtc: '2026-12-18T12:01:00.000Z',
    instanceId: 'hub-test-instance-133',
    dataRootIdentity: 'volume-guid-01|data-id',
    databaseFileIdentity: 'volume-guid-01|database-id',
    tokenFileIdentity: 'volume-guid-01|token-id',
    workspaceRootIdentities: [
      'volume-guid-01|workspace-id',
      'volume-guid-02|workspace-secondary-id'
    ]
  });
  const summary = journalApi.inspectJournal(records);
  assert.equal(summary.state, 'committed');
  assert.equal(summary.journalRootIdentity, ROOT_ID);
  assert.equal(summary.allowedRoots.length, 2);
});

test('rejects a parent identity from another allowed root and rejects overlapping allowed roots', () => {
  assert.throws(
    () => intent(begin(), {
      operationId: '7'.repeat(32),
      allowedRootIdentity: ROOT2_ID,
      parentIdentity: ROOT_ID,
      parentPath: ROOT_PATH,
      leafName: 'wrong-root',
      eaNonce: '2'.repeat(32)
    }),
    error => error.code === 'PARENT_ALLOWED_ROOT_IDENTITY_MISMATCH'
  );

  assert.throws(
    () => journalApi.beginAcquisitionJournal({
      txId: 'b'.repeat(32),
      journalRootIdentity: ROOT_ID,
      allowedRoots: [
        { path: ROOT_PATH, identity: ROOT_ID },
        { path: ROOT_PATH + '\\nested', identity: 'volume-guid-01|nested-root' }
      ],
      createdAtUtc: '2026-12-18T12:00:00.000Z'
    }),
    error => error.code === 'ALLOWED_ROOTS_OVERLAP'
  );
});
test('requires parent identity and parent path to name the same previously verified directory', () => {
  const records = begin();
  assert.throws(
    () => intent(records, {
      operationId: '1'.repeat(32),
      parentIdentity: 'unknown-parent',
      leafName: 'data',
      eaNonce: 'b'.repeat(32)
    }),
    error => error.code === 'UNKNOWN_PARENT_IDENTITY'
  );

  assert.throws(
    () => intent(records, {
      operationId: '1'.repeat(32),
      parentIdentity: ROOT_ID,
      parentPath: ROOT_PATH + '\\elsewhere',
      leafName: 'data',
      eaNonce: 'b'.repeat(32)
    }),
    error => error.code === 'PARENT_PATH_IDENTITY_MISMATCH'
  );

  assert.throws(
    () => intent(records, {
      operationId: '1'.repeat(32),
      parentIdentity: ROOT_ID,
      parentPath: 'C:\\HubTest\\OtherParent',
      leafName: 'data',
      eaNonce: 'b'.repeat(32)
    }),
    error => error.code === 'PARENT_PATH_IDENTITY_MISMATCH'
  );
});

test('rejects duplicate operation IDs, duplicate EA nonces and invalid child names', () => {
  const records = intent(begin(), {
    operationId: '1'.repeat(32),
    leafName: 'instances',
    eaNonce: 'b'.repeat(32)
  });

  assert.throws(
    () => intent(records, {
      operationId: '1'.repeat(32),
      leafName: 'second',
      eaNonce: 'c'.repeat(32)
    }),
    error => error.code === 'DUPLICATE_JOURNAL_OPERATION'
  );

  assert.throws(
    () => intent(records, {
      operationId: '2'.repeat(32),
      leafName: 'second',
      eaNonce: 'b'.repeat(32)
    }),
    error => error.code === 'DUPLICATE_OBJECT_EA_NONCE'
  );

  assert.throws(
    () => intent(begin(), {
      operationId: '3'.repeat(32),
      leafName: '..',
      eaNonce: 'e'.repeat(32)
    }),
    error => error.code === 'INVALID_CHILD_NAME'
  );
});

test('plans owned-object deletion in reverse creation order only when parent, EA and File ID all match', () => {
  const records = fullPendingJournal();
  const observations = [
    observation('1'.repeat(32), {
      parentIdentity: ROOT_ID,
      objectIdentity: 'volume-guid-01|instances-id',
      eaNonce: 'b'.repeat(32)
    }),
    observation('2'.repeat(32), {
      parentIdentity: 'volume-guid-01|instances-id',
      objectIdentity: 'volume-guid-01|data-id',
      eaNonce: 'c'.repeat(32)
    }),
    observation('3'.repeat(32), {
      parentIdentity: 'volume-guid-01|data-id',
      objectIdentity: 'volume-guid-01|database-id',
      eaNonce: 'd'.repeat(32)
    }),
    observation('4'.repeat(32), { parentIdentity: 'volume-guid-01|data-id', objectIdentity: 'volume-guid-01|token-id', eaNonce: 'e'.repeat(32) }),
    observation('5'.repeat(32), { parentIdentity: ROOT_ID, objectIdentity: 'volume-guid-01|workspace-id', eaNonce: 'f'.repeat(32) })
  ];

  const plan = journalApi.buildRecoveryPlan(records, observations);
  assert.equal(plan.state, 'pending');
  assert.equal(plan.blocked, false);
  assert.equal(plan.canApplyWithoutAmbiguity, true);
  assert.deepEqual(
    plan.actions.map(item => item.operationId),
    ['5'.repeat(32), '4'.repeat(32), '3'.repeat(32), '2'.repeat(32), '1'.repeat(32)]
  );
  assert.ok(plan.actions.every(item => item.action === 'delete-owned'));
});

test('recovers the crash window after FILE_CREATE but before the File ID completion record', () => {
  const records = intent(begin(), {
    operationId: '1'.repeat(32),
    leafName: 'data',
    objectType: 'directory',
    eaNonce: 'b'.repeat(32)
  });
  const plan = journalApi.buildRecoveryPlan(records, [
    observation('1'.repeat(32), {
      parentIdentity: ROOT_ID,
      objectIdentity: 'volume-guid-01|created-before-track',
      eaNonce: 'b'.repeat(32)
    })
  ]);

  assert.equal(plan.blocked, false);
  assert.equal(plan.actions.length, 1);
  assert.equal(plan.actions[0].action, 'delete-owned');
  assert.equal(plan.actions[0].reason, 'PENDING_CREATE_EA_AND_PARENT_MATCH');
});

test('treats a missing target as already absent without inventing a deletion', () => {
  const records = intent(begin(), {
    operationId: '1'.repeat(32),
    leafName: 'data',
    objectType: 'directory',
    eaNonce: 'b'.repeat(32)
  });
  const plan = journalApi.buildRecoveryPlan(records, [
    observation('1'.repeat(32), { exists: false })
  ]);

  assert.equal(plan.blocked, false);
  assert.deepEqual(plan.actions, []);
  assert.equal(plan.entries[0].action, 'already-absent');
});

test('fails closed and suppresses every deletion if any parent, EA or File ID differs', () => {
  const records = fullPendingJournal();
  const good = observation('1'.repeat(32), {
    parentIdentity: ROOT_ID,
    objectIdentity: 'volume-guid-01|instances-id',
    eaNonce: 'b'.repeat(32)
  });
  const bad = observation('2'.repeat(32), {
    parentIdentity: 'volume-guid-01|instances-id',
    objectIdentity: 'volume-guid-01|replacement-data-id',
    eaNonce: 'c'.repeat(32)
  });
  const plan = journalApi.buildRecoveryPlan(records, [good, bad, observation('3'.repeat(32), { exists: false }), observation('4'.repeat(32), { exists: false }), observation('5'.repeat(32), { exists: false })]);

  assert.equal(plan.blocked, true);
  assert.deepEqual(plan.actions, []);
  assert.ok(plan.entries.some(item =>
    item.operationId === '2'.repeat(32) &&
    item.action === 'preserve-blocked' &&
    item.reason === 'OBJECT_IDENTITY_CHANGED'
  ));

  const wrongMarker = journalApi.buildRecoveryPlan(records, [
    observation('1'.repeat(32), {
      parentIdentity: ROOT_ID,
      objectIdentity: 'volume-guid-01|instances-id',
      eaNonce: 'b'.repeat(32)
    }),
    observation('2'.repeat(32), {
      parentIdentity: 'volume-guid-01|instances-id',
      objectIdentity: 'volume-guid-01|data-id',
      eaNonce: 'f'.repeat(32)
    }),
    observation('3'.repeat(32), { exists: false }),
    observation('4'.repeat(32), { exists: false }),
    observation('5'.repeat(32), { exists: false })
  ]);
  assert.equal(wrongMarker.blocked, true);
  assert.deepEqual(wrongMarker.actions, []);
  assert.ok(wrongMarker.entries.some(item => item.reason === 'OBJECT_EA_MARKER_MISMATCH'));

  const wrongParent = journalApi.buildRecoveryPlan(records, [
    observation('1'.repeat(32), {
      parentIdentity: 'replacement-root-id',
      objectIdentity: 'volume-guid-01|instances-id',
      eaNonce: 'b'.repeat(32)
    }),
    observation('2'.repeat(32), { exists: false }),
    observation('3'.repeat(32), { exists: false }),
    observation('4'.repeat(32), { exists: false }),
    observation('5'.repeat(32), { exists: false })
  ]);
  assert.equal(wrongParent.blocked, true);
  assert.deepEqual(wrongParent.actions, []);
  const parentBlocked = wrongParent.entries.find(item => item.operationId === '1'.repeat(32));
  assert.equal(parentBlocked.reason, 'PARENT_IDENTITY_CHANGED');
});

test('requires complete recovery observations and never assumes an omitted path is absent', () => {
  const records = fullPendingJournal();
  const incomplete = [
    observation('1'.repeat(32), {
      parentIdentity: ROOT_ID,
      objectIdentity: 'volume-guid-01|instances-id',
      eaNonce: 'b'.repeat(32)
    })
  ];
  assert.throws(
    () => journalApi.buildRecoveryPlan(records, incomplete),
    error => error.code === 'RECOVERY_OBSERVATION_REQUIRED'
  );
});
test('rejects recovery observation getters and augmented observation arrays without invoking accessors', () => {
  const records = intent(begin(), {
    operationId: '1'.repeat(32),
    leafName: 'data',
    objectType: 'directory',
    eaNonce: 'b'.repeat(32)
  });
  let getterCalls = 0;
  const unsafe = observation('1'.repeat(32), {
    parentIdentity: ROOT_ID,
    objectIdentity: 'volume-guid-01|data-id',
    eaNonce: 'b'.repeat(32)
  });
  Object.defineProperty(unsafe, 'parentIdentity', {
    enumerable: true,
    get() { getterCalls += 1; return ROOT_ID; }
  });
  assert.throws(
    () => journalApi.buildRecoveryPlan(records, [unsafe]),
    error => error.code === 'INVALID_RECOVERY_OBSERVATION_ACCESSOR'
  );
  assert.equal(getterCalls, 0);

  const augmented = [observation('1'.repeat(32), {
    parentIdentity: ROOT_ID,
    objectIdentity: 'volume-guid-01|data-id',
    eaNonce: 'b'.repeat(32)
  })];
  augmented.extra = 'not-allowed';
  assert.throws(
    () => journalApi.buildRecoveryPlan(records, augmented),
    error => error.code === 'INVALID_RECOVERY_OBSERVATIONS'
  );
});

test('COMMIT binds the exact DB, token, data-root and workspace identities and path roles', () => {
  const records = fullPendingJournal();
  const wrongDatabase = {
    committedAtUtc: '2026-12-18T12:01:00.000Z',
    instanceId: 'hub-test-instance-133',
    dataRootIdentity: 'volume-guid-01|data-id',
    databaseFileIdentity: 'volume-guid-01|workspace-id',
    tokenFileIdentity: 'volume-guid-01|token-id',
    workspaceRootIdentities: ['volume-guid-01|workspace-id']
  };
  assert.throws(
    () => journalApi.appendJournalRecord(records, 'COMMIT', wrongDatabase),
    error => error.code === 'COMMIT_DATABASE_IDENTITY_NOT_TRACKED_FILE'
  );

  const overlappingWorkspace = {
    committedAtUtc: '2026-12-18T12:01:00.000Z',
    instanceId: 'hub-test-instance-133',
    dataRootIdentity: 'volume-guid-01|data-id',
    databaseFileIdentity: 'volume-guid-01|database-id',
    tokenFileIdentity: 'volume-guid-01|token-id',
    workspaceRootIdentities: ['volume-guid-01|instances-id']
  };
  assert.throws(
    () => journalApi.appendJournalRecord(records, 'COMMIT', overlappingWorkspace),
    error => error.code === 'COMMIT_WORKSPACE_PATH_OVERLAP'
  );
});
test('preserves collision-opened pre-existing objects and blocks if their identity changes', () => {
  const records = collision(intent(begin(), {
    operationId: '1'.repeat(32),
    leafName: 'existing-token',
    objectType: 'file',
    eaNonce: 'b'.repeat(32)
  }), '1'.repeat(32), 'volume-guid-01|preexisting-token-id');

  const preserved = journalApi.buildRecoveryPlan(records, [
    observation('1'.repeat(32), {
      parentIdentity: ROOT_ID,
      objectIdentity: 'volume-guid-01|preexisting-token-id',
      eaTxId: null,
      eaNonce: null
    })
  ]);
  assert.equal(preserved.blocked, false);
  assert.deepEqual(preserved.actions, []);
  assert.equal(preserved.entries[0].action, 'preserve-existing');

  const replaced = journalApi.buildRecoveryPlan(records, [
    observation('1'.repeat(32), {
      parentIdentity: ROOT_ID,
      objectIdentity: 'volume-guid-01|replacement-token-id',
      eaTxId: null,
      eaNonce: null
    })
  ]);
  assert.equal(replaced.blocked, true);
  assert.deepEqual(replaced.actions, []);
  assert.equal(replaced.entries[0].action, 'preserve-blocked');
});

test('a committed journal never proposes cleanup even when observed EA markers are present', () => {
  const records = committed(fullPendingJournal());
  const plan = journalApi.buildRecoveryPlan(records, [
    observation('1'.repeat(32), {
      parentIdentity: ROOT_ID,
      objectIdentity: 'volume-guid-01|instances-id',
      eaNonce: 'b'.repeat(32)
    })
  ]);

  assert.equal(plan.state, 'committed');
  assert.equal(plan.blocked, false);
  assert.deepEqual(plan.actions, []);
  assert.ok(plan.entries.every(item => item.action === 'preserve-committed'));
});

test('rejects incomplete commit, appends after commit and observations for unknown operations', () => {
  const pending = intent(begin(), {
    operationId: '1'.repeat(32),
    leafName: 'data',
    eaNonce: 'b'.repeat(32)
  });
  assert.throws(
    () => committed(pending),
    error => error.code === 'JOURNAL_COMMIT_WITH_PENDING_CREATE'
  );

  const done = committed(fullPendingJournal());
  assert.throws(
    () => intent(done, {
      operationId: '2'.repeat(32),
      leafName: 'other',
      eaNonce: 'c'.repeat(32)
    }),
    error => error.code === 'JOURNAL_ALREADY_COMMITTED'
  );
  assert.throws(
    () => journalApi.buildRecoveryPlan(done, [
      observation('f'.repeat(32), { exists: false })
    ]),
    error => error.code === 'OBSERVATION_FOR_UNKNOWN_OPERATION'
  );
});


test('RECOVERY_COMPLETE seals a rolled-back journal and makes later observation a no-op', () => {
  const pending = fullPendingJournal();
  const summary = journalApi.inspectJournal(pending);
  const completed = journalApi.appendJournalRecord(pending, 'RECOVERY_COMPLETE', {
    completedAtUtc: '2026-12-18T12:05:00.000Z',
    outcome: 'rolled-back',
    operationResults: summary.operations.map(operation => ({
      operationId: operation.operationId,
      status: 'deleted',
      objectIdentity: operation.objectIdentity
    }))
  });
  const state = journalApi.inspectJournal(completed);
  const plan = journalApi.buildRecoveryPlan(completed, []);

  assert.equal(state.state, 'recovered');
  assert.equal(state.recoveryComplete.outcome, 'rolled-back');
  assert.equal(state.recoveryComplete.operationResults.length, summary.operations.length);
  assert.equal(completed.at(-1).type, 'RECOVERY_COMPLETE');
  assert.equal(journalApi.parseJournalText(journalApi.serializeJournal(completed)).at(-1).type, 'RECOVERY_COMPLETE');
  assert.equal(plan.state, 'recovered');
  assert.equal(plan.blocked, false);
  assert.deepEqual(plan.actions, []);
  assert.ok(plan.entries.every(item => item.action === 'already-absent'));
  assert.throws(
    () => journalApi.appendJournalRecord(completed, 'RECOVERY_COMPLETE', {
      completedAtUtc: '2026-12-18T12:06:00.000Z',
      outcome: 'rolled-back',
      operationResults: []
    }),
    error => error.code === 'JOURNAL_ALREADY_TERMINAL'
  );
  assert.throws(
    () => journalApi.appendJournalRecord(completed, 'CREATE_INTENT', {
      operationId: '9'.repeat(32),
      allowedRootIdentity: ROOT_ID,
      parentIdentity: ROOT_ID,
      parentPath: ROOT_PATH,
      leafName: 'late-create',
      objectType: 'directory',
      eaNonce: '8'.repeat(32)
    }),
    error => error.code === 'JOURNAL_ALREADY_TERMINAL'
  );
});

test('RECOVERY_COMPLETE can be appended after COMMIT only to record preservation, never cleanup', () => {
  const committedJournal = committed(fullPendingJournal());
  const summary = journalApi.inspectJournal(committedJournal);
  const completed = journalApi.appendJournalRecord(committedJournal, 'RECOVERY_COMPLETE', {
    completedAtUtc: '2026-12-18T12:05:00.000Z',
    outcome: 'committed-preserved',
    operationResults: summary.operations.map(operation => ({
      operationId: operation.operationId,
      status: 'preserved-committed',
      objectIdentity: operation.objectIdentity
    }))
  });
  const state = journalApi.inspectJournal(completed);
  const plan = journalApi.buildRecoveryPlan(completed, []);

  assert.equal(state.state, 'committed');
  assert.equal(state.recoveryComplete.outcome, 'committed-preserved');
  assert.equal(plan.state, 'committed');
  assert.deepEqual(plan.actions, []);
  assert.ok(plan.entries.every(item => item.action === 'preserve-committed'));
  assert.throws(
    () => journalApi.appendJournalRecord(completed, 'RECOVERY_COMPLETE', {
      completedAtUtc: '2026-12-18T12:06:00.000Z',
      outcome: 'committed-preserved',
      operationResults: summary.operations.map(operation => ({
        operationId: operation.operationId,
        status: 'preserved-committed',
        objectIdentity: operation.objectIdentity
      }))
    }),
    error => error.code === 'JOURNAL_ALREADY_TERMINAL'
  );
});

test('RECOVERY_COMPLETE rejects incomplete, duplicated, misclassified and identity-mismatched receipts', () => {
  const pending = fullPendingJournal();
  const summary = journalApi.inspectJournal(pending);
  const fullResults = summary.operations.map(operation => ({
    operationId: operation.operationId,
    status: 'deleted',
    objectIdentity: operation.objectIdentity
  }));
  const base = {
    completedAtUtc: '2026-12-18T12:05:00.000Z',
    outcome: 'rolled-back'
  };

  assert.throws(
    () => journalApi.appendJournalRecord(pending, 'RECOVERY_COMPLETE', {
      ...base,
      operationResults: fullResults.slice(1)
    }),
    error => error.code === 'RECOVERY_COMPLETION_OPERATION_SET_MISMATCH'
  );
  assert.throws(
    () => journalApi.appendJournalRecord(pending, 'RECOVERY_COMPLETE', {
      ...base,
      operationResults: [...fullResults, fullResults[0]]
    }),
    error => error.code === 'DUPLICATE_RECOVERY_OPERATION_RESULT'
  );
  assert.throws(
    () => journalApi.appendJournalRecord(pending, 'RECOVERY_COMPLETE', {
      ...base,
      operationResults: fullResults.map((item, index) => index === 0
        ? { ...item, status: 'preserved-committed' }
        : item)
    }),
    error => error.code === 'RECOVERY_CREATED_OBJECT_COMPLETION_MISMATCH'
  );
  assert.throws(
    () => journalApi.appendJournalRecord(pending, 'RECOVERY_COMPLETE', {
      ...base,
      operationResults: fullResults.map((item, index) => index === 0
        ? { ...item, objectIdentity: 'volume-guid-01|replacement-object' }
        : item)
    }),
    error => error.code === 'RECOVERY_CREATED_OBJECT_COMPLETION_MISMATCH'
  );
});
