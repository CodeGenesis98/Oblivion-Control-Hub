CREATE TABLE director_audit_events (
  event_id TEXT PRIMARY KEY,
  stream_id TEXT NOT NULL,
  sequence INTEGER NOT NULL CHECK(sequence>=1),
  event_type TEXT NOT NULL CHECK(event_type IN (
    'MESSAGE_APPLIED',
    'MESSAGE_IGNORED',
    'MESSAGE_REVIEW_REQUIRED',
    'MESSAGE_TERMINAL',
    'RECOVERY_ASSESSED',
    'OWNER_DECISION_RECORDED'
  )),
  actor_kind TEXT NOT NULL CHECK(actor_kind IN ('DIRECTOR','OWNER','SYSTEM')),
  actor_id TEXT NOT NULL,
  subject_task_id TEXT,
  subject_message_id TEXT,
  subject_checkpoint_id TEXT,
  subject_approval_id TEXT,
  occurred_at TEXT NOT NULL,
  source_payload_sha256 TEXT,
  previous_event_hash TEXT,
  event_hash TEXT NOT NULL,
  details_json TEXT NOT NULL,
  UNIQUE(stream_id, sequence),
  CHECK(stream_id='director' OR stream_id GLOB 'task:*'),
  CHECK(source_payload_sha256 IS NULL OR length(source_payload_sha256)=64),
  CHECK(previous_event_hash IS NULL OR length(previous_event_hash)=64),
  CHECK(length(event_hash)=64)
);

CREATE INDEX idx_director_audit_stream
  ON director_audit_events(stream_id, sequence);
CREATE INDEX idx_director_audit_task
  ON director_audit_events(subject_task_id, sequence);

CREATE TRIGGER trg_director_audit_no_replace
BEFORE INSERT ON director_audit_events
WHEN EXISTS (
  SELECT 1 FROM director_audit_events
  WHERE event_id=NEW.event_id OR (stream_id=NEW.stream_id AND sequence=NEW.sequence)
)
BEGIN
  SELECT RAISE(ABORT, 'DIRECTOR_AUDIT_APPEND_ONLY');
END;

CREATE TRIGGER trg_director_audit_no_update
BEFORE UPDATE ON director_audit_events
BEGIN
  SELECT RAISE(ABORT, 'DIRECTOR_AUDIT_APPEND_ONLY');
END;

CREATE TRIGGER trg_director_audit_no_delete
BEFORE DELETE ON director_audit_events
BEGIN
  SELECT RAISE(ABORT, 'DIRECTOR_AUDIT_APPEND_ONLY');
END;
