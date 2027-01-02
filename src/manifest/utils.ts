import { JAVA_PATTERNS } from "../providers/java/constants";
import type { DependencyManifest, VersionStrategy } from "../providers/types";
import type { DepToUpdateItem, Level, VersionDiff, VersionResolution } from "../types";
import { logger } from "../observability";
import {
  rubyCompareVersions,
  rubyExpectedVersion,
  rubyVersionTypes,
  rubyWithinLevel,
} from "../providers/ruby/utils";
import { SYMBOLS } from "../dx/report/constants";
import { formatVersionTable, formatVersionTableTitle } from "../dx/output";
import {
  PACKAGE_NAME_EXCLUSIONS,
  REPEATING_VERSION_PREFIXES,
  SCOPED_PACKAGE_PATTERN,
  STRICT_INEQUALITY_VERSION_PREFIXES,
  VERSION_COMPARISON_PREFIXES,
  VERSION_EXCLUSION_PREFIX,
  VERSION_PREFIXES,
} from "./constants";
import type {
  CacheEntry,
  CacheStats,
  DependencySections,
  DependencyUpdateContext,
  ValidationResult,
  VersionDiffOptions,
} from "./types";

export class ResponseCache {
  private cache = new Map<string, CacheEntry>();
  private ttl: number;
  private hits = 0;
  private misses = 0;

  constructor(ttlMinutes = 5) {
    this.ttl = ttlMinutes * 60 * 1000;
  }

  get(key: string): string | null {
    return this.getResolution(key)?.version ?? null;
  }

  getResolution(key: string): VersionResolution | null {
    const entry = this.cache.get(key);
    if (!entry) return this.recordMiss();
    const isExpired = Date.now() - entry.timestamp > this.ttl;
    if (!isExpired) {
      this.hits++;
      return entry.value;
    }
    this.cache.delete(key);
    return this.recordMiss();
  }

  private recordMiss(): null {
    this.misses++;
    return null;
  }

  set(key: string, value: string): void {
    this.setResolution(key, { version: value });
  }

  setResolution(key: string, value: VersionResolution): void {
    this.cache.set(key, { value, timestamp: Date.now() });
  }

  clear(): void {
    this.cache.clear();
    this.hits = 0;
    this.misses = 0;
  }

  getStats(): CacheStats {
    return { hits: this.hits, misses: this.misses, size: this.cache.size };
  }

  getHitRate(): number {
    const total = this.hits + this.misses;
    if (total === 0) return 0;
    const hitRate = (this.hits / total) * 100;
    return hitRate;
  }
}

export class RequestDeduplicator {
  private pending = new Map<string, Promise<unknown>>();

  async dedupe<T>(key: string, request: () => Promise<T>): Promise<T> {
    const pendingRequest = this.pending.get(key);
    if (pendingRequest) return pendingRequest as Promise<T>;
    const promise = request();
    this.pending.set(key, promise);
    try {
      return await promise;
    } finally {
      this.pending.delete(key);
    }
  }

  clear(): void {
    this.pending.clear();
  }
}

export const versionCache = new ResponseCache(5);

export const requestDeduplicator = new RequestDeduplicator();

export const constructExpectedVersion = (
  prefix: string,
  targetVersion: string,
  strategy: VersionStrategy = "semver",
  explicit = constructVersionTypes(targetVersion).exactVersion !== targetVersion,
): string => {
  if (strategy === "ruby") return rubyExpectedVersion(prefix, targetVersion);
  if (explicit) return targetVersion;
  return prefix + targetVersion;
};

export const compareVersions = (
  currentVersion: string,
  latestVersion: string,
  strategy: VersionStrategy,
  level: Level,
) => {
  if (strategy === "ruby") return rubyCompareVersions(currentVersion, latestVersion, level);
  const current = constructVersionTypes(currentVersion, strategy);
  const target = constructVersionTypes(latestVersion, strategy);
  const exclusion = strategy === "semver" && latestVersion.startsWith(VERSION_EXCLUSION_PREFIX);
  const explicit = exclusion || target.bumpVersion !== target.exactVersion;
  const { bumpCharacter, bumpVersion: actual, exactVersion: from } = current;
  const { exactVersion: exact } = target;
  const expected = constructExpectedVersion(bumpCharacter, latestVersion, strategy, explicit);
  const rangeChanged = actual !== latestVersion;
  const versionChanged = from !== exact;
  const changed = explicit ? rangeChanged : versionChanged;
  const allowed = isWithinLevel(from, exact, level, strategy);
  return { actual, from, exact, expected, changed, allowed };
};

