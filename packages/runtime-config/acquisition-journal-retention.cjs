'use strict';

const { types } = require('node:util');

const MAX_JOURNAL_BYTES = 1024 * 1024;
const TX_ID_PATTERN = /^[a-f0-9]{32}$/;
const SHA256_PATTERN = /^[a-f0-9]{64}$/;

class AcquisitionArchivePreflightError extends Error {
  constructor(code) {
    super(code);
    this.name = 'AcquisitionArchivePreflightError';
    this.code = code;
  }
}

function fail(code) {
  throw new AcquisitionArchivePreflightError(code);
}

function exactRecord(value, keys, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || types.isProxy(value)) fail('INVALID_' + label);
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) fail('INVALID_' + label + '_PROTOTYPE');
  const ownKeys = Reflect.ownKeys(value);
  if (ownKeys.some(key => typeof key !== 'string')) fail('INVALID_' + label + '_SYMBOL');
  if (ownKeys.length !== keys.length || keys.some(key => !Object.hasOwn(value, key))) {
    fail('INVALID_' + label + '_FIELDS');
  }
  for (const key of ownKeys) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !descriptor.enumerable || !Object.hasOwn(descriptor, 'value')) {
      fail('INVALID_' + label + '_ACCESSOR');
    }
  }
  return value;
}

function oneOf(value, allowed, code) {
  if (!allowed.includes(value)) fail(code);
  return value;
}

function boolean(value, code) {
  if (typeof value !== 'boolean') fail(code);
  return value;
}

function readText(value, code, max = 512) {
  if (typeof value !== 'string' || value.length < 1 || value.length > max ||
      value.includes('\0') || /[\u0001-\u001f\u007f]/.test(value)) fail(code);
  return value;
}

function readHash(value, code) {
  if (typeof value !== 'string' || !SHA256_PATTERN.test(value)) fail(code);
  return value;
}

function readLength(value, code) {
  if (!Number.isSafeInteger(value) || value < 1 || value > MAX_JOURNAL_BYTES) fail(code);
  return value;
}

