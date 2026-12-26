CREATE TABLE agents (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  kind TEXT NOT NULL,
  status TEXT NOT NULL,
  description TEXT DEFAULT '',
  adapter TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE approvals (
  id TEXT PRIMARY KEY,
  agent_id TEXT NOT NULL,
  task_id TEXT,
  project_id TEXT,
  scope TEXT NOT NULL,
  resource TEXT NOT NULL,
  summary TEXT NOT NULL,
  parameters TEXT NOT NULL DEFAULT '{}',
  risk TEXT NOT NULL DEFAULT 'MEDIUM',
  status TEXT NOT NULL DEFAULT 'PENDING',
  requested_at TEXT NOT NULL,
  decided_at TEXT,
  decision_by TEXT,
  decision_note TEXT DEFAULT '',
  FOREIGN KEY(agent_id) REFERENCES agents(id)
);

CREATE TABLE authority_profiles (
  agent_id TEXT PRIMARY KEY,
  level TEXT NOT NULL DEFAULT 'RESTRICTED',
  can_delegate INTEGER NOT NULL DEFAULT 0,
  notes TEXT DEFAULT '',
  updated_at TEXT NOT NULL,
  FOREIGN KEY(agent_id) REFERENCES agents(id)
);

CREATE TABLE events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,
  kind TEXT NOT NULL,
  actor TEXT NOT NULL,
  project_id TEXT,
  task_id TEXT,
  message TEXT NOT NULL,
  metadata TEXT DEFAULT '{}'
);

CREATE TABLE execution_runs (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL,
  adapter_id TEXT NOT NULL,
  adapter_version TEXT NOT NULL,
  status TEXT NOT NULL,
  started_at TEXT NOT NULL,
  completed_at TEXT,
  stdout TEXT DEFAULT '',
  stderr TEXT DEFAULT '',
  summary TEXT DEFAULT '',
  artifacts TEXT DEFAULT '[]',
  FOREIGN KEY(task_id) REFERENCES tasks(id)
);

CREATE TABLE governance (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE permissions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  agent_id TEXT NOT NULL,
  scope TEXT NOT NULL,
  effect TEXT NOT NULL,
  resource TEXT NOT NULL,
  note TEXT DEFAULT '',
  FOREIGN KEY(agent_id) REFERENCES agents(id)
);

CREATE TABLE projects (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  kind TEXT NOT NULL,
  path TEXT,
  description TEXT DEFAULT '',
  status TEXT NOT NULL DEFAULT 'ACTIVE',
  created_at TEXT NOT NULL
);

CREATE TABLE tasks (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  project_id TEXT,
  agent_id TEXT,
  description TEXT DEFAULT '',
  status TEXT NOT NULL,
  priority TEXT NOT NULL DEFAULT 'NORMAL',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  result TEXT DEFAULT '',
  FOREIGN KEY(project_id) REFERENCES projects(id),
  FOREIGN KEY(agent_id) REFERENCES agents(id)
);

CREATE TABLE workspace_capabilities (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  scopes TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  last_used_at TEXT,
  revoked_at TEXT,
  created_by TEXT NOT NULL,
  FOREIGN KEY(agent_id) REFERENCES agents(id)
);

CREATE TABLE workspace_operation_receipts (
  idempotency_key TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  operation TEXT NOT NULL CHECK(operation='workspace.write'),
  relative_path TEXT NOT NULL,
  payload_hash TEXT NOT NULL,
  expected_hash TEXT,
  status TEXT NOT NULL CHECK(status IN ('PENDING','COMMITTED','CONFLICT')),
  result_json TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX idx_approvals_status ON approvals(status,requested_at DESC);
CREATE INDEX idx_events_at ON events(id DESC);
CREATE INDEX idx_runs_task ON execution_runs(task_id,started_at DESC);
CREATE INDEX idx_tasks_updated ON tasks(updated_at DESC);
CREATE INDEX idx_workspace_capabilities ON workspace_capabilities(workspace_id,revoked_at,expires_at);
CREATE INDEX idx_workspace_operation_task ON workspace_operation_receipts(task_id,created_at);
