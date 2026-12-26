export type RuntimeEnvironment = "production" | "development" | "test";
export type DirectorStartupMode = "disabled" | "manual-simulation" | "manual" | "automatic";
export type WorkerIntegrationMode = "disabled" | "simulation" | "isolated";
export type ExternalIntegrationMode = "disabled" | "mock" | "isolated";

export interface RuntimePathsInput {
  readonly dataRoot: string;
  readonly databaseFile: string;
  readonly tokenFile: string;
  readonly workspaceRoots: readonly string[];
}

export interface RuntimeConfigInput {
  readonly schemaVersion: 1;
  readonly instanceId: string;
  readonly environment: RuntimeEnvironment;
  readonly paths: RuntimePathsInput;
  readonly network: {
    readonly host: "127.0.0.1";
    readonly port: number;
  };
  readonly startup: {
    readonly director: DirectorStartupMode;
  };
  readonly integrations: {
    readonly workers: WorkerIntegrationMode;
    readonly psec: ExternalIntegrationMode;
    readonly tunnel: ExternalIntegrationMode;
  };
  readonly inheritProcessEnvironment: false;
}

export interface RuntimeConfigValidationOptions {
  /**
   * Trusted, host-owned protected local roots. The caller must not derive this
   * list from the untrusted config being validated.
   */
  readonly protectedRoots: readonly string[];
}

export interface NormalizedRuntimeConfig extends RuntimeConfigInput {
  readonly paths: {
    readonly dataRoot: string;
    readonly databaseFile: string;
    readonly tokenFile: string;
    readonly workspaceRoots: readonly string[];
  };
}

export interface RuntimeConfigValidationError {
  readonly name: "RuntimeConfigError";
  readonly code: string;
  readonly statusCode: number;
  readonly details: string | null;
}

export interface RuntimeConfigValidationResult {
  readonly valid: boolean;
  readonly value: NormalizedRuntimeConfig | null;
  readonly error: RuntimeConfigValidationError | null;
}

export declare const ENVIRONMENTS: readonly RuntimeEnvironment[];
export declare const DIRECTOR_MODES: readonly DirectorStartupMode[];
export declare const WORKER_MODES: readonly WorkerIntegrationMode[];
export declare const EXTERNAL_MODES: readonly ExternalIntegrationMode[];

export declare class RuntimeConfigError extends TypeError {
  readonly code: string;
  readonly statusCode: number;
  readonly details?: string;
}

export declare function normalizeRuntimeConfig(
  input: RuntimeConfigInput,
  options: RuntimeConfigValidationOptions
): NormalizedRuntimeConfig;

export declare function validateRuntimeConfig(
  input: unknown,
  options: RuntimeConfigValidationOptions
): RuntimeConfigValidationResult;

export interface WindowsHostInspectionOptions extends RuntimeConfigValidationOptions {
  /** Maximum PowerShell inspector runtime, from 1,000 to 60,000 milliseconds. */
  readonly timeoutMs?: number;
}

export interface WindowsPathComponentInspection {
  readonly inputPath: string;
  readonly canonicalPath: string;
  readonly fileIdentity: string;
  readonly isDirectory: boolean;
  readonly attributes: string;
  readonly reparseTag: string;
}

export interface WindowsPathDescriptor {
  readonly inputPath: string;
  readonly expectedType: "directory" | "file" | "any";
  readonly exists: boolean;
  readonly canonicalPath: string;
  readonly fileIdentity: string | null;
  readonly volumeSerial: string | null;
  readonly fileId: string | null;
  readonly isDirectory: boolean | null;
  readonly nearestExistingAncestor: string;
  readonly missingComponents: readonly string[];
  readonly components: readonly WindowsPathComponentInspection[];
}

export interface WindowsPathInspectionReport {
  readonly ok: true;
  readonly schemaVersion: 1;
  readonly platform: "win32";
  readonly checkedAtUtc: string;
  readonly pathResolution: string;
  readonly fileIdentitySource: string;
  readonly componentCount: number;
  /** Existing path-component handles held without FILE_SHARE_DELETE while the scan is in progress. */
  readonly handlesPinnedDuringScan: number;
  readonly reparsePointsRejected: true;
  readonly remoteAndUnsupportedDrivesRejected: true;
  readonly allExistingComponentsInspected: true;
  readonly configuredPaths: {
    readonly dataRoot: WindowsPathDescriptor;
    readonly databaseFile: WindowsPathDescriptor;
    readonly tokenFile: WindowsPathDescriptor;
    readonly workspaceRoots: readonly WindowsPathDescriptor[];
  };
  readonly protectedRoots: readonly WindowsPathDescriptor[];
  readonly applicationTargetFilesystemMutations: 0;
  readonly databaseOpens: 0;
  readonly tokenOperations: 0;
  readonly listenerOperations: 0;
  readonly integrationsStarted: 0;
  readonly raceBoundary: string;
  readonly hardlinkBoundary: string;
  readonly normalizedConfig: NormalizedRuntimeConfig;
}

