import type { LANGUAGES } from "./constants";
import type { LockfilePolicy } from "../types";
import type { PYTHON_PACKAGE_MANAGERS } from "./python/constants";

export type ResolvedDependencyVersions = Record<string, Readonly<Record<string, string>>>;

export type Language = (typeof LANGUAGES)[keyof typeof LANGUAGES] | "php";

export interface LanguageDetectionResult {
  language: Language;
  manifestFiles: string[];
  packageManager: string;
}

export interface PackageDependency {
  readonly depName: string;
  readonly packageName: string;
  readonly datasource: "helm" | "docker";
  readonly depType?: "image" | "tag";
  readonly registryUrls?: readonly string[];
  readonly currentValue: string | null;
  readonly currentDigest?: string;
  readonly skipReason?: string;
  readonly lineNumber: number;
}

export interface PackageFileContent {
  readonly deps: readonly PackageDependency[];
  readonly manifest: DependencyManifest;
}

export interface DependencyManifest {
  filePath: string;
  name?: string;
  version?: string;
  dependencies: Record<string, string>;
  dependencyVersions?: Record<string, readonly string[]>;
  dependencyVersionsBySection?: Partial<
    Record<CargoSectionTarget, Record<string, readonly string[]>>
  >;
  dependencyRefs?: ResolvedDependencyVersions;
  cargoRegistries?: Record<string, Record<string, readonly string[]>>;
  resolvedDependencyVersions?: ResolvedDependencyVersions;
  devDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
}

export type VersionStrategy = "semver" | "exact" | "ruby" | "java";

export interface ProviderCapabilities {
  readonly supportsLatestResolution: boolean;
  readonly supportsPreciseMode: boolean;
  readonly versionStrategy: VersionStrategy;
}

export interface OnboardingProvider {
  parseManifest: (filePath: string, content: string) => DependencyManifest;
  capabilities: ProviderCapabilities;
}

export interface DependencyProvider {
  readonly language: Language;
  readonly capabilities: ProviderCapabilities;

  getLatestVersion(
    packageName: string,
    currentVersion?: string,
    sourceVersion?: string,
  ): Promise<string>;
  readPackageFile?(filePath: string): PackageFileContent;
  readManifest(filePath: string): DependencyManifest;
  writeManifest(filePath: string, manifest: DependencyManifest): void | Promise<void>;
  validatePackageName(packageName: string): boolean;
  normalizePackageName?(packageName: string): string;
}

export interface ProviderOptions {
  debug?: boolean;
  yarnConfig?: boolean;
  packageManager?: string;
  isTesting?: boolean;
  regenerateLockfile?: LockfilePolicy;
}

export interface DockerImage {
  readonly name: string;
  readonly version: string;
}

export interface DockerArgument {
  readonly name: string;
  readonly value: string;
}

export interface DockerArgumentReference {
  readonly name: string;
  readonly prefix: string;
  readonly suffix: string;
}

export type DockerArguments = Record<string, string>;

export type DockerFetch = (url: string, init?: RequestInit) => Promise<Response>;
export type DockerTagsPromise = Promise<string[]>;

export interface DockerRegistryCredentials {
  readonly username?: string;
  readonly token?: string;
}

export interface DockerProviderOptions {
  readonly fetch?: DockerFetch;
  readonly dockerHubCredentials?: DockerRegistryCredentials;
  readonly ghcrCredentials?: DockerRegistryCredentials;
}

export type DockerRegistryName = "docker-hub" | "ghcr";

export interface DockerRegistryImage {
  readonly displayName: string;
  readonly host: string;
  readonly name: string;
  readonly registry: DockerRegistryName;
}

export interface DockerAuthChallenge {
  readonly realm: string;
  readonly service: string;
}

export interface DockerTagsResponse {
  readonly tags?: unknown;
}

export interface DockerTokenResponse {
  readonly token?: unknown;
  readonly access_token?: unknown;
}

export interface DockerVersionTag {
  readonly name: string;
  readonly parts: readonly number[];
  readonly prefix: string;
  readonly specificity: number;
  readonly suffix: string;
}

export interface DockerRegistryPage {
  readonly authorization?: string;
  readonly response: Response;
}

export interface GoDependencyLineResult {
  line: string;
  updated: boolean;
  found: boolean;
}

export interface GoUpdateResult {
  content: string;
  updatedCount: number;
  foundCount: number;
}

export interface GitHubActionRef {
  readonly name: string;
  readonly version: string;
  readonly ref?: string;
}

export interface GitHubRelease {
  readonly tag_name?: unknown;
}

export interface GitHubTag {
  readonly name?: unknown;
}

export interface GitHubCommit {
  readonly sha?: unknown;
}

export type GitHubFetch = (url: string, init: RequestInit) => Promise<Response>;

export interface GitHubActionsProviderOptions {
  readonly apiUrl?: string;
  readonly fetch?: GitHubFetch;
  readonly token?: string;
}

export interface ParsedVersionTag {
  readonly name: string;
  readonly parts: readonly number[];
  readonly specificity: number;
}

export type CargoSectionTarget = "dependencies" | "devDependencies";

export interface CargoSection {
  readonly section: CargoSectionTarget;
  readonly alias?: string;
}

export interface CargoTable extends CargoSection {
  readonly start: number;
  readonly end: number;
}

export interface ParsedCondaDependencyLine {
  readonly name: string;
  readonly version: string;
  readonly suffix: string;
}

export type PyprojectDependencySection =
  | "dependencies"
  | "devDependencies"
  | "optionalDependencies";

export type PythonManifestType = "pyproject" | "pipfile" | "conda" | "requirements";

export type PythonPackageManager =
  (typeof PYTHON_PACKAGE_MANAGERS)[keyof typeof PYTHON_PACKAGE_MANAGERS];

export type JavaSectionTarget = "dependencies" | "devDependencies";

export interface JavaVersionSpan {
  readonly value: string;
  readonly start: number;
  readonly end: number;
}

export interface JavaVersionOccurrence extends JavaVersionSpan {
  readonly name: string;
  readonly section: JavaSectionTarget;
  readonly property?: string;
  readonly reference?: number;
  readonly parent?: boolean;
}

export interface JavaSource {
  content: string;
  occurrences: JavaVersionOccurrence[];
  blocked: Set<string>;
  references?: Set<string>;
  inherited?: Set<string>;
  projectId?: string;
  parentId?: string;
  parentPath?: string;
  modules?: string[];
}

export interface JavaManifestEntry {
  readonly section: string;
  readonly key: string;
  readonly value: string;
  readonly valueOffset: number;
}

export type JavaFetch = (url: string) => Promise<Response>;

export interface JavaProviderOptions extends ProviderOptions {
  readonly fetch?: JavaFetch;
  readonly repositoryUrl?: string;
}
