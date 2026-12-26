const TASK_STATUSES = new Set([
  "QUEUED",
  "RUNNING",
  "REVIEW_REQUIRED",
  "COMPLETED",
  "FAILED",
  "CANCELLED"
]);
const TASK_PRIORITIES = new Set(["LOW", "NORMAL", "HIGH", "CRITICAL"]);

const AGENT_KINDS = Object.freeze({
  orchestrator: "SUPERVISOR",
  "coding-agent": "WORKER",
  "cross-device-agent": "REASONING",
  native: "WORKER"
});

const AGENT_STATUSES = Object.freeze({
  CONNECTED_VIA_TUNNEL: "AVAILABLE",
  PREFLIGHT_READY: "AVAILABLE",
  PLANNED: "OFFLINE",
  NOT_INSTALLED: "DISABLED"
});

const ERROR_MESSAGES = Object.freeze({
  sourceUnavailable: "The local data source is unavailable.",
  malformedOverview: "The source returned an unsupported overview shape.",
  malformedTasks: "The source returned an unsupported or incomplete task record.",
  taskPagination: "The legacy task source cannot prove a complete page of at most 100 records.",
  malformedParticipants: "The source returned an unsupported participant record.",
  participantPagination: "The participant source exceeds the v1 page limit.",
  eventsNotSupported: "The legacy event feed does not provide a stable v1 pagination cursor.",
  approvalsNotSupported: "The legacy approval record lacks immutable revision, payload hash, policy version and expiry bindings."
});

function isRecord(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function safeId(value) {
  return typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,79}$/.test(value);
}

function boundedText(value, maxLength, allowEmpty = false) {
  return typeof value === "string" &&
    value.length <= maxLength &&
    (allowEmpty || value.length > 0);
}

function timestamp(value) {
  if (typeof value !== "string" || value.length > 40) return null;
  const parsed = new Date(value);
  if (!Number.isFinite(parsed.getTime())) return null;
  return parsed.toISOString();
}

function requestEnvelope(requestId, data) {
  return { schemaVersion: 1, requestId, data };
}

function errorEnvelope(requestId, message) {
  return {
    schemaVersion: 1,
    requestId,
    error: {
      code: "UNAVAILABLE",
      message,
      retryable: false
    }
  };
}

function countGroups(groups, allowed, target) {
  if (!Array.isArray(groups)) return null;
  const result = Object.fromEntries(target.map((key) => [key, 0]));
  for (const group of groups) {
    if (!isRecord(group) || typeof group.status !== "string" ||
        !Number.isSafeInteger(group.n) || group.n < 0 ||
        !Object.hasOwn(allowed, group.status)) return null;
    const targetKey = allowed[group.status];
    if (targetKey !== null) result[targetKey] += group.n;
  }
  return result;
}

const TASK_COUNT_MAP = Object.freeze({
  QUEUED: "queuedTasks",
  RUNNING: "runningTasks",
  REVIEW_REQUIRED: "reviewRequiredTasks",
  COMPLETED: "completedTasks",
  FAILED: "failedTasks",
  CANCELLED: "cancelledTasks"
});

const AGENT_COUNT_MAP = Object.freeze({
  CONNECTED_VIA_TUNNEL: "onlineParticipants",
  NOT_INSTALLED: null,
  PLANNED: null,
  PREFLIGHT_READY: null
});

