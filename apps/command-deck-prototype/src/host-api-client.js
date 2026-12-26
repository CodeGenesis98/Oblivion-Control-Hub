function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function requireResponseEnvelope(body) {
  if (!isRecord(body) || body.schemaVersion !== 1 || !isRecord(body.data)) {
    throw new Error("The local Hub returned an unsupported data response.");
  }
  return body.data;
}

async function get(path) {
  let response;
  try {
    response = await fetch(path, {
      method: "GET",
      credentials: "same-origin",
      cache: "no-store",
      redirect: "error"
    });
  } catch {
    throw new Error("The local Hub host bridge is unavailable. Reopen the local Command Deck.");
  }

  let body;
  try {
    body = await response.json();
  } catch {
    throw new Error("The local Hub returned an invalid response.");
  }

  if (!response.ok) {
    const code = isRecord(body?.error) && typeof body.error.code === "string"
      ? body.error.code
      : "HOST_REQUEST_FAILED";
    const message = isRecord(body?.error) && typeof body.error.message === "string"
      ? body.error.message
      : "The local Hub request could not be completed.";
    const error = new Error(message.slice(0, 300));
    error.code = code;
    throw error;
  }
  return requireResponseEnvelope(body);
}

async function getTaskPage(cursor = null) {
  const query = new URLSearchParams({ limit: "100" });
  if (cursor) query.set("cursor", cursor);
  const data = await get("/bridge/v1/tasks?" + query.toString());
  if (!Array.isArray(data.items) || !isRecord(data.page)) {
    throw new Error("The local Hub returned an invalid task page.");
  }
  return {
    items: data.items.map(task => ({
      id: task.id,
      title: task.title,
      project_id: task.projectId,
      project_name: task.projectName,
      agent_id: task.agentId,
      agent_name: task.agentName,
      priority: task.priority,
      status: task.status,
      created_at: task.createdAt,
      updated_at: task.updatedAt
    })),
    page: data.page
  };
}

export function createHostApi() {
  return Object.freeze({
    async getSnapshot() {
      const [status, overview, tasks, participants, events] = await Promise.all([
        get("/bridge/v1/status"),
        get("/bridge/v1/overview"),
        getTaskPage(),
        get("/bridge/v1/participants?limit=100"),
        get("/bridge/v1/events?limit=5")
      ]);

      if (!isRecord(status) || status.state !== "READY" || status.mode !== "READ_ONLY_SQLITE" ||
          !isRecord(overview.counts) ||
          !Array.isArray(participants.items) ||
          !isRecord(participants.page) ||
          !Array.isArray(events.items) ||
          !isRecord(events.page)) {
        throw new Error("The local Hub returned an incomplete Command Deck snapshot.");
      }

      let approvalsUnavailable = true;
      try {
        await get("/bridge/v1/approvals");
        approvalsUnavailable = false;
      } catch {
        // Approval details are intentionally not available in this read-only phase.
      }

      return {
        source: "LOCAL_HUB_READ_ONLY",
        hostStatus: status,
        counts: overview.counts,
        tasks: tasks.items,
        tasksPage: tasks.page,
        agents: participants.items.map(agent => ({
          id: agent.id,
          name: agent.name,
          state: agent.status,
          role: agent.role
        })),
        events: events.items.map(event => ({
          id: event.id,
          message: event.message,
          actor: event.actorLabel,
          at: event.occurredAt
        })),
        eventsPage: events.page,
        approvals: [],
        approvalsUnavailable
      };
    },

    async getMoreTasks(cursor) {
      if (typeof cursor !== "string" || cursor.length < 1 || cursor.length > 512) {
        throw new Error("The task page cursor is invalid.");
      }
      return getTaskPage(cursor);
    },

    async decideApproval() {
      throw new Error("Approval details and decisions are not enabled in the read-only Command Deck.");
    }
  });
}
