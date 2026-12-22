import type { BUILTIN_MANAGERS, LANGUAGES } from "./providers/constants.js";
import type { INIT_TYPES } from "./constants.js";
import configurationSchema from "./config/schema.json" with { type: "json" };

type VersionStrategy = "semver" | "exact" | "ruby";

export type CodeDependenciesItem = string | Record<string, string>;
export type CodeDependencies = Array<CodeDependenciesItem>;

export type Level = "patch" | "minor" | "major";
export type Mode = "verbose" | "precise";
export type LockfilePolicy = boolean | string | string[];
export type InitType = (typeof INIT_TYPES)[number];
export type InitInput = InitType | string[];
export type ProviderLanguage = (typeof LANGUAGES)[keyof typeof LANGUAGES];
export type ConfiguredManager = keyof typeof BUILTIN_MANAGERS;
export type SupportedLanguage = Exclude<ProviderLanguage, "java">;
export type DependencyManager = Exclude<ConfiguredManager, "gradle" | "maven">;

export type ConfiguredTarget = {
  manager: ConfiguredManager;
  codependencies?: CodeDependencies;
  files?: Array<string>;
  rootDir?: string;
  ignore?: Array<string>;
  permissive?: boolean;
  level?: Level;
  mode?: Mode;
  lockfile?: LockfilePolicy;
};

export type CodependenceTarget = ConfiguredTarget & { manager: DependencyManager };

export type CodependenceManifest = Omit<CodependenceTarget, "files" | "rootDir"> & {
  name?: string;
  path: string;
};

export type CodependenceManifestConfig = Record<string, CodependenceManifest>;

export type ConfiguredOptions = {
  $schema?: string;
  isTestingCLI?: boolean;
  isTestingAction?: boolean;
  isTesting?: boolean;
  isCLI?: boolean;
  codependencies?: CodeDependencies;
  files?: Array<string>;
  config?: string;
  rootDir?: string;
  ignore?: Array<string>;
  update?: boolean;
  debug?: boolean;
  silent?: boolean;
  verbose?: boolean;
  quiet?: boolean;
  searchPath?: string;
  yarnConfig?: boolean;
  permissive?: boolean;
  language?: ProviderLanguage;
  dryRun?: boolean;
  interactive?: boolean;
  watch?: boolean;
  noCache?: boolean;
  format?: "json" | "markdown" | "table";
  outputFile?: string;
  styleguide?: boolean;
  legend?: boolean;
  level?: Level;
  mode?: Mode;
  targets?: ConfiguredTarget[];
  target?: ConfiguredManager[];
  lockfile?: LockfilePolicy;
};

export type Options = Omit<ConfiguredOptions, "language" | "targets" | "target"> & {
  language?: SupportedLanguage;
  targets?: CodependenceTarget[];
  target?: DependencyManager[];
};

export type ProviderCheckFiles = {
  codependencies?: CodeDependencies;
  files?: Array<string>;
  rootDir?: string;
  ignore?: Array<string>;
  update?: boolean;
  debug?: boolean;
  silent?: boolean;
  verbose?: boolean;
  quiet?: boolean;
  isCLI?: boolean;
  isTesting?: boolean;
  yarnConfig?: boolean;
  permissive?: boolean;
  language?: ProviderLanguage;
  dryRun?: boolean;
  interactive?: boolean;
  noCache?: boolean;
  format?: "json" | "markdown" | "table";
  onProgress?: (current: number, total: number, packageName: string) => void;
  onBeforeOutput?: () => void;
  level?: Level;
  mode?: Mode;
  lockfile?: LockfilePolicy;
  packageManager?: ConfiguredManager;
  deferFailure?: boolean;
  onDeferredFailure?: () => void;
};

export type CheckFiles = ProviderCheckFiles & {
  language?: SupportedLanguage;
  packageManager?: DependencyManager;
};

export type JavaCheckFiles = ProviderCheckFiles & {
  language: "java";
  packageManager?: "maven" | "gradle";
};

