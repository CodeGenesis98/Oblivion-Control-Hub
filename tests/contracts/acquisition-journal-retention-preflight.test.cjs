'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  AcquisitionArchivePreflightError,
  assessAcquisitionArchivePreflight
} = require('../../packages/runtime-config/acquisition-journal-retention.cjs');

const txId = 'c0ffee1234567890abcdef1234567890';
const sourceSha = 'a'.repeat(64);

function validPrecopy(overrides = {}) {
  return {
    phase: 'pre-copy',
    writerState: 'closed',
    journalIntegrity: 'valid',
    journalState: 'committed',
    transactionId: txId,
    expectedTransactionId: txId,
    journalFileName: 'acquisition-' + txId + '.jsonl',
    expectedJournalFileName: 'acquisition-' + txId + '.jsonl',
    allowedRootIdentity: 'volume:root-file-id',
    expectedAllowedRootIdentity: 'volume:root-file-id',
    journalFileIdentity: 'volume:journal-file-id',
    expectedJournalFileIdentity: 'volume:journal-file-id',
    journalTransactionEaVerified: true,
    terminalRecordType: 'RECOVERY_COMPLETE',
    recoveryOutcome: 'committed-preserved',
    commitEvidencePresent: true,
    operationResultsComplete: true,
    runtimeReadiness: 'runtime-ready',
    archiveTargetState: 'absent',
    archiveCopyState: 'not-started',
    archiveDestinationVerified: true,
    sourceSha256: sourceSha,
    sourceByteLength: 4096,
    archiveSha256: null,
    archiveByteLength: null,
    archiveReopenedAndParsed: false,
    manifestVerified: false,
    ...overrides
  };
}

function validPostcopy(overrides = {}) {
  return validPrecopy({
    phase: 'post-copy',
    archiveTargetState: 'present',
    archiveCopyState: 'complete',
    archiveSha256: sourceSha,
    archiveByteLength: 4096,
    archiveReopenedAndParsed: true,
    manifestVerified: true,
    ...overrides
  });
}

function codes(result) {
  return result.blockers;
}

test('verified committed runtime-ready journal passes pre-copy review but authorizes no mutation', () => {
  const result = assessAcquisitionArchivePreflight(validPrecopy());
  assert.equal(result.status, 'preflight-passed-review-required');
  assert.deepEqual(codes(result), []);
  assert.equal(result.manualReviewRequired, true);
  assert.equal(result.mutationPerformed, false);
  assert.equal(result.nextPermittedAction, 'MANUAL_REVIEW_ONLY');
  assert.equal(result.runtimeReadinessClassification, 'runtime-ready');
});

test('verified rolled-back journal can be considered for manual archive review', () => {
  const result = assessAcquisitionArchivePreflight(validPrecopy({
    journalState: 'recovered',
    recoveryOutcome: 'rolled-back',
    commitEvidencePresent: false,
    runtimeReadiness: 'not-applicable'
  }));
  assert.equal(result.status, 'preflight-passed-review-required');
  assert.deepEqual(codes(result), []);
});

test('lease-only COMMIT is kept explicitly classified and is not upgraded to runtime-ready', () => {
  const result = assessAcquisitionArchivePreflight(validPrecopy({ runtimeReadiness: 'lease-only' }));
  assert.equal(result.status, 'preflight-passed-review-required');
  assert.equal(result.runtimeReadinessClassification, 'lease-only');
});

test('a complete post-copy candidate requires byte-identical archive, reopen/parse and manifest evidence', () => {
  const result = assessAcquisitionArchivePreflight(validPostcopy());
  assert.equal(result.status, 'preflight-passed-review-required');
  assert.deepEqual(codes(result), []);
  assert.equal(result.mutationPerformed, false);
});

