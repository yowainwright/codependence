import { existsSync, readFileSync, readdirSync } from "fs";
import { basename, dirname, join } from "path";
import {
  CONDA_MANIFEST_FILES,
  DEFAULT_LANGUAGE_MANIFESTS,
  KUBERNETES_DIRECTORIES,
  LANGUAGES,
  MANIFEST_FILES,
  NODE_PACKAGE_MANAGER_LOCKFILES,
  NODE_PACKAGE_MANAGER_NAMES,
  NODE_PACKAGE_MANAGERS,
  PYTHON_MANIFEST_FILES,
  PYTHON_PACKAGE_MANAGERS,
} from "./constants";
import type { DependencyManifest, LanguageDetectionResult, ParsedVersionTag } from "./types";
import { parseJSON } from "../config/utils";
import type { ProviderLanguage } from "../types";

export interface MutableManifest extends DependencyManifest {
  dependencyVersions?: Record<string, string[]>;
}

const manifestLanguages = new Map(
  Object.entries({
    [MANIFEST_FILES.GO_MOD]: LANGUAGES.GO,
    [MANIFEST_FILES.CARGO_TOML]: LANGUAGES.RUST,
    [MANIFEST_FILES.GEMFILE]: LANGUAGES.RUBY,
    [MANIFEST_FILES.GEMS_RB]: LANGUAGES.RUBY,
    [MANIFEST_FILES.DOCKERFILE]: LANGUAGES.DOCKER,
    [MANIFEST_FILES.HELM_CHART]: LANGUAGES.HELM,
    [MANIFEST_FILES.HELM_VALUES_YAML]: LANGUAGES.HELM,
    [MANIFEST_FILES.HELM_VALUES_YML]: LANGUAGES.HELM,
    [MANIFEST_FILES.KUSTOMIZATION_YAML]: LANGUAGES.KUSTOMIZE,
    [MANIFEST_FILES.KUSTOMIZATION_YML]: LANGUAGES.KUSTOMIZE,
  } as const),
);

export const appendDependencyVersion = (
  manifest: MutableManifest,
  name: string,
  version: string,
): void => {
  manifest.dependencyVersions ??= {};
  const versions = manifest.dependencyVersions;
  if (!Object.hasOwn(versions, name)) versions[name] = [];
  const current = versions[name];
  current[current.length] = version;
  manifest.dependencies[name] = version;
};

export const latestVersionTag = (
  names: string[],
  parse: (name: string) => ParsedVersionTag | null,
): string | null => {
  const candidates: ParsedVersionTag[] = [];
  for (const name of names) {
    const tag = parse(name);
    if (tag) candidates[candidates.length] = tag;
  }
  let best = candidates[0];
  if (!best) return null;
  for (const tag of candidates) {
    const mixedPrecision = tag.parts.length !== best.parts.length;
    if (mixedPrecision) return candidates.toSorted(compareVersionTags)[0].name;
    if (compareVersionTags(tag, best) < 0) best = tag;
  }
  return best.name;
};

export const detectNodePackageManager = (rootDir: string): string => {
  const packageManagerField = readNodePackageManagerField(rootDir);
  if (packageManagerField) return packageManagerField;

  const { BUN, PNPM, YARN, NPM } = NODE_PACKAGE_MANAGERS;
  const manager = [BUN, PNPM, YARN].find((name) =>
    hasAnyFile(rootDir, NODE_PACKAGE_MANAGER_LOCKFILES[name]),
  );
  return manager ?? NPM;
};

export const detectPythonPackageManagerForManifest = (manifestPath: string): string => {
  const manifestName = basename(manifestPath);

  if (manifestName === MANIFEST_FILES.PIPFILE) {
    return PYTHON_PACKAGE_MANAGERS.PIPENV;
  }
  if (isCondaManifestFile(manifestName)) {
    return PYTHON_PACKAGE_MANAGERS.CONDA;
  }
  if (existsSync(join(dirname(manifestPath), MANIFEST_FILES.UV_LOCK))) {
    return PYTHON_PACKAGE_MANAGERS.UV;
  }
  const isPoetryProject =
    manifestName === MANIFEST_FILES.PYPROJECT && isPoetryPyproject(manifestPath);
  if (isPoetryProject) {
    return PYTHON_PACKAGE_MANAGERS.POETRY;
  }

  return PYTHON_PACKAGE_MANAGERS.PIP;
};

