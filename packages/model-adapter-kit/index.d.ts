export interface ModelMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface ModelRequest {
  requestId: string;
  conversationId: string;
  taskId?: string | null;
  purpose?: string;
  modelId: string;
  messages: readonly ModelMessage[];
  temperature?: number;
  maxOutputTokens?: number;
}

export interface ModelUsage {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
}

export interface ModelResponse {
  requestId: string;
  providerId: string;
  modelId: string;
  content: string;
  finishReason: 'stop' | 'length' | 'tool_calls' | 'content_filter' | 'cancelled' | 'error';
  latencyMs: number;
  usage: ModelUsage;
}

export interface ModelInfo {
  id: string;
  displayName?: string;
  local?: boolean;
  contextWindow?: number;
  inputModalities?: readonly ('text' | 'image' | 'audio')[];
  outputModalities?: readonly ('text' | 'audio')[];
}

export interface ModelCapabilities {
  chat: boolean;
  streaming: boolean;
  tools: boolean;
  vision: boolean;
  local: boolean;
  contextWindow: number;
}

export interface ModelAdapter {
  readonly id: string;
  readonly version: string;
  health(): Promise<{ ok: boolean; checkedAt?: string; latencyMs?: number }>;
  listModels(): Promise<readonly ModelInfo[]>;
  capabilities(input: { modelId: string }): Promise<ModelCapabilities>;
  generate(request: ModelRequest, options?: { signal?: AbortSignal }): Promise<ModelResponse>;
  cancel(requestId: string): Promise<boolean>;
}

export declare const REQUIRED_METHODS: readonly string[];
export declare function normalizeModelRequest(input: unknown): Readonly<ModelRequest>;
export declare function normalizeModelResponse(input: unknown, expected?: {
  requestId?: string; providerId?: string; modelId?: string;
}): Readonly<ModelResponse>;
export declare function validateModelAdapter(adapter: unknown): Readonly<{
  id: string; version: string; methods: readonly string[];
}>;
export declare function createModelAdapterRegistry(): Readonly<{
  register(adapter: ModelAdapter, options?: { enabled?: boolean }): Readonly<{ id: string; version: string; methods: readonly string[]; enabled: boolean }>;
  unregister(id: string): boolean;
  setEnabled(id: string, enabled: boolean): Readonly<{ id: string; enabled: boolean }>;
  get(id: string, options?: { includeDisabled?: boolean }): ModelAdapter | null;
  list(): readonly Readonly<{ id: string; version: string; enabled: boolean }>[];
}>;
export declare function createSimulationModelAdapter(options?: {
  id?: string; version?: string; modelId?: string; response?: string;
}): ModelAdapter;
