const FIXTURE = Object.freeze({
  projects: Object.freeze([
    Object.freeze({ id: "project-hub", name: "Control Hub", description: "Local-first control plane" }),
    Object.freeze({ id: "project-webpilot", name: "WebPilot", description: "Interactive browser workflow pilot" })
  ]),
  agents: Object.freeze([
    Object.freeze({ id: "agent-director", name: "The Director", state: "RUNNING", role: "Local supervisor" }),
    Object.freeze({ id: "agent-chatgpt", name: "ChatGPT", state: "AVAILABLE", role: "Reasoning participant" }),
    Object.freeze({ id: "agent-local", name: "Local executor", state: "AVAILABLE", role: "Bounded worker" })
  ]),
  tasks: Object.freeze([
    Object.freeze({ id: "task-104", title: "Verify queue recovery boundaries", project_name: "Control Hub", agent_name: "The Director", priority: "HIGH", status: "COMPLETED", updated_at: "2026-12-17T15:22:00Z" }),
    Object.freeze({ id: "task-105", title: "Review Command Deck rendering contract", project_name: "Control Hub", agent_name: "ChatGPT", priority: "NORMAL", status: "RUNNING", updated_at: "2026-12-17T15:42:00Z" }),
    Object.freeze({ id: "task-106", title: "Exercise browser session recovery", project_name: "WebPilot", agent_name: "Local executor", priority: "NORMAL", status: "QUEUED", updated_at: "2026-12-17T15:50:00Z" }),
    Object.freeze({ id: "task-107", title: "Review workspace boundary proposal", project_name: "Control Hub", agent_name: "The Director", priority: "HIGH", status: "REVIEW_REQUIRED", updated_at: "2026-12-17T16:01:00Z" })
  ]),
  approvals: Object.freeze([
    Object.freeze({ id: "approval-23", agent_name: "Local executor", summary: "Request to modify a shared project configuration", project_name: "Control Hub", resource: "workspace/configuration", risk: "HIGH", status: "PENDING" })
  ]),
  events: Object.freeze([
    Object.freeze({ id: "event-801", message: "Queue recovery verification completed", actor: "The Director", at: "2026-12-17T15:22:00Z" }),
    Object.freeze({ id: "event-802", message: "Command Deck prototype initialized with mock data", actor: "ChatGPT", at: "2026-12-17T15:42:00Z" }),
    Object.freeze({ id: "event-803", message: "Workspace boundary proposal moved to owner review", actor: "The Director", at: "2026-12-17T16:01:00Z" })
  ])
});

function clone(value) {
  return structuredClone(value);
}

export function createMockApi({ scenario = "normal" } = {}) {
  const snapshot = clone(FIXTURE);
  const decisions = [];

  if (scenario === "empty") {
    snapshot.tasks = [];
    snapshot.approvals = [];
    snapshot.events = [];
  }

  return Object.freeze({
    async getSnapshot() {
      if (scenario === "error") {
        throw new Error("The demo adapter is simulating an unavailable data source.");
      }
      return clone(snapshot);
    },

    async decideApproval(approvalId, decision) {
      if (scenario === "error") {
        throw new Error("The demo adapter is simulating an unavailable data source.");
      }
      if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(approvalId)) {
        throw new Error("Invalid approval reference.");
      }
      if (decision !== "APPROVED" && decision !== "DENIED") {
        throw new Error("Unsupported demo decision.");
      }
      const approval = snapshot.approvals.find((item) => item.id === approvalId);
      if (!approval || approval.status !== "PENDING") {
        throw new Error("Approval is no longer pending.");
      }
      approval.status = decision;
      decisions.push({ approvalId, decision });
      snapshot.events.unshift({
        id: `event-demo-${decisions.length}`,
        message: `Demo-only decision recorded: ${decision.toLowerCase()} ${approvalId}`,
        actor: "Prototype owner",
        at: new Date().toISOString()
      });
      return clone(snapshot);
    }
  });
}