export const constructVersionTypes = (
  version: string,
  strategy: VersionStrategy = "semver",
): Record<string, string> => {
  if (strategy === "ruby") return rubyVersionTypes(version);
  const prefix = VERSION_PREFIXES.find((candidate) => version.startsWith(candidate));

  if (!prefix) return { bumpCharacter: "", bumpVersion: version, exactVersion: version };

  const isStrictInequality = STRICT_INEQUALITY_VERSION_PREFIXES.some(
    (strictPrefix) => strictPrefix === prefix,
  );
  const isRepeatingPrefix = prefix === "^" || prefix === "~";
  const repeatedBumpCharacter = isRepeatingPrefix ? version[0] : prefix;
  const bumpCharacter = isStrictInequality ? "" : repeatedBumpCharacter;
  const exactVersion = isRepeatingPrefix
    ? stripRepeatingVersionPrefixes(version)
    : version.slice(prefix.length);

  return { bumpCharacter, bumpVersion: version, exactVersion };
};

export const stripRepeatingVersionPrefixes = (version: string): string => {
  let index = 0;
  while (REPEATING_VERSION_PREFIXES.includes(version[index] as "^" | "~")) index++;
  return version.slice(index);
};

export const isWithinLevel = (
  current: string,
  latest: string,
  level: Level,
  versionStrategy: VersionStrategy = "semver",
): boolean => {
  if (versionStrategy === "exact") return true;
  if (level === "major") return true;
  if (versionStrategy === "ruby") return rubyWithinLevel(current, latest, level);
  if (versionStrategy === "java") return javaWithinLevel(current, latest, level);

  const [currentMajor, currentMinor] = parseSemver(current);
  const [latestMajor, latestMinor] = parseSemver(latest);
  const sameMajor = currentMajor === latestMajor;
  const sameMinor = currentMinor === latestMinor;
  if (level === "minor") return sameMajor;
  return sameMajor && sameMinor;
};

const javaWithinLevel = (current: string, latest: string, level: Level): boolean => {
  const from = JAVA_PATTERNS.RELEASE_PREFIX.exec(current)?.[0];
  const to = JAVA_PATTERNS.RELEASE_PREFIX.exec(latest)?.[0];
  const numeric = from && to;
  if (!numeric) return false;
  return isWithinLevel(from, to, level);
};

export const parseSemver = (version: string): [number, number, number] => {
  const cleaned = stripVersionPrefix(version);
  const parts = cleaned.split(".").map(Number);
  const major = parts[0] || 0;
  const minor = parts[1] || 0;
  const patch = parts[2] || 0;
  return [major, minor, patch];
};

export const displayVersionDiffs = (diffs: VersionDiff[]): void => {
  const diffsToShow = diffs.filter((d) => d.willUpdate);

  if (diffsToShow.length === 0) {
    logger.print(`\n${SYMBOLS.success} All dependencies are up-to-date!\n`);
    return;
  }

  logger.print(`\n${formatVersionTableTitle(diffsToShow, "check")}`);
  logger.print(formatVersionTable(diffsToShow, "check"));
  logger.print("");
};

export const collectDiffsFromManifests = (
  versionMap: Record<string, string>,
  manifests: Array<DependencyManifest & { versionStrategy?: VersionStrategy }>,
  codependencies: string[],
  options: VersionDiffOptions,
): VersionDiff[] => {
  const allDiffs = manifests.flatMap((manifest) =>
    buildVersionDiff(versionMap, manifest, codependencies, options),
  );
  return deduplicateVersionDiffs(allDiffs, resolvedPackageNames(manifests));
};

export const buildVersionDiff = (
  versionMap: Record<string, string>,
  packageJson: DependencySections & { path?: string; versionStrategy?: VersionStrategy },
  codependencies: string[],
  options: VersionDiffOptions,
): VersionDiff[] => {
  const { versionStrategy = packageJson.versionStrategy } = options;
  const diffs: VersionDiff[] = [];
  const policy = { ...options, versionStrategy, pinned: new Set(codependencies), diffs };
  compareManifest(packageJson, versionMap, policy);
  return diffs;
};

export const compareManifest = (
  manifest: DependencySections,
  targets: Record<string, string>,
  options: VersionDiffOptions & { pinned: ReadonlySet<string>; diffs?: VersionDiff[] },
) => {
  const { level = "major", versionStrategy = "semver" } = options;
  const context = { ...options, targets, level, versionStrategy };
  return {
    depList: compareSection(
      manifest.dependencies,
      manifest,
      context,
      manifest.dependencyVersionsBySection?.dependencies,
    ),
    devDepList: compareSection(
      manifest.devDependencies,
      manifest,
      context,
      manifest.dependencyVersionsBySection?.devDependencies,
    ),
    peerDepList: compareSection(manifest.peerDependencies, manifest, context),
    optionalDepList: compareSection(manifest.optionalDependencies, manifest, context),
  };
};

