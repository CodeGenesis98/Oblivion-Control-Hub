export type TaskPriority = "LOW" | "NORMAL" | "HIGH" | "CRITICAL";

export interface TaskRecord {
  id: string;
  title?: string | null;
  description?: string | null;
  project_id?: string | null;
  agent_id?: string | null;
  priority?: TaskPriority | null;
  created_at?: string | null;
  [key: string]: unknown;
}

export interface TaskPacket {
  readonly taskId: string;
  readonly title: string;
  readonly description: string;
  readonly projectId: string | null;
  readonly agentId: string | null;
  readonly priority: TaskPriority;
  readonly createdAt: string | null;
}

export interface AdapterDescriptor {
  readonly id: string;
  readonly version: string;
  readonly methods: readonly string[];
}

export interface AdapterAuthorization {
  readonly allowed: boolean;
  readonly operation: string;
  readonly risk?: string;
  readonly reason?: string | null;
}

export type AdapterCapabilities = Readonly<Record<string, unknown>>;

export interface HubAdapter<Capabilities extends object = AdapterCapabilities, DispatchResult = unknown> {
  readonly id: string;
  readonly version: string;
  health(): unknown;
  capabilities(): Capabilities;
  authorize(packet: TaskPacket, operation: string): AdapterAuthorization | Promise<AdapterAuthorization>;
  dispatch(packet: TaskPacket): DispatchResult | Promise<DispatchResult>;
  poll(runId: string): unknown;
  cancel(runId: string): unknown;
  collectArtifacts(result: unknown): readonly unknown[] | Promise<readonly unknown[]>;
}

export interface SimulationCapabilities {
  readonly taskDispatch: true;
  readonly poll: true;
  readonly cancel: true;
  readonly artifacts: true;
  readonly filesystem: false;
  readonly processExecution: false;
  readonly network: false;
  readonly secrets: false;
}

export interface SimulationRun {
  readonly runId: string;
  readonly acceptedAt: string;
  readonly status: "SIMULATING";
  readonly output: Readonly<{
    stdout: string;
    stderr: string;
    summary: string;
  }>;
  readonly artifact: Readonly<{
    name: string;
    mediaType: string;
    content: Readonly<Record<string, string | boolean>>;
  }>;
}

export declare const REQUIRED_METHODS: readonly [
  "health",
  "capabilities",
  "authorize",
  "dispatch",
  "poll",
  "cancel",
  "collectArtifacts"
];

export declare const PRIORITIES: readonly TaskPriority[];

export declare function validateAdapter(adapter: unknown): AdapterDescriptor;
export declare function taskPacket(task: TaskRecord): TaskPacket;
export declare const createTaskPacket: typeof taskPacket;

export declare class SimulationAdapter implements HubAdapter<SimulationCapabilities, SimulationRun> {
  readonly id: "simulation";
  readonly version: "1.0.0";
  readonly kind: "safe-simulation";

  health(): Promise<Readonly<{ ok: true; mode: "SIMULATION_ONLY"; execution: false }>>;
  authorize(packet: TaskPacket, operation: string): Promise<AdapterAuthorization>;
  capabilities(): Readonly<SimulationCapabilities>;
  dispatch(packet: TaskPacket): Promise<SimulationRun>;
  poll(runId: string): Promise<Readonly<{ runId: string; status: "COMPLETED" }>>;
  cancel(runId: string): Promise<Readonly<{ runId: string; cancelled: true }>>;
  collectArtifacts(result: unknown): Promise<readonly unknown[]>;
}
