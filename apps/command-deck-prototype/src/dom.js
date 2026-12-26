export const TASK_STATES = Object.freeze({
  QUEUED: Object.freeze({ label: "Queued", tone: "neutral" }),
  RUNNING: Object.freeze({ label: "Running", tone: "warning" }),
  REVIEW_REQUIRED: Object.freeze({ label: "Review required", tone: "warning" }),
  COMPLETED: Object.freeze({ label: "Completed", tone: "good" }),
  FAILED: Object.freeze({ label: "Failed", tone: "danger" }),
  CANCELLED: Object.freeze({ label: "Cancelled", tone: "neutral" })
});

export const RISK_STATES = Object.freeze({
  LOW: Object.freeze({ label: "Low", tone: "good" }),
  MEDIUM: Object.freeze({ label: "Medium", tone: "neutral" }),
  HIGH: Object.freeze({ label: "High", tone: "warning" }),
  CRITICAL: Object.freeze({ label: "Critical", tone: "danger" })
});

const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

export function isSafeId(value) {
  return typeof value === "string" && SAFE_ID.test(value);
}

export function makeElement(documentRef, tagName, className = "", text = undefined) {
  const node = documentRef.createElement(tagName);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = String(text);
  return node;
}

export function appendText(documentRef, parent, tagName, className, value) {
  const node = makeElement(documentRef, tagName, className, value);
  parent.append(node);
  return node;
}

export function makeStatus(documentRef, value, category = "task") {
  const table = category === "risk" ? RISK_STATES : TASK_STATES;
  const raw = typeof value === "string" ? value : String(value ?? "UNKNOWN");
  const known = Object.hasOwn(table, raw) ? table[raw] : null;
  const tone = known?.tone ?? "neutral";
  const label = known?.label ?? (raw.slice(0, 80) || "Unknown");
  return makeElement(documentRef, "span", `status status--${tone}`, label);
}

export function makeButton(documentRef, label, variant = "primary", onClick = () => {}, disabled = false) {
  const classes = Object.freeze({
    primary: "button",
    secondary: "button button-secondary",
    danger: "button button-danger"
  });
  const button = makeElement(documentRef, "button", classes[variant] ?? classes.secondary, label);
  button.type = "button";
  button.disabled = Boolean(disabled);
  button.addEventListener("click", onClick);
  return button;
}

export function makePageHeading(documentRef, eyebrow, title, description) {
  const wrapper = makeElement(documentRef, "header", "page-heading");
  const copy = makeElement(documentRef, "div");
  appendText(documentRef, copy, "p", "eyebrow", eyebrow);
  appendText(documentRef, copy, "h1", "", title);
  appendText(documentRef, copy, "p", "", description);
  wrapper.append(copy);
  return wrapper;
}

export function makePanelHeading(documentRef, title, subtitle = "") {
  const wrapper = makeElement(documentRef, "div", "panel-heading");
  appendText(documentRef, wrapper, "h2", "", title);
  if (subtitle) appendText(documentRef, wrapper, "small", "", subtitle);
  return wrapper;
}
