import { basename, dirname, isAbsolute, relative, resolve, sep, win32 } from "path";
import {
  BUILTIN_MANAGERS,
  ComposeProvider,
  DockerProvider,
  GoProvider,
  CircleCIProvider,
  GitHubActionsProvider,
  HelmProvider,
  JavaProvider,
  KubernetesProvider,
  KustomizeProvider,
  LANGUAGES,
  MANIFEST_FILES,
  NODE_PACKAGE_MANAGERS,
  PYTHON_PACKAGE_MANAGERS,
  NodeJSProvider,
  PythonProvider,
  RustProvider,
  RubyProvider,
  TerraformProvider,
  detectJavaPackageManagerForManifest,
  detectNodePackageManager,
  detectPrimaryLanguage,
  detectPythonPackageManagerForManifest,
} from "../providers";
import type {
  DependencyManifest,
  DependencyProvider,
  ProviderOptions,
  PythonPackageManager,
  ResolvedDependencyVersions,
  VersionStrategy,
} from "../providers/types";
import {
  buildVersionDiff,
  collectDiffsFromManifests,
  constructExpectedVersion,
  constructVersionTypes,
  displayVersionDiffs,
  isExplicitTargetSpec,
  isWithinLevel,
  validatePackageName,
  versionKey,
} from "./utils";
import { exec } from "../utils/process";
import { readJavaTarget } from "../providers/java";
import { rubyLockfilePath } from "../providers/ruby/utils";
import { getPathInfo, glob } from "../utils/fs";
import { logger } from "../observability";
import { Prompt } from "../dx";
import { versionCache, requestDeduplicator } from "./utils";
import { formatVersionTable, formatVersionTableTitle } from "../dx/output";
import { formatEnhancedError } from "../dx/report";
import {
  DEFAULT_IGNORE_PATTERNS,
  DEFAULT_FILE_MATCHERS,
  DEP_SECTIONS,
  NODE_MANAGER_NAMES,
  PYTHON_MANIFEST_NAMES,
  STANDARD_LOCKFILES,
  SUPPORTED_LANGUAGE_NAMES,
  VERSION_RESOLUTION_CONCURRENCY,
} from "./constants";
import type {
  CheckLoadedManifestsOptions,
  DependencySection,
  DependencySections,
  DependencyUpdateContext,
  LoadedManifest,
  MatchedFileOptions,
  PackageNormalizer,
  PreciseModeOptions,
  ProviderResolution,
  VersionResolver,
  VersionMapResolverOptions,
  UpdateVersionOptions,
  NormalizedCheckFiles,
  FileCheckContext,
  FileCheckSelection,
  FileCheckVersions,
  FileCheckPreview,
  ConstructVersionMapOptions,
  ManifestCheckOptions,
} from "./types";
import type {
  ProviderCheckFiles as CheckFiles,
  DepToUpdateItem,
  DepsToUpdate,
  VersionDiff,
  Level,
  InteractiveResult,
  ProviderLanguage,
  ConfiguredManager,
  VersionResolution,
} from "../types";

export { constructVersionTypes } from "./utils";

export {
  buildVersionDiff,
  collectDiffsFromManifests,
  deduplicateVersionDiffs,
  displayVersionDiffs,
  isWithinLevel,
  parseSemver,
  requestDeduplicator,
  RequestDeduplicator,
  ResponseCache,
  stripRepeatingVersionPrefixes,
  validatePackageName,
  versionCache,
} from "./utils";
const CIRCLECI_MANIFESTS = new Set([
  MANIFEST_FILES.CIRCLECI_CONFIG_YML,
  MANIFEST_FILES.CIRCLECI_CONFIG_YAML,
]);

const KUBERNETES_DIRECTORIES = new Set(["k8s", "kubernetes", "manifests"]);

export const resolveObjectDep = (dep: Record<string, string>): Record<string, string> | null => {
  const hasOneKey = Object.keys(dep).length === 1;
  return hasOneKey ? dep : null;
};

export const validateStringDep = (
  dep: string,
  validate: ConstructVersionMapOptions["validate"],
): void => {
  const hasLength = dep.length > 1;
  const hasWhitespace = dep.includes(" ");
  const isValidString = hasLength && !hasWhitespace;

  if (!isValidString) {
    throw new Error("invalid item type");
  }

  const validateFn = validate || validatePackageName;
  const { validForNewPackages, validForOldPackages, errors } = validateFn(dep);
  const isValid = validForNewPackages || validForOldPackages;

  if (!isValid) {
    const errorContext = {
      packageName: dep,
      error: errors?.join(", ") || "Invalid package name",
      isValidationError: true,
    };
    throw new Error(formatEnhancedError(errorContext));
  }
};

export const resolveFromRegistry = async (
  dep: string,
  yarnConfig: boolean,
  execFn: ConstructVersionMapOptions["exec"],
): Promise<string> => {
  const runner = !yarnConfig ? NODE_PACKAGE_MANAGERS.NPM : NODE_PACKAGE_MANAGERS.YARN;
  const cmd = !yarnConfig
    ? ["view", dep, "version", "latest"]
    : [NODE_PACKAGE_MANAGERS.NPM, "info", dep, "--fields", "version", "--json"];

  const execRunner = execFn || exec;
  const { stdout = "" } = await execRunner(runner, cmd);

  const parsedVersion = !yarnConfig
    ? stdout.replace("\n", "")
    : JSON.parse(stdout.replace("\n", ""))?.version;

  if (!parsedVersion) {
    throw new Error(`No version found for ${dep}`);
  }

  return parsedVersion;
};

export const constructVersionMap = async (options: ConstructVersionMapOptions) => {
  const resolveEntry = createVersionMapResolver(options);
  const updatedCodeDependencies = await mapWithConcurrency(
    options.codependencies,
    VERSION_RESOLUTION_CONCURRENCY,
    resolveEntry,
  );

  const versionMap: Record<string, string> = {};
  updatedCodeDependencies.forEach((entry) => {
    const [name] = Object.keys(entry);
    const version = entry?.[name];
    const hasVersion = Boolean(name && version);
    if (hasVersion) {
      versionMap[name] = version;
    }
  });

  return versionMap;
};

export const constructPermissiveDepsToUpdateList = (
  dep = {} as Record<string, string>,
  codependencies: Array<string> = [],
  versionMap: Record<string, string> = {},
  options: UpdateVersionOptions = {},
): Array<DepToUpdateItem> => {
  const { level = "major", versionStrategy = "semver" } = options;
  if (!Object.keys(dep).length) return [];

  const unpinnedEntries = Object.entries(dep).filter(([name]) => !codependencies.includes(name));
  const unpinnedDependencies = Object.fromEntries(unpinnedEntries);
  return constructDepsToUpdateList(unpinnedDependencies, versionMap, level, versionStrategy);
};

export const constructDepsToUpdateList = (
  dep = {} as Record<string, string>,
  versionMap: Record<string, string>,
  level: Level = "major",
  versionStrategy: VersionStrategy = "semver",
): Array<DepToUpdateItem> => {
  if (!Object.keys(dep).length) return [];

  const normalizedDependencies = Object.entries(dep).map(([name, version]) => {
    const { exactVersion, bumpCharacter, bumpVersion } = constructVersionTypes(
      version,
      versionStrategy,
    );
    return { name, exactVersion, bumpCharacter, bumpVersion };
  });
  const updatableDependencies = normalizedDependencies.filter(
    ({ name, bumpVersion, exactVersion }) =>
      isUpdatableDep(name, { currentVersion: bumpVersion, exactVersion }, versionMap, {
        level,
        versionStrategy,
      }),
  );

  return updatableDependencies.map(({ name, bumpVersion, bumpCharacter }) => ({
    name,
    actual: bumpVersion,
    exact: constructVersionTypes(versionMap[name], versionStrategy).exactVersion,
    expected: constructExpectedVersion(bumpCharacter, versionMap[name], versionStrategy),
  }));
};

export const constructJson = <T extends DependencySections>(
  json: T,
  depsToUpdate: DepsToUpdate,
  isDebugging = false,
) => {
  const { depList, devDepList, peerDepList, optionalDepList } = depsToUpdate;
  const dependencies = constructDeps(json, "dependencies", depList);
  const devDependencies = constructDeps(json, "devDependencies", devDepList);
  const peerDependencies = constructDeps(json, "peerDependencies", peerDepList);
  const optionalDependencies = constructDeps(json, "optionalDependencies", optionalDepList);
  if (isDebugging) {
    logger.debug("constructJson debug info", {
      dependencies,
      devDependencies,
      peerDependencies,
      optionalDependencies,
    });
  }
  const updatedSections = Object.assign(
    {},
    dependencies ? { dependencies } : {},
    devDependencies ? { devDependencies } : {},
    peerDependencies ? { peerDependencies } : {},
    optionalDependencies ? { optionalDependencies } : {},
  );
  return Object.assign({}, json, updatedSections);
};