export type CheckDependenciesForVersionOptions = {
  isUpdating?: boolean;
  isDebugging?: boolean;
  isSilent?: boolean;
  isVerbose?: boolean;
  isQuiet?: boolean;
  isTesting?: boolean;
  permissive?: boolean;
  level?: Level;
  versionStrategy?: VersionStrategy;
  onBeforeOutput?: () => void;
};

export type CheckMatches = {
  versionMap: Record<string, string>;
  rootDir: string;
  files: Array<string>;
  isUpdating?: boolean;
  isDebugging?: boolean;
  isSilent?: boolean;
  isVerbose?: boolean;
  isQuiet?: boolean;
  isCLI?: boolean;
  isTesting?: boolean;
  level?: Level;
};

export type CodependenceConfig = {
  $schema?: string;
  config?: CodependenceManifestConfig;
  codependencies?: CodeDependencies;
  permissive?: boolean;
  language?: SupportedLanguage;
  level?: Level;
  mode?: Mode;
  lockfile?: LockfilePolicy;
  targets?: CodependenceTarget[];
};

export type PackageJSON = {
  path: string;
  codependence?: CodependenceConfig | string;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
  name: string;
  version: string;
};

export type DepToUpdateItem = {
  name: string;
  expected: string;
  actual: string;
  exact: string;
};

export type DepsToUpdate = {
  depList: DepToUpdateItem[];
  devDepList: DepToUpdateItem[];
  peerDepList: DepToUpdateItem[];
  optionalDepList: DepToUpdateItem[];
};

export type ExecFunction = (
  command: string,
  args: string[],
  options?: { cwd?: string; maxRetries?: number; retryDelay?: number },
) => Promise<{ stdout: string; stderr: string }>;

export type ValidateFunction = (packageName: string) => {
  validForNewPackages: boolean;
  validForOldPackages: boolean;
  errors?: string[];
};

export type VersionResolution = {
  version: string;
  resolvedVersions?: Record<string, string>;
};

export type ConstructVersionMapOptions = {
  codependencies: CodeDependencies;
  language?: SupportedLanguage;
  exec?: ExecFunction;
  debug?: boolean;
  yarnConfig?: boolean;
  isTesting?: boolean;
  validate?: ValidateFunction;
  noCache?: boolean;
  onProgress?: (current: number, total: number, packageName: string) => void;
  resolveVersion?: (packageName: string) => Promise<string | VersionResolution>;
  cachePrefix?: string;
  resolvedDependencyVersions?: Record<string, Record<string, string>>;
};

export type PerformanceMetrics = {
  totalPackages: number;
  cacheHits: number;
  cacheMisses: number;
  durationMs: number;
  startTime: number;
};

export type VersionDiff = {
  package: string;
  current: string;
  latest: string;
  installed?: string;
  isPinned: boolean;
  willUpdate: boolean;
};

export type VersionDiffContext = {
  codependencies: string[];
  permissive: boolean;
  level: Level;
  versionStrategy: VersionStrategy;
};

export type DependencyInfo = {
  name: string;
  current: string;
  latest: string;
  isPinned?: boolean;
};

export type InteractiveResult = {
  shouldUpdate: boolean;
  depNames: string[];
  versionMap: Record<string, string>;
};

export type ProgressHandler = NonNullable<CheckFiles["onProgress"]>;

export type TargetRunResult = {
  diffs: VersionDiff[];
  failed: boolean;
};

export type ActionConfigs = {
  baseConfig: Record<string, unknown>;
  pathConfig: Record<string, unknown>;
};

export declare function checkFiles(options: JavaCheckFiles): Promise<VersionDiff[] | void>;
export declare function checkFiles(options?: CheckFiles): Promise<VersionDiff[] | void>;
export declare const codependence: typeof checkFiles;
export declare const schema: typeof configurationSchema;
export declare function script(options: JavaCheckFiles): Promise<void>;
export declare function script(options?: CheckFiles): Promise<void>;

export default codependence;
