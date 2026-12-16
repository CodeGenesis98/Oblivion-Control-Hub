'use strict';

const crypto = require('node:crypto');

const REQUIRED_METHODS = Object.freeze([
  'health',
  'capabilities',
  'authorize',
  'dispatch',
  'poll',
  'cancel',
  'collectArtifacts',
]);
const PRIORITIES = Object.freeze(['LOW', 'NORMAL', 'HIGH', 'CRITICAL']);

const ADAPTER_ID_RE = /^[a-z][a-z0-9-]{1,39}$/;
const VERSION_RE = /^[A-Za-z0-9][A-Za-z0-9.+-]{0,63}$/;
const IDENTIFIER_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const TASK_ID_RE = /^task_[a-f0-9]{1,64}$/i;
const RUN_ID_RE = /^run_[a-f0-9]{14}$/i;

function fail(code, message) {
  const error = new TypeError(message);
  error.code = code;
  throw error;
}

function findPropertyDescriptor(target, key) {
  let current = target;
  while (current !== null) {
    const descriptor = Object.getOwnPropertyDescriptor(current, key);
    if (descriptor) return descriptor;
    current = Object.getPrototypeOf(current);
  }
  return null;
}

function ownDataValue(target, key, code = 'ADAPTER_ACCESSOR_REJECTED') {
  const descriptor = Object.getOwnPropertyDescriptor(target, key);
  if (!descriptor) return undefined;
  if (!Object.hasOwn(descriptor, 'value')) {
    fail(code, 'Accessor properties are not accepted: ' + key);
  }
  return descriptor.value;
}

function assertPlainRecord(value, label, codePrefix) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    fail(codePrefix + '_INVALID', label + ' must be an object');
  }

  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) {
    fail(codePrefix + '_PROTOTYPE_REJECTED', label + ' must be a plain object');
  }

  for (const key of Reflect.ownKeys(value)) {
    if (typeof key === 'symbol') {
      fail(codePrefix + '_SYMBOL_REJECTED', label + ' must not contain symbol properties');
    }
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !Object.hasOwn(descriptor, 'value')) {
      fail(codePrefix + '_ACCESSOR_REJECTED', label + ' must not contain getters or setters');
    }
    if (!descriptor.enumerable) {
      fail(codePrefix + '_NON_ENUMERABLE_REJECTED', label + ' must not contain non-enumerable properties');
    }
  }
}

function optionalText(value, field, maximum, fallback = '') {
  if (value === undefined || value === null || value === '') return fallback;
  if (typeof value !== 'string') {
    fail('TASK_FIELD_INVALID', field + ' must be a string');
  }
  return value.slice(0, maximum);
}

function optionalIdentifier(value, field) {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string' || !IDENTIFIER_RE.test(value)) {
    fail('TASK_IDENTIFIER_INVALID', field + ' is invalid');
  }
  return value;
}

function validateAdapter(adapter) {
  if (!adapter || typeof adapter !== 'object' || Array.isArray(adapter)) {
    fail('ADAPTER_INVALID', 'Adapter must be an object');
  }

  const id = ownDataValue(adapter, 'id');
  const version = ownDataValue(adapter, 'version');

  if (typeof id !== 'string' || !ADAPTER_ID_RE.test(id)) {
    fail('ADAPTER_ID_INVALID', 'Invalid adapter id');
  }
  if (typeof version !== 'string' || !VERSION_RE.test(version)) {
    fail('ADAPTER_VERSION_INVALID', 'Adapter version is required');
  }

  for (const method of REQUIRED_METHODS) {
    const descriptor = findPropertyDescriptor(adapter, method);
    if (!descriptor) {
      fail('ADAPTER_METHOD_MISSING', 'Adapter contract missing: ' + method);
    }
    if (!Object.hasOwn(descriptor, 'value')) {
      fail('ADAPTER_ACCESSOR_REJECTED', 'Adapter methods must be data properties: ' + method);
    }
    if (typeof descriptor.value !== 'function') {
      fail('ADAPTER_METHOD_INVALID', 'Adapter method must be a function: ' + method);
    }
  }

  return Object.freeze({
    id,
    version,
    methods: REQUIRED_METHODS,
  });
}