export const constructDeps = <T extends DependencySections>(
  json: T,
  depName: DependencySection,
  depList: Array<DepToUpdateItem>,
) => {
  if (!depList?.length) return json[depName];
  const entries = depList.map(({ name, expected }) => [name, expected]);
  const replacements = Object.fromEntries(entries);
  return Object.assign({}, json[depName], replacements);
};

export const buildUpdateLists = <T extends DependencySections>(
  versionMap: Record<string, string>,
  json: T,
  options: ManifestCheckOptions,
  codependencies?: Array<string>,
): DepsToUpdate => {
  const { dependencies, devDependencies, peerDependencies, optionalDependencies } = json;
  const sectionOptions = { ...options, codependencies: codependencies || [] };

  return {
    depList: buildSectionUpdateList(dependencies, json, versionMap, sectionOptions),
    devDepList: buildSectionUpdateList(devDependencies, json, versionMap, sectionOptions),
    peerDepList: buildSectionUpdateList(peerDependencies, json, versionMap, sectionOptions),
    optionalDepList: buildSectionUpdateList(optionalDependencies, json, versionMap, sectionOptions),
  };
};

export const filterSelectedDeps = (
  selected: string[],
  depNames: string[],
  versionMap: Record<string, string>,
): InteractiveResult => {
  if (selected.length === 0) {
    logger.info("No packages selected. Skipping update.");
    return { shouldUpdate: false, depNames, versionMap };
  }

  const selectedNames = new Set(selected);
  const filteredDepNames = depNames.filter((dep) => selectedNames.has(dep));
  const filteredVersionMap = filteredDepNames.reduce((acc: Record<string, string>, dep) => {
    const version = versionMap[dep];
    if (version) acc[dep] = version;
    return acc;
  }, {});

  return { shouldUpdate: true, depNames: filteredDepNames, versionMap: filteredVersionMap };
};

export const script = async (options: CheckFiles = {}): Promise<void> => {
  await checkFiles(options).catch(() => undefined);
};

export const checkFiles = async (options: CheckFiles): Promise<VersionDiff[] | void> => {
  try {
    const context = prepareFileCheck(options);
    const versions = await resolveFileCheckVersions(context);
    const preview = previewFileCheck(context, versions);
    const shouldUpdate = context.options.update && !context.options.dryRun;
    const selection = preview.isInteractiveUpdate
      ? await applyInteractiveSelection(preview.allDiffs, versions, context.versionResolver)
      : { ...versions, shouldUpdate };
    const confirmedSelection = await confirmMajorUpdates(context, selection);
    await applyFileCheck(context, preview, confirmedSelection);
    return preview.allDiffs;
  } catch (err) {
    if (options.debug) logger.debug((err as string).toString());
    throw err;
  }
};

export const codependence = checkFiles;

export default checkFiles;

