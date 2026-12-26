'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { pathToFileURL } = require('node:url');
const root = path.resolve(__dirname, '..');

class FakeElement {
  constructor(tagName) {
    this.tagName = tagName.toUpperCase();
    this.children = [];
    this.attributes = new Map();
    this.listeners = new Map();
    this.dataset = Object.create(null);
    this.className = '';
    this.type = '';
    this.value = '';
    this.disabled = false;
    this._textContent = '';
  }
  set textContent(value) {
    this._textContent = String(value);
    this.children = [];
  }
  get textContent() {
    return this._textContent + this.children.map((child) => child.textContent).join('');
  }
  append(...nodes) {
    this.children.push(...nodes);
  }
  replaceChildren(...nodes) {
    this._textContent = '';
    this.children = [...nodes];
  }
  setAttribute(name, value) {
    this.attributes.set(name, String(value));
  }
  addEventListener(name, callback) {
    this.listeners.set(name, callback);
  }
  click() {
    this.listeners.get('click')?.({ target: this, currentTarget: this });
  }
}
const fakeDocument = { createElement: (tag) => new FakeElement(tag) };
function flatten(node) {
  return [node, ...node.children.flatMap(flatten)];
}

test('dynamic task and project names are assigned as text, never parsed as markup', async () => {
  const { renderTaskRow } = await import(pathToFileURL(path.join(root, 'src', 'views.js')));
  const payload = '<img src=x onerror=alert(1)><svg onload=alert(2)>';
  const row = renderTaskRow(fakeDocument, {
    id: 'task-safe-1',
    title: payload,
    project_name: payload,
    agent_name: payload,
    priority: 'NORMAL',
    status: 'RUNNING',
    updated_at: 'synthetic'
  });
  const nodes = flatten(row);
  assert.equal(nodes.some((node) => node.tagName === 'IMG' || node.tagName === 'SVG'), false);
  assert.ok(row.textContent.includes(payload));
  assert.equal(nodes.filter((node) => node._textContent === payload).length >= 1, true);
});

test('unknown status and risk values use a fixed neutral class and remain literal text', async () => {
  const { makeStatus } = await import(pathToFileURL(path.join(root, 'src', 'dom.js')));
  const payload = 'UNKNOWN"><img src=x onerror=alert(1)>';
  const status = makeStatus(fakeDocument, payload, 'task');
  const risk = makeStatus(fakeDocument, payload, 'risk');
  assert.equal(status.className, 'status status--neutral');
  assert.equal(risk.className, 'status status--neutral');
  assert.equal(status.textContent, payload);
  assert.equal(risk.textContent, payload);
  assert.equal(flatten(status).length, 1);
});

test('only strict stable IDs enable mock approval actions', async () => {
  const { renderApprovalCard } = await import(pathToFileURL(path.join(root, 'src', 'views.js')));
  const calls = [];
  const card = renderApprovalCard(fakeDocument, {
    id: 'bad-id" onclick="alert(1)',
    status: 'PENDING',
    summary: '<script>alert(1)</script>',
    risk: 'CRITICAL',
    resource: 'workspace/policy',
    agent_name: 'Synthetic worker'
  }, (...args) => calls.push(args));
  const buttons = flatten(card).filter((node) => node.tagName === 'BUTTON');
  assert.equal(buttons.length, 2);
  assert.equal(buttons.every((button) => button.disabled), true);
  buttons.forEach((button) => button.click());
  assert.deepEqual(calls, []);
  assert.ok(card.textContent.includes('<script>alert(1)</script>'));
  assert.equal(flatten(card).some((node) => node.tagName === 'SCRIPT'), false);
});

test('a valid approval ID is passed as data, not inserted into a selector or attribute', async () => {
  const { renderApprovalCard } = await import(pathToFileURL(path.join(root, 'src', 'views.js')));
  const calls = [];
  const card = renderApprovalCard(fakeDocument, {
    id: 'approval-123',
    status: 'PENDING',
    summary: 'Synthetic approval',
    risk: 'HIGH',
    resource: 'workspace/config',
    agent_name: 'Synthetic worker'
  }, (...args) => calls.push(args));
  const buttons = flatten(card).filter((node) => node.tagName === 'BUTTON');
  assert.equal(buttons.every((button) => button.disabled === false), true);
  buttons[0].click();
  assert.deepEqual(calls, [['approval-123', 'APPROVED']]);
  assert.equal(flatten(card).some((node) => node.attributes.has('data-id')), false);
});

test('empty task lists render a text-only empty row and search does not build selectors', async () => {
  const { renderTasks } = await import(pathToFileURL(path.join(root, 'src', 'views.js')));
  const page = renderTasks(fakeDocument, []);
  assert.ok(page.textContent.includes('No tasks in this workspace.'));
  const input = flatten(page).find((node) => node.tagName === 'INPUT');
  assert.ok(input);
  assert.equal(input.attributes.get('aria-label'), 'Search tasks');
  input.value = '"><script>alert(1)</script>';
  input.listeners.get('input')();
  assert.ok(page.textContent.includes('No tasks in this workspace.'));
});

test('mock API exposes empty and recoverable error scenarios without network access', async () => {
  const { createMockApi } = await import(pathToFileURL(path.join(root, 'src', 'mock-api.js')));
  const empty = await createMockApi({ scenario: 'empty' }).getSnapshot();
  assert.equal(empty.tasks.length, 0);
  assert.equal(empty.approvals.length, 0);
  await assert.rejects(() => createMockApi({ scenario: 'error' }).getSnapshot(), /simulating an unavailable/);
});

test('source tree contains no HTML parsing sinks, eval or dynamically constructed functions', () => {
  const files = [];
  function walk(directory) {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const current = path.join(directory, entry.name);
      if (entry.isDirectory()) walk(current);
      else if (/\.(?:js|mjs)$/.test(entry.name)) files.push(current);
    }
  }
  walk(path.join(root, 'src'));
  files.push(path.join(root, 'serve.mjs'));
  const forbidden = [
    /\.innerHTML\s*=/,
    /\.insertAdjacentHTML\s*\(/,
    /\.outerHTML\s*=/,
    /document\.write\s*\(/,
    /\beval\s*\(/,
    /new\s+Function\s*\(/
  ];
  for (const file of files) {
    const source = fs.readFileSync(file, 'utf8');
    for (const pattern of forbidden) {
      assert.doesNotMatch(source, pattern, path.relative(root, file));
    }
  }
});

test('static server path policy rejects traversal, malformed encoding and non-web files', async () => {
  const { resolveStaticPath, RequestPathError } = await import(pathToFileURL(path.join(root, 'src', 'server-policy.mjs')));
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'command-deck-policy-'));
  try {
    assert.equal(resolveStaticPath(temp, '/'), path.join(temp, 'index.html'));
    assert.throws(() => resolveStaticPath(temp, '/%2e%2e/secret.txt'), (error) => error instanceof RequestPathError && error.statusCode === 403);
    assert.throws(() => resolveStaticPath(temp, '/%E0%A4%A'), (error) => error instanceof RequestPathError && error.statusCode === 400);
    assert.throws(() => resolveStaticPath(temp, '/package.json'), (error) => error instanceof RequestPathError && error.statusCode === 403);
    assert.throws(() => resolveStaticPath(temp, '/..%2fsecret.js'), (error) => error instanceof RequestPathError && error.statusCode === 403);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});
