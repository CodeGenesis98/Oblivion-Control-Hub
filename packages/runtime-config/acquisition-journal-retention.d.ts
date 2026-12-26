export type AcquisitionArchivePhase = 'pre-copy' | 'post-copy';
export type AcquisitionArchiveWriterState = 'closed' | 'active' | 'unknown';
export type AcquisitionArchiveJournalIntegrity = 'valid' | 'invalid' | 'torn' | 'unknown';
export type AcquisitionArchiveJournalState = 'committed' | 'recovered' | 'pending' | 'corrupt';

export interface AcquisitionArchivePreflightInput {
  phase: AcquisitionArchivePhase;
  writerState: AcquisitionArchiveWriterState;
  journalIntegrity: AcquisitionArchiveJournalIntegrity;
  journalState: AcquisitionArchiveJournalState;
  transactionId: string;
  expectedTransactionId: string;
  journalFileName: string;
  expectedJournalFileName: string;
  allowedRootIdentity: string;
  expectedAllowedRootIdentity: string;
  journalFileIdentity: string;
  expectedJournalFileIdentity: string;
  journalTransactionEaVerified: boolean;
  terminalRecordType: 'RECOVERY_COMPLETE' | 'missing' | 'unknown';
  recoveryOutcome: 'rolled-back' | 'committed-preserved' | 'missing' | 'unknown';
  commitEvidencePresent: boolean;
  operationResultsComplete: boolean;
  runtimeReadiness: 'runtime-ready' | 'lease-only' | 'not-applicable' | 'missing';
  archiveTargetState: 'absent' | 'present' | 'unknown';
  archiveCopyState: 'not-started' | 'interrupted' | 'complete' | 'unknown';
  archiveDestinationVerified: boolean;
  sourceSha256: string;
  sourceByteLength: number;
  archiveSha256: string | null;
  archiveByteLength: number | null;
  archiveReopenedAndParsed: boolean;
  manifestVerified: boolean;
}

export interface AcquisitionArchivePreflightResult {
  readonly status: 'blocked' | 'preflight-passed-review-required';
  readonly blockers: readonly string[];
  readonly manualReviewRequired: true;
  readonly mutationPerformed: false;
  readonly runtimeReadinessClassification: AcquisitionArchivePreflightInput['runtimeReadiness'];
  readonly source: Readonly<{
    transactionId: string;
    journalFileName: string;
    byteLength: number;
    sha256: string;
  }>;
  readonly nextPermittedAction: 'MANUAL_REVIEW_ONLY' | 'PRESERVE_SOURCE_AND_ESCALATE';
}

export class AcquisitionArchivePreflightError extends Error {
  readonly code: string;
}

export const MAX_JOURNAL_BYTES: 1048576;

/**
 * Pure, non-mutating archive eligibility assessment.
 * A passed result still requires a separate explicit manual review and does not
 * authorize archive copying, source removal, compaction or purge.
 */
export function assessAcquisitionArchivePreflight(
  input: AcquisitionArchivePreflightInput
): AcquisitionArchivePreflightResult;