const mapWithConcurrency = async <T, R>(
  items: T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> => {
  if (items.length === 0) return [];

  const results: R[] = [];
  let nextIndex = 0;

  const runWorker = async () => {
    while (nextIndex < items.length) {
      const currentIndex = nextIndex;
      nextIndex++;
      results[currentIndex] = await worker(items[currentIndex], currentIndex);
    }
  };

  const workerCount = Math.min(limit, items.length);
  await Promise.all(Array.from({ length: workerCount }, () => runWorker()));

  return results;
};

const createVersionMapResolver = (options: ConstructVersionMapOptions) => {
  const { exec: execFn = exec, yarnConfig = false } = options;
  const resolveVersion =
    options.resolveVersion || ((name: string) => resolveFromRegistry(name, yarnConfig, execFn));
  const cachePrefix =
    options.cachePrefix || `${yarnConfig ? NODE_PACKAGE_MANAGERS.YARN : NODE_PACKAGE_MANAGERS.NPM}`;
  const resolverOptions = { ...options, resolveVersion, cachePrefix };
  let current = 0;
  const onResolved = (name: string) => {
    current++;
    options.onProgress?.(current, options.codependencies.length, name);
  };
  return async (dep: ConstructVersionMapOptions["codependencies"][number]) => {
    try {
      return await resolveVersionMapEntry(dep, resolverOptions, onResolved);
    } catch (err) {
      return handleVersionMapError(err, dep, resolverOptions);
    }
  };
};

const handleVersionMapError = (
  err: unknown,
  dep: string | Record<string, string>,
  options: ConstructVersionMapOptions,
): Record<string, string> => {
  const { debug, isTesting, language } = options;
  if (debug) {
    logger.debug((err as Error).message || (err as string).toString());
  }

  const errorMessage = err instanceof Error ? err.message : "";
  const isNetworkError = /ENOTFOUND|ETIMEDOUT|EAI_AGAIN/.test(errorMessage);
  const isValidationError = /Invalid package/.test(errorMessage);
  const isDockerResolutionError = errorMessage.startsWith("Docker ");

  const packageName = typeof dep === "string" ? dep : "unknown";

  if (isDockerResolutionError) {
    logger.error((err as Error).message);
  } else if (!isValidationError) {
    const errorContext = {
      packageName,
      language,
      error: err as Error,
      isNetworkError,
      isValidationError: false,
    };
    logger.error(formatEnhancedError(errorContext));
  } else {
    logger.error((err as Error).message);
  }

  if (isTesting) return {};
  throw err;
};

const resolveVersionMapEntry = async (
  dep: ConstructVersionMapOptions["codependencies"][number],
  options: VersionMapResolverOptions,
  onResolved: (name: string) => void,
): Promise<Record<string, string>> => {
  const isObjectType = typeof dep === "object";
  if (isObjectType) {
    const resolved = resolveObjectDep(dep as Record<string, string>);
    if (resolved) return resolved;
  }
  const stringDep = dep as string;
  validateStringDep(stringDep, options.validate ?? validatePackageName);
  const cacheKey = `${options.cachePrefix}:${stringDep}`;
  const result: Readonly<VersionResolution> = await cachedVersionResolution(
    cacheKey,
    stringDep,
    options.resolveVersion,
    options.noCache ?? false,
  );
  const resolvedVersions = options.resolvedDependencyVersions;
  const hasResolvedVersions = resolvedVersions && result.resolvedVersions;
  if (hasResolvedVersions) resolvedVersions[stringDep] = result.resolvedVersions;
  onResolved(stringDep);
  return { [stringDep]: result.version };
};

const cachedVersionResolution = async (
  cacheKey: string,
  packageName: string,
  resolveVersion: NonNullable<ConstructVersionMapOptions["resolveVersion"]>,
  noCache: boolean,
): Promise<VersionResolution> => {
  const shouldCache = !noCache;
  const cached = shouldCache ? versionCache.getResolution(cacheKey) : null;
  if (cached) return cached;
  const result = await requestDeduplicator.dedupe(cacheKey, () =>
    normalizeVersionResolution(resolveVersion, packageName),
  );
  if (shouldCache) versionCache.setResolution(cacheKey, result);
  return result;
};

const normalizeVersionResolution = async (
  resolveVersion: NonNullable<ConstructVersionMapOptions["resolveVersion"]>,
  packageName: string,
): Promise<VersionResolution> => {
  const result = await resolveVersion(packageName);
  if (typeof result === "string") return { version: result };
  return result;
};

const isUpdatableDep = (
  name: string,
  versions: { currentVersion: string; exactVersion: string },
  versionMap: Record<string, string>,
  options: Required<UpdateVersionOptions>,
): boolean => {
  const { currentVersion, exactVersion } = versions;
  const { level, versionStrategy } = options;
  const latestVersion = versionMap[name];
  if (!latestVersion) return false;
  const normalizedLatestVersion = constructVersionTypes(
    latestVersion,
    versionStrategy,
  ).exactVersion;
  const hasExplicitLatestSpec = isExplicitTargetSpec(latestVersion, versionStrategy);
  let isDifferent = exactVersion !== normalizedLatestVersion;
  if (hasExplicitLatestSpec) {
    isDifferent = currentVersion !== latestVersion;
  }
  if (versionStrategy === "ruby") {
    const expected = constructExpectedVersion(currentVersion, latestVersion, versionStrategy);
    isDifferent = expected !== currentVersion;
  }
  const isAllowed = isWithinLevel(exactVersion, normalizedLatestVersion, level, versionStrategy);
  return isDifferent && isAllowed;
};

const buildSectionUpdateList = (
  dependencies: Record<string, string> | undefined,
  json: DependencySections,
  versionMap: Record<string, string>,
  options: ManifestCheckOptions & { codependencies: string[] },
): DepToUpdateItem[] => {
  const {
    codependencies,
    level = "major",
    permissive = false,
    versionStrategy = "semver",
  } = options;
  const context = { codependencies, permissive, level, versionStrategy };
  const unresolved = dependenciesWithoutResolvedVersions(
    dependencies,
    json.resolvedDependencyVersions,
  );
  const compared = dependenciesForComparison(unresolved, json.dependencyVersions, versionMap);
  const standardUpdates = standardUpdatesForSection(compared, versionMap, context);
  const resolvedUpdates = resolvedUpdatesForSection(
    dependencies,
    json.resolvedDependencyVersions,
    context,
  );
  return standardUpdates.concat(resolvedUpdates);
};

const dependenciesForComparison = (
  dependencies: Record<string, string> | undefined,
  dependencyVersions: Record<string, readonly string[]> | undefined,
  versionMap: Record<string, string>,
): Record<string, string> | undefined => {
  const hasComparisonData = dependencies && dependencyVersions;
  if (!hasComparisonData) return dependencies;

  const staleVersions = staleVersionMap(dependencyVersions, versionMap);
  const entries = Object.entries(dependencies).map(([name, currentVersion]) => {
    const comparedVersion = staleVersions.get(name) ?? currentVersion;
    return [name, comparedVersion];
  });
  return Object.fromEntries(entries);
};

const staleVersionMap = (
  dependencyVersions: Record<string, readonly string[]>,
  versionMap: Record<string, string>,
): Map<string, string> => {
  const entries = Object.entries(dependencyVersions).flatMap(([name, versions]) => {
    const staleVersion = firstDifferentVersion(versions, versionMap[name]);
    return staleVersion ? [[name, staleVersion] as const] : [];
  });
  return new Map(entries);
};

const firstDifferentVersion = (
  versions: readonly string[],
  targetVersion: string | undefined,
): string | undefined =>
  versions.reduce<string | undefined>((differentVersion, version) => {
    if (differentVersion) return differentVersion;
    if (version !== targetVersion) return version;
    return undefined;
  }, undefined);

const dependenciesWithoutResolvedVersions = (
  dependencies: Record<string, string> | undefined,
  resolvedVersions: ResolvedDependencyVersions | undefined,
): Record<string, string> | undefined => {
  const hasResolvedData = dependencies && resolvedVersions;
  if (!hasResolvedData) return dependencies;

  const entries = Object.entries(dependencies).filter(([name]) => !resolvedVersions[name]);
  return Object.fromEntries(entries);
};

const resolvedUpdatesForSection = (
  dependencies: Record<string, string> | undefined,
  resolvedVersions: ResolvedDependencyVersions | undefined,
  context: DependencyUpdateContext,
): DepToUpdateItem[] => {
  const hasResolvedData = dependencies && resolvedVersions;
  if (!hasResolvedData) return [];

  const resolvedEntries = Object.entries(resolvedVersions);
  const matchingEntries = resolvedEntries.filter(([name]) => dependencies[name] !== undefined);
  return matchingEntries.flatMap(([name, versions]) =>
    resolvedUpdatesForPackage(name, versions, context),
  );
};

const resolvedUpdatesForPackage = (
  name: string,
  versions: Readonly<Record<string, string>>,
  context: DependencyUpdateContext,
): DepToUpdateItem[] =>
  Object.entries(versions).flatMap(([currentVersion, latestVersion]) =>
    resolvedUpdateForVersion(name, currentVersion, latestVersion, context),
  );

const resolvedUpdateForVersion = (
  name: string,
  currentVersion: string,
  latestVersion: string,
  context: DependencyUpdateContext,
): DepToUpdateItem[] => {
  const { codependencies, permissive, level, versionStrategy } = context;
  const current = { [name]: currentVersion };
  const latest = { [name]: latestVersion };
  if (permissive) {
    return constructPermissiveDepsToUpdateList(current, codependencies, latest, {
      level: level,
      versionStrategy: versionStrategy,
    });
  }
  return constructDepsToUpdateList(current, latest, level, versionStrategy);
};

const standardUpdatesForSection = (
  dependencies: Record<string, string> | undefined,
  versionMap: Record<string, string>,
  context: DependencyUpdateContext,
): DepToUpdateItem[] => {
  const { codependencies, permissive, level, versionStrategy } = context;
  if (permissive) {
    return constructPermissiveDepsToUpdateList(dependencies, codependencies, versionMap, {
      level: level,
      versionStrategy: versionStrategy,
    });
  }
  return constructDepsToUpdateList(dependencies, versionMap, level, versionStrategy);
};

const logDependencyIssueList = (list: DepToUpdateItem[]): void => {
  if (!list.length) return;

  const issueCount = list.length;
  const pluralizedIssues = issueCount > 1 ? "s" : "";
  logger.info(`Found ${issueCount} dependency issue${pluralizedIssues}`);

  const rows = list.map(({ name, actual, expected }) => ({
    package: name,
    current: actual,
    latest: constructVersionTypes(expected).exactVersion,
    installed: expected,
    isPinned: false,
    willUpdate: true,
  }));
  logger.print(formatVersionTableTitle(rows));
  logger.print(formatVersionTable(rows));
  logger.space();
};

const applyInteractiveSelection = async (
  allDiffs: VersionDiff[],
  versions: FileCheckVersions,
  resolver: VersionResolver,
): Promise<FileCheckSelection> => {
  const candidates = allDiffs.filter((diff) => diff.willUpdate);
  if (!candidates.length) return { ...versions, shouldUpdate: true };
  const { depNames, versionMap } = versions;
  const selected = await promptForSelection(candidates, resolver.resolvedDependencyVersions);
  if (!selected.length) return filterSelectedDeps([], depNames, versionMap);
  const selectedVersions = new Set(selected);
  const names = candidates.flatMap(({ package: name, current }) => {
    const chosen = selectedVersions.has(name) || selectedVersions.has(versionKey(name, current));
    return chosen ? [name] : [];
  });
  const result = filterSelectedDeps(names, Object.keys(versionMap), versionMap);
  return { ...result, depNames, selectedVersions };
};

const promptForSelection = async (
  candidates: VersionDiff[],
  resolutions: ResolvedDependencyVersions,
): Promise<string[]> => {
  const prompt = new Prompt();
  const choices = candidates.map((diff) => {
    const name = `${diff.package} (${diff.current} -> ${diff.latest})`;
    const value = resolutions[diff.package] ? versionKey(diff.package, diff.current) : diff.package;
    return { name, value };
  });
  try {
    return await prompt.select("Select packages to update:", choices);
  } finally {
    prompt.close();
  }
};

const confirmMajorUpdates = async (
  context: FileCheckContext,
  selection: FileCheckSelection,
): Promise<FileCheckSelection> => {
  if (!canConfirmMajorUpdates(context.options)) return selection;
  if (!selection.shouldUpdate) return selection;
  const majorDiffs = pendingMajorUpdates(context, selection);
  if (majorDiffs.length === 0) return selection;
  context.options.onBeforeOutput?.();
  if (await promptForMajorUpdates(majorDiffs)) return selection;
  return excludeMajorUpdates(selection, majorDiffs, context.versionResolver.provider);
};

const canConfirmMajorUpdates = (options: NormalizedCheckFiles): boolean => {
  const isTerminal = Boolean(process.stdin.isTTY && process.stdout.isTTY);
  const isCI = Boolean(process.env.CI || process.env.GITHUB_ACTIONS);
  const isCliUpdate = options.isCLI && options.update && !options.dryRun;
  if (options.format !== undefined) return false;
  const isPromptOutput = !options.silent && !options.quiet;
  const canPrompt = isTerminal && !isCI && !options.isTesting;
  const shouldConfirm = isCliUpdate && isPromptOutput && canPrompt;
  return shouldConfirm;
};

const promptForMajorUpdates = async (majorDiffs: VersionDiff[]): Promise<boolean> => {
  logger.print(formatVersionTable(majorDiffs, "update"));
  const prompt = new Prompt();
  try {
    return await prompt.confirm(
      "These updates cross major versions and may contain breaking changes. Apply them?",
      false,
    );
  } finally {
    prompt.close();
  }
};

const pendingMajorUpdates = (
  context: FileCheckContext,
  selection: FileCheckSelection,
): VersionDiff[] => {
  const { manifests, versionResolver, isPreciseMode, options } = context;
  const resolutions = selectedVersionResolutions(
    versionResolver.resolvedDependencyVersions,
    selection,
  );
  const resolvedManifests = withResolvedDependencyVersions(manifests, resolutions);
  const diffOptions = { permissive: isPreciseMode, level: options.level };
  const allDiffs = resolvedManifests.flatMap(({ manifest, provider }) => {
    const comparableManifest = Object.assign({}, manifest, {
      versionStrategy: provider.capabilities.versionStrategy,
    });
    return buildVersionDiff(
      selection.versionMap,
      comparableManifest,
      selection.depNames,
      diffOptions,
    );
  });
  return allDiffs.filter((diff) => {
    const crossesMajor = !isWithinLevel(diff.current, diff.latest, "minor");
    const needsConfirmation = diff.willUpdate && crossesMajor;
    return needsConfirmation;
  });
};

const excludeMajorUpdates = (
  selection: FileCheckSelection,
  majorDiffs: VersionDiff[],
  provider: DependencyProvider,
): FileCheckSelection => {
  const normalize = getPackageNormalizer(provider);
  const skippedNames = majorDiffs.map((diff) => normalize?.(diff.package) ?? diff.package);
  const skippedPackages = new Set(skippedNames);
  const entries = Object.entries(selection.versionMap).filter(([name]) => {
    const normalizedName = normalize?.(name) ?? name;
    return !skippedPackages.has(normalizedName);
  });
  const versionMap = Object.fromEntries(entries);
  return Object.assign({}, selection, { versionMap });
};

const prepareFileCheck = (input: CheckFiles): FileCheckContext => {
  const options = normalizeCheckFiles(input);
  const rootDir = resolve(options.rootDir);
  const matchers = resolveMatchers(rootDir, options.files, options.language);
  const files = glob(matchers, { cwd: rootDir, ignore: options.ignore });
  if (options.language === LANGUAGES.JAVA) validateJavaFiles(files, options.packageManager);
  const manifests = loadManifests(files, rootDir, options);
  const versionResolver = createVersionResolver(manifests, rootDir, options);
  const isPreciseMode = resolveEffectiveMode(options) === "precise";
  assertRequiredLockfiles(manifests, options.lockfile, rootDir);
  assertProviderResolutionSupport(
    manifests,
    versionResolver.provider,
    options.codependencies,
    isPreciseMode,
  );
  const hasDepsOrIsPrecise = Boolean(options.codependencies) || isPreciseMode;
  if (!hasDepsOrIsPrecise) throw '"codependencies" are required (unless using precise mode)';
  return { options, manifests, versionResolver, isPreciseMode };
};

const resolveMatchers = (
  rootDir: string,
  matchers: string[] | undefined,
  language?: ProviderLanguage,
): string[] => {
  const hasMatchers = matchers && Boolean(matchers.length);
  if (hasMatchers) {
    return matchers;
  }

  return DEFAULT_FILE_MATCHERS[resolveTargetLanguage(rootDir, language)];
};

const loadManifests = (
  files: string[],
  rootDir: string,
  options: Pick<
    CheckFiles,
    "language" | "debug" | "yarnConfig" | "isTesting" | "packageManager" | "lockfile"
  >,
): LoadedManifest[] => {
  const java = options.language === LANGUAGES.JAVA;
  const sources = java ? readJavaTarget(files, rootDir) : undefined;
  return files.map((file) => {
    const path = resolve(rootDir, file);
    const language =
      options.language || inferLanguageFromFile(file) || resolveTargetLanguage(dirname(path));
    const { provider, packageManager } = createProvider(language, path, options);
    const javaSource = sources?.get(path);
    const manifest =
      provider instanceof JavaProvider
        ? provider.readManifest(path, javaSource)
        : provider.readManifest(path);

    return {
      file,
      path,
      language,
      packageManager,
      provider,
      manifest,
      javaSource,
    };
  });
};

const inferLanguageFromFile = (file: string): ProviderLanguage | null => {
  const manifestName = basename(file);
  const normalizedFile = file.replaceAll("\\", "/");
  const normalizedDir = dirname(normalizedFile).replaceAll("\\", "/");
  const isCircleCIConfig = Array.from(CIRCLECI_MANIFESTS).some((manifest) =>
    isManifestPath(normalizedFile, manifest),
  );
  const isGithubWorkflow =
    normalizedDir === ".github/workflows" || normalizedDir.endsWith("/.github/workflows");
  const isKubernetesDir = Array.from(KUBERNETES_DIRECTORIES).some((dir) =>
    isFileInNamedDirectory(normalizedDir, dir),
  );
  const isYamlManifest = manifestName.endsWith(".yml") || manifestName.endsWith(".yaml");
  const isKubernetesManifest = isKubernetesDir && isYamlManifest;

  if (manifestName === MANIFEST_FILES.PACKAGE_JSON) return LANGUAGES.NODEJS;
  if (DEFAULT_FILE_MATCHERS[LANGUAGES.COMPOSE].includes(normalizedFile)) return LANGUAGES.COMPOSE;
  if (manifestName === MANIFEST_FILES.GO_MOD) return LANGUAGES.GO;
  if (manifestName === MANIFEST_FILES.CARGO_TOML) return LANGUAGES.RUST;
  if (DEFAULT_FILE_MATCHERS[LANGUAGES.RUBY].includes(manifestName)) return LANGUAGES.RUBY;
  if (manifestName === MANIFEST_FILES.DOCKERFILE) return LANGUAGES.DOCKER;
  if (manifestName === MANIFEST_FILES.HELM_CHART) return LANGUAGES.HELM;
  if (manifestName === MANIFEST_FILES.HELM_VALUES_YAML) return LANGUAGES.HELM;
  if (manifestName === MANIFEST_FILES.HELM_VALUES_YML) return LANGUAGES.HELM;
  if (manifestName === MANIFEST_FILES.KUSTOMIZATION_YAML) return LANGUAGES.KUSTOMIZE;
  if (manifestName === MANIFEST_FILES.KUSTOMIZATION_YML) return LANGUAGES.KUSTOMIZE;
  if (manifestName.endsWith(".tf")) return LANGUAGES.TERRAFORM;
  if (isCircleCIConfig) return LANGUAGES.CIRCLECI;
  if (isGithubWorkflow) {
    return LANGUAGES.GITHUB_ACTIONS;
  }
  if (isKubernetesManifest) {
    return LANGUAGES.KUBERNETES;
  }
  if (PYTHON_MANIFEST_NAMES.has(manifestName)) return LANGUAGES.PYTHON;

  return null;
};

const isFileInNamedDirectory = (normalizedDir: string, directoryName: string): boolean => {
  if (normalizedDir === directoryName) return true;
  return normalizedDir.startsWith(`${directoryName}/`);
};

const isManifestPath = (normalizedFile: string, manifestPath: string): boolean => {
  if (normalizedFile === manifestPath) return true;
  return normalizedFile.endsWith(`/${manifestPath}`);
};

const assertRequiredLockfiles = (
  manifests: LoadedManifest[],
  lockfile: CheckFiles["lockfile"],
  rootDir: string,
): void => {
  const hasCustomLockfiles = typeof lockfile === "string" || Array.isArray(lockfile);
  if (hasCustomLockfiles) {
    assertCustomLockfiles(rootDir, lockfile);
    return;
  }
  if (!lockfile) return;

  const lockfileManagers = manifests.filter(
    ({ packageManager }) => BUILTIN_MANAGERS[packageManager].lockfileRequired,
  );
  lockfileManagers.forEach((manifest) => assertStandardLockfile(manifest, rootDir));
};

const assertCustomLockfiles = (rootDir: string, lockfile: string | string[]): void => {
  const lockfiles = Array.isArray(lockfile) ? lockfile : [lockfile];
  const absolutePaths = lockfiles.filter((file) => isAbsolute(file) || win32.isAbsolute(file));
  if (absolutePaths.length > 0) {
    throw new Error(`Lockfile path must be repository-relative: ${absolutePaths.join(", ")}`);
  }

  const paths = lockfiles.map((file) => resolve(rootDir, file));
  const [outsideRoot, missing] = paths.reduce<[string[], string[]]>(
    (groups, file) => {
      const [outside, missingFiles] = groups;
      const rootRelative = relative(rootDir, file);
      const isOutsideRoot = rootRelative === ".." || rootRelative.startsWith(`..${sep}`);
      const isMissing = !isFile(file);
      const nextOutside = isOutsideRoot ? outside.concat(file) : outside;
      const nextMissing = isMissing ? missingFiles.concat(file) : missingFiles;
      return [nextOutside, nextMissing];
    },
    [[], []],
  );
  if (outsideRoot.length > 0) {
    throw new Error(`Lockfile path escapes target root: ${outsideRoot.join(", ")}`);
  }

  if (missing.length === 0) return;

  throw new Error(`Required lockfile(s) not found: ${missing.join(", ")}`);
};

const isFile = (path: string): boolean => getPathInfo(path)?.isFile ?? false;

const assertStandardLockfile = (loadedManifest: LoadedManifest, rootDir: string): void => {
  const hasDependencies = collectDepNamesFromManifest(loadedManifest.manifest).length > 0;
  if (!hasDependencies) return;

  const paths = standardLockfilePaths(loadedManifest, rootDir);
  const hasLockfile = paths.some(isFile);
  if (hasLockfile) return;

  const manager = loadedManifest.packageManager;
  if (paths.length === 0) {
    throw new Error(
      `No standard lockfile is defined for ${manager}; configure lockfile or use false`,
    );
  }
  throw new Error(`Required ${manager} lockfile not found (expected ${paths.join(" or ")})`);
};

const standardLockfilePaths = (loadedManifest: LoadedManifest, rootDir: string): string[] => {
  if (loadedManifest.language === LANGUAGES.RUBY) return [rubyLockfilePath(loadedManifest.path)];
  const lockfiles = STANDARD_LOCKFILES[loadedManifest.packageManager] ?? [];
  const directories = new Set([rootDir, dirname(loadedManifest.path)]);
  const rootPaths = lockfiles.map((file) => resolve(rootDir, file));
  const manifestPaths = lockfiles.map((file) => resolve(dirname(loadedManifest.path), file));
  if (directories.size === 1) return rootPaths;
  return rootPaths.concat(manifestPaths);
};

const createVersionResolver = (
  manifests: LoadedManifest[],
  rootDir: string,
  options: Pick<
    CheckFiles,
    "language" | "debug" | "yarnConfig" | "isTesting" | "packageManager" | "lockfile"
  >,
): VersionResolver => {
  const singleManifestLanguage = manifests[0]?.language;
  const hasSingleManifestLanguage =
    singleManifestLanguage &&
    manifests.every((manifest) => manifest.language === singleManifestLanguage);
  const language =
    options.language ||
    (hasSingleManifestLanguage ? singleManifestLanguage : undefined) ||
    resolveTargetLanguage(rootDir);
  const existingManifest = manifests.find((manifest) => manifest.language === language);
  const { provider, packageManager } =
    existingManifest ||
    (() => {
      const defaultFile = DEFAULT_FILE_MATCHERS[language][0];
      const filePath = resolve(rootDir, defaultFile);
      return createProvider(language, filePath, options);
    })();
  const resolvedDependencyVersions: ResolvedDependencyVersions = {};

  return {
    provider,
    resolveVersion: (packageName: string) =>
      resolveProviderVersion(provider, language, manifests, packageName),
    cachePrefix: resolutionCachePrefix(manifests, language, packageManager),
    resolvedDependencyVersions,
  };
};

const resolveTargetLanguage = (rootDir: string, language?: ProviderLanguage): ProviderLanguage => {
  if (language) return language;

  const detected = detectPrimaryLanguage(rootDir)?.language;
  if (isSupportedLanguageName(detected)) {
    return detected;
  }

  return LANGUAGES.NODEJS;
};

const isSupportedLanguageName = (language: string | undefined): language is ProviderLanguage => {
  if (!language) return false;

  const isSupported = SUPPORTED_LANGUAGE_NAMES.has(language);
  return isSupported;
};

const createProvider = (
  language: ProviderLanguage,
  filePath: string,
  options: Pick<CheckFiles, "debug" | "yarnConfig" | "isTesting" | "packageManager" | "lockfile">,
): ProviderResolution => {
  const providerOptions = toProviderOptions(options);

  switch (language) {
    case LANGUAGES.NODEJS: {
      const packageManager = resolveNodeManager(filePath, options);
      return {
        provider: new NodeJSProvider(Object.assign({}, providerOptions, { packageManager })),
        packageManager,
      };
    }
    case LANGUAGES.GO:
    case LANGUAGES.RUST: {
      const Provider = language === LANGUAGES.GO ? GoProvider : RustProvider;
      return { provider: new Provider(providerOptions), packageManager: language };
    }
    case LANGUAGES.PYTHON: {
      const packageManager = resolvePythonManager(filePath, options.packageManager);
      return {
        provider: new PythonProvider(filePath, packageManager, providerOptions),
        packageManager,
      };
    }
    case LANGUAGES.RUBY:
      return { provider: new RubyProvider(filePath, providerOptions), packageManager: "bundler" };
    case LANGUAGES.JAVA: {
      const packageManager = detectJavaPackageManagerForManifest(filePath) ?? "maven";
      return { provider: new JavaProvider({ ...providerOptions, packageManager }), packageManager };
    }
    default: {
      const Provider = infrastructureProviders()[language];
      return { provider: new Provider(), packageManager: language };
    }
  }
};

const toProviderOptions = (
  options: Pick<CheckFiles, "debug" | "yarnConfig" | "isTesting" | "lockfile">,
): ProviderOptions => ({
  debug: options.debug,
  yarnConfig: options.yarnConfig,
  isTesting: options.isTesting,
  regenerateLockfile: options.lockfile ?? true,
});

const resolveNodeManager = (
  filePath: string,
  options: Pick<CheckFiles, "yarnConfig" | "packageManager">,
): ConfiguredManager => {
  if (options.yarnConfig) return NODE_PACKAGE_MANAGERS.YARN;

  const requestedManager = options.packageManager;
  const hasRequestedManager = requestedManager && NODE_MANAGER_NAMES.has(requestedManager);
  if (hasRequestedManager) {
    return requestedManager;
  }

  return detectNodePackageManager(dirname(filePath)) as ConfiguredManager;
};

const resolvePythonManager = (
  filePath: string,
  requestedManager?: string,
): PythonPackageManager => {
  const pythonManagers = Object.values(PYTHON_PACKAGE_MANAGERS);
  const isPythonManager = pythonManagers.includes(requestedManager as PythonPackageManager);
  if (isPythonManager) return requestedManager as PythonPackageManager;

  return detectPythonPackageManagerForManifest(filePath) as PythonPackageManager;
};

const validateJavaFiles = (files: string[], manager?: string): void => {
  const managers = new Set<string>();
  for (const file of files) {
    const detected = detectJavaPackageManagerForManifest(file);
    const mismatch = manager && manager !== detected;
    const invalid = !detected || mismatch;
    if (invalid) {
      throw new Error(`Invalid ${manager ?? "java"} manifest: ${file}`);
    }
    managers.add(detected);
  }
  if (managers.size > 1) throw new Error("Use separate maven and gradle targets for this project.");
};

const infrastructureProviders = () => ({
  compose: ComposeProvider,
  docker: DockerProvider,
  circleci: CircleCIProvider,
  "github-actions": GitHubActionsProvider,
  helm: HelmProvider,
  kubernetes: KubernetesProvider,
  kustomize: KustomizeProvider,
  terraform: TerraformProvider,
});

const resolveProviderVersion = async (
  provider: DependencyProvider,
  language: ProviderLanguage,
  manifests: LoadedManifest[],
  packageName: string,
): Promise<string | VersionResolution> => {
  if (language === LANGUAGES.RUBY) return resolveRubyVersion(provider, manifests, packageName);
  const currentRefs = currentVersionRefsFor(manifests, packageName);
  const currentVersions = Object.keys(currentRefs);
  const hasActionRefs = language === LANGUAGES.GITHUB_ACTIONS && currentVersions.length > 0;
  const hasDockerVariants = language === LANGUAGES.DOCKER && currentVersions.length > 1;
  const hasJavaVersions = language === LANGUAGES.JAVA && currentVersions.length > 0;
  const resolvePerVersion = hasActionRefs || hasDockerVariants || hasJavaVersions;
  if (!resolvePerVersion) {
    const currentRef = currentRefs[currentVersions[0]];
    return provider.getLatestVersion(packageName, currentRef);
  }

  const resolvedVersions = await resolveProviderVersions(provider, packageName, currentRefs);
  if (hasJavaVersions) {
    const available = Object.values(resolvedVersions).find(Boolean);
    if (!available) return "";
    for (const current of currentVersions) resolvedVersions[current] ||= current;
    return { version: available, resolvedVersions };
  }
  const version = resolvedVersions[currentVersions[0]];
  return { version, resolvedVersions };
};

const resolveRubyVersion = async (
  fallback: DependencyProvider,
  manifests: LoadedManifest[],
  name: string,
): Promise<string | VersionResolution> => {
  const rubyManifests = manifests.filter(({ language }) => language === LANGUAGES.RUBY);
  const owners = rubyManifests.flatMap((manifest) => rubyVersionOwners(manifest, name));
  if (owners.length === 0) return fallback.getLatestVersion(name);
  const resolutions = new Map<string, string>();
  for (const { current, provider } of owners) {
    const latest = await provider.getLatestVersion(name, current);
    const previous = resolutions.get(current);
    const hasConflict = previous !== undefined && previous !== latest;
    if (hasConflict)
      throw new Error(
        `Conflicting Bundler sources for ${name}@${current}; configure separate targets for these Gemfiles.`,
      );
    resolutions.set(current, latest);
  }
  const version = resolutions.get(owners[0].current) || "";
  if (owners.length === 1) return version;
  const resolvedVersions = Object.fromEntries(resolutions);
  return { version, resolvedVersions };
};

const rubyVersionOwners = (
  loaded: LoadedManifest,
  name: string,
): Array<{ current: string; provider: DependencyProvider }> => {
  const { manifest, provider } = loaded;
  const versions = manifestVersionsFor(manifest, name);
  return versions.map((current) => ({ current, provider }));
};

const resolutionCachePrefix = (
  manifests: LoadedManifest[],
  language: ProviderLanguage,
  packageManager: ConfiguredManager,
): string => {
  const sourceContext =
    language === LANGUAGES.RUBY
      ? manifests
          .map(({ path }) => path)
          .sort()
          .join("|")
      : "";
  const managerContext = `${language}:${packageManager}`;
  const base = sourceContext ? `${managerContext}:${sourceContext}` : managerContext;
  const usesTaggedRefs = language === LANGUAGES.DOCKER || language === LANGUAGES.GITHUB_ACTIONS;
  const usesVersionFamilies = language === LANGUAGES.RUBY || language === LANGUAGES.JAVA;
  const usesCurrentRefs = usesTaggedRefs || usesVersionFamilies;
  if (!usesCurrentRefs) return base;

  const names = collectAllDepNamesFromManifests(manifests).sort();
  const entries = names.map((name) => {
    const refs = JSON.stringify(currentVersionRefsFor(manifests, name));
    return `${name}@${refs}`;
  });
  return `${base}:${entries.join("|")}`;
};

const currentVersionRefsFor = (
  manifests: LoadedManifest[],
  packageName: string,
): Record<string, string> => {
  const entries = manifests.flatMap(({ manifest }) =>
    manifestVersionRefsFor(manifest, packageName),
  );
  const refs = new Map<string, string>();
  entries.forEach(([version, ref]) => {
    const previous = refs.get(version);
    const hasConflict = previous && previous !== ref;
    if (hasConflict) throw new Error(`Conflicting tracking refs for ${packageName}@${version}`);
    refs.set(version, ref);
  });
  return Object.fromEntries(refs);
};

const manifestVersionRefsFor = (
  manifest: DependencyManifest,
  packageName: string,
): Array<[string, string]> => {
  const versions = manifestVersionsFor(manifest, packageName);
  return versions.map((version): [string, string] => {
    const ref = manifest.dependencyRefs?.[packageName]?.[version] || version;
    return [version, ref];
  });
};

const resolveProviderVersions = async (
  provider: DependencyProvider,
  packageName: string,
  currentRefs: Record<string, string>,
): Promise<Record<string, string>> => {
  const versions = await Object.entries(currentRefs).reduce<Promise<Map<string, string>>>(
    async (pending, [currentVersion, ref]) => {
      const resolved = await pending;
      const latestVersion =
        ref === currentVersion
          ? await provider.getLatestVersion(packageName, ref)
          : await provider.getLatestVersion(packageName, ref, currentVersion);
      resolved.set(currentVersion, latestVersion);
      return resolved;
    },
    Promise.resolve(new Map()),
  );
  return Object.fromEntries(versions);
};

const assertProviderResolutionSupport = (
  manifests: LoadedManifest[],
  fallbackProvider: DependencyProvider,
  codependencies: import("../types").CodeDependencies | undefined,
  isPreciseMode: boolean,
): void => {
  const providers = collectResolutionProviders(manifests, fallbackProvider);
  const needsLatestResolution = hasStringCodependencies(codependencies);
  const hasMultipleProviders = providers.length > 1;
  const hasUnsupportedPreciseMix = isPreciseMode && hasMultipleProviders;
  const hasUnsupportedLatestMix = needsLatestResolution && hasMultipleProviders;

  if (hasUnsupportedPreciseMix) {
    throw new Error(unsupportedMixedResolutionMessage());
  }

  if (hasUnsupportedLatestMix) {
    throw new Error(unsupportedMixedResolutionMessage());
  }

  providers.forEach((provider) => {
    const { capabilities } = provider;
    const lacksPreciseSupport = !capabilities.supportsPreciseMode;
    const lacksLatestSupport = !capabilities.supportsLatestResolution;
    const hasUnsupportedPreciseMode = isPreciseMode && lacksPreciseSupport;
    const hasUnsupportedLatestMode = needsLatestResolution && lacksLatestSupport;
    if (hasUnsupportedPreciseMode) {
      throw new Error(unsupportedResolutionMessage(provider.language));
    }

    if (hasUnsupportedLatestMode) {
      throw new Error(unsupportedResolutionMessage(provider.language));
    }
  });
};

const hasStringCodependencies = (
  codependencies: import("../types").CodeDependencies | undefined,
): boolean => codependencies?.some((dep) => typeof dep === "string") || false;

const collectResolutionProviders = (
  manifests: LoadedManifest[],
  fallback: DependencyProvider,
): DependencyProvider[] => {
  if (manifests.length === 0) return [fallback];

  const providers = new Map<string, DependencyProvider>();
  manifests.forEach(({ provider }) => {
    providers.set(provider.language, provider);
  });
  return Array.from(providers.values());
};

const unsupportedResolutionMessage = (language: string): string =>
  `${language} provider requires explicit version pins and does not support latest resolution or precise mode yet. Use mode "verbose" with object codependencies such as {"name":"version"}.`;

const unsupportedMixedResolutionMessage = (): string =>
  "Latest resolution currently supports one provider at a time. Use explicit object pins or run one provider language per invocation.";

const resolveEffectiveMode = ({
  codependencies,
  mode,
  permissive,
}: Pick<CheckFiles, "codependencies" | "mode" | "permissive">): "verbose" | "precise" => {
  if (mode) return mode;
  if (permissive) return "precise";
  const hasExplicitPermissive = permissive !== undefined;
  if (hasExplicitPermissive) return "verbose";

  const hasCodependencies = Boolean(codependencies?.length);
  return hasCodependencies ? "verbose" : "precise";
};

const normalizeCheckFiles = (options: CheckFiles): NormalizedCheckFiles => {
  const ignore =
    options.language === LANGUAGES.JAVA
      ? [...DEFAULT_IGNORE_PATTERNS, "**/target/**"]
      : DEFAULT_IGNORE_PATTERNS.slice();
  const definedOptions = Object.fromEntries(
    Object.entries(options).filter(([, value]) => value !== undefined),
  );
  return Object.assign(
    {
      rootDir: "./",
      ignore,
      update: false,
      debug: false,
      silent: false,
      verbose: false,
      quiet: false,
      isCLI: false,
      yarnConfig: false,
      isTesting: false,
      dryRun: false,
      interactive: false,
      noCache: false,
      level: "major" as const,
      deferFailure: false,
    },
    definedOptions,
  );
};

const resolveFileCheckVersions = async (context: FileCheckContext): Promise<FileCheckVersions> => {
  const { options, manifests, versionResolver, isPreciseMode } = context;
  reportStaleDependencies(context);
  const codependencies = options.codependencies || [];
  const resolutionOptions = fileVersionOptions(context);
  const hasDependencies = codependencies.length > 0;
  let versionMap = hasDependencies
    ? await constructVersionMap({ ...resolutionOptions, codependencies })
    : {};
  const depNames = codependencies
    .map((dep) => (typeof dep === "string" ? dep : Object.keys(dep)[0]))
    .filter(Boolean);
  if (isPreciseMode)
    versionMap = await resolvePreciseModeDeps(manifests, versionMap, resolutionOptions);
  if (options.language === LANGUAGES.JAVA) {
    for (const [name, target] of Object.entries(versionMap)) {
      if (versionResolver.resolvedDependencyVersions[name]) continue;
      const versions = manifests.flatMap(({ manifest }) => manifestVersionsFor(manifest, name));
      versionResolver.resolvedDependencyVersions[name] = dependencyVersionResolutions(
        versions,
        target,
      );
    }
  }
  const resolvedManifests = withResolvedDependencyVersions(
    manifests,
    versionResolver.resolvedDependencyVersions,
  );
  return {
    versionMap: aliasVersionMapForManifests(versionMap, resolvedManifests),
    depNames: aliasCodependenciesForManifests(depNames, resolvedManifests),
  };
};

const aliasCodependenciesForManifests = (
  codependencies: string[],
  manifests: LoadedManifest[],
): string[] =>
  manifests.reduce(
    (aliases, manifest) => aliasCodependenciesForManifest(aliases, manifest),
    codependencies,
  );

const resolvePreciseModeDeps = async (
  manifests: LoadedManifest[],
  versionMap: Record<string, string>,
  options: PreciseModeOptions,
): Promise<Record<string, string>> => {
  const allDepNames = collectAllDepNamesFromManifests(manifests);
  const aliasedVersionMap = aliasVersionMapForManifests(versionMap, manifests);
  const unresolvedDeps = allDepNames.filter((name) => !aliasedVersionMap[name]);

  if (unresolvedDeps.length === 0) return aliasedVersionMap;

  const additionalMap = await constructVersionMap({
    ...options,
    codependencies: unresolvedDeps,
  });

  return Object.assign({}, aliasedVersionMap, additionalMap);
};

const aliasVersionMapForManifests = (
  versionMap: Record<string, string>,
  manifests: LoadedManifest[],
): Record<string, string> =>
  manifests.reduce(
    (aliasedMap, manifest) => aliasVersionMapForManifest(aliasedMap, manifest),
    versionMap,
  );

const reportStaleDependencies = ({ options, manifests }: FileCheckContext): void => {
  const codependencies = options.codependencies;
  const shouldReport = codependencies?.length && !options.silent && !options.quiet;
  if (!shouldReport) return;
  const stale = detectStaleCodependenciesFromManifests(codependencies, manifests);
  if (stale.length === 0) return;
  options.onBeforeOutput?.();
  const label = stale.length === 1 ? "codependency" : "codependencies";
  logger.warn(`${stale.length} stale ${label} not found in any manifest:`);
  stale.forEach((name) => logger.warn(`  - ${name}`));
};

const detectStaleCodependenciesFromManifests = (
  codependencies: import("../types").CodeDependencies,
  manifests: LoadedManifest[],
): string[] => {
  const pinnedNames = codependencies
    .map((dep) => (typeof dep === "string" ? dep : Object.keys(dep)[0]))
    .filter(Boolean);

  if (pinnedNames.length === 0) return [];

  const allDepNames = new Set(collectAllDepNamesFromManifests(manifests));
  return pinnedNames.filter((name) => !allDepNames.has(name));
};

const collectAllDepNamesFromManifests = (manifests: LoadedManifest[]): string[] =>
  Array.from(new Set(manifests.flatMap(({ manifest }) => collectDepNamesFromManifest(manifest))));

const fileVersionOptions = ({
  options,
  versionResolver,
}: FileCheckContext): PreciseModeOptions => ({
  language: versionResolver.provider.language as ProviderLanguage,
  debug: options.debug,
  yarnConfig: options.yarnConfig,
  isTesting: options.isTesting,
  noCache: options.noCache,
  onProgress: options.onProgress,
  resolveVersion: versionResolver.resolveVersion,
  cachePrefix: versionResolver.cachePrefix,
  resolvedDependencyVersions: versionResolver.resolvedDependencyVersions,
  validate: createPackageValidator(versionResolver.provider),
});

const createPackageValidator =
  (provider: DependencyProvider): NonNullable<ConstructVersionMapOptions["validate"]> =>
  (packageName: string) => {
    const isValid = provider.validatePackageName(packageName);

    return {
      validForNewPackages: isValid,
      validForOldPackages: isValid,
      errors: isValid ? [] : [`Invalid ${provider.language} package name`],
    };
  };

const previewFileCheck = (
  context: FileCheckContext,
  versions: FileCheckVersions,
): FileCheckPreview => {
  const { options, manifests, versionResolver, isPreciseMode } = context;
  const isOutputEnabled = !options.silent && !options.quiet;
  const hasPreviewOutput = !options.update || options.dryRun;
  const hasOutputChanges = hasPreviewOutput && isOutputEnabled;
  const canPromptInteractively = !options.dryRun && !options.isTesting;
  const isInteractiveUpdate = options.interactive && options.update && canPromptInteractively;
  const shouldCollectDiffs =
    options.format !== undefined || hasOutputChanges || isInteractiveUpdate;
  const resolvedManifests = withResolvedDependencyVersions(
    manifests,
    versionResolver.resolvedDependencyVersions,
  );
  const comparableManifests = resolvedManifests.map(({ manifest, provider }) => ({
    ...manifest,
    versionStrategy: provider.capabilities.versionStrategy,
  }));
  const diffOptions = { permissive: isPreciseMode, level: options.level };
  const allDiffs = shouldCollectDiffs
    ? collectDiffsFromManifests(
        versions.versionMap,
        comparableManifests,
        versions.depNames,
        diffOptions,
      )
    : [];
  const shouldShowDiffs = hasOutputChanges && options.format === undefined;
  const hasActionableDiffs = allDiffs.some((diff) => diff.willUpdate);
  const shouldDisplayDiffs = shouldShowDiffs && hasActionableDiffs;
  if (shouldDisplayDiffs) {
    options.onBeforeOutput?.();
    displayVersionDiffs(allDiffs);
  }
  return { allDiffs, shouldDisplayDiffs, isInteractiveUpdate };
};

const applyFileCheck = async (
  context: FileCheckContext,
  preview: FileCheckPreview,
  selection: FileCheckSelection,
): Promise<void> => {
  const { options, manifests, versionResolver, isPreciseMode } = context;
  const hasFormatOutput = options.format !== undefined;
  const shouldDeferFailure = hasFormatOutput || options.deferFailure;
  const shouldSilenceCheckOutput = options.silent || hasFormatOutput || preview.shouldDisplayDiffs;
  const resolutions = selectedVersionResolutions(
    versionResolver.resolvedDependencyVersions,
    selection,
  );
  const updateManifests = withResolvedDependencyVersions(manifests, resolutions);
  const isOutOfDate = await checkLoadedManifests({
    manifests: updateManifests,
    versionMap: selection.versionMap,
    isSilent: shouldSilenceCheckOutput,
    isVerbose: options.verbose,
    isQuiet: options.quiet,
    isUpdating: selection.shouldUpdate,
    isDebugging: options.debug,
    isTesting: options.isTesting,
    permissive: isPreciseMode,
    codependencies: selection.depNames,
    level: options.level,
    deferFailure: shouldDeferFailure,
    onBeforeOutput: options.onBeforeOutput,
  });
  const shouldReportDeferredFailure =
    shouldDeferFailure && options.isCLI && isOutOfDate && !selection.shouldUpdate;
  if (!shouldReportDeferredFailure) return;
  options.onDeferredFailure?.();
  process.exitCode = 1;
};

const checkLoadedManifests = async (config: CheckLoadedManifestsOptions): Promise<boolean> => {
  const options = { ...matchedFileOptions(config), onBeforeOutput: config.onBeforeOutput };
  const packagesNeedingUpdate: string[] = [];
  const javaWrites: Array<() => void> = [];
  for (const manifest of config.manifests) {
    const manifestOptions = {
      ...options,
      versionStrategy: manifest.provider.capabilities.versionStrategy,
    };
    const versionMap = aliasVersionMapForManifest(config.versionMap, manifest);
    const codependencies = aliasCodependenciesForManifest(config.codependencies, manifest);
    const updates = checkManifestDependenciesForVersion(
      versionMap,
      manifest,
      manifestOptions,
      codependencies,
    );
    if (!updates) continue;
    packagesNeedingUpdate[packagesNeedingUpdate.length] = manifest.file;
    const { provider, javaSource } = manifest;
    const java = provider instanceof JavaProvider && javaSource;
    if (java) {
      const changes = updates.depList.concat(updates.devDepList);
      javaWrites[javaWrites.length] = provider.prepareUpdate(manifest.path, changes, javaSource);
    } else if (options.isUpdating) {
      await applyManifestUpdates(manifest, updates, options.isDebugging, options.isTesting);
    }
  }
  const writeJava = options.isUpdating && !options.isTesting;
  if (writeJava) javaWrites.forEach((write) => write());
  return reportManifestCheck(packagesNeedingUpdate, config);
};

const aliasVersionMapForManifest = (
  versionMap: Record<string, string>,
  loadedManifest: LoadedManifest,
): Record<string, string> => {
  const normalize = getPackageNormalizer(loadedManifest.provider);
  if (!normalize) return versionMap;

  const aliasedMap = Object.assign({}, versionMap);
  const versionLookup = createNormalizedVersionLookup(versionMap, normalize);
  const depNames = collectDepNamesFromManifest(loadedManifest.manifest);

  depNames.forEach((name) => {
    if (aliasedMap[name]) return;

    const version = versionLookup.get(normalize(name));
    if (version) aliasedMap[name] = version;
  });

  return aliasedMap;
};

const createNormalizedVersionLookup = (
  versionMap: Record<string, string>,
  normalize: PackageNormalizer,
): Map<string, string> => {
  const lookup = new Map<string, string>();
  Object.entries(versionMap).forEach(([name, version]) => {
    lookup.set(normalize(name), version);
  });
  return lookup;
};

const aliasCodependenciesForManifest = (
  codependencies: string[] = [],
  loadedManifest: LoadedManifest,
): string[] => {
  const normalize = getPackageNormalizer(loadedManifest.provider);
  const shouldAlias = normalize && codependencies.length > 0;
  if (!shouldAlias) return codependencies;

  const aliases = new Set(codependencies);
  const normalizedCodependencies = createNormalizedNameSet(codependencies, normalize);
  const depNames = collectDepNamesFromManifest(loadedManifest.manifest);

  depNames.forEach((name) => {
    const normalizedName = normalize(name);
    if (normalizedCodependencies.has(normalizedName)) aliases.add(name);
  });

  return Array.from(aliases);
};

const collectDepNamesFromManifest = (manifest: DependencyManifest): string[] => {
  const sections = DEP_SECTIONS.map((section) => manifest[section]);
  const dependencySections = sections.filter(
    (section): section is Record<string, string> => section !== undefined,
  );
  return dependencySections.flatMap((section) => Object.keys(section));
};

const getPackageNormalizer = (provider: DependencyProvider): PackageNormalizer | null => {
  if (!provider.normalizePackageName) return null;
  return provider.normalizePackageName;
};

const createNormalizedNameSet = (names: string[], normalize: PackageNormalizer): Set<string> =>
  new Set(names.map((name) => normalize(name)));

const checkManifestDependenciesForVersion = (
  versionMap: Record<string, string>,
  loadedManifest: LoadedManifest,
  options: ManifestCheckOptions,
  codependencies?: Array<string>,
): DepsToUpdate | undefined => {
  const { isDebugging, isSilent } = options;

  if (!hasDependencySections(loadedManifest.manifest)) return undefined;

  const depsToUpdate = buildUpdateLists(
    versionMap,
    loadedManifest.manifest,
    options,
    codependencies,
  );

  if (isDebugging) {
    logger.debug("checkManifestDependenciesForVersion debug info", depsToUpdate);
  }

  if (!hasDependencyIssues(depsToUpdate)) return undefined;

  if (!isSilent) {
    options.onBeforeOutput?.();
    logDependencyIssues(depsToUpdate);
  }

  return depsToUpdate;
};

const hasDependencySections = (manifest: DependencySections): boolean => {
  return DEP_SECTIONS.some((section) => manifest[section] !== undefined);
};

const hasDependencyIssues = (depsToUpdate: DepsToUpdate): boolean => {
  return dependencyUpdateLists(depsToUpdate).some((list) => list.length > 0);
};

const logDependencyIssues = (depsToUpdate: DepsToUpdate): void => {
  dependencyUpdateLists(depsToUpdate).forEach(logDependencyIssueList);
};

const dependencyUpdateLists = (depsToUpdate: DepsToUpdate): DepToUpdateItem[][] => [
  depsToUpdate.depList,
  depsToUpdate.devDepList,
  depsToUpdate.peerDepList,
  depsToUpdate.optionalDepList,
];

const applyManifestUpdates = async (
  loadedManifest: LoadedManifest,
  depsToUpdate: DepsToUpdate,
  isDebugging: boolean,
  isTesting: boolean,
): Promise<void> => {
  if (isTesting) {
    logger.info(`test-writeFileSync: ${loadedManifest.path}`);
    return;
  }

  const updatedManifest = constructJson(loadedManifest.manifest, depsToUpdate, isDebugging);
  const updatedNames = new Set(depsToUpdate.depList.map(({ name }) => name));
  const recorded = Object.entries<readonly string[]>(
    loadedManifest.manifest.dependencyVersions ?? {},
  );
  if (recorded.length) {
    const isManifestOnly = !loadedManifest.provider.capabilities.supportsLatestResolution;
    const resolutions = recorded.flatMap(([name, versions]) => {
      if (!updatedNames.has(name)) return [[name, dependencyVersionResolutions(versions)]];
      const resolved = updatedManifest.resolvedDependencyVersions?.[name];
      if (resolved) return [[name, resolved]];
      if (!isManifestOnly) return [];
      const target = updatedManifest.dependencies[name];
      const explicit = dependencyVersionResolutions(versions, target);
      return [[name, explicit]];
    });
    updatedManifest.resolvedDependencyVersions = {
      ...updatedManifest.resolvedDependencyVersions,
      ...Object.fromEntries(resolutions),
    };
  }
  await loadedManifest.provider.writeManifest(loadedManifest.path, updatedManifest);
};

const reportManifestCheck = (
  packagesNeedingUpdate: string[],
  config: CheckLoadedManifestsOptions,
): boolean => {
  const options = matchedFileOptions(config);
  if (options.isDebugging) {
    logger.debug("see updates", { packagesNeedingUpdate });
  }

  const isOutOfDate = packagesNeedingUpdate.length > 0;
  const isOutputEnabled = !options.isSilent && !options.isQuiet;
  const shouldLogSuccess = isOutputEnabled && !options.isUpdating;
  if (!isOutOfDate) {
    if (shouldLogSuccess) {
      logger.info("No dependency issues found!");
    }
    return false;
  }
  if (options.isUpdating) {
    if (isOutputEnabled) {
      logger.info("Dependencies were not correct but should be updated! Check your git status.");
    }
    return true;
  }
  if (isOutputEnabled) {
    logger.error("Dependencies are not correct.");
  }
  if (!config.deferFailure) {
    throw new Error("Dependencies are not correct.");
  }

  return true;
};

const matchedFileOptions = (config: ManifestCheckOptions): MatchedFileOptions => {
  const {
    isUpdating = false,
    isDebugging = false,
    isSilent = true,
    isVerbose = false,
    isQuiet = false,
    isTesting = false,
    permissive = false,
    level = "major",
  } = config;
  return { isUpdating, isDebugging, isSilent, isVerbose, isQuiet, isTesting, permissive, level };
};

const withResolvedDependencyVersions = (
  manifests: LoadedManifest[],
  resolvedDependencyVersions: ResolvedDependencyVersions,
): LoadedManifest[] => {
  const hasResolvedVersions = Object.keys(resolvedDependencyVersions).length > 0;
  if (!hasResolvedVersions) return manifests;

  return manifests.map((loadedManifest) => {
    const versions = resolvedVersionsForManifest(
      loadedManifest.manifest,
      resolvedDependencyVersions,
    );
    return Object.assign({}, loadedManifest, {
      manifest: Object.assign({}, loadedManifest.manifest, {
        resolvedDependencyVersions: versions,
      }),
    });
  });
};

const resolvedVersionsForManifest = (
  manifest: DependencyManifest,
  resolutions: ResolvedDependencyVersions,
): ResolvedDependencyVersions => {
  const entries = Object.entries(resolutions).map(([name, versions]) => {
    const resolvedVersions = manifestResolutionsFor(manifest, name, versions);
    return [name, resolvedVersions];
  });
  return Object.fromEntries(entries);
};

const manifestResolutionsFor = (
  manifest: DependencyManifest,
  packageName: string,
  resolutions: Readonly<Record<string, string>>,
): Record<string, string> => {
  const currentVersions = new Set(manifestVersionsFor(manifest, packageName));
  const entries = Object.entries(resolutions).filter(([version]) => currentVersions.has(version));
  return Object.fromEntries(entries);
};
const manifestVersionsFor = (manifest: DependencyManifest, packageName: string): string[] => {
  const recordedVersions = manifest.dependencyVersions?.[packageName];
  if (recordedVersions) return recordedVersions.slice();

  const versions = DEP_SECTIONS.flatMap((section) => {
    const version = manifest[section]?.[packageName];
    return version ? [version] : [];
  });
  return Array.from(new Set(versions));
};

const selectedVersionResolutions = (
  resolutions: ResolvedDependencyVersions,
  { versionMap, selectedVersions }: FileCheckSelection,
): ResolvedDependencyVersions => {
  const entries = Object.entries(resolutions).map(([name, versions]) => {
    const isSelected = versionMap[name] !== undefined;
    if (!isSelected) return [name, dependencyVersionResolutions(Object.keys(versions))];
    const allVersions = !selectedVersions || selectedVersions.has(name);
    if (allVersions) return [name, versions];
    return [name, selectedPackageVersions(name, versions, selectedVersions)];
  });
  return Object.fromEntries(entries);
};

const selectedPackageVersions = (
  name: string,
  versions: Readonly<Record<string, string>>,
  selected: ReadonlySet<string>,
): Record<string, string> => {
  const entries = Object.entries(versions).map(([current, latest]) => {
    const chosen = selected.has(versionKey(name, current));
    return [current, chosen ? latest : current];
  });
  return Object.fromEntries(entries);
};

const dependencyVersionResolutions = (
  versions: readonly string[],
  target?: string,
): Record<string, string> => {
  const entries = versions.map((version) => {
    const resolved = target ?? version;
    return [version, resolved];
  });
  return Object.fromEntries(entries);
};
