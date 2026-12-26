'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');

const journal = require('../../packages/runtime-config/acquisition-journal.cjs');
const {
  WindowsAcquisitionJournalStore,
  WindowsAcquisitionJournalStoreError
} = require('../../packages/runtime-config/windows-acquisition-journal-store.cjs');

const TX_ID = '1234567890abcdef1234567890abcdef';
const ROOT_PATH = 'C:\\HubTest\\AcquisitionRoot';
const ROOT_ID = '0000000000000001:0123456789abcdef0123456789abcdef';

function makeRecords() {
  const begin = journal.beginAcquisitionJournal({
    txId: TX_ID,
    journalRootIdentity: ROOT_ID,
    allowedRoots: [{ path: ROOT_PATH, identity: ROOT_ID }],
    createdAtUtc: '2026-12-18T15:00:00.000Z'
  });
  return journal.appendJournalRecord(begin, 'CREATE_INTENT', {
    operationId: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    allowedRootIdentity: ROOT_ID,
    parentIdentity: ROOT_ID,
    parentPath: ROOT_PATH,
    leafName: 'runtime-data',
    objectType: 'directory',
    eaNonce: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'
  });
}

function makeChild(writeBehavior) {
  const child = new EventEmitter();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.stdin = {
    destroyed: false,
    write(line, encoding, callback) {
      writeBehavior({ line, encoding, callback, child });
    },
    end() {
      this.destroyed = true;
    }
  };
  child.exitCode = null;
  child.signalCode = null;
  child.killed = false;
  child.kill = () => {
    if (child.signalCode !== null || child.exitCode !== null) return;
    child.killed = true;
    child.signalCode = 'SIGKILL';
    child.stdin.destroyed = true;
    child.stdout.end();
    child.emit('close', null, 'SIGKILL');
  };
  return child;
}

function makeStore(child, timeoutMs = 100) {
  return new WindowsAcquisitionJournalStore(child, {
    txId: TX_ID,
    timeoutMs
  });
}

test('Store poisons itself and cancels the response waiter when stdin reports a write error', async t => {
  const child = makeChild(({ callback }) => {
    setImmediate(() => callback(new Error('synthetic pipe failure')));
  });
  const store = makeStore(child, 1000);
  t.after(() => store.abort());

  await assert.rejects(
    store._request({ op: 'append', lineB64: 'e30=' }),
    error => error.code === 'JOURNAL_STORE_PIPE_WRITE_FAILED'
  );
  assert.equal(store._poisoned, true);
  assert.equal(store._responseWaiters.length, 0);
  assert.equal(child.killed, false);
  await assert.rejects(store.read(), error =>
    error instanceof WindowsAcquisitionJournalStoreError &&
    error.code === 'JOURNAL_STORE_POISONED'
  );
});

test('Store poisons itself after an acknowledgement timeout and terminates the uncertain helper', async t => {
  const child = makeChild(({ callback }) => {
    setImmediate(() => callback(null));
    // No response: the helper may have processed the command before the pipe stalled.
  });
  const store = makeStore(child, 25);
  t.after(() => store.abort());

  await assert.rejects(
    store._request({ op: 'append', lineB64: 'e30=' }),
    error => error.code === 'JOURNAL_STORE_RESPONSE_TIMEOUT'
  );
  assert.equal(store._poisoned, true);
  assert.equal(child.killed, true);
  assert.equal(store._responseWaiters.length, 0);
  await assert.rejects(store.read(), error => error.code === 'JOURNAL_STORE_POISONED');
});

test('Store poisons itself when a helper ACK does not bind to the exact appended sequence and hash', async t => {
  const child = makeChild(({ line, callback }) => {
    setImmediate(() => {
      callback(null);
      const command = JSON.parse(line);
      assert.equal(command.op, 'append');
      child.stdout.write(JSON.stringify({
        ok: true,
        type: 'appended',
        recordCount: 2,
        bytesWritten: 512,
        lastHash: 'f'.repeat(64),
        flushed: true
      }) + '\n');
    });
  });
  const store = makeStore(child, 1000);
  store._records = journal.beginAcquisitionJournal({
    txId: TX_ID,
    journalRootIdentity: ROOT_ID,
    allowedRoots: [{ path: ROOT_PATH, identity: ROOT_ID }],
    createdAtUtc: '2026-12-18T15:00:00.000Z'
  });
  t.after(() => store.abort());

  const candidate = makeRecords();
  await assert.rejects(
    store.append(candidate),
    error => error.code === 'JOURNAL_STORE_APPEND_ACK_MISMATCH'
  );
  assert.equal(store._poisoned, true);
  await assert.rejects(store.read(), error => error.code === 'JOURNAL_STORE_POISONED');
});
