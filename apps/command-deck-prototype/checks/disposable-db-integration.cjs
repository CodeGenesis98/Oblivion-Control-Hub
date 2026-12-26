'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { DatabaseSync } = require('node:sqlite');
const { pathToFileURL } = require('node:url');
const Ajv2020 = require('ajv/dist/2020');
const addFormats = require('ajv-formats');

const appRoot = path.resolve(__dirname, '..');
const publicRoot = path.resolve(appRoot, '../..');
const databasePath = process.env.COMMAND_DECK_DISPOSABLE_DB;

test('read-only mapper conforms against a disposable SQLite snapshot of actual Hub tables', {
  skip: !databasePath || !fs.existsSync(databasePath)
}, async () => {
  const { createReadOnlyAdapter } = await import(
    pathToFileURL(path.join(appRoot, 'src', 'read-only-adapter.js'))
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

  const db = new DatabaseSync(databasePath, { readOnly: true });
  try {
    db.exec('PRAGMA query_only = ON');

    const groupCounts = (table, column) => db.prepare(
      'SELECT ' + column + ' AS status, COUNT(*) AS n FROM ' + table +
      ' GROUP BY ' + column
    ).all().map((row) => ({ status: row.status, n: Number(row.n) }));

    const transport = Object.freeze({
      async getOverview() {
        return {
          projects: Number(db.prepare('SELECT COUNT(*) AS n FROM projects').get().n),
          agents: groupCounts('agents', 'status'),
          tasks: groupCounts('tasks', 'status')
        };
      },
      async countPendingApprovals() {
        return Number(db.prepare("SELECT COUNT(*) AS n FROM approvals WHERE status='PENDING'").get().n);
      },
      async listTasks() {
        return db.prepare(
          'SELECT t.id, t.title, t.project_id, p.name AS project_name, ' +
          't.agent_id, a.name AS agent_name, t.priority, t.status, ' +
          't.created_at, t.updated_at ' +
          'FROM tasks t LEFT JOIN projects p ON p.id=t.project_id ' +
          'LEFT JOIN agents a ON a.id=t.agent_id ' +
          'ORDER BY t.updated_at DESC, t.id LIMIT 101'
        ).all();
      },
      async listAgents() {
        return db.prepare(
          'SELECT id, name, kind, status, description FROM agents ORDER BY id LIMIT 101'
        ).all();
      }
    });

    const adapter = createReadOnlyAdapter(transport, {
      createRequestId: (() => {
        let n = 0;
        return () => 'req-disposable-' + (++n);
      })(),
      now: () => new Date('2026-12-17T19:00:00.000Z')
    });

    const overview = await adapter.getOverview();
    const tasks = await adapter.listTasks();
    const participants = await adapter.listParticipants();
    const events = await adapter.listEvents();
    const approvals = await adapter.listApprovals();

    for (const response of [overview, tasks, participants, events, approvals]) {
      assert.equal(validate(response), true, JSON.stringify(validate.errors));
    }

    assert.equal(overview.data.counts.completedTasks, 2);
    assert.equal(overview.data.counts.pendingApprovals, Number(
      db.prepare("SELECT COUNT(*) AS n FROM approvals WHERE status='PENDING'").get().n
    ));
    assert.equal(tasks.data.items.length, 2);
    assert.ok(tasks.data.items.every((item) => item.status === 'COMPLETED'));
    assert.equal(participants.data.items.length, 4);
    assert.equal(events.error.code, 'UNAVAILABLE');
    assert.equal(approvals.error.code, 'UNAVAILABLE');
    assert.equal(JSON.stringify(approvals).includes('parameters'), false);

    assert.throws(
      () => db.exec('CREATE TABLE forbidden_write_probe(id INTEGER)'),
      /readonly|read.only/i
    );

    const integrity = db.prepare('PRAGMA integrity_check').get().integrity_check;
    assert.equal(integrity, 'ok');

    console.log(JSON.stringify({
      pass: true,
      source: 'disposable SQLite snapshot of actual local Hub',
      readOnly: true,
      overviewCounts: overview.data.counts,
      taskRecordsMapped: tasks.data.items.length,
      participantsMapped: participants.data.items.length,
      events: 'UNAVAILABLE: no stable cursor contract',
      approvals: 'UNAVAILABLE: no immutable decision binding',
      integrity
    }, null, 2));
  } finally {
    db.close();
  }
});
