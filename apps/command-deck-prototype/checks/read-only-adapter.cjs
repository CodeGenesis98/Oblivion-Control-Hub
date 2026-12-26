'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { pathToFileURL } = require('node:url');
const Ajv2020 = require('ajv/dist/2020');
const addFormats = require('ajv-formats');

const appRoot = path.resolve(__dirname, '..');
const publicRoot = path.resolve(appRoot, '../..');
const schema = JSON.parse(fs.readFileSync(
  path.join(publicRoot, 'schemas', 'command-deck-api-v1.schema.json'),
  'utf8'
));

const ajv = new Ajv2020({ allErrors: true, strict: true, validateFormats: true });
addFormats(ajv, { mode: 'full' });
ajv.addKeyword({ keyword: 'x-contract-constraints', schemaType: 'object', valid: true });
ajv.addSchema(schema);
const validateResponse = ajv.getSchema(schema.$id);

const at = '2026-12-17T19:00:00.000Z';
const idFactory = (() => {
  let index = 0;
  return () => 'req-adapter-' + (++index);
})();
const now = () => new Date(at);

function createTransport(overrides = {}, calls = []) {
  return {
    async getOverview() {
      calls.push('getOverview');
      return {
        projects: 6,
        agents: [
          { status: 'CONNECTED_VIA_TUNNEL', n: 1 },
          { status: 'PREFLIGHT_READY', n: 1 },
          { status: 'PLANNED', n: 1 },
          { status: 'NOT_INSTALLED', n: 1 }
        ],
        tasks: [
          { status: 'QUEUED', n: 2 },
          { status: 'RUNNING', n: 1 },
          { status: 'REVIEW_REQUIRED', n: 1 },
          { status: 'COMPLETED', n: 12 },
          { status: 'FAILED', n: 2 },
          { status: 'CANCELLED', n: 3 }
        ]
      };
    },
    async countPendingApprovals() {
      calls.push('countPendingApprovals');
      return 2;
    },
    async listTasks() {
      calls.push('listTasks');
      return [{
        id: 'task-201',
        title: 'Review the read adapter',
        project_id: 'project-hub',
        project_name: 'Control Hub',
        agent_id: 'agent-director',
        agent_name: 'The Director',
        priority: 'HIGH',
        status: 'COMPLETED',
        created_at: at,
        updated_at: at,
        description: 'Private detail must not be copied to the UI contract.',
        result: 'Raw worker output must not be copied to the UI contract.'
      }];
    },
    async listAgents() {
      calls.push('listAgents');
      return [
        {
          id: 'agent-director',
          name: 'The Director',
          kind: 'orchestrator',
          status: 'CONNECTED_VIA_TUNNEL',
          description: 'Local supervisor',
          permissions: [{ scope: 'filesystem.write', resource: 'D:/private' }]
        },
        {
          id: 'agent-openhands',
          name: 'OpenHands',
          kind: 'coding-agent',
          status: 'PREFLIGHT_READY',
          description: 'Preflight-ready worker'
        },
        {
          id: 'agent-local',
          name: 'Local Executor',
          kind: 'native',
          status: 'PLANNED',
          description: 'Native worker'
        },
        {
          id: 'agent-model',
          name: 'Review Agent',
          kind: 'cross-device-agent',
          status: 'NOT_INSTALLED',
          description: 'Reasoning participant'
        }
      ];
    },
    async listRawEvents() {
      calls.push('listRawEvents');
      return [{ id: 'event-1', message: 'not exposed' }];
    },
    async listRawApprovals() {
      calls.push('listRawApprovals');
      return [{ id: 'approval-1', parameters: '{"password":"do-not-return"}' }];
    },
    ...overrides
  };
}

async function makeAdapter(overrides = {}, calls = []) {
  const { createReadOnlyAdapter } = await import(
    pathToFileURL(path.join(appRoot, 'src', 'read-only-adapter.js'))
  );
  return createReadOnlyAdapter(createTransport(overrides, calls), {
    createRequestId: idFactory,
    now
  });
}

test('overview maps legacy grouped counts into a valid v1 envelope', async () => {
  const calls = [];
  const adapter = await makeAdapter({}, calls);
  const response = await adapter.getOverview();

  assert.equal(validateResponse(response), true, JSON.stringify(validateResponse.errors));
  assert.deepEqual(response.data.counts, {
    queuedTasks: 2,
    runningTasks: 1,
    reviewRequiredTasks: 1,
    completedTasks: 12,
    failedTasks: 2,
    cancelledTasks: 3,
    pendingApprovals: 2,
    onlineParticipants: 1
  });
  assert.deepEqual(calls, ['getOverview', 'countPendingApprovals']);
});

test('task mapping is bounded, validates required data and omits private description/result', async () => {
  const adapter = await makeAdapter();
  const response = await adapter.listTasks();

  assert.equal(validateResponse(response), true, JSON.stringify(validateResponse.errors));
  assert.deepEqual(response.data.page, { hasMore: false, nextCursor: null });
  assert.deepEqual(response.data.items[0], {
    id: 'task-201',
    title: 'Review the read adapter',
    projectId: 'project-hub',
    projectName: 'Control Hub',
    agentId: 'agent-director',
    agentName: 'The Director',
    priority: 'HIGH',
    status: 'COMPLETED',
    createdAt: at,
    updatedAt: at
  });
  assert.equal(JSON.stringify(response).includes('Private detail'), false);
  assert.equal(JSON.stringify(response).includes('Raw worker output'), false);
});