export const detectPythonPackageManager = (rootDir: string): string => {
  if (hasAnyFile(rootDir, CONDA_MANIFEST_FILES)) return PYTHON_PACKAGE_MANAGERS.CONDA;
  if (existsSync(join(rootDir, MANIFEST_FILES.UV_LOCK))) return PYTHON_PACKAGE_MANAGERS.UV;
  if (existsSync(join(rootDir, MANIFEST_FILES.PIPFILE))) return PYTHON_PACKAGE_MANAGERS.PIPENV;
  const pyproject = join(rootDir, MANIFEST_FILES.PYPROJECT);
  if (isPoetryPyproject(pyproject)) return PYTHON_PACKAGE_MANAGERS.POETRY;
  return PYTHON_PACKAGE_MANAGERS.PIP;
};

export const isPoetryPyproject = (filePath: string): boolean => {
  if (!existsSync(filePath)) return false;

  try {
    return readFileSync(filePath, "utf8").includes("[tool.poetry");
  } catch {
    return false;
  }
};

export const languageForManifestName = (name: string) => {
  if (name.endsWith(".tf")) return LANGUAGES.TERRAFORM;
  return manifestLanguages.get(name);
};

export const detectJavaPackageManagerForManifest = (
  manifestPath: string,
): "gradle" | "maven" | undefined => {
  const normalizedPath = manifestPath.replaceAll("\\", "/");
  const filename = basename(normalizedPath);
  if (filename === MANIFEST_FILES.POM_XML) return "maven";
  const isBuildScript =
    filename === MANIFEST_FILES.BUILD_GRADLE || filename === MANIFEST_FILES.BUILD_GRADLE_KTS;
  const isCatalog =
    normalizedPath === MANIFEST_FILES.GRADLE_VERSION_CATALOG ||
    normalizedPath.endsWith(`/${MANIFEST_FILES.GRADLE_VERSION_CATALOG}`);
  const isGradleManifest = isBuildScript || isCatalog;
  return isGradleManifest ? "gradle" : undefined;
};

export const detectPrimaryLanguage = (rootDir: string): LanguageDetectionResult | null =>
  detectedLanguages(rootDir).next().value;

export const detectLanguage = (rootDir: string): LanguageDetectionResult[] =>
  Array.from(detectedLanguages(rootDir));

export const parsePackageManagerField = (content: string): string => {
  if (!content) return "";
  const manager = parseJSON(content)?.packageManager;
  if (typeof manager !== "string") return "";
  return manager;
};

export const isKubernetesManifest = (file: string): boolean =>
  isYamlFile(file) && KUBERNETES_DIRECTORIES.some((dir) => file.startsWith(`${dir}/`));

export const isYamlFile = (file: string): boolean =>
  file.endsWith(".yml") || file.endsWith(".yaml");

function* detectedLanguages(rootDir: string): Generator<LanguageDetectionResult, null> {
  const { NODEJS, GO, RUST, RUBY, PYTHON, COMPOSE } = LANGUAGES;
  const exists = (file: string) => existsSync(join(rootDir, file));
  const { PACKAGE_JSON, GO_MOD, GO_SUM, CARGO_TOML, CARGO_LOCK } = MANIFEST_FILES;
  const withLockfile = (manifest: string, lockfile: string) =>
    exists(lockfile) ? [manifest, lockfile] : [manifest];

  if (exists(PACKAGE_JSON)) {
    const manager = detectNodePackageManager(rootDir);
    yield detection(NODEJS, [PACKAGE_JSON], manager);
  }
  if (exists(GO_MOD)) yield detection(GO, withLockfile(GO_MOD, GO_SUM));
  if (exists(CARGO_TOML)) yield detection(RUST, withLockfile(CARGO_TOML, CARGO_LOCK));

  const ruby = DEFAULT_LANGUAGE_MANIFESTS[RUBY].filter(exists);
  if (ruby.length) yield detection(RUBY, ruby, "bundler");
  yield* detectInfrastructure(rootDir);

  const python = PYTHON_MANIFEST_FILES.filter(exists);
  if (python.length) yield detection(PYTHON, python, detectPythonPackageManager(rootDir));
  const compose = DEFAULT_LANGUAGE_MANIFESTS[COMPOSE].filter(exists);
  if (compose.length) yield detection(COMPOSE, compose);
  return null;
}