function inspectInput(input) {
  const keys = [
    'phase', 'writerState', 'journalIntegrity', 'journalState',
    'transactionId', 'expectedTransactionId', 'journalFileName', 'expectedJournalFileName',
    'allowedRootIdentity', 'expectedAllowedRootIdentity',
    'journalFileIdentity', 'expectedJournalFileIdentity', 'journalTransactionEaVerified',
    'terminalRecordType', 'recoveryOutcome', 'commitEvidencePresent',
    'operationResultsComplete', 'runtimeReadiness',
    'archiveTargetState', 'archiveCopyState', 'archiveDestinationVerified',
    'sourceSha256', 'sourceByteLength', 'archiveSha256', 'archiveByteLength',
    'archiveReopenedAndParsed', 'manifestVerified'
  ];
  exactRecord(input, keys, 'ARCHIVE_PREFLIGHT_INPUT');

  const result = {
    phase: oneOf(input.phase, ['pre-copy', 'post-copy'], 'INVALID_ARCHIVE_PREFLIGHT_PHASE'),
    writerState: oneOf(input.writerState, ['closed', 'active', 'unknown'], 'INVALID_ARCHIVE_WRITER_STATE'),
    journalIntegrity: oneOf(input.journalIntegrity, ['valid', 'invalid', 'torn', 'unknown'], 'INVALID_ARCHIVE_JOURNAL_INTEGRITY'),
    journalState: oneOf(input.journalState, ['committed', 'recovered', 'pending', 'corrupt'], 'INVALID_ARCHIVE_JOURNAL_STATE'),
    transactionId: readText(input.transactionId, 'INVALID_ARCHIVE_TRANSACTION_ID', 32),
    expectedTransactionId: readText(input.expectedTransactionId, 'INVALID_ARCHIVE_EXPECTED_TRANSACTION_ID', 32),
    journalFileName: readText(input.journalFileName, 'INVALID_ARCHIVE_JOURNAL_FILE_NAME', 128),
    expectedJournalFileName: readText(input.expectedJournalFileName, 'INVALID_ARCHIVE_EXPECTED_JOURNAL_FILE_NAME', 128),
    allowedRootIdentity: readText(input.allowedRootIdentity, 'INVALID_ARCHIVE_ROOT_IDENTITY'),
    expectedAllowedRootIdentity: readText(input.expectedAllowedRootIdentity, 'INVALID_ARCHIVE_EXPECTED_ROOT_IDENTITY'),
    journalFileIdentity: readText(input.journalFileIdentity, 'INVALID_ARCHIVE_FILE_IDENTITY'),
    expectedJournalFileIdentity: readText(input.expectedJournalFileIdentity, 'INVALID_ARCHIVE_EXPECTED_FILE_IDENTITY'),
    journalTransactionEaVerified: boolean(input.journalTransactionEaVerified, 'INVALID_ARCHIVE_TRANSACTION_EA_VERIFICATION'),
    terminalRecordType: oneOf(input.terminalRecordType, ['RECOVERY_COMPLETE', 'missing', 'unknown'], 'INVALID_ARCHIVE_TERMINAL_RECORD'),
    recoveryOutcome: oneOf(input.recoveryOutcome, ['rolled-back', 'committed-preserved', 'missing', 'unknown'], 'INVALID_ARCHIVE_RECOVERY_OUTCOME'),
    commitEvidencePresent: boolean(input.commitEvidencePresent, 'INVALID_ARCHIVE_COMMIT_EVIDENCE'),
    operationResultsComplete: boolean(input.operationResultsComplete, 'INVALID_ARCHIVE_OPERATION_COMPLETENESS'),
    runtimeReadiness: oneOf(input.runtimeReadiness, ['runtime-ready', 'lease-only', 'not-applicable', 'missing'], 'INVALID_ARCHIVE_RUNTIME_READINESS'),
    archiveTargetState: oneOf(input.archiveTargetState, ['absent', 'present', 'unknown'], 'INVALID_ARCHIVE_TARGET_STATE'),
    archiveCopyState: oneOf(input.archiveCopyState, ['not-started', 'interrupted', 'complete', 'unknown'], 'INVALID_ARCHIVE_COPY_STATE'),
    archiveDestinationVerified: boolean(input.archiveDestinationVerified, 'INVALID_ARCHIVE_DESTINATION_VERIFICATION'),
    sourceSha256: readHash(input.sourceSha256, 'INVALID_ARCHIVE_SOURCE_HASH'),
    sourceByteLength: readLength(input.sourceByteLength, 'INVALID_ARCHIVE_SOURCE_LENGTH'),
    archiveSha256: input.archiveSha256,
    archiveByteLength: input.archiveByteLength,
    archiveReopenedAndParsed: boolean(input.archiveReopenedAndParsed, 'INVALID_ARCHIVE_REOPEN_VERIFICATION'),
    manifestVerified: boolean(input.manifestVerified, 'INVALID_ARCHIVE_MANIFEST_VERIFICATION')
  };

  if (result.archiveSha256 !== null) readHash(result.archiveSha256, 'INVALID_ARCHIVE_COPY_HASH');
  if (result.archiveByteLength !== null) readLength(result.archiveByteLength, 'INVALID_ARCHIVE_COPY_LENGTH');
  return result;
}

/**
 * Pure archive eligibility evaluator. It never reads or mutates the filesystem.
 * A passed result means "eligible for an explicit manual review", not permission
 * to copy, rename, delete, compact or purge the journal.
 */
