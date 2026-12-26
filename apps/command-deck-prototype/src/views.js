import {
  appendText,
  isSafeId,
  makeButton,
  makeElement,
  makePanelHeading,
  makeStatus
} from "./dom.js";

function metricCard(documentRef, label, value, foot) {
  const card = makeElement(documentRef, "article", "metric-card");
  appendText(documentRef, card, "p", "metric-label", label);
  appendText(documentRef, card, "p", "metric-value", value);
  appendText(documentRef, card, "p", "metric-foot", foot);
  return card;
}

function taskSummaryRow(documentRef, task) {
  const row = makeElement(documentRef, "div", "task-row");
  const copy = makeElement(documentRef, "div", "task-copy");
  appendText(documentRef, copy, "strong", "", task.title ?? "Untitled task");
  appendText(documentRef, copy, "small", "", `${task.project_name ?? "No project"} · ${task.agent_name ?? "Unassigned"}`);
  row.append(copy, makeStatus(documentRef, task.status));
  return row;
}

export function renderOverview(documentRef, snapshot) {
  const page = makeElement(documentRef, "section");
  const counts = snapshot.counts ?? {};
  const countKeys = [
    "queuedTasks", "runningTasks", "reviewRequiredTasks",
    "completedTasks", "failedTasks", "cancelledTasks"
  ];
  const hasCounts = countKeys.every((key) => Number.isSafeInteger(counts[key]) && counts[key] >= 0);
  const taskCount = hasCounts
    ? countKeys.reduce((total, key) => total + counts[key], 0)
    : snapshot.tasks.length;
  const runningCount = Number.isSafeInteger(counts.runningTasks)
    ? counts.runningTasks
    : snapshot.tasks.filter((task) => task.status === "RUNNING").length;
  const reviewCount = Number.isSafeInteger(counts.reviewRequiredTasks)
    ? counts.reviewRequiredTasks
    : snapshot.tasks.filter((task) => task.status === "REVIEW_REQUIRED").length;
  const pendingCount = Number.isSafeInteger(counts.pendingApprovals)
    ? counts.pendingApprovals
    : snapshot.approvals.filter((item) => item.status === "PENDING").length;
  const isHub = snapshot.source === "LOCAL_HUB_READ_ONLY";

  const metrics = makeElement(documentRef, "div", "metric-grid");
  metrics.append(
    metricCard(documentRef, "Tracked tasks", taskCount, isHub ? "Across all task states" : "In this demo workspace"),
    metricCard(documentRef, "Running", runningCount, isHub ? "Current Hub task state" : "Currently active in the fixture"),
    metricCard(documentRef, "Owner review", pendingCount + reviewCount, "Pending approvals and review tasks"),
    metricCard(documentRef, "Participants", snapshot.agents.length, isHub ? "Registered Hub participants" : "Declared demo participants")
  );
  page.append(metrics);

  const columns = makeElement(documentRef, "div", "two-column");
  const tasksPanel = makeElement(documentRef, "section", "panel");
  tasksPanel.append(makePanelHeading(documentRef, "Recent tasks", isHub ? "Latest local Hub records" : "Latest demo records"));
  const taskList = makeElement(documentRef, "div", "task-list");
  for (const task of snapshot.tasks.slice(0, 4)) taskList.append(taskSummaryRow(documentRef, task));
  if (taskCount === 0) taskList.append(makeEmptyState(documentRef, isHub ? "No tasks are present in the local Hub." : "No tasks are present in this demo workspace."));
  tasksPanel.append(taskList);

  const sidePanel = makeElement(documentRef, "section", "panel");
  sidePanel.append(makePanelHeading(documentRef, "Participants", isHub ? "Local Hub registry" : "Mock registry"));
  const agentList = makeElement(documentRef, "div", "activity-list");
  for (const agent of snapshot.agents) {
    const item = makeElement(documentRef, "div", "activity-item");
    const marker = makeElement(documentRef, "span", "activity-marker");
    const copy = makeElement(documentRef, "div", "activity-copy");
    appendText(documentRef, copy, "strong", "", agent.name);
    appendText(documentRef, copy, "small", "", agent.role);
    item.append(marker, copy, makeStatus(documentRef, agent.state));
    agentList.append(item);
  }
  sidePanel.append(agentList);
  columns.append(tasksPanel, sidePanel);
  page.append(columns);

  const activityPanel = makeElement(documentRef, "section", "panel");
  activityPanel.append(makePanelHeading(documentRef, "Recent activity", isHub ? "Latest local Hub events" : "Append-only event preview"));
  const activityList = makeElement(documentRef, "div", "activity-list");
  for (const event of snapshot.events.slice(0, 3)) {
    const item = makeElement(documentRef, "div", "activity-item");
    item.append(makeElement(documentRef, "span", "activity-marker"));
    const copy = makeElement(documentRef, "div", "activity-copy");
    appendText(documentRef, copy, "strong", "", event.message);
    appendText(documentRef, copy, "small", "", `${event.actor} · ${event.at}`);
    item.append(copy);
    activityList.append(item);
  }
  if (snapshot.events.length === 0) activityList.append(makeEmptyState(documentRef, isHub ? "No Hub events have been recorded." : "No activity has been recorded."));
  activityPanel.append(activityList);
  page.append(activityPanel);
  return page;
}

