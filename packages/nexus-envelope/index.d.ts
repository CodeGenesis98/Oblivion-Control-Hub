export type JsonPrimitive = string | number | boolean | null;
export type JsonValue = JsonPrimitive | JsonValue[] | { [key: string]: JsonValue };

export interface NexusEnvelopeInput {
  schema_version?: 1;
  idempotency_key: string;
  conversation_id: string;
  task_id?: string | null;
  correlation_id?: string | null;
  from: string;
  to: string;
  type: string;
  priority?: string;
  expires_at?: string;
  max_attempts?: number;
  payload: { [key: string]: JsonValue };
}

export interface NormalizedNexusEnvelope {
  schemaVersion: 1;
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
  payload: { [key: string]: JsonValue };
  payloadJson: string;
  canonicalHash: string;
}

export interface NexusEnvelopeValidationError {
  name: "NexusEnvelopeError";
  code: string;
  statusCode: number;
  message: string;
}

export interface NexusEnvelopeValidationResult {
  valid: boolean;
  value: NormalizedNexusEnvelope | null;
  error: NexusEnvelopeValidationError | null;
}

export declare class NexusEnvelopeError extends Error {
  code: string;
  statusCode: number;
}

export declare const schema: Record<string, unknown>;
export declare const MESSAGE_TYPES: readonly string[];
export declare const PRIORITIES: readonly string[];
export declare const DEFAULTS: Readonly<{
  schema_version: 1;
  priority: string;
  max_attempts: number;
  ttl_seconds: number;
}>;
export declare const LIMITS: Readonly<Record<string, number>>;

export declare function parseRfc3339DateTime(value: unknown): number;

export declare function normalizeEnvelope(
  input: NexusEnvelopeInput,
  now?: number | string | Date
): NormalizedNexusEnvelope;

export declare function validateEnvelope(
  input: unknown,
  now?: number | string | Date
): NexusEnvelopeValidationResult;
