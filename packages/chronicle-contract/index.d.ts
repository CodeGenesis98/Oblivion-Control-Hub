export type CheckpointType =
  | "PROGRESS"
  | "PRE_DISPATCH"
  | "POST_DISPATCH"
  | "POST_STEP"
  | "PRE_SHUTDOWN"
  | "RECOVERY";

export type ResumePolicy =
  | "SAFE_READ_ONLY"
  | "IDEMPOTENT_ONLY"
  | "OWNER_REVIEW"
  | "NEVER";

export interface CompletedStepInput {
  readonly step_id: string;
  readonly summary: string;
  readonly status: "VERIFIED" | "COMPLETED" | "SKIPPED";
  readonly verification_ref?: string | null;
}

export interface ActiveStepInput {
  readonly step_id: string;
  readonly summary: string;
  readonly status: "PENDING" | "RUNNING" | "BLOCKED";
  readonly verification_ref?: string | null;
}

export interface VerifiedOutputRefInput {
  readonly kind: string;
  readonly ref: string;
  readonly sha256?: string | null;
}

export interface CheckpointStateInput {
  readonly objective?: string | null;
  readonly completed_steps?: readonly CompletedStepInput[];
  readonly active_step?: ActiveStepInput | null;
  readonly pending_operation_keys?: readonly string[];
  readonly verified_output_refs?: readonly VerifiedOutputRefInput[];
  readonly blockers?: readonly string[];
  readonly next_action?: string | null;
  readonly progress_percent?: number;
  readonly context_refs?: readonly string[];
}

export interface CompletedStep extends CompletedStepInput {
  readonly verification_ref?: string;
}

export interface ActiveStep extends ActiveStepInput {
  readonly verification_ref?: string;
}

export interface VerifiedOutputRef {
  readonly kind: string;
  readonly ref: string;
  readonly sha256?: string;
}

export interface CheckpointState {
  readonly objective?: string | null;
  readonly completed_steps: readonly CompletedStep[];
  readonly active_step: ActiveStep | null;
  readonly pending_operation_keys: readonly string[];
  readonly verified_output_refs: readonly VerifiedOutputRef[];
  readonly blockers: readonly string[];
  readonly next_action: string | null;
  readonly progress_percent: number | null;
  readonly context_refs: readonly string[];
}

export interface CheckpointInput {
  readonly schema_version?: 1;
  readonly checkpoint_type: CheckpointType;
  readonly phase: string;
  readonly resume_policy: ResumePolicy;
  readonly idempotency_key: string;
  readonly source_run_id?: string | null;
  readonly state?: CheckpointStateInput;
}

export interface NormalizedCheckpoint {
  readonly schemaVersion: 1;
  readonly checkpointType: CheckpointType;
  readonly phase: string;
  readonly resumePolicy: ResumePolicy;
  readonly idempotencyKey: string;
  readonly sourceRunId: string | null;
  readonly state: Readonly<CheckpointState>;
  readonly stateJson: string;
  readonly stateHash: string;
}

export declare const CHECKPOINT_TYPES: readonly CheckpointType[];
export declare const RESUME_POLICIES: readonly ResumePolicy[];

export declare function normalizeCheckpointInput(input: CheckpointInput): NormalizedCheckpoint;

export interface PersistedCheckpointHashInput {
  readonly schema_version: 1;
  readonly checkpoint_type: CheckpointType;
  readonly phase: string;
  readonly resume_policy: ResumePolicy;
  readonly idempotency_key: string;
  readonly source_run_id?: string | null;
  readonly state_json: string;
  readonly state_sha256: string;
}

export interface PersistedCheckpointHashResult {
  readonly valid: boolean;
  readonly reason: string | null;
  readonly computedHash: string | null;
}

export declare function verifyPersistedCheckpointHash(
  record: PersistedCheckpointHashInput
): PersistedCheckpointHashResult;
