CREATE TABLE director_consumer_state (
  consumer_id TEXT PRIMARY KEY,
  recipient TEXT NOT NULL,
  last_acked_sequence INTEGER NOT NULL DEFAULT 0,
  processed_count INTEGER NOT NULL DEFAULT 0,
  review_count INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'STARTING',
  started_at TEXT,
  last_processed_at TEXT,
  last_heartbeat_at TEXT,
  last_error TEXT,
  updated_at TEXT NOT NULL
);

CREATE TABLE director_message_receipts (
  consumer_id TEXT NOT NULL,
  message_id TEXT NOT NULL,
  sequence INTEGER NOT NULL,
  sender TEXT NOT NULL,
  message_type TEXT NOT NULL,
  task_id TEXT,
  outcome TEXT NOT NULL,
  reason TEXT,
  checkpoint_id TEXT,
  payload_json TEXT NOT NULL,
  processed_at TEXT NOT NULL,
  PRIMARY KEY(consumer_id,message_id)
);

CREATE TABLE director_task_progress (
  task_id TEXT PRIMARY KEY,
  project_id TEXT,
  checkpoint_id TEXT NOT NULL,
  checkpoint_sequence INTEGER NOT NULL,
  message_sequence INTEGER NOT NULL,
  checkpoint_type TEXT NOT NULL,
  phase TEXT NOT NULL,
  resume_policy TEXT NOT NULL,
  state_sha256 TEXT NOT NULL,
  state_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX idx_director_receipts_review ON director_message_receipts(outcome,sequence DESC);
CREATE INDEX idx_director_receipts_task ON director_message_receipts(task_id,sequence);

CREATE TRIGGER trg_director_receipt_cleanup_message
AFTER DELETE ON nexus_queue_messages BEGIN
  DELETE FROM director_message_receipts WHERE message_id=OLD.message_id;
END;

CREATE TRIGGER trg_director_cleanup_task
AFTER DELETE ON tasks BEGIN
  DELETE FROM director_message_receipts WHERE task_id=OLD.id;
  DELETE FROM director_task_progress WHERE task_id=OLD.id;
END;
