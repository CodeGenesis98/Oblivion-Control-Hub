CREATE TABLE task_checkpoints (
  checkpoint_id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL,
  sequence INTEGER NOT NULL,
  schema_version INTEGER NOT NULL,
  checkpoint_type TEXT NOT NULL,
  phase TEXT NOT NULL,
  resume_policy TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  source_run_id TEXT,
  state_json TEXT NOT NULL,
  state_sha256 TEXT NOT NULL,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE(task_id, sequence),
  UNIQUE(task_id, idempotency_key)
);

CREATE INDEX idx_task_checkpoints_latest ON task_checkpoints(task_id, sequence DESC);