test('task source fails closed when it cannot guarantee a complete page', async () => {
  const adapter = await makeAdapter({
    async listTasks() {
      return Array.from({ length: 101 }, (_, index) => ({
        id: 'task-' + index,
        title: 'Synthetic task',
        project_id: null,
        project_name: null,
        agent_id: null,
        agent_name: null,
        priority: 'NORMAL',
        status: 'QUEUED',
        created_at: at,
        updated_at: at
      }));
    }
  });
  const response = await adapter.listTasks();
  assert.equal(validateResponse(response), true, JSON.stringify(validateResponse.errors));
  assert.equal(response.error.code, 'UNAVAILABLE');
  assert.match(response.error.message, /cannot prove a complete page/);
  assert.equal(response.error.retryable, false);
});

test('participant mapping uses an explicit kind/status allowlist and drops permission details', async () => {
  const adapter = await makeAdapter();
  const response = await adapter.listParticipants();

  assert.equal(validateResponse(response), true, JSON.stringify(validateResponse.errors));
  assert.deepEqual(response.data.items.map((item) => [item.kind, item.status]), [
    ['SUPERVISOR', 'AVAILABLE'],
    ['WORKER', 'AVAILABLE'],
    ['WORKER', 'OFFLINE'],
    ['REASONING', 'DISABLED']
  ]);
  assert.equal(JSON.stringify(response).includes('permissions'), false);
  assert.equal(JSON.stringify(response).includes('D:/private'), false);
});

test('unknown participant kinds or states fail closed instead of guessing', async () => {
  const adapter = await makeAdapter({
    async listAgents() {
      return [{
        id: 'agent-unknown',
        name: 'Unknown runtime',
        kind: 'SOMETHING_NEW',
        status: 'READY',
        description: 'Synthetic'
      }];
    }
  });
  const response = await adapter.listParticipants();
  assert.equal(validateResponse(response), true, JSON.stringify(validateResponse.errors));
  assert.equal(response.error.code, 'UNAVAILABLE');
  assert.match(response.error.message, /unsupported participant record/);
});

test('participant source fails closed above the v1 page limit', async () => {
  const adapter = await makeAdapter({
    async listAgents() {
      return Array.from({ length: 101 }, (_, index) => ({
        id: 'agent-' + index,
        name: 'Synthetic participant',
        kind: 'native',
        status: 'PLANNED',
        description: 'Synthetic'
      }));
    }
  });
  const response = await adapter.listParticipants();
  assert.equal(validateResponse(response), true, JSON.stringify(validateResponse.errors));
  assert.equal(response.error.code, 'UNAVAILABLE');
  assert.match(response.error.message, /exceeds the v1 page limit/);
});

test('unknown aggregate task state prevents an incomplete overview', async () => {
  const adapter = await makeAdapter({
    async getOverview() {
      return { projects: 1, agents: [], tasks: [{ status: 'NEW_STATE', n: 1 }] };
    }
  });
  const response = await adapter.getOverview();
  assert.equal(validateResponse(response), true, JSON.stringify(validateResponse.errors));
  assert.equal(response.error.code, 'UNAVAILABLE');
  assert.match(response.error.message, /unsupported overview shape/);
});

test('events remain unavailable until the provider supplies real cursor pagination', async () => {
  const calls = [];
  const adapter = await makeAdapter({}, calls);
  const response = await adapter.listEvents();

  assert.equal(validateResponse(response), true, JSON.stringify(validateResponse.errors));
  assert.equal(response.error.code, 'UNAVAILABLE');
  assert.match(response.error.message, /stable v1 pagination cursor/);
  assert.equal(calls.length, 0);
});

test('approval records remain unavailable until immutable decision bindings exist', async () => {
  const calls = [];
  const adapter = await makeAdapter({}, calls);
  const response = await adapter.listApprovals();

  assert.equal(validateResponse(response), true, JSON.stringify(validateResponse.errors));
  assert.equal(response.error.code, 'UNAVAILABLE');
  assert.match(response.error.message, /immutable revision, payload hash, policy version and expiry/);
  assert.equal(JSON.stringify(response).includes('parameters'), false);
  assert.equal(JSON.stringify(response).includes('password'), false);
  assert.equal(calls.length, 0);
  assert.equal('decideApproval' in adapter, false);
  assert.equal('dispatch' in adapter, false);
});

test('host transport errors are sanitized before reaching the browser', async () => {
  const adapter = await makeAdapter({
    async listTasks() {
      throw new Error('D:/private/path, bearer secret-marker, SQL statement');
    }
  });
  const response = await adapter.listTasks();
  assert.equal(validateResponse(response), true, JSON.stringify(validateResponse.errors));
  assert.equal(response.error.message, 'The local data source is unavailable.');
  assert.equal(JSON.stringify(response).includes('secret-marker'), false);
  assert.equal(JSON.stringify(response).includes('D:/private'), false);
});

test('adapter exposes only read methods and never accepts a generic path or write command', async () => {
  const adapter = await makeAdapter();
  assert.deepEqual(Object.keys(adapter).sort(), [
    'getOverview',
    'listApprovals',
    'listEvents',
    'listParticipants',
    'listTasks'
  ]);
  assert.equal('request' in adapter, false);
  assert.equal('post' in adapter, false);
  assert.equal('approve' in adapter, false);
  assert.equal('dispatch' in adapter, false);
});