export function createReadOnlyAdapter(transport, options = {}) {
  const requiredMethods = [
    "getOverview",
    "listTasks",
    "listAgents",
    "countPendingApprovals"
  ];
  if (!isRecord(transport) ||
      requiredMethods.some((method) => typeof transport[method] !== "function")) {
    throw new TypeError("Read-only host transport is missing a required GET method.");
  }

  const createRequestId = options.createRequestId ?? (() =>
    globalThis.crypto?.randomUUID?.() ?? `req-${Date.now()}-local`
  );

  function requestId() {
    const value = createRequestId();
    if (!safeId(value)) throw new TypeError("Request ID factory returned an invalid identifier.");
    return value;
  }

  async function getOverview() {
    const id = requestId();
    try {
      const [raw, pendingApprovals] = await Promise.all([
        transport.getOverview(),
        transport.countPendingApprovals()
      ]);
      if (!isRecord(raw) || !Number.isSafeInteger(raw.projects) || raw.projects < 0 ||
          !Number.isSafeInteger(pendingApprovals) || pendingApprovals < 0) {
        return errorEnvelope(id, ERROR_MESSAGES.malformedOverview);
      }

      const taskCounts = countGroups(raw.tasks, TASK_COUNT_MAP, [
        "queuedTasks", "runningTasks", "reviewRequiredTasks",
        "completedTasks", "failedTasks", "cancelledTasks"
      ]);
      const participantCounts = countGroups(raw.agents, AGENT_COUNT_MAP, ["onlineParticipants"]);
      if (!taskCounts || !participantCounts) {
        return errorEnvelope(id, ERROR_MESSAGES.malformedOverview);
      }

      return requestEnvelope(id, {
        generatedAt: (options.now?.() ?? new Date()).toISOString(),
        counts: {
          ...taskCounts,
          pendingApprovals,
          onlineParticipants: participantCounts.onlineParticipants
        }
      });
    } catch {
      return errorEnvelope(id, ERROR_MESSAGES.sourceUnavailable);
    }
  }

  async function listTasks() {
    const id = requestId();
    try {
      const raw = await transport.listTasks();
      if (!Array.isArray(raw)) return errorEnvelope(id, ERROR_MESSAGES.malformedTasks);
      if (raw.length > 100) return errorEnvelope(id, ERROR_MESSAGES.taskPagination);

      const items = [];
      for (const task of raw) {
        if (!isRecord(task) ||
            !safeId(task.id) ||
            !boundedText(task.title, 180) ||
            !TASK_STATUSES.has(task.status) ||
            !TASK_PRIORITIES.has(task.priority) ||
            (task.project_id !== null && task.project_id !== undefined && !safeId(task.project_id)) ||
            (task.agent_id !== null && task.agent_id !== undefined && !safeId(task.agent_id)) ||
            (task.project_name !== null && task.project_name !== undefined && !boundedText(task.project_name, 120, true)) ||
            (task.agent_name !== null && task.agent_name !== undefined && !boundedText(task.agent_name, 120, true))) {
          return errorEnvelope(id, ERROR_MESSAGES.malformedTasks);
        }

        const createdAt = timestamp(task.created_at);
        const updatedAt = timestamp(task.updated_at);
        if (!createdAt || !updatedAt) return errorEnvelope(id, ERROR_MESSAGES.malformedTasks);

        items.push({
          id: task.id,
          title: task.title,
          projectId: task.project_id ?? null,
          projectName: task.project_name ?? null,
          agentId: task.agent_id ?? null,
          agentName: task.agent_name ?? null,
          priority: task.priority,
          status: task.status,
          createdAt,
          updatedAt
        });
      }

      return requestEnvelope(id, {
        items,
        page: { hasMore: false, nextCursor: null }
      });
    } catch {
      return errorEnvelope(id, ERROR_MESSAGES.sourceUnavailable);
    }
  }

  async function listParticipants() {
    const id = requestId();
    try {
      const raw = await transport.listAgents();
      if (!Array.isArray(raw)) return errorEnvelope(id, ERROR_MESSAGES.malformedParticipants);
      if (raw.length > 100) return errorEnvelope(id, ERROR_MESSAGES.participantPagination);

      const items = [];
      for (const agent of raw) {
        if (!isRecord(agent) ||
            !safeId(agent.id) ||
            !boundedText(agent.name, 120) ||
            !Object.hasOwn(AGENT_KINDS, agent.kind) ||
            !Object.hasOwn(AGENT_STATUSES, agent.status)) {
          return errorEnvelope(id, ERROR_MESSAGES.malformedParticipants);
        }
        const role = boundedText(agent.description, 180, true)
          ? agent.description
          : agent.name;
        items.push({
          id: agent.id,
          name: agent.name,
          kind: AGENT_KINDS[agent.kind],
          status: AGENT_STATUSES[agent.status],
          role,
          lastSeenAt: null
        });
      }

      return requestEnvelope(id, {
        items,
        page: { hasMore: false, nextCursor: null }
      });
    } catch {
      return errorEnvelope(id, ERROR_MESSAGES.sourceUnavailable);
    }
  }

  async function listEvents() {
    const id = requestId();
    return errorEnvelope(id, ERROR_MESSAGES.eventsNotSupported);
  }

  async function listApprovals() {
    const id = requestId();
    return errorEnvelope(id, ERROR_MESSAGES.approvalsNotSupported);
  }

  return Object.freeze({
    getOverview,
    listTasks,
    listParticipants,
    listEvents,
    listApprovals
  });
}