function taskPacket(task) {
  assertPlainRecord(task, 'Task', 'TASK');

  const taskId = ownDataValue(task, 'id', 'TASK_ACCESSOR_REJECTED');
  if (typeof taskId !== 'string' || !TASK_ID_RE.test(taskId)) {
    fail('TASK_ID_INVALID', 'Invalid task id');
  }

  const title = optionalText(ownDataValue(task, 'title', 'TASK_ACCESSOR_REJECTED'), 'title', 180);
  const description = optionalText(
    ownDataValue(task, 'description', 'TASK_ACCESSOR_REJECTED'),
    'description',
    8000,
  );
  const projectId = optionalIdentifier(
    ownDataValue(task, 'project_id', 'TASK_ACCESSOR_REJECTED'),
    'project_id',
  );
  const agentId = optionalIdentifier(
    ownDataValue(task, 'agent_id', 'TASK_ACCESSOR_REJECTED'),
    'agent_id',
  );
  const suppliedPriority = ownDataValue(task, 'priority', 'TASK_ACCESSOR_REJECTED');
  const priority = suppliedPriority === undefined || suppliedPriority === null || suppliedPriority === ''
    ? 'NORMAL'
    : suppliedPriority;
  if (!PRIORITIES.includes(priority)) {
    fail('TASK_PRIORITY_INVALID', 'Unsupported task priority');
  }

  const createdAt = optionalText(
    ownDataValue(task, 'created_at', 'TASK_ACCESSOR_REJECTED'),
    'created_at',
    64,
    null,
  );

  return Object.freeze({
    taskId,
    title,
    description,
    projectId,
    agentId,
    priority,
    createdAt,
  });
}

function validateSimulationPacket(packet) {
  assertPlainRecord(packet, 'Task packet', 'TASK_PACKET');

  const taskId = ownDataValue(packet, 'taskId', 'TASK_PACKET_ACCESSOR_REJECTED');
  const title = ownDataValue(packet, 'title', 'TASK_PACKET_ACCESSOR_REJECTED');
  const description = ownDataValue(packet, 'description', 'TASK_PACKET_ACCESSOR_REJECTED');

  if (typeof taskId !== 'string' || !TASK_ID_RE.test(taskId)) {
    fail('TASK_PACKET_ID_INVALID', 'Invalid normalized task id');
  }
  if (typeof title !== 'string' || title.length > 180) {
    fail('TASK_PACKET_TITLE_INVALID', 'Invalid normalized task title');
  }
  if (description !== undefined && description !== null &&
      (typeof description !== 'string' || description.length > 8000)) {
    fail('TASK_PACKET_DESCRIPTION_INVALID', 'Invalid normalized task description');
  }
}

class SimulationAdapter {
  constructor() {
    Object.defineProperties(this, {
      id: { value: 'simulation', enumerable: true },
      version: { value: '1.0.0', enumerable: true },
      kind: { value: 'safe-simulation', enumerable: true },
    });
  }

  async health() {
    return Object.freeze({
      ok: true,
      mode: 'SIMULATION_ONLY',
      execution: false,
    });
  }

  async authorize(packet, operation) {
    validateSimulationPacket(packet);
    const allowed = operation === 'simulation.noop';
    return Object.freeze({
      allowed,
      operation,
      risk: 'LOW',
      reason: allowed ? null : 'OPERATION_NOT_ALLOWLISTED',
    });
  }

  capabilities() {
    return Object.freeze({
      taskDispatch: true,
      poll: true,
      cancel: true,
      artifacts: true,
      filesystem: false,
      processExecution: false,
      network: false,
      secrets: false,
    });
  }

  async dispatch(packet) {
    validateSimulationPacket(packet);

    const runId = 'run_' + crypto.randomBytes(7).toString('hex');
    const artifactContent = Object.freeze({
      taskId: packet.taskId,
      adapter: this.id,
      adapterVersion: this.version,
      filesystemAccess: false,
      processExecution: false,
      networkAccess: false,
    });
    const artifact = Object.freeze({
      name: 'simulation-report.json',
      mediaType: 'application/json',
      content: artifactContent,
    });

    return Object.freeze({
      runId,
      acceptedAt: new Date().toISOString(),
      status: 'SIMULATING',
      output: Object.freeze({
        stdout: 'Simulation accepted: ' + packet.title +
          '\nNo operating-system command was executed.\n',
        stderr: '',
        summary: 'Safe adapter contract check passed. No files or processes were accessed.',
      }),
      artifact,
    });
  }

  async poll(runId) {
    if (typeof runId !== 'string' || !RUN_ID_RE.test(runId)) {
      fail('SIMULATION_RUN_ID_INVALID', 'Invalid simulation run id');
    }
    return Object.freeze({ runId, status: 'COMPLETED' });
  }

  async cancel(runId) {
    if (typeof runId !== 'string' || !RUN_ID_RE.test(runId)) {
      fail('SIMULATION_RUN_ID_INVALID', 'Invalid simulation run id');
    }
    return Object.freeze({ runId, cancelled: true });
  }

  async collectArtifacts(result) {
    if (!result || typeof result !== 'object' || Array.isArray(result)) return [];
    const artifact = ownDataValue(result, 'artifact', 'SIMULATION_RESULT_ACCESSOR_REJECTED');
    return artifact ? [artifact] : [];
  }
}

module.exports = {
  REQUIRED_METHODS,
  PRIORITIES,
  validateAdapter,
  taskPacket,
  createTaskPacket: taskPacket,
  SimulationAdapter,
};
