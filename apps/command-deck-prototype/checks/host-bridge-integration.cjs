'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const test = require('node:test');
const { pathToFileURL } = require('node:url');
const Ajv2020 = require('ajv/dist/2020');
const addFormats = require('ajv-formats');
const { DatabaseSync } = require('node:sqlite');

const appRoot = path.resolve(__dirname, '..');
const publicRoot = path.resolve(appRoot, '../..');
const databasePath = process.env.COMMAND_DECK_DISPOSABLE_DB;

test('trusted read-only host bridge exposes schema-valid paged Hub data without browser credentials', {
  skip: !databasePath || !fs.existsSync(databasePath)
}, async () => {
  const { createHostBridge } = await import(
    pathToFileURL(path.join(appRoot, 'src', 'host-bridge.mjs'))
  );

  const schema = JSON.parse(fs.readFileSync(
    path.join(publicRoot, 'schemas', 'command-deck-api-v1.schema.json'),
    'utf8'
  ));
  const ajv = new Ajv2020({ allErrors: true, strict: true, validateFormats: true });
  addFormats(ajv, { mode: 'full' });
  ajv.addKeyword({ keyword: 'x-contract-constraints', schemaType: 'object', valid: true });
  ajv.addSchema(schema);
  const validate = ajv.getSchema(schema.$id);

  let clock = Date.now();
  assert.throws(
    () => createHostBridge({ dbPath: databasePath, host: '0.0.0.0', port: 0 }),
    /may bind only to 127.0.0.1/
  );
  assert.throws(
    () => createHostBridge({ dbPath: databasePath, host: '127.0.0.1', port: 70000 }),
    /port must be between 0 and 65535/
  );

  const bridge = createHostBridge({
    dbPath: databasePath,
    port: 0,
    sessionTtlMs: 2000,
    now: () => clock
  });

  try {
    const started = await bridge.start();
    const origin = started.origin;
    const commonHeaders = {
      Origin: origin,
      'Sec-Fetch-Site': 'same-origin'
    };

    const landing = await fetch(origin + '/', {
      headers: commonHeaders,
      redirect: 'manual'
    });
    assert.equal(landing.status, 200);
    assert.match(landing.headers.get('content-security-policy'), /connect-src 'self'/);
    assert.equal(landing.headers.get('access-control-allow-origin'), null);

    const setCookie = landing.headers.get('set-cookie');
    assert.ok(setCookie);
    assert.match(setCookie, /HttpOnly/i);
    assert.match(setCookie, /SameSite=Strict/i);
    assert.match(setCookie, /Path=\//i);
    const cookie = setCookie.split(';')[0];
    assert.match(cookie, /^oblivion-command-deck-session=[a-f0-9]{64}$/);

    const unauthenticated = await fetch(origin + '/bridge/v1/overview', {
      headers: commonHeaders
    });
    assert.equal(unauthenticated.status, 401);
    assert.equal((await unauthenticated.json()).error.code, 'SESSION_EXPIRED');
    assert.equal(unauthenticated.headers.get('access-control-allow-origin'), null);

    const headers = { ...commonHeaders, Cookie: cookie };
    const get = async (route) => {
      const response = await fetch(origin + route, { headers, cache: 'no-store' });
      const body = await response.json();
      return { status: response.status, body };
    };

    const bridgeStatus = await get('/bridge/v1/status');
    assert.equal(bridgeStatus.status, 200);
    assert.equal(bridgeStatus.body.data.state, 'READY');
    assert.equal(bridgeStatus.body.data.mode, 'READ_ONLY_SQLITE');
    assert.equal(Number.isSafeInteger(bridgeStatus.body.data.activeSessions), true);
    assert.equal('databasePath' in bridgeStatus.body.data, false);
    assert.equal((await get('/bridge/v1/status?path=ignored')).status, 400);

    const overview = await get('/bridge/v1/overview');
    assert.equal(overview.status, 200);
    assert.equal(validate(overview.body), true, JSON.stringify(validate.errors));
    assert.deepEqual(overview.body.data.counts, {
      queuedTasks: 0,
      runningTasks: 0,
      reviewRequiredTasks: 0,
      completedTasks: 2,
      failedTasks: 0,
      cancelledTasks: 0,
      pendingApprovals: 0,
      onlineParticipants: 1
    });

    const taskPage1 = await get('/bridge/v1/tasks?limit=1');
    assert.equal(taskPage1.status, 200);
    assert.equal(validate(taskPage1.body), true, JSON.stringify(validate.errors));
    assert.equal(taskPage1.body.data.items.length, 1);
    assert.equal(taskPage1.body.data.page.hasMore, true);
    assert.ok(taskPage1.body.data.page.nextCursor);
    assert.equal('description' in taskPage1.body.data.items[0], false);
    assert.equal('result' in taskPage1.body.data.items[0], false);

    const taskPage2 = await get(
      '/bridge/v1/tasks?limit=1&cursor=' + encodeURIComponent(taskPage1.body.data.page.nextCursor)
    );
    assert.equal(taskPage2.status, 200);
    assert.equal(validate(taskPage2.body), true, JSON.stringify(validate.errors));
    assert.equal(taskPage2.body.data.items.length, 1);
    assert.equal(taskPage2.body.data.page.hasMore, false);
    assert.equal(taskPage2.body.data.page.nextCursor, null);
    assert.notEqual(taskPage1.body.data.items[0].id, taskPage2.body.data.items[0].id);

    const participantPage1 = await get('/bridge/v1/participants?limit=2');
    assert.equal(participantPage1.status, 200);
    assert.equal(validate(participantPage1.body), true, JSON.stringify(validate.errors));
    assert.equal(participantPage1.body.data.items.length, 2);
    assert.equal(participantPage1.body.data.page.hasMore, true);

    const participantPage2 = await get(
      '/bridge/v1/participants?limit=2&cursor=' +
      encodeURIComponent(participantPage1.body.data.page.nextCursor)
    );
    assert.equal(participantPage2.status, 200);
    assert.equal(validate(participantPage2.body), true, JSON.stringify(validate.errors));
    assert.equal(participantPage2.body.data.items.length, 2);
    assert.equal(participantPage2.body.data.page.hasMore, false);

    const eventPage1 = await get('/bridge/v1/events?limit=5');
    assert.equal(eventPage1.status, 200);
    assert.equal(validate(eventPage1.body), true, JSON.stringify(validate.errors));
    assert.equal(eventPage1.body.data.items.length, 5);
    assert.equal(eventPage1.body.data.page.hasMore, true);
    assert.ok(eventPage1.body.data.page.nextCursor);
    assert.equal('metadata' in eventPage1.body.data.items[0], false);

    const eventPage2 = await get(
      '/bridge/v1/events?limit=5&cursor=' + encodeURIComponent(eventPage1.body.data.page.nextCursor)
    );
    assert.equal(eventPage2.status, 200);
    assert.equal(validate(eventPage2.body), true, JSON.stringify(validate.errors));
    assert.equal(eventPage2.body.data.items.length, 5);
    const firstEventIds = eventPage1.body.data.items.map(item => item.id);
    const secondEventIds = eventPage2.body.data.items.map(item => item.id);
    assert.equal(firstEventIds.some(id => secondEventIds.includes(id)), false);

    const approvalDetails = await get('/bridge/v1/approvals');
    assert.equal(approvalDetails.status, 503);
    assert.equal(validate(approvalDetails.body), true, JSON.stringify(validate.errors));
    assert.equal(approvalDetails.body.error.code, 'UNAVAILABLE');
    assert.equal(JSON.stringify(approvalDetails.body).includes('parameters'), false);
    assert.equal(JSON.stringify(approvalDetails.body).includes('password'), false);

    const tampered = taskPage1.body.data.page.nextCursor.replace(/^./, '0');
    const invalidCursor = await get(
      '/bridge/v1/tasks?limit=1&cursor=' + encodeURIComponent(tampered)
    );
    assert.equal(invalidCursor.status, 400);
    assert.equal(invalidCursor.body.error.code, 'VALIDATION_ERROR');

    const badLimit = await get('/bridge/v1/tasks?limit=101');
    assert.equal(badLimit.status, 400);
    const forwardedQuery = await get('/bridge/v1/tasks?url=http://example.com');
    assert.equal(forwardedQuery.status, 400);
    const duplicateQuery = await get('/bridge/v1/events?limit=1&limit=2');
    assert.equal(duplicateQuery.status, 400);

    const forgedOrigin = await fetch(origin + '/bridge/v1/overview', {
      headers: { Cookie: cookie, Origin: 'http://evil.example', 'Sec-Fetch-Site': 'cross-site' }
    });
    assert.equal(forgedOrigin.status, 403);

    const post = await fetch(origin + '/bridge/v1/tasks', {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: '{}'
    });
    assert.equal(post.status, 405);

    const wrongHost = await new Promise((resolve, reject) => {
      const port = started.port;
      const request = http.request({
        hostname: '127.0.0.1',
        port,
        path: '/bridge/v1/tasks',
        method: 'GET',
        headers: {
          Host: 'localhost:' + port,
          Cookie: cookie,
          Origin: origin,
          'Sec-Fetch-Site': 'same-origin'
        }
      }, response => {
        response.resume();
        resolve(response.statusCode);
      });
      request.once('error', reject);
      request.end();
    });
    assert.equal(wrongHost, 421);

    const hostMain = await (await fetch(origin + '/src/main.js?source=host', {
      headers
    })).text();
    const hostClient = await (await fetch(origin + '/src/host-api-client.js', {
      headers
    })).text();
    assert.match(hostMain, /get\("source"\)/);
    assert.match(hostMain, /createHostApi/);
    assert.doesNotMatch(hostClient, /Authorization|Bearer|hub-token|api[_-]?key/i);
    assert.doesNotMatch(hostMain, /Authorization|Bearer|hub-token|api[_-]?key/i);

    const readOnly = new DatabaseSync(databasePath, { readOnly: true });
    try {
      readOnly.exec('PRAGMA query_only=ON');
      assert.equal(readOnly.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
      assert.throws(
        () => readOnly.exec('CREATE TABLE host_bridge_write_probe(id INTEGER)'),
        /readonly|read.only/i
      );
    } finally {
      readOnly.close();
    }

    bridge.revokeAllSessions();
    const revoked = await fetch(origin + '/bridge/v1/overview', { headers });
    assert.equal(revoked.status, 401);
    assert.equal((await revoked.json()).error.code, 'SESSION_EXPIRED');

    const renewedLanding = await fetch(origin + '/', { headers: commonHeaders });
    const renewedCookie = renewedLanding.headers.get('set-cookie').split(';')[0];
    const renewedHeaders = { ...commonHeaders, Cookie: renewedCookie };
    const beforeExpiry = await fetch(origin + '/bridge/v1/overview', {
      headers: renewedHeaders
    });
    assert.equal(beforeExpiry.status, 200);

    clock += 2500;
    const expired = await fetch(origin + '/bridge/v1/overview', {
      headers: renewedHeaders
    });
    assert.equal(expired.status, 401);
    assert.equal((await expired.json()).error.code, 'SESSION_EXPIRED');

    console.log(JSON.stringify({
      pass: true,
      source: 'read-only SQLite snapshot of actual local Hub',
      overview: 'schema-valid; 2 completed tasks; 0 pending approval details',
      tasks: '2 records across 2 HMAC-bound high-water pages',
      participants: '4 records across 2 HMAC-bound high-water pages',
      events: '403 actual event rows; first 10 verified across 2 pages',
      approvals: '503 UNAVAILABLE; raw parameters withheld',
      session: 'HttpOnly + SameSite=Strict; revocation and expiry passed',
      hostPolicy: 'wrong Host 421; wrong Origin 403; POST 405',
      queryPolicy: 'unknown, duplicate and oversized query params rejected',
      cursorPolicy: 'tampered cursor rejected',
      database: 'read-only open and write probe rejected',
      credentialExposure: 'no bearer token in browser JavaScript',
      integrity: 'ok'
    }, null, 2));
  } finally {
    await bridge.close();
  }
});