export function renderTaskRow(documentRef, task) {
  const row = makeElement(documentRef, "tr");
  const titleCell = makeElement(documentRef, "td");
  appendText(documentRef, titleCell, "strong", "", task.title ?? "Untitled task");
  appendText(documentRef, titleCell, "small", "", task.id ?? "No reference");
  const projectCell = makeElement(documentRef, "td", "", task.project_name ?? "—");
  const agentCell = makeElement(documentRef, "td", "", task.agent_name ?? "Unassigned");
  const priorityCell = makeElement(documentRef, "td", "", task.priority ?? "NORMAL");
  const statusCell = makeElement(documentRef, "td");
  statusCell.append(makeStatus(documentRef, task.status));
  const updatedCell = makeElement(documentRef, "td", "", task.updated_at ?? "—");
  row.append(titleCell, projectCell, agentCell, priorityCell, statusCell, updatedCell);
  return row;
}

function makeEmptyState(documentRef, message) {
  return makeElement(documentRef, "p", "empty-state", message);
}

export function renderTasks(documentRef, tasks, pageInfo = null, onLoadMore = null, loadingMore = false) {
  const page = makeElement(documentRef, "section");
  const toolbar = makeElement(documentRef, "div", "task-toolbar");
  const search = makeElement(documentRef, "input", "search-input");
  search.type = "search";
  search.placeholder = "Search task, project or participant";
  search.setAttribute("aria-label", "Search tasks");
  toolbar.append(search);
  page.append(toolbar);

  const wrap = makeElement(documentRef, "div", "table-wrap");
  const table = makeElement(documentRef, "table");
  const thead = makeElement(documentRef, "thead");
  const headerRow = makeElement(documentRef, "tr");
  for (const heading of ["Task", "Project", "Participant", "Priority", "State", "Updated"]) {
    headerRow.append(makeElement(documentRef, "th", "", heading));
  }
  thead.append(headerRow);
  const tbody = makeElement(documentRef, "tbody");
  const updateRows = () => {
    const query = search.value.trim().toLocaleLowerCase();
    const filtered = tasks.filter((task) => [
      task.title, task.project_name, task.agent_name, task.id
    ].some((value) => String(value ?? "").toLocaleLowerCase().includes(query)));
    tbody.replaceChildren();
    if (filtered.length === 0) {
      const row = makeElement(documentRef, "tr");
      const cell = makeElement(documentRef, "td", "", tasks.length === 0 ? "No tasks in this workspace." : "No tasks match this search.");
      cell.setAttribute("colspan", "6");
      row.append(cell);
      tbody.append(row);
      return;
    }
    for (const task of filtered) tbody.append(renderTaskRow(documentRef, task));
  };
  search.addEventListener("input", updateRows);
  updateRows();
  table.append(thead, tbody);
  wrap.append(table);
  page.append(wrap);
  if (pageInfo?.hasMore && typeof onLoadMore === "function") {
    const loadMore = makeButton(documentRef, loadingMore ? "Loading more…" : "Load more tasks", "secondary", onLoadMore, loadingMore);
    loadMore.setAttribute("aria-label", "Load more tasks");
    page.append(loadMore);
  }
  return page;
}

export function renderApprovalCard(documentRef, approval, onDecision = () => {}, readOnly = false) {
  const card = makeElement(documentRef, "article", "panel approval-card");
  const heading = makeElement(documentRef, "div", "panel-heading");
  appendText(documentRef, heading, "h2", "", approval.summary ?? "Unlabelled approval");
  heading.append(makeStatus(documentRef, approval.risk, "risk"));
  card.append(heading);

  const summary = makeElement(documentRef, "p", "approval-summary",
    `${approval.agent_name ?? "Unknown participant"} · ${approval.project_name ?? "No project"}`);
  card.append(summary);

  const meta = makeElement(documentRef, "div", "approval-meta");
  for (const [label, value] of [
    ["Resource", approval.resource ?? "Unspecified"],
    ["Reference", approval.id ?? "Unavailable"]
  ]) {
    const block = makeElement(documentRef, "div", "meta-block");
    appendText(documentRef, block, "span", "meta-label", label);
    appendText(documentRef, block, "strong", "meta-value", value);
    meta.append(block);
  }
  card.append(meta);

  const actions = makeElement(documentRef, "div", "button-row");
  const canAct = !readOnly && isSafeId(approval.id) && approval.status === "PENDING";
  const id = canAct ? approval.id : null;
  actions.append(
    makeButton(documentRef, "Approve once", "primary",
      () => { if (id) onDecision(id, "APPROVED"); }, !canAct),
    makeButton(documentRef, "Deny", "danger",
      () => { if (id) onDecision(id, "DENIED"); }, !canAct)
  );
  card.append(actions);
  return card;
}

export function renderApprovals(documentRef, approvals, onDecision = () => {}, options = {}) {
  const page = makeElement(documentRef, "section", "approval-list");
  if (options.unavailable === true) {
    page.append(makeEmptyState(documentRef,
      "Approval details are withheld. The legacy approval model does not yet bind an immutable payload hash, revision, policy version and expiry."));
    return page;
  }
  const pending = approvals.filter((item) => item.status === "PENDING");
  if (pending.length === 0) {
    const message = options.source === "hub"
      ? "There are no pending approvals in the local Hub."
      : "There are no pending approvals in this demo workspace.";
    page.append(makeEmptyState(documentRef, message));
    return page;
  }
  for (const approval of pending) {
    page.append(renderApprovalCard(documentRef, approval, onDecision, options.readOnly === true));
  }
  return page;
}
