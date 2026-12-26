export type QueueStatus =
  | "QUEUED"
  | "CLAIMED"
  | "ACKNOWLEDGED"
  | "DEAD_LETTER"
  | "EXPIRED";

export interface SqliteStatement {
  run(...parameters: unknown[]): unknown;
  get(...parameters: unknown[]): Record<string, unknown> | undefined;
  all(...parameters: unknown[]): Array<Record<string, unknown>>;
}

export interface SqliteDatabase {
  exec(sql: string): void;
  prepare(sql: string): SqliteStatement;
}

export interface NormalizedEnvelope {
  schemaVersion: number;
  idempotencyKey: string;
  conversationId: string;
  taskId: string | null;
  correlationId: string | null;
  sender: string;
  recipient: string;
  type: string;
  priority: string;
  expiresAt: string;
  maxAttempts: number;
  payloadJson: string;
  canonicalHash: string;
}

export type EnvelopeNormalizer<TInput = unknown> = (
  input: TInput,
  now?: number | string | Date
) => NormalizedEnvelope;

export interface RandomBytesValue {
  toString(encoding?: string): string;
}

export interface NexusQueueOptions<TInput = unknown> {
  /** Host-owned synchronous SQLite-compatible connection. */
  db: SqliteDatabase;
  /** Inject normalizeEnvelope from @oblivion-control-hub/nexus-envelope. */
  normalizeEnvelope: EnvelopeNormalizer<TInput>;
  /** Clock returning Unix milliseconds, ISO date-time or Date. */
  clock?: () => number | string | Date;
  /** Optional deterministic random source for tests. */
  randomBytes?: (size: number) => RandomBytesValue;
  /** Optional synchronous transactional transition observer; failures roll back queue state. */
  onTransition?: (event: Readonly<{
    kind: 'CLAIMED' | 'ACKNOWLEDGED' | 'RELEASED';
    recipient: string;
    messageId: string;
    conversationId: string;
    conversationMessageId?: string;
    sequence?: number;
    attempts: number;
    status?: string;
    reasonCode?: string;
    at: string;
  }>) => void;
}

export interface QueueMessage {
  sequence: number;
  message_id: string;
  schema_version: number;
  idempotency_key: string;
  conversation_id: string;
  task_id: string | null;
  correlation_id: string | null;
  from: string;
  to: string;
  type: string;
  priority: string;
  created_at: string;
  expires_at: string;
  payload: Record<string, unknown>;
  status: QueueStatus;
  attempts: number;
  max_attempts: number;
  available_at: string;
  claimed_by: string | null;
  lease_expires_at: string | null;
  acknowledged_at: string | null;
  last_error: string | null;
  claim_token?: string;
  replayed?: boolean;
}

export interface QueuePage {
  items: QueueMessage[];
  next_sequence: number;
  has_more: boolean;
}

export interface QueueStats {
  total: number;
  by_status: Record<QueueStatus, number>;
}

export type ClaimNextResult =
  | { state: "EMPTY"; cursor: number }
  | { state: "BLOCKED"; reason: "ACTIVE_CLAIM_LEASE"; sequence: number }
  | { state: "DEFERRED"; sequence: number; available_at: string }
  | { state: "TERMINAL"; message: QueueMessage }
  | { state: "CLAIMED"; message: QueueMessage & { claim_token: string } };

export declare class NexusQueueError extends Error {
  code: string;
  statusCode: number;
}

export declare const SCHEMA_VERSION: 1;
export declare const STATUSES: readonly QueueStatus[];

export interface NexusQueue {
  ensureSchema(): { schema_version: 1 };
  enqueue(input: unknown): QueueMessage;
  list(
    recipient: string,
    options?: { afterSequence?: number; limit?: number; status?: QueueStatus | null }
  ): QueuePage;
  claim(
    recipient: string,
    options?: { limit?: number; leaseSeconds?: number }
  ): Array<QueueMessage & { claim_token: string }>;
  claimNext(
    recipient: string,
    afterSequence?: number,
    options?: { leaseSeconds?: number }
  ): ClaimNextResult;
  acknowledge(messageId: string, recipient: string, claimToken: string, at?: number | string | Date): QueueMessage;
  release(
    messageId: string,
    recipient: string,
    claimToken: string,
    reason?: string,
    at?: number | string | Date
  ): QueueMessage;
  stats(recipient?: string): QueueStats;
}

export declare function createNexusQueue<TInput = unknown>(options: NexusQueueOptions<TInput>): NexusQueue;
