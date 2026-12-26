import type { AcquisitionJournalRecord, AcquisitionJournalSummary } from './acquisition-journal';

export interface WindowsAcquisitionJournalStoreInput {
  rootPath: string;
  /** Handle-derived VolumeSerial:FileId identity for rootPath. */
  rootIdentity: string;
  txId: string;
  mode: 'create' | 'open';
}

export interface WindowsAcquisitionJournalStoreOptions {
  timeoutMs?: number;
}

export interface WindowsAcquisitionJournalAppendReceipt {
  readonly recordCount: number;
  readonly bytesWritten: number;
  readonly flushed: boolean;
}

export class WindowsAcquisitionJournalStoreError extends Error {
  readonly code: string;
  readonly details?: unknown;
}

export class WindowsAcquisitionJournalStore {
  readonly journalName: string;
  readonly journalFileIdentity: string | null;
  readonly records: readonly AcquisitionJournalRecord[];
  readonly summary: AcquisitionJournalSummary | null;

  append(records: readonly AcquisitionJournalRecord[]): Promise<WindowsAcquisitionJournalAppendReceipt>;
  read(): Promise<readonly AcquisitionJournalRecord[]>;
  close(): Promise<void>;
  abort(): Promise<void>;
}

/**
 * Opens an exclusive, handle-relative Windows/NTFS journal file.
 *
 * create uses FILE_CREATE and attaches the transaction EA atomically.
 * open uses FILE_OPEN and verifies the root File ID and transaction EA.
 * Every append is flushed with FlushFileBuffers before its acknowledgement.
 *
 * This store is an experimental persistence adapter. It is not yet integrated
 * with the production runtime bootstrap/recovery flow.
 */
export function openWindowsAcquisitionJournalStore(
  input: WindowsAcquisitionJournalStoreInput,
  options?: WindowsAcquisitionJournalStoreOptions
): Promise<WindowsAcquisitionJournalStore>;
