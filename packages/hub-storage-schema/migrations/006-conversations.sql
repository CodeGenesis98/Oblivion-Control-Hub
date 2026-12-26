CREATE TABLE IF NOT EXISTS conversations (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL CHECK(length(title) BETWEEN 1 AND 160),
  status TEXT NOT NULL CHECK(status IN ('ACTIVE','ARCHIVED')),
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  archived_at TEXT
);

CREATE TABLE IF NOT EXISTS conversation_participants (
  conversation_id TEXT NOT NULL,
  participant_id TEXT NOT NULL,
  participant_kind TEXT NOT NULL CHECK(participant_kind IN ('OWNER','MODEL','AGENT','BROWSER','WORKER','SYSTEM')),
  display_name TEXT NOT NULL CHECK(length(display_name) BETWEEN 1 AND 120),
  provider_id TEXT,
  model_id TEXT,
  transport_id TEXT,
  availability TEXT NOT NULL CHECK(availability IN ('AVAILABLE','ON_DEMAND','OFFLINE','DISABLED')),
  collaboration_level INTEGER NOT NULL CHECK(collaboration_level IN (1,2,3)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  last_seen_at TEXT,
  PRIMARY KEY(conversation_id, participant_id),
  FOREIGN KEY(conversation_id) REFERENCES conversations(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS conversation_messages (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL,
  sequence INTEGER NOT NULL CHECK(sequence >= 1),
  sender_id TEXT NOT NULL,
  sender_kind TEXT NOT NULL CHECK(sender_kind IN ('OWNER','MODEL','AGENT','BROWSER','WORKER','SYSTEM','TOOL')),
  recipient_id TEXT,
  message_kind TEXT NOT NULL CHECK(message_kind IN ('TEXT','STATUS','TOOL_CALL','TOOL_RESULT','ERROR')),
  content TEXT NOT NULL CHECK(length(content) <= 16000),
  status TEXT NOT NULL CHECK(status IN ('ENQUEUE_PENDING','QUEUED','CLAIMED','DELIVERED','ACKNOWLEDGED','COMPLETED','FAILED','CANCELLED')),
  nexus_message_id TEXT,
  correlation_id TEXT,
  provider_id TEXT,
  model_id TEXT,
  input_tokens INTEGER NOT NULL DEFAULT 0 CHECK(input_tokens >= 0),
  output_tokens INTEGER NOT NULL DEFAULT 0 CHECK(output_tokens >= 0),
  latency_ms INTEGER NOT NULL DEFAULT 0 CHECK(latency_ms >= 0),
  error_code TEXT,
  idempotency_key TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  delivered_at TEXT,
  completed_at TEXT,
  UNIQUE(conversation_id, sequence),
  UNIQUE(conversation_id, idempotency_key),
  FOREIGN KEY(conversation_id) REFERENCES conversations(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS conversation_runs (
  run_id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL,
  message_id TEXT NOT NULL,
  provider_id TEXT NOT NULL,
  model_id TEXT NOT NULL,
  route_mode TEXT NOT NULL CHECK(route_mode IN ('LOCAL_ONLY','PREFER_LOCAL','BALANCED','EXPLICIT')),
  status TEXT NOT NULL CHECK(status IN ('STARTED','COMPLETED','FAILED','CANCELLED','TIMED_OUT')),
  started_at TEXT NOT NULL,
  completed_at TEXT,
  latency_ms INTEGER NOT NULL DEFAULT 0 CHECK(latency_ms >= 0),
  input_tokens INTEGER NOT NULL DEFAULT 0 CHECK(input_tokens >= 0),
  output_tokens INTEGER NOT NULL DEFAULT 0 CHECK(output_tokens >= 0),
  estimated_cost_microunits INTEGER CHECK(estimated_cost_microunits IS NULL OR estimated_cost_microunits >= 0),
  retry_count INTEGER NOT NULL DEFAULT 0 CHECK(retry_count BETWEEN 0 AND 5),
  error_code TEXT,
  FOREIGN KEY(conversation_id) REFERENCES conversations(id) ON DELETE CASCADE,
  FOREIGN KEY(message_id) REFERENCES conversation_messages(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_conversations_updated
  ON conversations(status, updated_at DESC, id ASC);

CREATE INDEX IF NOT EXISTS idx_conversation_participants_availability
  ON conversation_participants(conversation_id, availability, participant_id);

CREATE INDEX IF NOT EXISTS idx_conversation_messages_sequence
  ON conversation_messages(conversation_id, sequence DESC);

CREATE INDEX IF NOT EXISTS idx_conversation_messages_status
  ON conversation_messages(status, updated_at ASC);

CREATE INDEX IF NOT EXISTS idx_conversation_runs_message
  ON conversation_runs(message_id, started_at DESC);