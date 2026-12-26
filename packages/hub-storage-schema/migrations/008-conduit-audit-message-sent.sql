-- Extend the append-only Conduit audit event allowlist without rewriting
-- the v1 migration or losing any previously recorded event/hash-chain rows.
DROP TRIGGER trg_conduit_audit_no_replace;
DROP TRIGGER trg_conduit_audit_no_update;
DROP TRIGGER trg_conduit_audit_no_delete;
DROP INDEX idx_conduit_audit_stream;
DROP INDEX idx_conduit_audit_type;

CREATE TABLE conduit_audit_events_v2 (
  event_id TEXT PRIMARY KEY,
  stream_id TEXT NOT NULL,
  sequence INTEGER NOT NULL CHECK(sequence>=1),
  event_type TEXT NOT NULL CHECK(event_type IN (
    'IDENTITY_VERIFIED',
    'MESSAGE_SENT',
    'MESSAGE_CLAIMED',
    'REPLY_PERSISTED',
    'REPLY_REPLAYED',
    'MESSAGE_ACKNOWLEDGED',
    'MESSAGE_RELEASED',
    'MESSAGE_LEASE_EXPIRED',
    'MESSAGE_EXPIRED',
    'MESSAGE_DEAD_LETTERED'
  )),
  actor_kind TEXT NOT NULL CHECK(actor_kind IN ('PARTICIPANT','SYSTEM')),
  actor_id TEXT NOT NULL,
  subject_conversation_id TEXT,
  subject_message_id TEXT,
  subject_nexus_message_id TEXT,
  occurred_at TEXT NOT NULL,
  previous_event_hash TEXT,
  event_hash TEXT NOT NULL,
  details_json TEXT NOT NULL,
  UNIQUE(stream_id, sequence),
  CHECK(stream_id GLOB 'participant:*' OR stream_id GLOB 'agent:*' OR stream_id GLOB 'model:*'),
  CHECK(previous_event_hash IS NULL OR length(previous_event_hash)=64),
  CHECK(length(event_hash)=64)
);

INSERT INTO conduit_audit_events_v2(
  event_id, stream_id, sequence, event_type, actor_kind, actor_id,
  subject_conversation_id, subject_message_id, subject_nexus_message_id,
  occurred_at, previous_event_hash, event_hash, details_json
)
SELECT
  event_id, stream_id, sequence, event_type, actor_kind, actor_id,
  subject_conversation_id, subject_message_id, subject_nexus_message_id,
  occurred_at, previous_event_hash, event_hash, details_json
FROM conduit_audit_events
ORDER BY stream_id, sequence;

DROP TABLE conduit_audit_events;
ALTER TABLE conduit_audit_events_v2 RENAME TO conduit_audit_events;

CREATE INDEX idx_conduit_audit_stream
  ON conduit_audit_events(stream_id, sequence);
CREATE INDEX idx_conduit_audit_type
  ON conduit_audit_events(event_type, occurred_at);

CREATE TRIGGER trg_conduit_audit_no_replace
BEFORE INSERT ON conduit_audit_events
WHEN EXISTS (
  SELECT 1 FROM conduit_audit_events
  WHERE event_id=NEW.event_id OR (stream_id=NEW.stream_id AND sequence=NEW.sequence)
)
BEGIN
  SELECT RAISE(ABORT, 'CONDUIT_AUDIT_APPEND_ONLY');
END;

CREATE TRIGGER trg_conduit_audit_no_update
BEFORE UPDATE ON conduit_audit_events
BEGIN
  SELECT RAISE(ABORT, 'CONDUIT_AUDIT_APPEND_ONLY');
END;

CREATE TRIGGER trg_conduit_audit_no_delete
BEFORE DELETE ON conduit_audit_events
BEGIN
  SELECT RAISE(ABORT, 'CONDUIT_AUDIT_APPEND_ONLY');
END;