function* detectInfrastructure(rootDir: string): Generator<LanguageDetectionResult> {
  const { DOCKER, CIRCLECI, GITHUB_ACTIONS, KUBERNETES, KUSTOMIZE, HELM, TERRAFORM } = LANGUAGES;
  const { DOCKERFILE, KUSTOMIZATION_YAML, KUSTOMIZATION_YML, HELM_CHART } = MANIFEST_FILES;
  const kustomize = [KUSTOMIZATION_YAML, KUSTOMIZATION_YML];

  if (existsSync(join(rootDir, DOCKERFILE))) yield detection(DOCKER, [DOCKERFILE]);
  if (hasAnyFile(rootDir, DEFAULT_LANGUAGE_MANIFESTS[CIRCLECI])) yield detection(CIRCLECI);
  if (hasGithubWorkflow(rootDir)) yield detection(GITHUB_ACTIONS);
  if (hasKubernetesManifests(rootDir)) yield detection(KUBERNETES);
  if (hasAnyFile(rootDir, kustomize)) yield detection(KUSTOMIZE, kustomize);
  if (existsSync(join(rootDir, HELM_CHART))) yield detection(HELM, [HELM_CHART]);
  if (hasTerraformManifests(rootDir)) yield detection(TERRAFORM);
}

const compareVersionTags = (left: ParsedVersionTag, right: ParsedVersionTag): number => {
  for (let i = 0; i < left.parts.length; i++) {
    const part = left.parts[i];
    const other = right.parts[i];
    if (part === other) continue;
    const rightPart = other ?? 0;
    return rightPart - part;
  }
  return right.specificity - left.specificity;
};

const detection = (
  language: ProviderLanguage,
  manifestFiles: string[] = DEFAULT_LANGUAGE_MANIFESTS[language].slice(),
  packageManager: string = language,
): LanguageDetectionResult => ({ language, manifestFiles, packageManager });

const hasAnyFile = (rootDir: string, files: readonly string[]): boolean =>
  files.some((file) => existsSync(join(rootDir, file)));

const isCondaManifestFile = (manifestName: string): boolean =>
  CONDA_MANIFEST_FILES.some((name) => name === manifestName);

const readNodePackageManagerField = (rootDir: string): string | undefined => {
  const path = join(rootDir, MANIFEST_FILES.PACKAGE_JSON);
  if (!existsSync(path)) return;

  try {
    const [manager] = parsePackageManagerField(readFileSync(path, "utf8")).split("@");
    return NODE_PACKAGE_MANAGER_NAMES.find((name) => name === manager);
  } catch {
    return undefined;
  }
};

const hasGithubWorkflow = (rootDir: string): boolean => {
  const workflowDir = join(rootDir, ".github", "workflows");
  if (!existsSync(workflowDir)) return false;

  try {
    return readdirSync(workflowDir).some(isYamlFile);
  } catch {
    return false;
  }
};

const hasKubernetesManifests = (rootDir: string): boolean =>
  KUBERNETES_DIRECTORIES.some((directory) => {
    const path = join(rootDir, directory);
    if (!existsSync(path)) return false;
    return hasYamlManifest(path);
  });

const hasYamlManifest = (path: string): boolean => {
  try {
    return readdirSync(path, { withFileTypes: true }).some((entry) => {
      const entryPath = join(path, entry.name);
      if (entry.isDirectory()) return hasYamlManifest(entryPath);
      return isYamlFile(entry.name);
    });
  } catch {
    return false;
  }
};

const hasTerraformManifests = (rootDir: string): boolean => {
  try {
    return readdirSync(rootDir).some((file) => file.endsWith(".tf"));
  } catch {
    return false;
  }
};
