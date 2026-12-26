import { createMockApi } from "./mock-api.js";
import { createHostApi } from "./host-api-client.js";
import {
  appendText,
  makeButton,
  makeElement,
  makePageHeading
} from "./dom.js";
import {
  renderApprovals,
  renderOverview,
  renderTasks
} from "./views.js";

const NAV_ITEMS = Object.freeze([
  Object.freeze({ id: "overview", label: "Overview", symbol: "◫" }),
  Object.freeze({ id: "tasks", label: "Tasks", symbol: "≡" }),
  Object.freeze({ id: "approvals", label: "Approvals", symbol: "◇" })
]);

const DEMO_PAGE_COPY = Object.freeze({
  overview: Object.freeze({
    eyebrow: "OPERATIONS / OVERVIEW",
    title: "Command Deck",
    description: "A compact view of tasks, participants and recent activity. All records on this screen are synthetic demo data."
  }),
  tasks: Object.freeze({
    eyebrow: "WORK / TASKS",
    title: "Task register",
    description: "Search the mock task list and review its owner, project, priority and lifecycle state."
  }),
  approvals: Object.freeze({
    eyebrow: "GOVERNANCE / OWNER REVIEW",
    title: "Approval inbox",
    description: "These buttons record an in-memory demo decision only. They are not connected to Hub permissions or execution."
  })
});

const HOST_PAGE_COPY = Object.freeze({
  overview: Object.freeze({
    eyebrow: "LOCAL HUB / OVERVIEW",
    title: "Command Deck",
    description: "Live local Hub state through a read-only host bridge. No task execution or approval decisions are available in this view."
  }),
  tasks: Object.freeze({
    eyebrow: "LOCAL HUB / TASKS",
    title: "Task register",
    description: "Browse the local task register. Additional pages are loaded through bounded, signed cursors."
  }),
  approvals: Object.freeze({
    eyebrow: "LOCAL HUB / GOVERNANCE",
    title: "Approval inbox",
    description: "Approval details remain withheld until the owner-decision binding is implemented and independently verified."
  })
});

function shellElement(documentRef, tag, className = "", text = undefined) {
  const element = documentRef.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = String(text);
  return element;
}

