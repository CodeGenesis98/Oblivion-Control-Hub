import type {
  AcquisitionJournalRecord,
  AcquisitionJournalSummary,
  AcquisitionRecoveryObservation,
  AcquisitionRecoveryPlan
} from './acquisition-journal';

export interface WindowsAcquisitionRecoveryRoot {
  readonly rootPath: string;
  readonly rootIdentity: string;
}

export interface WindowsAcquisitionRecoveryInput {
  readonly allowedRoots: readonly WindowsAcquisitionRecoveryRoot[];
}

export interface WindowsAcquisitionRecoveryOptions {
  readonly timeoutMs?: number;
}

export interface WindowsDiscoveredAcquisitionJournal {
  readonly txId: string;
  readonly rootPath: string;
  readonly rootIdentity: string;
  readonly canonicalRoot: string;
  readonly journalName: string;
  readonly journalFileIdentity: string;
  readonly canonicalJournalPath: string;
  readonly records: readonly AcquisitionJournalRecord[];
  readonly state: AcquisitionJournalSummary;
}

export interface WindowsAcquisitionRecoveryBlocker {
  readonly txId: string | null;
  readonly rootPath: string | null;
  readonly rootIdentity: string;
  readonly journalName: string;
  readonly code: string;
  readonly detail: string;
  readonly retryable: boolean;
}

export interface WindowsAcquisitionRecoveryPreparation {
  readonly txId: string;
  readonly observations: readonly AcquisitionRecoveryObservation[];
  readonly plan: AcquisitionRecoveryPlan;
}

export interface WindowsAcquisitionRecoveryReceipt {
  readonly txId: string;
  readonly deleted: readonly {
    readonly operationId: string;
    readonly objectIdentity: string;
    readonly deletedByHandle: true;
  }[];
  readonly noOp: boolean;
  readonly reason?: 'NO_OWNED_TARGETS_REMAIN';
}

export class WindowsAcquisitionJournalRecoveryError extends Error {
  readonly code: string;
  readonly details?: unknown;
}

export interface WindowsReadOnlyFileTarget {
  readonly targetId: string;
  readonly allowedRootIdentity: string;
  readonly parentPath: string;
  readonly leafName: string;
}

export interface WindowsReadOnlyFileObservation {
  readonly targetId: string;
  readonly exists: boolean;
  readonly parentIdentity: string | null;
  readonly objectIdentity: string | null;
  readonly size: number | null;
  readonly sha256: string | null;
  readonly linkCount: number | null;
  readonly isDirectory: false | null;
  readonly deletePending: boolean | null;
}
export class WindowsAcquisitionJournalRecoverySession {
  readonly roots: readonly {
    readonly rootPath: string;
    readonly rootIdentity: string;
    readonly canonicalPath: string;
  }[];
  readonly journals: readonly WindowsDiscoveredAcquisitionJournal[];
  readonly blockers: readonly WindowsAcquisitionRecoveryBlocker[];
  readonly handleStrategy: string | null;

  observe(txId: string): Promise<WindowsAcquisitionRecoveryPreparation>;
  observeFiles(targets: readonly WindowsReadOnlyFileTarget[]): Promise<readonly WindowsReadOnlyFileObservation[]>;
  apply(txId: string): Promise<WindowsAcquisitionRecoveryReceipt>;
  close(): Promise<void>;
  abort(): Promise<void>;
}

export function openWindowsAcquisitionJournalRecoverySession(
  input: WindowsAcquisitionRecoveryInput,
  options?: WindowsAcquisitionRecoveryOptions
): Promise<WindowsAcquisitionJournalRecoverySession>;
