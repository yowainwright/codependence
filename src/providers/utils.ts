import { existsSync, readFileSync, readdirSync } from "fs";
import { basename, dirname, join } from "path";
import {
  CONDA_MANIFEST_FILES,
  DEFAULT_LANGUAGE_MANIFESTS,
  GRADLE_MANIFEST_FILES,
  LANGUAGES,
  MAVEN_MANIFEST_FILES,
  MANIFEST_FILES,
  NODE_PACKAGE_MANAGER_LOCKFILES,
  NODE_PACKAGE_MANAGER_NAMES,
  NODE_PACKAGE_MANAGERS,
  PYTHON_MANIFEST_FILES,
  PYTHON_PACKAGE_MANAGERS,
} from "./constants";
import type { LanguageDetectionResult, PackageManagerManifest } from "./types";

export const detectNodePackageManager = (rootDir: string): string => {
  const packageManagerField = readNodePackageManagerField(rootDir);
  if (packageManagerField) return packageManagerField;

  const hasYarnLock = hasAnyFile(
    rootDir,
    NODE_PACKAGE_MANAGER_LOCKFILES[NODE_PACKAGE_MANAGERS.YARN],
  );
  const hasPnpmLock = hasAnyFile(
    rootDir,
    NODE_PACKAGE_MANAGER_LOCKFILES[NODE_PACKAGE_MANAGERS.PNPM],
  );
  const hasBunLock = hasAnyFile(rootDir, NODE_PACKAGE_MANAGER_LOCKFILES[NODE_PACKAGE_MANAGERS.BUN]);
  const hasNpmLock = hasAnyFile(rootDir, NODE_PACKAGE_MANAGER_LOCKFILES[NODE_PACKAGE_MANAGERS.NPM]);

  if (hasBunLock) return NODE_PACKAGE_MANAGERS.BUN;
  if (hasPnpmLock) return NODE_PACKAGE_MANAGERS.PNPM;
  if (hasYarnLock) return NODE_PACKAGE_MANAGERS.YARN;
  if (hasNpmLock) return NODE_PACKAGE_MANAGERS.NPM;
  return NODE_PACKAGE_MANAGERS.NPM;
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
  const hasEnvironmentYml = hasAnyFile(rootDir, CONDA_MANIFEST_FILES);
  const hasPipfile = existsSync(join(rootDir, MANIFEST_FILES.PIPFILE));
  const pyprojectPath = join(rootDir, MANIFEST_FILES.PYPROJECT);
  const hasPyprojectToml = existsSync(pyprojectPath);
  const hasUvLock = existsSync(join(rootDir, MANIFEST_FILES.UV_LOCK));

  if (hasEnvironmentYml) return PYTHON_PACKAGE_MANAGERS.CONDA;
  if (hasUvLock) return PYTHON_PACKAGE_MANAGERS.UV;
  if (hasPipfile) return PYTHON_PACKAGE_MANAGERS.PIPENV;
  const isPoetryProject = hasPyprojectToml && isPoetryPyproject(pyprojectPath);
  if (isPoetryProject) {
    return PYTHON_PACKAGE_MANAGERS.POETRY;
  }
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

export const detectPrimaryLanguage = (rootDir: string): LanguageDetectionResult | null => {
  const detections = detectLanguage(rootDir);
  return detections[0] ?? null;
};

export const detectLanguage = (rootDir: string): LanguageDetectionResult[] =>
  detectNodeManifests(rootDir).concat(
    detectGoManifests(rootDir),
    detectRustManifests(rootDir),
    detectRubyManifests(rootDir),
    detectJavaManifests(rootDir, "maven", MAVEN_MANIFEST_FILES),
    detectJavaManifests(rootDir, "gradle", GRADLE_MANIFEST_FILES),
    detectDockerManifests(rootDir),
    detectCircleCIManifests(rootDir),
    detectGithubActionsManifests(rootDir),
    detectKubernetesManifests(rootDir),
    detectKustomizeManifests(rootDir),
    detectHelmManifests(rootDir),
    detectTerraformManifests(rootDir),
    detectPythonManifests(rootDir),
    detectComposeManifests(rootDir),
  );

const detectComposeManifests = (rootDir: string): LanguageDetectionResult[] => {
  const manifestFiles = DEFAULT_LANGUAGE_MANIFESTS[LANGUAGES.COMPOSE].filter((file) =>
    existsSync(join(rootDir, file)),
  );
  if (manifestFiles.length === 0) return [];
  return [{ language: LANGUAGES.COMPOSE, packageManager: LANGUAGES.COMPOSE, manifestFiles }];
};

const detectRubyManifests = (rootDir: string): LanguageDetectionResult[] => {
  const manifestFiles = DEFAULT_LANGUAGE_MANIFESTS[LANGUAGES.RUBY].filter((file) =>
    existsSync(join(rootDir, file)),
  );
  if (manifestFiles.length === 0) return [];
  return [{ language: LANGUAGES.RUBY, packageManager: "bundler", manifestFiles }];
};

const detectJavaManifests = (
  rootDir: string,
  packageManager: string,
  files: readonly string[],
): LanguageDetectionResult[] => {
  const manifestFiles = files.filter((file) => existsSync(join(rootDir, file)));
  if (manifestFiles.length === 0) return [];
  return [{ language: LANGUAGES.JAVA, packageManager, manifestFiles }];
};

export const detectJavaPackageManagerForManifest = (
  manifestPath: string,
): "gradle" | "maven" | undefined => {
  const normalizedPath = manifestPath.replaceAll("\\", "/");
  const filename = basename(normalizedPath);
  if (filename === MANIFEST_FILES.POM_XML) return "maven";
  const isBuildScript = filename.startsWith(MANIFEST_FILES.BUILD_GRADLE);
  const isCatalog = normalizedPath.endsWith(MANIFEST_FILES.GRADLE_VERSION_CATALOG);
  const isGradleManifest = isBuildScript || isCatalog;
  return isGradleManifest ? "gradle" : undefined;
};

const hasAnyFile = (rootDir: string, files: readonly string[]): boolean =>
  files.some((file) => existsSync(join(rootDir, file)));

const isCondaManifestFile = (manifestName: string): boolean =>
  CONDA_MANIFEST_FILES.some((name) => name === manifestName);

const readNodePackageManagerField = (rootDir: string): string | null => {
  const packageJsonPath = join(rootDir, MANIFEST_FILES.PACKAGE_JSON);
  if (!existsSync(packageJsonPath)) return null;

  try {
    const content = JSON.parse(readFileSync(packageJsonPath, "utf8")) as PackageManagerManifest;
    const packageManager = content.packageManager;
    const hasInvalidPackageManager =
      typeof packageManager !== "string" || packageManager.length === 0;
    if (hasInvalidPackageManager) {
      return null;
    }

    const managerName = packageManager.split("@")[0];
    if (isKnownNodePackageManager(managerName)) {
      return managerName;
    }
  } catch {
    return null;
  }

  return null;
};

const isKnownNodePackageManager = (managerName: string): boolean =>
  NODE_PACKAGE_MANAGER_NAMES.some((name) => name === managerName);

const detectNodeManifests = (rootDir: string): LanguageDetectionResult[] => {
  const hasPackageJson = existsSync(join(rootDir, MANIFEST_FILES.PACKAGE_JSON));
  const nodeDetections: LanguageDetectionResult[] = hasPackageJson
    ? [
        {
          language: LANGUAGES.NODEJS,
          manifestFiles: [MANIFEST_FILES.PACKAGE_JSON],
          packageManager: detectNodePackageManager(rootDir),
        },
      ]
    : [];
  return nodeDetections;
};

const detectGoManifests = (rootDir: string): LanguageDetectionResult[] => {
  const hasGoMod = existsSync(join(rootDir, MANIFEST_FILES.GO_MOD));
  const hasGoSum = existsSync(join(rootDir, MANIFEST_FILES.GO_SUM));
  const goLockFiles = hasGoSum ? [MANIFEST_FILES.GO_SUM] : [];
  const goManifestFiles = [MANIFEST_FILES.GO_MOD, ...goLockFiles];
  const goDetections: LanguageDetectionResult[] = hasGoMod
    ? [
        {
          language: LANGUAGES.GO,
          manifestFiles: goManifestFiles,
          packageManager: LANGUAGES.GO,
        },
      ]
    : [];
  return goDetections;
};

const detectRustManifests = (rootDir: string): LanguageDetectionResult[] => {
  const hasCargoToml = existsSync(join(rootDir, MANIFEST_FILES.CARGO_TOML));
  const rustDetections: LanguageDetectionResult[] = hasCargoToml
    ? [
        {
          language: LANGUAGES.RUST,
          manifestFiles: cargoManifestFiles(rootDir),
          packageManager: LANGUAGES.RUST,
        },
      ]
    : [];
  return rustDetections;
};

const cargoManifestFiles = (rootDir: string): string[] => {
  const hasCargoLock = existsSync(join(rootDir, MANIFEST_FILES.CARGO_LOCK));
  const manifestFiles = [MANIFEST_FILES.CARGO_TOML];
  return hasCargoLock ? [...manifestFiles, MANIFEST_FILES.CARGO_LOCK] : manifestFiles;
};

const detectDockerManifests = (rootDir: string): LanguageDetectionResult[] => {
  const hasDockerfile = existsSync(join(rootDir, MANIFEST_FILES.DOCKERFILE));
  const dockerDetections: LanguageDetectionResult[] = hasDockerfile
    ? [
        {
          language: LANGUAGES.DOCKER,
          manifestFiles: [MANIFEST_FILES.DOCKERFILE],
          packageManager: LANGUAGES.DOCKER,
        },
      ]
    : [];
  return dockerDetections;
};

const detectCircleCIManifests = (rootDir: string): LanguageDetectionResult[] => {
  const hasCircleCIConfig =
    existsSync(join(rootDir, MANIFEST_FILES.CIRCLECI_CONFIG_YML)) ||
    existsSync(join(rootDir, MANIFEST_FILES.CIRCLECI_CONFIG_YAML));
  const circleCIDetections: LanguageDetectionResult[] = hasCircleCIConfig
    ? [
        {
          language: LANGUAGES.CIRCLECI,
          manifestFiles: [MANIFEST_FILES.CIRCLECI_CONFIG_YML, MANIFEST_FILES.CIRCLECI_CONFIG_YAML],
          packageManager: LANGUAGES.CIRCLECI,
        },
      ]
    : [];
  return circleCIDetections;
};

const detectGithubActionsManifests = (rootDir: string): LanguageDetectionResult[] => {
  const githubActionsDetections: LanguageDetectionResult[] = hasGithubWorkflow(rootDir)
    ? [
        {
          language: LANGUAGES.GITHUB_ACTIONS,
          manifestFiles: [MANIFEST_FILES.GITHUB_WORKFLOW_YML, MANIFEST_FILES.GITHUB_WORKFLOW_YAML],
          packageManager: LANGUAGES.GITHUB_ACTIONS,
        },
      ]
    : [];
  return githubActionsDetections;
};

const hasGithubWorkflow = (rootDir: string): boolean => {
  const workflowDir = join(rootDir, ".github", "workflows");
  if (!existsSync(workflowDir)) return false;

  try {
    return readdirSync(workflowDir).some((file) => {
      const isYaml = file.endsWith(".yml") || file.endsWith(".yaml");
      return isYaml;
    });
  } catch {
    return false;
  }
};

const detectKubernetesManifests = (rootDir: string): LanguageDetectionResult[] => {
  const kubernetesDetections: LanguageDetectionResult[] = hasKubernetesManifests(rootDir)
    ? [
        {
          language: LANGUAGES.KUBERNETES,
          manifestFiles: DEFAULT_LANGUAGE_MANIFESTS[LANGUAGES.KUBERNETES].slice(),
          packageManager: LANGUAGES.KUBERNETES,
        },
      ]
    : [];
  return kubernetesDetections;
};

const hasKubernetesManifests = (rootDir: string): boolean =>
  ["k8s", "kubernetes", "manifests"].some((directory) => {
    const path = join(rootDir, directory);
    if (!existsSync(path)) return false;
    return hasYamlManifest(path);
  });

const hasYamlManifest = (path: string): boolean => {
  try {
    return readdirSync(path, { withFileTypes: true }).some((entry) => {
      const entryPath = join(path, entry.name);
      if (entry.isDirectory()) return hasYamlManifest(entryPath);
      return entry.name.endsWith(".yml") || entry.name.endsWith(".yaml");
    });
  } catch {
    return false;
  }
};

const detectKustomizeManifests = (rootDir: string): LanguageDetectionResult[] => {
  const hasKustomization =
    existsSync(join(rootDir, MANIFEST_FILES.KUSTOMIZATION_YAML)) ||
    existsSync(join(rootDir, MANIFEST_FILES.KUSTOMIZATION_YML));
  const kustomizeDetections: LanguageDetectionResult[] = hasKustomization
    ? [
        {
          language: LANGUAGES.KUSTOMIZE,
          manifestFiles: [MANIFEST_FILES.KUSTOMIZATION_YAML, MANIFEST_FILES.KUSTOMIZATION_YML],
          packageManager: LANGUAGES.KUSTOMIZE,
        },
      ]
    : [];
  return kustomizeDetections;
};

const detectHelmManifests = (rootDir: string): LanguageDetectionResult[] => {
  const hasHelmChart = existsSync(join(rootDir, MANIFEST_FILES.HELM_CHART));
  const helmDetections: LanguageDetectionResult[] = hasHelmChart
    ? [
        {
          language: LANGUAGES.HELM,
          manifestFiles: [MANIFEST_FILES.HELM_CHART],
          packageManager: LANGUAGES.HELM,
        },
      ]
    : [];
  return helmDetections;
};

const detectTerraformManifests = (rootDir: string): LanguageDetectionResult[] => {
  const terraformDetections: LanguageDetectionResult[] = hasTerraformManifests(rootDir)
    ? [
        {
          language: LANGUAGES.TERRAFORM,
          manifestFiles: DEFAULT_LANGUAGE_MANIFESTS[LANGUAGES.TERRAFORM].slice(),
          packageManager: LANGUAGES.TERRAFORM,
        },
      ]
    : [];
  return terraformDetections;
};

const hasTerraformManifests = (rootDir: string): boolean => {
  try {
    return readdirSync(rootDir).some((file) => file.endsWith(".tf"));
  } catch {
    return false;
  }
};

const detectPythonManifests = (rootDir: string): LanguageDetectionResult[] => {
  const foundPythonManifests = PYTHON_MANIFEST_FILES.filter((f) => existsSync(join(rootDir, f)));
  const hasPythonManifests = foundPythonManifests.length > 0;
  const pythonDetections: LanguageDetectionResult[] = hasPythonManifests
    ? [
        {
          language: LANGUAGES.PYTHON,
          manifestFiles: foundPythonManifests,
          packageManager: detectPythonPackageManager(rootDir),
        },
      ]
    : [];
  return pythonDetections;
};