function assessAcquisitionArchivePreflight(input) {
  const value = inspectInput(input);
  const blockers = [];
  const add = code => { if (!blockers.includes(code)) blockers.push(code); };

  if (value.writerState !== 'closed') add(value.writerState === 'active'
    ? 'ACTIVE_WRITER_PRESENT'
    : 'WRITER_STATE_AMBIGUOUS');
  if (value.journalIntegrity !== 'valid') add(value.journalIntegrity === 'torn'
    ? 'TORN_JOURNAL'
    : value.journalIntegrity === 'invalid'
      ? 'CORRUPT_JOURNAL'
      : 'JOURNAL_INTEGRITY_UNKNOWN');
  if (value.journalState !== 'committed' && value.journalState !== 'recovered') {
    add(value.journalState === 'pending' ? 'PENDING_JOURNAL' : 'CORRUPT_OR_UNKNOWN_JOURNAL_STATE');
  }
  if (value.transactionId !== value.expectedTransactionId || !TX_ID_PATTERN.test(value.transactionId)) {
    add('TRANSACTION_ID_MISMATCH');
  }
  const canonicalName = 'acquisition-' + value.expectedTransactionId + '.jsonl';
  if (value.journalFileName !== canonicalName || value.expectedJournalFileName !== canonicalName) {
    add('NONCANONICAL_JOURNAL_NAME');
  }
  if (value.allowedRootIdentity !== value.expectedAllowedRootIdentity) add('ALLOWED_ROOT_IDENTITY_MISMATCH');
  if (value.journalFileIdentity !== value.expectedJournalFileIdentity) add('JOURNAL_FILE_IDENTITY_MISMATCH');
  if (!value.journalTransactionEaVerified) add('JOURNAL_TRANSACTION_EA_UNVERIFIED');
  if (value.terminalRecordType !== 'RECOVERY_COMPLETE') add('RECOVERY_TERMINAL_MISSING_OR_UNKNOWN');
  if (value.recoveryOutcome === 'unknown' || value.recoveryOutcome === 'missing') {
    add('RECOVERY_OUTCOME_MISSING_OR_UNKNOWN');
  }
  if (value.journalState === 'committed' &&
      (value.recoveryOutcome !== 'committed-preserved' || !value.commitEvidencePresent)) {
    add('COMMITTED_TERMINAL_EVIDENCE_INCONSISTENT');
  }
  if (value.journalState === 'recovered' && value.recoveryOutcome === 'committed-preserved' &&
      !value.commitEvidencePresent) {
    add('RECOVERED_COMMIT_EVIDENCE_MISSING');
  }
  if (value.journalState === 'recovered' && value.recoveryOutcome === 'rolled-back' &&
      value.commitEvidencePresent) {
    add('ROLLED_BACK_JOURNAL_HAS_COMMIT_EVIDENCE');
  }
  if (!value.operationResultsComplete) add('RECOVERY_OPERATION_RESULTS_INCOMPLETE');
  if (value.journalState === 'committed' && value.runtimeReadiness === 'missing') {
    add('COMMIT_RUNTIME_READINESS_UNCLASSIFIED');
  }
  if (!value.archiveDestinationVerified) add('ARCHIVE_DESTINATION_UNVERIFIED');

  if (value.phase === 'pre-copy') {
    if (value.archiveTargetState !== 'absent') add('PRECOPY_ARCHIVE_TARGET_NOT_PROVEN_ABSENT');
    if (value.archiveCopyState !== 'not-started') add('PRECOPY_ARCHIVE_COPY_STATE_NOT_CLEAN');
    if (value.archiveSha256 !== null || value.archiveByteLength !== null ||
        value.archiveReopenedAndParsed || value.manifestVerified) {
      add('PRECOPY_ARCHIVE_EVIDENCE_CONTRADICTORY');
    }
  } else {
    if (value.archiveTargetState !== 'present') add('POSTCOPY_ARCHIVE_TARGET_NOT_PRESENT');
    if (value.archiveCopyState !== 'complete') add('ARCHIVE_COPY_INCOMPLETE_OR_AMBIGUOUS');
    if (value.archiveSha256 === null || value.archiveByteLength === null) {
      add('ARCHIVE_COPY_HASH_OR_LENGTH_MISSING');
    } else {
      if (value.archiveSha256 !== value.sourceSha256) add('ARCHIVE_COPY_HASH_MISMATCH');
      if (value.archiveByteLength !== value.sourceByteLength) add('ARCHIVE_COPY_LENGTH_MISMATCH');
    }
    if (!value.archiveReopenedAndParsed) add('ARCHIVE_REOPEN_OR_PARSE_NOT_VERIFIED');
    if (!value.manifestVerified) add('ARCHIVE_MANIFEST_NOT_VERIFIED');
  }

  return Object.freeze({
    status: blockers.length === 0 ? 'preflight-passed-review-required' : 'blocked',
    blockers: Object.freeze(blockers),
    manualReviewRequired: true,
    mutationPerformed: false,
    runtimeReadinessClassification: value.runtimeReadiness,
    source: Object.freeze({
      transactionId: value.expectedTransactionId,
      journalFileName: value.expectedJournalFileName,
      byteLength: value.sourceByteLength,
      sha256: value.sourceSha256
    }),
    nextPermittedAction: blockers.length === 0
      ? 'MANUAL_REVIEW_ONLY'
      : 'PRESERVE_SOURCE_AND_ESCALATE'
  });
}

module.exports = {
  MAX_JOURNAL_BYTES,
  AcquisitionArchivePreflightError,
  assessAcquisitionArchivePreflight
};
