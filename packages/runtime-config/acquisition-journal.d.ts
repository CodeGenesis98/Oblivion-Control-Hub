export type AcquisitionJournalRecordType =
  | 'BEGIN'
  | 'CREATE_INTENT'
  | 'CREATE_CREATED'
  | 'CREATE_COLLISION'
  | 'RUNTIME_READY'
  | 'COMMIT'
  | 'RECOVERY_COMPLETE';

export interface AcquisitionJournalRecord {
  readonly version: 1;
  readonly txId: string;
  readonly seq: number;
  readonly type: AcquisitionJournalRecordType;
  readonly data: Readonly<Record<string, unknown>>;
  readonly prevHash: string;
  readonly hash: string;
}

export interface AcquisitionAllowedRoot {
  path: string;
  identity: string;
}

export interface AcquisitionJournalBeginInput {
  txId: string;
  journalRootIdentity: string;
  allowedRoots: readonly AcquisitionAllowedRoot[];
  createdAtUtc: string;
}

export interface AcquisitionCreateIntent {
  operationId: string;
  allowedRootIdentity: string;
  parentIdentity: string;
  parentPath: string;
  leafName: string;
  objectType: 'directory' | 'file';
  eaNonce: string;
}

export interface AcquisitionRuntimeReady {
  readyAtUtc: string;
  instanceId: string;
  databaseSchemaVersion: 1;
  dataRootIdentity: string;
  databaseFileIdentity: string;
  tokenFileIdentity: string;
  workspaceRootIdentities: readonly string[];
  tokenSha256: string;
  tokenLengthBytes: 64;
  sqliteIntegrity: 'ok';
  sqliteJournalMode: 'memory';
  sqliteReopenedJournalMode: 'delete';
  databaseReopened: true;
  tokenReadbackVerified: true;
}

export interface AcquisitionRecoveryObservation {
  operationId: string;
  exists: boolean;
  parentIdentity: string | null;
  objectIdentity: string | null;
  eaTxId: string | null;
  eaNonce: string | null;
}

export interface AcquisitionRecoveryEntry {
  operationId: string;
  action:
    | 'already-absent'
    | 'preserve-existing'
    | 'preserve-blocked'
    | 'preserve-committed'
    | 'delete-owned';
  reason: string;
}

export interface AcquisitionRecoveryOperationResult {
  operationId: string;
  status: 'deleted' | 'already-absent' | 'preserved-existing' | 'preserved-committed';
  objectIdentity: string | null;
}

export interface AcquisitionRecoveryComplete {
  completedAtUtc: string;
  outcome: 'rolled-back' | 'committed-preserved';
  operationResults: readonly Readonly<AcquisitionRecoveryOperationResult>[];
}

export interface AcquisitionRecoveryPlan {
  readonly txId: string;
  readonly state: 'pending' | 'committed' | 'recovered';
  readonly blocked: boolean;
  readonly canApplyWithoutAmbiguity: boolean;
  readonly actions: readonly AcquisitionRecoveryEntry[];
  readonly entries: readonly AcquisitionRecoveryEntry[];
}

export interface AcquisitionJournalSummary {
  readonly txId: string;
  readonly state: 'pending' | 'committed' | 'recovered';
  readonly recoveryComplete: Readonly<AcquisitionRecoveryComplete> | null;
  readonly runtimeReady: Readonly<AcquisitionRuntimeReady> | null;
  readonly journalRootIdentity: string;
  readonly allowedRoots: readonly Readonly<AcquisitionAllowedRoot>[];
  readonly createdAtUtc: string;
  readonly lastSequence: number;
  readonly lastHash: string;
  readonly operations: readonly Readonly<{
    operationId: string;
    intent: Readonly<AcquisitionCreateIntent>;
    outcome: 'pending' | 'created' | 'existing';
    objectIdentity: string | null;
    intentSequence: number;
    resultSequence: number | null;
  }>[];
}

export class AcquisitionJournalError extends Error {
  readonly code: string;
  readonly details?: unknown;
}

export const JOURNAL_VERSION: 1;
export const JOURNAL_MAX_BYTES: number;
export const JOURNAL_MAX_RECORDS: number;

export function beginAcquisitionJournal(
  input: AcquisitionJournalBeginInput
): readonly AcquisitionJournalRecord[];

export function appendJournalRecord(
  records: readonly AcquisitionJournalRecord[],
  type: Exclude<AcquisitionJournalRecordType, 'BEGIN'>,
  data: Record<string, unknown>
): readonly AcquisitionJournalRecord[];

export function inspectJournal(
  records: readonly AcquisitionJournalRecord[]
): AcquisitionJournalSummary;

export function serializeJournal(
  records: readonly AcquisitionJournalRecord[]
): string;

export function parseJournalText(text: string): readonly AcquisitionJournalRecord[];

export function buildRecoveryPlan(
  records: readonly AcquisitionJournalRecord[],
  observedObjects: readonly AcquisitionRecoveryObservation[]
): AcquisitionRecoveryPlan;
