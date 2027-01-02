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
  isKubernetesManifest,
  languageForManifestName,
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
  deduplicateVersionDiffs,
  compareManifest,
  displayVersionDiffs,
  isWithinLevel,
  validatePackageName,
  versionKey,
} from "./utils";
import { exec } from "../utils/process";
import { readJavaTarget } from "../providers/java";
import { assertUnambiguousPins } from "../providers/infra";
import { rubyLockfilePath } from "../providers/ruby/utils";
import { assertTerraformConstraints } from "../providers/terraform/utils";
import { getPathInfo, glob } from "../utils/fs";
import { logger } from "../observability";
import { Prompt } from "../dx";
import { canPrompt } from "../dx/utils";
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
  DependencySection,
  DependencySections,
  LoadedManifest,
  ManifestChanges,
  PreciseModeOptions,
  ProviderResolution,
  VersionResolver,
  VersionMapResolverOptions,
  UpdateVersionOptions,
  NormalizedCheckFiles,
  FileCheckContext,
  FileCheckSelection,
  FileCheckVersions,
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
  const policy = { ...options, permissive: true };
  return buildUpdateLists(versionMap, { dependencies: dep }, policy, codependencies).depList;
};

export const constructDepsToUpdateList = (
  dep = {} as Record<string, string>,
  versionMap: Record<string, string>,
  level: Level = "major",
  versionStrategy: VersionStrategy = "semver",
): Array<DepToUpdateItem> => {
  const policy = { level, versionStrategy };
  return buildUpdateLists(versionMap, { dependencies: dep }, policy).depList;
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
  const permissive = Boolean(options.permissive);
  const pinned = new Set(codependencies);
  const policy = { ...options, permissive, pinned };
  return compareManifest(json, versionMap, policy);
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
    const shouldUpdate = context.options.update && !context.options.dryRun;
    const interactive = shouldUpdate && context.options.interactive && !context.options.isTesting;
    const preview = previewFileCheck(context, versions, shouldUpdate, interactive);
    const selection = interactive
      ? await applyInteractiveSelection(preview.diffs, versions, context.versionResolver)
      : { ...versions, shouldUpdate };
    const confirmed = await confirmMajorUpdates(context, selection, preview.candidates);
    const files =
      confirmed.versionMap === versions.versionMap
        ? preview.files
        : preview.files.map((file) => selectChanges(file, confirmed));
    await applyFileCheck(files, context.options, confirmed.shouldUpdate, preview.displayed);
    return preview.diffs;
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
  if (debug) logger.debug((err as Error).message || String(err));

  const message = err instanceof Error ? err.message : "";
  const direct = message.startsWith("Docker ") || message.includes("Invalid package");
  if (direct) {
    logger.error(message);
  } else {
    const packageName = typeof dep === "string" ? dep : "unknown";
    const isNetworkError = /ENOTFOUND|ETIMEDOUT|EAI_AGAIN/.test(message);
    const error = err as Error;
    logger.error(formatEnhancedError({ packageName, language, error, isNetworkError }));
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

const logDependencyIssueList = (list: DepToUpdateItem[]): void => {
  if (!list.length) return;

  const issueCount = list.length;
  const pluralizedIssues = issueCount > 1 ? "s" : "";
  logger.info(`Found ${issueCount} dependency issue${pluralizedIssues}`);

  const rows = list.map(({ name, actual, expected, exact }) => ({
    package: name,
    current: actual,
    latest: exact,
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
  candidates: VersionDiff[],
): Promise<FileCheckSelection> => {
  if (!selection.shouldUpdate) return selection;
  const strategy = context.options.language === LANGUAGES.JAVA ? "java" : "semver";
  const majorDiffs = candidates.filter((diff) => {
    if (!diff.willUpdate) return false;
    if (!isSelected(selection, diff.package, diff.current)) return false;
    return !isWithinLevel(diff.current, diff.latest, "minor", strategy);
  });
  if (majorDiffs.length === 0) return selection;
  context.options.onBeforeOutput?.();
  if (await promptForMajorUpdates(majorDiffs)) return selection;
  return excludeMajorUpdates(selection, majorDiffs, context.versionResolver.provider);
};

const canConfirmMajorUpdates = (options: NormalizedCheckFiles): boolean => {
  if (options.format !== undefined) return false;
  const isCliUpdate = options.isCLI && options.update && !options.dryRun;
  const visible = hasVisibleOutput(options);
  const interactive = !options.isTesting && canPrompt();
  const shouldConfirm = isCliUpdate && visible && interactive;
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

const isSelected = (selection: FileCheckSelection, name: string, current: string): boolean => {
  if (selection.versionMap[name] === undefined) return false;
  const chosen = selection.selectedVersions;
  if (!chosen) return true;
  if (chosen.has(name)) return true;
  return chosen.has(versionKey(name, current));
};

const selectChanges = (file: ManifestChanges, selection: FileCheckSelection): ManifestChanges => {
  const { versionMap } = aliasDependencies(selection, file);
  const resolved = file.manifest.resolvedDependencyVersions;
  const keep = ({ name, actual }: DepToUpdateItem) => {
    if (resolved?.[name]) return isSelected(selection, name, actual);
    return versionMap[name] !== undefined;
  };
  const { depList, devDepList, peerDepList, optionalDepList } = file.updates;
  const updates = {
    depList: depList.filter(keep),
    devDepList: devDepList.filter(keep),
    peerDepList: peerDepList.filter(keep),
    optionalDepList: optionalDepList.filter(keep),
  };
  if (!resolved) return { ...file, updates };
  const resolvedDependencyVersions = selectedVersionResolutions(resolved, selection);
  const manifest = { ...file.manifest, resolvedDependencyVersions };
  return { ...file, manifest, updates };
};

const excludeMajorUpdates = (
  selection: FileCheckSelection,
  majorDiffs: VersionDiff[],
  provider: DependencyProvider,
): FileCheckSelection => {
  const normalize = provider.normalizePackageName;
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

  const target = resolveTargetLanguage(rootDir, language);
  return DEFAULT_FILE_MATCHERS[target].slice();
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
    const loaded = { file, path, language, packageManager, provider };
    if (provider.readPackageFile) return { ...loaded, ...provider.readPackageFile(path) };
    const javaSource = sources?.get(path);
    const manifest =
      provider instanceof JavaProvider
        ? provider.readManifest(path, javaSource)
        : provider.readManifest(path);
    return { ...loaded, manifest, javaSource };
  });
};

const inferLanguageFromFile = (file: string): ProviderLanguage | null => {
  const manifestName = basename(file);
  const normalizedFile = file.replaceAll("\\", "/");
  const normalizedDir = dirname(normalizedFile).replaceAll("\\", "/");
  const isCircleCIConfig = DEFAULT_FILE_MATCHERS[LANGUAGES.CIRCLECI].some((manifest) =>
    isManifestPath(normalizedFile, manifest),
  );
  const isGithubWorkflow = isManifestPath(normalizedDir, ".github/workflows");

  if (manifestName === MANIFEST_FILES.PACKAGE_JSON) return LANGUAGES.NODEJS;
  if (DEFAULT_FILE_MATCHERS[LANGUAGES.COMPOSE].includes(normalizedFile)) return LANGUAGES.COMPOSE;
  const language = languageForManifestName(manifestName);
  if (language) return language;
  if (isCircleCIConfig) return LANGUAGES.CIRCLECI;
  if (isGithubWorkflow) return LANGUAGES.GITHUB_ACTIONS;
  if (isKubernetesManifest(normalizedFile)) return LANGUAGES.KUBERNETES;
  if (PYTHON_MANIFEST_NAMES.has(manifestName)) return LANGUAGES.PYTHON;

  return null;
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

  const outsideRoot: string[] = [];
  const missing: string[] = [];
  lockfiles.forEach((file) => {
    const path = resolve(rootDir, file);
    const local = relative(rootDir, path);
    const outside = local === ".." || local.startsWith(`..${sep}`);
    if (outside) outsideRoot[outsideRoot.length] = path;
    else if (!isFile(path)) missing[missing.length] = path;
  });
  if (outsideRoot.length > 0) {
    throw new Error(`Lockfile path escapes target root: ${outsideRoot.join(", ")}`);
  }

  if (!missing.length) return;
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
  const directory = dirname(loadedManifest.path);
  const paths = lockfiles.map((file) => resolve(rootDir, file));
  if (directory === rootDir) return paths;
  return paths.concat(lockfiles.map((file) => resolve(directory, file)));
};

const createVersionResolver = (
  manifests: LoadedManifest[],
  rootDir: string,
  options: NormalizedCheckFiles,
): VersionResolver => {
  const first = manifests[0]?.language;
  const uniform = manifests.every((manifest) => manifest.language === first);
  const inferred = uniform ? first : undefined;
  const language = resolveTargetLanguage(rootDir, options.language || inferred);
  const existing = manifests.find((manifest) => manifest.language === language);
  const defaultPath = resolve(rootDir, DEFAULT_FILE_MATCHERS[language][0]);
  const { provider, packageManager } = existing ?? createProvider(language, defaultPath, options);
  const resolveVersion = (name: string) =>
    resolveProviderVersion(provider, language, manifests, name);
  const cachePrefix = resolutionCachePrefix(manifests, language, packageManager);
  return { provider, resolveVersion, cachePrefix, resolvedDependencyVersions: {} };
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

  if (language === LANGUAGES.NODEJS) {
    const packageManager = resolveNodeManager(filePath, options);
    const provider = new NodeJSProvider({ ...providerOptions, packageManager });
    return { provider, packageManager };
  }
  if (language === LANGUAGES.PYTHON) {
    const packageManager = resolvePythonManager(filePath, options.packageManager);
    const provider = new PythonProvider(filePath, packageManager, providerOptions);
    return { provider, packageManager };
  }
  if (language === LANGUAGES.JAVA) {
    const packageManager = detectJavaPackageManagerForManifest(filePath) ?? "maven";
    const provider = new JavaProvider({ ...providerOptions, packageManager });
    return { provider, packageManager };
  }
  if (language === LANGUAGES.RUBY) {
    return { provider: new RubyProvider(filePath, providerOptions), packageManager: "bundler" };
  }
  if (language === LANGUAGES.GO) {
    return { provider: new GoProvider(providerOptions), packageManager: language };
  }
  const Provider = defaultProviders()[language];
  return { provider: new Provider(), packageManager: language };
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

const defaultProviders = () => ({
  rust: RustProvider,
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
  if (provider instanceof RustProvider)
    return resolveCargoVersion(provider, manifests, packageName);
  const currentRefs = currentVersionRefsFor(manifests, packageName);
  const currentVersions = Object.keys(currentRefs);
  if (!resolvePerVersion(language, currentVersions.length)) {
    const currentRef = currentRefs[currentVersions[0]];
    return provider.getLatestVersion(packageName, currentRef);
  }

  const resolvedVersions = await resolveProviderVersions(provider, packageName, currentRefs);
  if (language === LANGUAGES.JAVA) {
    const available = Object.values(resolvedVersions).find(Boolean);
    if (!available) return "";
    for (const current of currentVersions) resolvedVersions[current] ||= current;
    return { version: available, resolvedVersions };
  }
  const version = resolvedVersions[currentVersions[0]];
  return { version, resolvedVersions };
};

const resolvePerVersion = (language: ProviderLanguage, count: number): boolean => {
  if (count === 0) return false;
  if (language === LANGUAGES.DOCKER) return count > 1;
  const separate = language === LANGUAGES.GITHUB_ACTIONS || language === LANGUAGES.JAVA;
  return separate;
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

const cargoVersionOwners = (loaded: LoadedManifest, name: string) => {
  const { provider, manifest, path } = loaded;
  if (!(provider instanceof RustProvider)) return [];
  const normalize = provider.normalizePackageName;
  const key = normalize(name);
  const packages = collectDepNamesFromManifest(manifest).filter(
    (entry) => normalize(entry) === key,
  );
  const cwd = dirname(path);
  return Array.from(new Set(packages)).flatMap((entry) =>
    cargoRegistryOwners(manifest, entry, cwd),
  );
};

const cargoRegistryOwners = (manifest: DependencyManifest, name: string, cwd: string) => {
  const sources = manifest.cargoRegistries?.[name];
  return manifestVersionsFor(manifest, name).flatMap((current) => {
    const registries = sources?.[current] ?? [""];
    return cargoRegistryScopes(registries, current, cwd);
  });
};

const cargoRegistryScopes = (registries: readonly string[], current: string, cwd: string) =>
  registries.map((registry) => ({ current, cwd, registry }));

const resolveCargoVersion = async (
  provider: RustProvider,
  manifests: LoadedManifest[],
  name: string,
): Promise<string | VersionResolution> => {
  const owners = manifests.flatMap((manifest) => cargoVersionOwners(manifest, name));
  if (!owners.length) return provider.getLatestVersion(name);
  const resolutions = await resolveCargoRegistries(provider, name, owners);
  const version = Array.from(resolutions.values()).find(Boolean) ?? "";
  const resolved = version && resolutions.size > 1;
  if (!resolved) return version;
  const entries = Array.from(resolutions, ([current, latest]) => [current, latest || current]);
  return { version, resolvedVersions: Object.fromEntries(entries) };
};

const resolveCargoRegistries = async (
  provider: RustProvider,
  name: string,
  owners: ReturnType<typeof cargoRegistryScopes>,
): Promise<Map<string, string>> => {
  const latestBySource = new Map<string, string>();
  const resolutions = new Map<string, string>();
  for (const { current, cwd, registry } of owners) {
    const source = JSON.stringify([cwd, registry]);
    const latest =
      latestBySource.get(source) ?? (await provider.getLatestVersion(name, registry, cwd));
    latestBySource.set(source, latest);
    const previous = resolutions.get(current);
    const conflict = previous !== undefined && previous !== latest;
    if (conflict) {
      throw new Error(
        `Conflicting Cargo registry versions for ${name}@${current}; configure separate targets.`,
      );
    }
    resolutions.set(current, latest);
  }
  return resolutions;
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
  if (language === LANGUAGES.RUST) {
    const cargo = manifests.filter((manifest) => manifest.language === language);
    const scopes = cargo.map(({ manifest, path }) => [path, manifest]);
    return `${base}:${JSON.stringify(scopes)}`;
  }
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
  const versions = new Map<string, string>();
  for (const [current, ref] of Object.entries(currentRefs)) {
    const latest =
      ref === current
        ? await provider.getLatestVersion(packageName, ref)
        : await provider.getLatestVersion(packageName, ref, current);
    versions.set(current, latest);
  }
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
  const requiresResolution = isPreciseMode || needsLatestResolution;
  if (!requiresResolution) return;
  if (providers.length > 1) throw new Error(unsupportedMixedResolutionMessage());

  providers.forEach(({ language, capabilities }) => {
    const unsupportedMode = isPreciseMode && !capabilities.supportsPreciseMode;
    const unsupportedLatest = needsLatestResolution && !capabilities.supportsLatestResolution;
    const unsupported = unsupportedMode || unsupportedLatest;
    if (unsupported) throw new Error(unsupportedResolutionMessage(language));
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

export const resolveEffectiveMode = ({
  codependencies,
  mode,
  permissive,
}: Pick<CheckFiles, "codependencies" | "mode" | "permissive">): "verbose" | "precise" => {
  if (mode) return mode;
  if (permissive) return "precise";
  const hasExplicitPermissive = permissive !== undefined;
  if (hasExplicitPermissive) return "verbose";

  const hasCodependencies = Array.isArray(codependencies);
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

const usesExplicitSemverPins = ({ capabilities }: DependencyProvider): boolean =>
  !capabilities.supportsLatestResolution && capabilities.versionStrategy === "semver";

const repeatedPinNames = ({ provider, manifest }: LoadedManifest): string[] => {
  const comparePins = usesExplicitSemverPins(provider) || provider.language === LANGUAGES.RUST;
  if (!comparePins) return [];
  const entries = Object.entries(manifest.dependencyVersions ?? {});
  return entries.flatMap(([name, versions]) => (versions.length > 1 ? [name] : []));
};

const resolveFileCheckVersions = async (context: FileCheckContext): Promise<FileCheckVersions> => {
  const { options, manifests, isPreciseMode } = context;
  const codependencies = options.codependencies || [];
  const depNames = codependencies
    .map((dep) => (typeof dep === "string" ? dep : Object.keys(dep)[0]))
    .filter(Boolean);
  reportStaleDependencies(context, depNames);
  assertUnambiguousPins(manifests, depNames);
  const resolutionOptions = fileVersionOptions(context);
  const hasDependencies = codependencies.length > 0;
  let versionMap = hasDependencies
    ? await constructVersionMap({ ...resolutionOptions, codependencies })
    : {};
  if (isPreciseMode)
    versionMap = await resolvePreciseModeDeps(manifests, versionMap, resolutionOptions);
  const selection = manifests.reduce(aliasDependencies, { versionMap, depNames });
  recordVersionTargets(context, selection.versionMap);
  return selection;
};

const recordVersionTargets = (context: FileCheckContext, versionMap: Record<string, string>) => {
  const { options, manifests, versionResolver } = context;
  const perVersionNames =
    options.language === LANGUAGES.JAVA
      ? Object.keys(versionMap)
      : manifests.flatMap(repeatedPinNames);
  const { provider, resolvedDependencyVersions: resolutions } = versionResolver;
  if (provider instanceof RustProvider) aliasCargoResolutions(provider, manifests, resolutions);
  for (const name of perVersionNames) {
    if (!Object.hasOwn(versionMap, name)) continue;
    if (Object.hasOwn(resolutions, name)) continue;
    const versions = manifests.flatMap(({ manifest }) => manifestVersionsFor(manifest, name));
    resolutions[name] = dependencyVersionResolutions(versions, versionMap[name]);
  }
};

const aliasCargoResolutions = (
  provider: RustProvider,
  manifests: LoadedManifest[],
  resolutions: ResolvedDependencyVersions,
) => {
  const normalize = provider.normalizePackageName;
  const entries = Object.entries(resolutions).map(
    ([name, versions]) => [normalize(name), versions] as const,
  );
  const aliased = new Map(entries);
  const names = collectAllDepNamesFromManifests(manifests);
  for (const name of names) {
    if (Object.hasOwn(resolutions, name)) continue;
    const versions = aliased.get(normalize(name));
    if (versions) resolutions[name] = versions;
  }
};

const resolvePreciseModeDeps = async (
  manifests: LoadedManifest[],
  versionMap: Record<string, string>,
  options: PreciseModeOptions,
): Promise<Record<string, string>> => {
  const allDepNames = collectAllDepNamesFromManifests(manifests);
  const initial: FileCheckVersions = { versionMap, depNames: [] };
  const { versionMap: aliasedVersionMap } = manifests.reduce(aliasDependencies, initial);
  const unresolvedDeps = allDepNames.filter((name) => !aliasedVersionMap[name]);

  if (unresolvedDeps.length === 0) return aliasedVersionMap;

  const additionalMap = await constructVersionMap({
    ...options,
    codependencies: unresolvedDeps,
  });

  return Object.assign({}, aliasedVersionMap, additionalMap);
};

const reportStaleDependencies = (
  { options, manifests }: FileCheckContext,
  names: string[],
): void => {
  const shouldReport = names.length && !options.silent && !options.quiet;
  if (!shouldReport) return;
  const present = new Set(collectAllDepNamesFromManifests(manifests));
  const stale = names.filter((name) => !present.has(name));
  if (stale.length === 0) return;
  options.onBeforeOutput?.();
  const label = stale.length === 1 ? "codependency" : "codependencies";
  logger.warn(`${stale.length} stale ${label} not found in any manifest:`);
  stale.forEach((name) => logger.warn(`  - ${name}`));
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

const hasVisibleOutput = (options: NormalizedCheckFiles): boolean =>
  !options.silent && !options.quiet;

const previewFileCheck = (
  context: FileCheckContext,
  versions: FileCheckVersions,
  updating: boolean,
  interactive: boolean,
) => {
  const { options } = context;
  const output = !updating && hasVisibleOutput(options);
  const formatted = options.format !== undefined;
  const needsDiffs = formatted || output || interactive;
  const confirm = canConfirmMajorUpdates(options);
  const { files, raw, resolved } = compareFiles(context, versions, needsDiffs || confirm);
  const candidates = confirm ? raw : [];
  const diffs = needsDiffs ? deduplicateVersionDiffs(raw, resolved) : [];
  const displayed = displayPreview(diffs, options, output);
  return { files, diffs, candidates, displayed };
};

const displayPreview = (
  diffs: VersionDiff[],
  options: NormalizedCheckFiles,
  output: boolean,
): boolean => {
  if (!output) return false;
  if (options.format !== undefined) return false;
  if (!diffs.some((diff) => diff.willUpdate)) return false;
  options.onBeforeOutput?.();
  displayVersionDiffs(diffs);
  return true;
};

const compareFiles = (context: FileCheckContext, versions: FileCheckVersions, report: boolean) => {
  const { options, versionResolver, isPreciseMode: permissive } = context;
  const { level } = options;
  const { resolvedDependencyVersions } = versionResolver;
  const resolved = new Set(Object.keys(resolvedDependencyVersions));
  const pinned = new Set(versions.depNames);
  const raw: VersionDiff[] = [];
  const diffs = report ? raw : undefined;
  const files = context.manifests.map((loaded) => {
    if (loaded.language === LANGUAGES.TERRAFORM)
      assertTerraformConstraints(loaded.manifest, versions.versionMap);
    const manifest = resolved.size
      ? resolveManifest(loaded.manifest, resolvedDependencyVersions)
      : loaded.manifest;
    const { versionStrategy } = loaded.provider.capabilities;
    const policy = { permissive, level, pinned, versionStrategy, diffs };
    const updates = compareManifest(manifest, versions.versionMap, policy);
    return { ...loaded, manifest, updates };
  });
  return { files, raw, resolved };
};

const applyFileCheck = async (
  files: ManifestChanges[],
  options: NormalizedCheckFiles,
  update: boolean,
  displayed: boolean,
): Promise<void> => {
  const formatted = options.format !== undefined;
  const silent = options.silent || formatted || displayed;
  const deferFailure = formatted || options.deferFailure;
  const settings = { ...options, silent, deferFailure, update };
  const packages = await checkLoadedManifests(files, settings);
  reportManifestCheck(packages, settings);
};

const checkLoadedManifests = async (
  manifests: ManifestChanges[],
  options: NormalizedCheckFiles,
): Promise<string[]> => {
  const packagesNeedingUpdate: string[] = [];
  const javaWrites: Array<() => void> = [];
  for (const manifest of manifests) {
    const { updates } = manifest;
    if (!reportDependencyIssues(updates, options)) continue;
    packagesNeedingUpdate[packagesNeedingUpdate.length] = manifest.file;
    const { provider, javaSource } = manifest;
    const java = provider instanceof JavaProvider && javaSource;
    if (java) {
      const changes = updates.depList.concat(updates.devDepList);
      javaWrites[javaWrites.length] = provider.prepareUpdate(manifest.path, changes, javaSource);
    } else if (options.update) {
      await applyManifestUpdates(manifest, options);
    }
  }
  const writeJava = options.update && !options.isTesting;
  if (writeJava) javaWrites.forEach((write) => write());
  return packagesNeedingUpdate;
};

const aliasDependencies = (
  selection: FileCheckVersions,
  loaded: LoadedManifest,
): FileCheckVersions => {
  const normalize = loaded.provider.normalizePackageName;
  if (!normalize) return selection;

  const versionMap = { ...selection.versionMap };
  const versions = new Map<string, string>();
  for (const [name, version] of Object.entries(versionMap)) {
    versions.set(normalize(name), version);
  }

  const aliases = new Set(selection.depNames);
  const selected = new Set(selection.depNames.map(normalize));
  for (const name of collectDepNamesFromManifest(loaded.manifest)) {
    const key = normalize(name);
    if (selected.has(key)) aliases.add(name);
    if (versionMap[name]) continue;
    const version = versions.get(key);
    if (version) versionMap[name] = version;
  }
  const depNames = Array.from(aliases);
  return { versionMap, depNames };
};

const collectDepNamesFromManifest = (manifest: DependencyManifest): string[] =>
  DEP_SECTIONS.flatMap((section) => Object.keys(manifest[section] ?? {}));

const reportDependencyIssues = (updates: DepsToUpdate, options: NormalizedCheckFiles): boolean => {
  if (options.debug) logger.debug("checkManifestDependenciesForVersion debug info", updates);
  const lists = Object.values(updates);
  if (!lists.some((list) => list.length)) return false;
  if (options.silent) return true;
  options.onBeforeOutput?.();
  lists.forEach(logDependencyIssueList);
  return true;
};

const selectedPinVersions = (
  manifest: DependencyManifest,
  changes: DepToUpdateItem[],
): ResolvedDependencyVersions => {
  const entries = Object.entries(manifest.dependencyVersions ?? {});
  const versions = entries.map(
    ([name, values]) => [name, dependencyVersionResolutions(values)] as const,
  );
  const resolutions = Object.fromEntries(versions);
  changes.forEach(({ name, actual, expected }) => {
    if (!Object.hasOwn(resolutions, name)) resolutions[name] = {};
    resolutions[name][actual] = expected;
  });
  return resolutions;
};

const applyManifestUpdates = async (
  file: ManifestChanges,
  options: NormalizedCheckFiles,
): Promise<void> => {
  if (options.isTesting) {
    logger.info(`test-writeFileSync: ${file.path}`);
    return;
  }

  const { manifest, deps, path, provider, updates } = file;
  const { depList } = updates;
  const source = deps ? { ...manifest, dependencies: {} } : manifest;
  const updatedManifest = constructJson(source, updates, options.debug);
  if (provider.language === LANGUAGES.RUST) {
    const changes = depList.concat(updates.devDepList);
    updatedManifest.resolvedDependencyVersions = selectedPinVersions(manifest, changes);
  } else if (usesExplicitSemverPins(provider)) {
    updatedManifest.resolvedDependencyVersions = selectedPinVersions(manifest, depList);
  } else if (manifest.dependencyVersions) {
    const manifestOnly = !provider.capabilities.supportsLatestResolution;
    preserveRecordedVersions(updatedManifest, depList, manifestOnly);
  }
  await provider.writeManifest(path, updatedManifest);
};

const preserveRecordedVersions = (
  manifest: DependencyManifest,
  changes: DepToUpdateItem[],
  manifestOnly: boolean,
): void => {
  const recorded = Object.entries(manifest.dependencyVersions ?? {});
  if (!recorded.length) return;
  const updated = new Set(changes.map(({ name }) => name));
  const resolutions = recorded.flatMap(([name, versions]) => {
    if (!updated.has(name)) return [[name, dependencyVersionResolutions(versions)]];
    if (manifest.resolvedDependencyVersions?.[name]) return [];
    if (!manifestOnly) return [];
    const explicit = dependencyVersionResolutions(versions, manifest.dependencies[name]);
    return [[name, explicit]];
  });
  manifest.resolvedDependencyVersions = {
    ...manifest.resolvedDependencyVersions,
    ...Object.fromEntries(resolutions),
  };
};

const reportManifestCheck = (
  packagesNeedingUpdate: string[],
  options: NormalizedCheckFiles,
): void => {
  if (options.debug) logger.debug("see updates", { packagesNeedingUpdate });
  const outdated = packagesNeedingUpdate.length > 0;
  if (hasVisibleOutput(options)) logManifestResult(outdated, options.update);
  if (!outdated) return;
  if (options.update) return;
  if (!options.deferFailure) throw new Error("Dependencies are not correct.");
  if (!options.isCLI) return;
  options.onDeferredFailure?.();
  process.exitCode = 1;
};

const logManifestResult = (outdated: boolean, updating: boolean): void => {
  if (!outdated) {
    if (!updating) logger.info("No dependency issues found!");
    return;
  }
  if (!updating) return logger.error("Dependencies are not correct.");
  logger.info("Dependencies were not correct but should be updated! Check your git status.");
};

const resolveManifest = (manifest: DependencyManifest, resolutions: ResolvedDependencyVersions) => {
  const entries = Object.entries(resolutions).map(([name, versions]) => {
    const current = new Set(manifestVersionsFor(manifest, name));
    return [name, matchingVersions(versions, current)];
  });
  const resolvedDependencyVersions = Object.fromEntries(entries);
  return { ...manifest, resolvedDependencyVersions };
};

const matchingVersions = (
  versions: Readonly<Record<string, string>>,
  current: ReadonlySet<string>,
) => {
  const matching = Object.entries(versions).filter(([version]) => current.has(version));
  return Object.fromEntries(matching);
};

const manifestVersionsFor = (manifest: DependencyManifest, packageName: string): string[] => {
  const recordedVersions = manifest.dependencyVersions;
  const hasRecorded = recordedVersions && Object.hasOwn(recordedVersions, packageName);
  if (hasRecorded) return recordedVersions[packageName].slice();

  const versions = DEP_SECTIONS.flatMap((section) => {
    const dependencies = manifest[section];
    const declared = dependencies && Object.hasOwn(dependencies, packageName);
    if (!declared) return [];
    const version = dependencies[packageName];
    return version ? [version] : [];
  });
  return Array.from(new Set(versions));
};

const selectedVersionResolutions = (
  resolutions: ResolvedDependencyVersions,
  selection: FileCheckSelection,
): ResolvedDependencyVersions => {
  const result: ResolvedDependencyVersions = {};
  for (const [name, versions] of Object.entries(resolutions)) {
    const selected = Object.entries(versions).map(([current, latest]) => {
      const target = isSelected(selection, name, current) ? latest : current;
      return [current, target];
    });
    result[name] = Object.fromEntries(selected);
  }
  return result;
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