const negativeCases = [
  ['active writer', { writerState: 'active' }, 'ACTIVE_WRITER_PRESENT'],
  ['unknown writer state', { writerState: 'unknown' }, 'WRITER_STATE_AMBIGUOUS'],
  ['torn journal', { journalIntegrity: 'torn' }, 'TORN_JOURNAL'],
  ['invalid journal', { journalIntegrity: 'invalid' }, 'CORRUPT_JOURNAL'],
  ['unknown journal integrity', { journalIntegrity: 'unknown' }, 'JOURNAL_INTEGRITY_UNKNOWN'],
  ['pending journal', { journalState: 'pending' }, 'PENDING_JOURNAL'],
  ['corrupt journal state', { journalState: 'corrupt' }, 'CORRUPT_OR_UNKNOWN_JOURNAL_STATE'],
  ['wrong transaction ID', { transactionId: 'd'.repeat(32) }, 'TRANSACTION_ID_MISMATCH'],
  ['noncanonical filename', { journalFileName: 'other.jsonl' }, 'NONCANONICAL_JOURNAL_NAME'],
  ['allowed root identity changed', { allowedRootIdentity: 'volume:other-root' }, 'ALLOWED_ROOT_IDENTITY_MISMATCH'],
  ['journal File ID changed', { journalFileIdentity: 'volume:replacement-file' }, 'JOURNAL_FILE_IDENTITY_MISMATCH'],
  ['journal transaction EA not verified', { journalTransactionEaVerified: false }, 'JOURNAL_TRANSACTION_EA_UNVERIFIED'],
  ['missing recovery terminal', { terminalRecordType: 'missing' }, 'RECOVERY_TERMINAL_MISSING_OR_UNKNOWN'],
  ['unknown recovery outcome', { recoveryOutcome: 'unknown' }, 'RECOVERY_OUTCOME_MISSING_OR_UNKNOWN'],
  ['committed but not preserved', { recoveryOutcome: 'rolled-back' }, 'COMMITTED_TERMINAL_EVIDENCE_INCONSISTENT'],
  ['committed evidence missing', { commitEvidencePresent: false }, 'COMMITTED_TERMINAL_EVIDENCE_INCONSISTENT'],
  ['incomplete recovery result set', { operationResultsComplete: false }, 'RECOVERY_OPERATION_RESULTS_INCOMPLETE'],
  ['unclassified runtime readiness', { runtimeReadiness: 'missing' }, 'COMMIT_RUNTIME_READINESS_UNCLASSIFIED'],
  ['unverified destination', { archiveDestinationVerified: false }, 'ARCHIVE_DESTINATION_UNVERIFIED'],
  ['archive target already exists before copy', { archiveTargetState: 'present' }, 'PRECOPY_ARCHIVE_TARGET_NOT_PROVEN_ABSENT'],
  ['copy started without recorded completion before copy stage', { archiveCopyState: 'interrupted' }, 'PRECOPY_ARCHIVE_COPY_STATE_NOT_CLEAN'],
  ['contradictory copied bytes before copy stage', { archiveSha256: 'b'.repeat(64) }, 'PRECOPY_ARCHIVE_EVIDENCE_CONTRADICTORY']
];

for (const [label, overrides, expectedCode] of negativeCases) {
  test('pre-copy blocked: ' + label, () => {
    const result = assessAcquisitionArchivePreflight(validPrecopy(overrides));
    assert.equal(result.status, 'blocked');
    assert.ok(codes(result).includes(expectedCode), JSON.stringify(result));
    assert.equal(result.mutationPerformed, false);
    assert.equal(result.nextPermittedAction, 'PRESERVE_SOURCE_AND_ESCALATE');
  });
}

test('post-copy interrupted or ambiguous states are never treated as archive success', () => {
  const interrupted = assessAcquisitionArchivePreflight(validPostcopy({
    archiveCopyState: 'interrupted',
    archiveTargetState: 'unknown'
  }));
  assert.equal(interrupted.status, 'blocked');
  assert.ok(codes(interrupted).includes('ARCHIVE_COPY_INCOMPLETE_OR_AMBIGUOUS'));
  assert.ok(codes(interrupted).includes('POSTCOPY_ARCHIVE_TARGET_NOT_PRESENT'));

  const unknown = assessAcquisitionArchivePreflight(validPostcopy({
    archiveTargetState: 'unknown'
  }));
  assert.equal(unknown.status, 'blocked');
  assert.ok(codes(unknown).includes('POSTCOPY_ARCHIVE_TARGET_NOT_PRESENT'));
});

