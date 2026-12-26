'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const test = require('node:test');
const { pathToFileURL } = require('node:url');

const appRoot = path.resolve(__dirname, '..');

class FakeElement {
  constructor(tagName) {
    this.tagName = tagName.toUpperCase();
    this.children = [];
    this.attributes = new Map();
    this.listeners = new Map();
    this.className = '';
    this.type = '';
    this.value = '';
    this.disabled = false;
    this._text = '';
  }
  set textContent(value) {
    this._text = String(value);
    this.children = [];
  }
  get textContent() {
    return this._text + this.children.map(child => child.textContent).join('');
  }
  append(...nodes) { this.children.push(...nodes); }
  replaceChildren(...nodes) { this._text = ''; this.children = [...nodes]; }
  setAttribute(name, value) { this.attributes.set(name, String(value)); }
  addEventListener(name, callback) { this.listeners.set(name, callback); }
  click() {
    if (!this.disabled) this.listeners.get('click')?.({ target: this, currentTarget: this });
  }
}

function flatten(node) {
  return [node, ...node.children.flatMap(flatten)];
}

test('expired host session is visible and offers an explicit safe reopen action', async t => {
  const priorDocument = global.document;
  const priorWindow = global.window;
  const priorFetch = global.fetch;
  let reloadCount = 0;
  const root = new FakeElement('div');
  global.document = {
    getElementById: id => id === 'app' ? root : null,
    createElement: tag => new FakeElement(tag)
  };
  global.window = { location: { search: '', reload: () => { reloadCount += 1; } } };
  global.fetch = async () => new Response(JSON.stringify({
    schemaVersion: 1,
    requestId: 'req-session-test',
    error: {
      code: 'SESSION_EXPIRED',
      message: 'The local read-only session expired. Reload this page to reopen the Command Deck.',
      retryable: false
    }
  }), { status: 401, headers: { 'Content-Type': 'application/json' } });

  t.after(() => {
    global.document = priorDocument;
    global.window = priorWindow;
    global.fetch = priorFetch;
  });

  await import(pathToFileURL(path.join(appRoot, 'src', 'main.js')).href + '?source=host');
  await new Promise(resolve => setImmediate(resolve));
  await new Promise(resolve => setTimeout(resolve, 0));

  const nodes = flatten(root);
  const badge = nodes.find(node => node.className.includes('prototype-tag--expired'));
  assert.ok(badge);
  assert.equal(badge.textContent, 'SESSION EXPIRED');
  assert.match(root.textContent, /local read-only session expired/i);
  const reopen = nodes.find(node => node.tagName === 'BUTTON' && node.textContent === 'Reopen local session');
  assert.ok(reopen);
  assert.equal(nodes.some(node => node.tagName === 'BUTTON' && node.textContent === 'Retry'), false);
  reopen.click();
  assert.equal(reloadCount, 1);
});