export const deduplicateVersionDiffs = (
  diffs: VersionDiff[],
  resolvedPackages: ReadonlySet<string> = new Set(),
): VersionDiff[] => {
  const uniqueDiffs = new Map<string, VersionDiff>();
  diffs.forEach((diff) => {
    const key = versionDiffKey(diff, resolvedPackages);
    const existing = uniqueDiffs.get(key);
    const hasActionableReplacement = diff.willUpdate && !existing?.willUpdate;
    const shouldStore = !existing || hasActionableReplacement;
    if (shouldStore) uniqueDiffs.set(key, diff);
  });
  return Array.from(uniqueDiffs.values());
};

export const validatePackageName = (name: unknown): ValidationResult => {
  if (name === null) return buildValidationResult([], ["name cannot be null"]);
  if (name === undefined) return buildValidationResult([], ["name cannot be undefined"]);
  if (typeof name !== "string") return buildValidationResult([], ["name must be a string"]);
  return buildValidationResult(packageNameWarnings(name), packageNameErrors(name));
};

const stripVersionPrefix = (version: string): string => {
  if (version.startsWith(VERSION_EXCLUSION_PREFIX))
    return version.slice(VERSION_EXCLUSION_PREFIX.length).trimStart();
  const comparisonPrefix = VERSION_COMPARISON_PREFIXES.find((prefix) => version.startsWith(prefix));
  if (comparisonPrefix) return version.slice(comparisonPrefix.length);

  const withoutRepeatingPrefixes = stripRepeatingVersionPrefixes(version);
  if (withoutRepeatingPrefixes !== version) return withoutRepeatingPrefixes;
  return version.startsWith("v") ? version.slice(1) : version;
};

const compareSection = (
  dependencies: Record<string, string> | undefined,
  manifest: DependencySections,
  context: DependencyUpdateContext,
  sectionVersions: Record<string, readonly string[]> = {},
): DepToUpdateItem[] => {
  if (!dependencies) return [];
  const { dependencyVersions, resolvedDependencyVersions: resolved } = manifest;
  const byName = new Map<string, DepToUpdateItem[]>();
  const updates: DepToUpdateItem[] = [];
  Object.entries(dependencies).forEach(([name, version]) => {
    const perVersion = resolved && Object.hasOwn(resolved, name);
    if (perVersion) {
      const currentVersions = Object.hasOwn(sectionVersions, name)
        ? sectionVersions[name]
        : undefined;
      const entries = sectionVersionTargets(resolved[name], currentVersions);
      byName.set(name, compareResolved(name, entries, context));
      if (entries.length) return;
    }
    const update = comparePrimaryVersion(name, version, dependencyVersions, context);
    const useUpdate = update && !perVersion;
    if (useUpdate) updates[updates.length] = update;
  });
  if (!resolved) return updates;
  if (!byName.size) return updates;
  const changes = Object.keys(resolved).flatMap((name) => byName.get(name) ?? []);
  return updates.concat(changes);
};

const comparePrimaryVersion = (
  name: string,
  version: string,
  dependencyVersions: DependencySections["dependencyVersions"],
  context: DependencyUpdateContext,
): DepToUpdateItem | undefined => {
  if (!Object.hasOwn(context.targets, name)) return;
  const latest = context.targets[name];
  if (latest === undefined) return;
  const hasRecorded = dependencyVersions && Object.hasOwn(dependencyVersions, name);
  const versions = hasRecorded ? dependencyVersions[name] : undefined;
  const { current, preview } = recordedVersions(versions, version, latest);
  return compareDependency(name, { current, preview, latest }, context);
};

const sectionVersionTargets = (
  versions: Readonly<Record<string, string>>,
  sectionVersions?: readonly string[],
): [string, string][] => {
  if (!sectionVersions) return Object.entries(versions);
  const targets = new Map<string, string>();
  for (const current of sectionVersions) {
    if (Object.hasOwn(versions, current)) targets.set(current, versions[current]);
  }
  return Array.from(targets);
};

const compareResolved = (
  name: string,
  entries: [string, string][],
  context: DependencyUpdateContext,
) =>
  entries.flatMap(([current, latest]) => {
    const update = compareDependency(name, { current, latest, preview: current }, context);
    return update ?? [];
  });

const recordedVersions = (versions: readonly string[] = [], version: string, target: string) => {
  let current: string | undefined;
  let preview = version;
  for (const value of versions) {
    if (value === target) continue;
    current ??= value;
    if (value === version) continue;
    preview = value;
    break;
  }
  return { current: current ?? version, preview };
};