test('post-copy hash, byte length, reopen and manifest mismatches each block review', () => {
  const hashMismatch = assessAcquisitionArchivePreflight(validPostcopy({ archiveSha256: 'b'.repeat(64) }));
  assert.ok(codes(hashMismatch).includes('ARCHIVE_COPY_HASH_MISMATCH'));

  const lengthMismatch = assessAcquisitionArchivePreflight(validPostcopy({ archiveByteLength: 4095 }));
  assert.ok(codes(lengthMismatch).includes('ARCHIVE_COPY_LENGTH_MISMATCH'));

  const reopenMissing = assessAcquisitionArchivePreflight(validPostcopy({ archiveReopenedAndParsed: false }));
  assert.ok(codes(reopenMissing).includes('ARCHIVE_REOPEN_OR_PARSE_NOT_VERIFIED'));

  const manifestMissing = assessAcquisitionArchivePreflight(validPostcopy({ manifestVerified: false }));
  assert.ok(codes(manifestMissing).includes('ARCHIVE_MANIFEST_NOT_VERIFIED'));
});

test('recovery outcome and commit evidence must agree for recovered journals', () => {
  const committedRecoveryWithoutCommit = assessAcquisitionArchivePreflight(validPrecopy({
    journalState: 'recovered',
    recoveryOutcome: 'committed-preserved',
    commitEvidencePresent: false,
    runtimeReadiness: 'lease-only'
  }));
  assert.ok(codes(committedRecoveryWithoutCommit).includes('RECOVERED_COMMIT_EVIDENCE_MISSING'));

  const rolledBackWithCommit = assessAcquisitionArchivePreflight(validPrecopy({
    journalState: 'recovered',
    recoveryOutcome: 'rolled-back',
    commitEvidencePresent: true,
    runtimeReadiness: 'runtime-ready'
  }));
  assert.ok(codes(rolledBackWithCommit).includes('ROLLED_BACK_JOURNAL_HAS_COMMIT_EVIDENCE'));
});

test('invalid input shape and invalid primitive types are rejected with stable error codes', () => {
  assert.throws(
    () => assessAcquisitionArchivePreflight({}),
    error => error instanceof AcquisitionArchivePreflightError && error.code === 'INVALID_ARCHIVE_PREFLIGHT_INPUT_FIELDS'
  );
  assert.throws(
    () => assessAcquisitionArchivePreflight(validPrecopy({ sourceByteLength: 0 })),
    error => error instanceof AcquisitionArchivePreflightError && error.code === 'INVALID_ARCHIVE_SOURCE_LENGTH'
  );
  assert.throws(
    () => assessAcquisitionArchivePreflight(validPrecopy({ sourceSha256: 'bad' })),
    error => error instanceof AcquisitionArchivePreflightError && error.code === 'INVALID_ARCHIVE_SOURCE_HASH'
  );
});

test('accessor input is rejected without invoking its getter', () => {
  const input = validPrecopy();
  let invoked = false;
  Object.defineProperty(input, 'writerState', {
    enumerable: true,
    get() { invoked = true; return 'closed'; }
  });
  assert.throws(
    () => assessAcquisitionArchivePreflight(input),
    error => error instanceof AcquisitionArchivePreflightError && error.code === 'INVALID_ARCHIVE_PREFLIGHT_INPUT_ACCESSOR'
  );
  assert.equal(invoked, false);
});

test('proxy input is rejected before any proxy trap can execute', () => {
  const input = new Proxy(validPrecopy(), {
    get() { throw new Error('PROXY_GET_SHOULD_NOT_RUN'); },
    ownKeys() { throw new Error('PROXY_OWNKEYS_SHOULD_NOT_RUN'); }
  });
  assert.throws(
    () => assessAcquisitionArchivePreflight(input),
    error => error instanceof AcquisitionArchivePreflightError && error.code === 'INVALID_ARCHIVE_PREFLIGHT_INPUT'
  );
});

test('oversized journal byte lengths are rejected before eligibility is calculated', () => {
  assert.throws(
    () => assessAcquisitionArchivePreflight(validPrecopy({ sourceByteLength: 1024 * 1024 + 1 })),
    error => error instanceof AcquisitionArchivePreflightError && error.code === 'INVALID_ARCHIVE_SOURCE_LENGTH'
  );
});