export declare class WindowsPathInspectionError extends Error {
  readonly code: string;
  readonly statusCode: number;
  readonly report: unknown;
}

/**
 * Runs the trusted Windows-only host inspector using Win32 file handles.
 * It does not create/open application data, start a listener, or start adapters.
 */
export declare function inspectWindowsRuntimeConfig(
  input: RuntimeConfigInput,
  options: WindowsHostInspectionOptions
): Promise<WindowsPathInspectionReport>;


export interface WindowsRuntimeBootstrapOptions {
  /** Host-owned existing paths used as a denylist; include exact live DB/token files. */
  readonly protectedRoots: readonly string[];
  /** Host-owned existing directories under which this runtime may create its roots. */
  readonly allowedRoots: readonly string[];
  /** Maximum bootstrap response time, 1,000–60,000 milliseconds. Defaults to 20,000. */
  readonly timeoutMs?: number;
}

export interface WindowsRuntimePathDescriptor {
  readonly inputPath: string;
  readonly canonicalPath: string;
  readonly fileIdentity: string;
  readonly volumeSerial: string;
  readonly fileId: string;
  readonly isDirectory: boolean;
  readonly created: boolean;
}

export interface WindowsRuntimeCanonicalPaths {
  readonly dataRoot: WindowsRuntimePathDescriptor;
  readonly databaseFile: WindowsRuntimePathDescriptor;
  readonly tokenFile: WindowsRuntimePathDescriptor;
  readonly workspaceRoots: readonly WindowsRuntimePathDescriptor[];
}

export interface WindowsRuntimeBootstrapReport {
  readonly ok: true;
  readonly schemaVersion: 1;
  readonly platform: "win32";
  readonly acquiredAtUtc: string;
  readonly instanceId: string;
  readonly openMethod: string;
  readonly createDisposition: string;
  readonly canonicalPathMethod: string;
  readonly fileIdentityMethod: string;
  readonly reparsePolicy: string;
  readonly sharePolicy: string;
  /** Number of directory and file guard handles retained by the live helper. */
  readonly handlesPinned: number;
  readonly canonicalPaths: WindowsRuntimeCanonicalPaths;
  readonly allowedRoots: readonly {
    readonly inputPath: string;
    readonly canonicalPath: string;
    readonly fileIdentity: string;
  }[];
  readonly protectedRoots: readonly WindowsRuntimePathDescriptor[];
  readonly createdPaths: readonly string[];
  readonly createdCount: number;
  readonly databaseOpened: false;
  readonly tokenContentsRead: false;
  readonly listenerStarted: false;
  readonly integrationsStarted: false;
  readonly leaseLifetime: string;
  readonly securityBoundary: string;
  readonly normalizedConfig: NormalizedRuntimeConfig;
}

export interface WindowsRuntimeLeaseReleaseResult {
  readonly released: true;
  readonly handlesReleased: number;
}

export declare class WindowsRuntimeLease {
  readonly report: WindowsRuntimeBootstrapReport;
  readonly pid: number | null;
  readonly released: boolean;
  /** Release every retained path/DB/token guard handle and stop the helper process. */
  release(): Promise<WindowsRuntimeLeaseReleaseResult>;
}

export declare class WindowsRuntimeBootstrapError extends Error {
  readonly code: string;
  readonly statusCode: number;
  readonly report: unknown;
  readonly diagnostic: string;
}

/**
 * Creates missing data/workspace directories and zero-length DB/token placeholders
 * using NtCreateFile relative to trusted directory handles. It does not open SQLite,
 * read token contents, bind listeners or start adapters. The returned live lease
 * retains guard handles until release() or process/pipe termination.
 */
export declare function acquireWindowsRuntimeLease(
  input: RuntimeConfigInput,
  options: WindowsRuntimeBootstrapOptions
): Promise<WindowsRuntimeLease>;