const compareDependency = (
  name: string,
  { current, latest, preview }: { current: string; latest: string; preview: string },
  context: DependencyUpdateContext,
): DepToUpdateItem | undefined => {
  const { level, versionStrategy, permissive, pinned, diffs } = context;
  const excluded = permissive && pinned.has(name);
  const skip = !diffs && excluded;
  if (skip) return undefined;
  const result = compareVersions(current, latest, versionStrategy, level);
  const { actual, exact, expected, allowed } = result;
  const pair = { name, current: preview, latest };
  recordDiff(context, pair, { current, result });
  const update = latest && result.changed && allowed && !excluded;
  return update ? { name, actual, exact, expected } : undefined;
};

const recordDiff = (
  context: DependencyUpdateContext,
  { name, current, latest }: { name: string; current: string; latest: string },
  comparison: { current: string; result: ReturnType<typeof compareVersions> },
): void => {
  const { pinned, permissive, diffs, level, versionStrategy, targets } = context;
  if (!diffs) return;
  if (targets[name] === undefined) return;
  const isPinned = pinned.has(name);
  const selected = permissive !== isPinned;
  const same = current === comparison.current;
  const result = same
    ? comparison.result
    : compareVersions(current, latest, versionStrategy, level);
  const willUpdate = selected && result.changed && result.allowed;
  const { expected: installed } = result;
  diffs[diffs.length] = { package: name, current, latest, installed, isPinned, willUpdate };
};

const resolvedPackageNames = (
  manifests: ReadonlyArray<DependencyManifest>,
): ReadonlySet<string> => {
  const packageNames = manifests.flatMap((manifest) =>
    Object.keys(manifest.resolvedDependencyVersions || {}),
  );
  return new Set(packageNames);
};

export const versionKey = (name: string, current: string): string => `${name}\0${current}`;

const versionDiffKey = (diff: VersionDiff, resolvedPackages: ReadonlySet<string>): string => {
  const current = resolvedPackages.has(diff.package) ? diff.current : "";
  return `${versionKey(diff.package, current)}\0${diff.latest}`;
};

const buildValidationResult = (warnings: string[], errors: string[]): ValidationResult => {
  const hasErrors = errors.length > 0;
  const hasWarnings = warnings.length > 0;
  const validForNewPackages = !hasErrors && !hasWarnings;
  const result: ValidationResult = {
    validForNewPackages,
    validForOldPackages: !hasErrors,
  };
  if (warnings.length > 0) result.warnings = warnings;
  if (errors.length > 0) result.errors = errors;
  return result;
};

const packageNameWarnings = (name: string): string[] => {
  const maxLengthWarning =
    name.length > 214 ? ["name can no longer contain more than 214 characters"] : [];
  const caseWarning =
    name.toLowerCase() !== name ? ["name can no longer contain capital letters"] : [];
  const lastSegment = name.split("/").slice(-1)[0];
  const characterWarning = /[~'!()*]/.test(lastSegment)
    ? ['name can no longer contain special characters ("~\'!()*")']
    : [];
  return maxLengthWarning.concat(caseWarning, characterWarning);
};

const packageNameErrors = (name: string): string[] => {
  const emptyError = name.length === 0 ? ["name length must be greater than zero"] : [];
  const periodError = name.startsWith(".") ? ["name cannot start with a period"] : [];
  const underscoreError = name.startsWith("_") ? ["name cannot start with an underscore"] : [];
  const whitespaceError =
    name.trim() !== name ? ["name cannot contain leading or trailing spaces"] : [];
  const isExcluded = PACKAGE_NAME_EXCLUSIONS.some((excluded) => name.toLowerCase() === excluded);
  const exclusionError = isExcluded ? [`${name.toLowerCase()} is not a valid package name`] : [];
  return emptyError.concat(
    periodError,
    underscoreError,
    whitespaceError,
    exclusionError,
    scopedPackageErrors(name),
  );
};

const scopedPackageErrors = (name: string): string[] => {
  if (encodeURIComponent(name) === name) return [];
  const nameMatch = name.match(SCOPED_PACKAGE_PATTERN);
  if (!nameMatch) return ["name can only contain URL-friendly characters"];

  const user = nameMatch[1];
  const packageName = nameMatch[2];
  if (packageName?.startsWith(".")) return ["name cannot start with a period"];
  const segmentsAreValid =
    encodeURIComponent(user) === user && encodeURIComponent(packageName) === packageName;
  return segmentsAreValid ? [] : ["name can only contain URL-friendly characters"];
};
