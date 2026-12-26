export declare const PACKAGE_VERSION: '0.1.0';

export declare const PRIVATE_PLUGIN_CAPABILITIES: readonly [
  'hub.read.projects',
  'hub.read.tasks',
  'hub.read.events',
  'hub.read.checkpoints',
  'hub.read.nexus.inbox',
  'hub.read.director.progress'
];

export declare class PersonalLocalLayerError extends Error {
  code: string;
  details: string | null;
}

export interface PersonalProfile {
  readonly schemaVersion: 1;
  readonly profileId: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly settings: Readonly<{
    theme: 'system' | 'dark' | 'light';
    locale: 'en' | 'fa' | 'nl';
  }>;
}

export interface PersonalProfileState {
  readonly schemaVersion: 1;
  readonly revision: number;
  readonly updatedAt: string;
  readonly values: Readonly<Record<string, unknown>>;
}

export interface PrivatePluginManifest {
  schemaVersion: 1;
  id: string;
  name: string;
  version: string;
  entrypoint: string;
  capabilities: string[];
}

export interface PrivatePluginRecord {
  readonly id: string;
  readonly name: string;
  readonly version: string;
  readonly entrypoint: string;
  readonly requestedCapabilities: readonly string[];
  readonly grantedCapabilities: readonly string[];
  readonly enabled: boolean;
  readonly registeredAt: string;
}

export interface PersonalLocalLayer {
  readonly packageVersion: string;
  readonly root: string;
  getProfile(): PersonalProfile;
  updateSettings(settings: Partial<PersonalProfile['settings']>): PersonalProfile;
  getState(): PersonalProfileState;
  setState(key: string, value: unknown): PersonalProfileState;
  deleteState(key: string): boolean;
  pluginDirectory(id: string): string;
  listPlugins(): readonly PrivatePluginRecord[];
  registerPrivatePlugin(id: string): PrivatePluginRecord;
  grantPluginCapabilities(id: string, capabilities: string[]): PrivatePluginRecord;
  setPluginEnabled(id: string, enabled: boolean): PrivatePluginRecord;
  isPluginCapabilityGranted(id: string, capability: string): boolean;
  removePrivatePlugin(id: string): boolean;
}

export declare function createPersonalLocalLayer(options: {
  root: string;
  clock?: () => number;
  randomUUID?: () => string;
}): PersonalLocalLayer;