export function startCommandDeck(root, api, documentRef = document, options = {}) {
  const readOnly = options.readOnly === true;
  const pageCopy = readOnly ? HOST_PAGE_COPY : DEMO_PAGE_COPY;
  const state = {
    view: "overview",
    phase: "loading",
    snapshot: null,
    error: null,
    sessionExpired: false,
    notice: null,
    busy: false,
    loadingMore: false
  };

  function render() {
    const shell = shellElement(documentRef, "div", "app-shell");
    const topbar = shellElement(documentRef, "header", "topbar");
    const brand = shellElement(documentRef, "div", "brand");
    brand.append(
      shellElement(documentRef, "div", "brand-mark", "O"),
      (() => {
        const name = shellElement(documentRef, "div");
        name.append(
          shellElement(documentRef, "div", "brand-name", "OBLIVION"),
          shellElement(documentRef, "div", "brand-subtitle", "CONTROL HUB")
        );
        return name;
      })()
    );
    const hostBadgeLabel = !readOnly
      ? "LOCAL PROTOTYPE"
      : state.sessionExpired
        ? "SESSION EXPIRED"
        : state.phase === "ready"
          ? "HOST ONLINE · READ-ONLY"
          : state.phase === "error" ? "HOST UNAVAILABLE" : "CONNECTING…";
    const hostBadgeClass = state.sessionExpired
      ? "prototype-tag prototype-tag--expired"
      : state.phase === "ready" ? "prototype-tag prototype-tag--connected"
        : state.phase === "error" ? "prototype-tag prototype-tag--offline" : "prototype-tag";
    const hostBadge = shellElement(documentRef, "span", hostBadgeClass, hostBadgeLabel);
    hostBadge.setAttribute("role", "status");
    hostBadge.setAttribute("aria-live", "polite");
    topbar.append(brand, hostBadge);
    shell.append(topbar);

    const sidebar = shellElement(documentRef, "aside", "sidebar");
    sidebar.append(shellElement(documentRef, "p", "nav-label", "Workspace"));
    const nav = shellElement(documentRef, "nav", "nav-list");
    nav.setAttribute("aria-label", "Command Deck sections");
    for (const item of NAV_ITEMS) {
      const button = makeButton(documentRef, item.label, "secondary", () => {
        state.view = item.id;
        state.notice = null;
        render();
      });
      button.className = "nav-button";
      button.setAttribute("aria-current", state.view === item.id ? "page" : "false");
      const symbol = shellElement(documentRef, "span", "nav-symbol", item.symbol);
      button.replaceChildren(symbol, shellElement(documentRef, "span", "", item.label));
      nav.append(button);
    }
    sidebar.append(nav);
    sidebar.append(shellElement(documentRef, "div", "sidebar-note",
      readOnly
        ? "Local Hub data · read only · no approval commands"
        : "Prototype mode · mock data only · no private Hub connection"));
    shell.append(sidebar);

    const content = shellElement(documentRef, "main", "content");
    const copy = pageCopy[state.view] ?? pageCopy.overview;
    content.append(makePageHeading(documentRef, copy.eyebrow, copy.title, copy.description));

    if (state.notice) {
      const notice = shellElement(documentRef, "p", "notice", state.notice);
      notice.setAttribute("role", "status");
      content.append(notice);
    }

    if (state.phase === "loading") {
      const loading = shellElement(documentRef, "p", "notice",
        readOnly ? "Reading local Hub records…" : "Loading demo records…");
      loading.setAttribute("role", "status");
      content.append(loading);
    } else if (state.phase === "error") {
      const error = shellElement(documentRef, "div", "notice notice--error", state.error);
      error.setAttribute("role", "alert");
      if (readOnly && state.sessionExpired) {
        const reopen = makeButton(documentRef, "Reopen local session", "secondary", () => {
          if (typeof options.reopenSession === "function") options.reopenSession();
        });
        content.append(error, reopen);
      } else {
        const retry = makeButton(documentRef, "Retry", "secondary", () => refresh());
        content.append(error, retry);
      }
    } else if (state.snapshot) {
      let page;
      if (state.view === "tasks") {
        page = renderTasks(
          documentRef,
          state.snapshot.tasks,
          state.snapshot.tasksPage,
          () => loadMoreTasks(),
          state.loadingMore
        );
      } else if (state.view === "approvals") {
        page = renderApprovals(
          documentRef,
          state.snapshot.approvals,
          (id, decision) => decide(id, decision),
          {
            unavailable: state.snapshot.approvalsUnavailable === true,
            source: readOnly ? "hub" : "demo",
            readOnly
          }
        );
      } else {
        page = renderOverview(documentRef, state.snapshot);
      }
      content.append(page);
    }

    appendText(documentRef, content, "p", "footer-note",
      readOnly
        ? "Read-only local Hub data. No task execution, approval decision or external dispatch is connected."
        : "Local prototype only. Mock adapter, no network requests, no credentials and no real approvals.");
    shell.append(content);
    root.replaceChildren(shell);
  }

  async function refresh() {
    state.phase = "loading";
    state.error = null;
    state.sessionExpired = false;
    render();
    try {
      state.snapshot = await api.getSnapshot();
      state.phase = "ready";
    } catch (error) {
      state.phase = "error";
      state.sessionExpired = readOnly && error?.code === "SESSION_EXPIRED";
      state.error = error instanceof Error ? error.message : "The data source failed.";
    }
    render();
  }

  async function loadMoreTasks() {
    if (state.loadingMore || !state.snapshot?.tasksPage?.hasMore ||
        typeof api.getMoreTasks !== "function") return;

    state.loadingMore = true;
    render();
    try {
      const next = await api.getMoreTasks(state.snapshot.tasksPage.nextCursor);
      state.snapshot.tasks.push(...next.items);
      state.snapshot.tasksPage = next.page;
    } catch (error) {
      if (readOnly && error?.code === "SESSION_EXPIRED") {
        state.phase = "error";
        state.sessionExpired = true;
        state.error = error.message;
      } else {
        state.notice = error instanceof Error ? error.message : "The next task page could not be loaded.";
      }
    } finally {
      state.loadingMore = false;
      render();
    }
  }

  async function decide(id, decision) {
    if (readOnly) {
      state.notice = "Approval decisions are disabled in this read-only view.";
      render();
      return;
    }
    if (state.busy) return;
    state.busy = true;
    state.notice = "Recording a demo-only decision…";
    render();
    try {
      state.snapshot = await api.decideApproval(id, decision);
      state.notice = "Demo decision recorded in memory. No real Hub action was performed.";
    } catch (error) {
      state.notice = error instanceof Error ? error.message : "The demo decision could not be recorded.";
    } finally {
      state.busy = false;
      render();
    }
  }

  render();
  void refresh();
  return Object.freeze({
    navigate(view) {
      if (!Object.hasOwn(pageCopy, view)) return;
      state.view = view;
      state.notice = null;
      render();
    },
    refresh,
    getState() {
      return structuredClone(state);
    }
  });
}

const root = document.getElementById("app");
const hostMode = new URL(import.meta.url).searchParams.get("source") === "host";
const query = new URLSearchParams(window.location.search);
const demo = ["normal", "empty", "error"].includes(query.get("demo"))
  ? query.get("demo")
  : "normal";

startCommandDeck(
  root,
  hostMode ? createHostApi() : createMockApi({ scenario: demo }),
  document,
  { readOnly: hostMode, reopenSession: () => window.location.reload() }
);
