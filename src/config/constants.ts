import { BUILTIN_MANAGERS, LANGUAGES, MANIFEST_FILES } from "../providers/constants";
import type { DependencyManager } from "../types";
import type { SplitState } from "./types";

export const CONFIG_FILES = [
  MANIFEST_FILES.PACKAGE_JSON,
  ".codependencerc",
  ".codependencerc.json",
  ".codependencerc.yaml",
  ".codependencerc.yml",
] as const;

export const CONFIG_FILE_NAMES = CONFIG_FILES as readonly string[];

export const VALID_LANGUAGES = [
  LANGUAGES.COMPOSE,
  LANGUAGES.NODEJS,
  LANGUAGES.PYTHON,
  LANGUAGES.GO,
  LANGUAGES.RUST,
  LANGUAGES.RUBY,
  LANGUAGES.JAVA,
  LANGUAGES.CIRCLECI,
  LANGUAGES.DOCKER,
  LANGUAGES.GITHUB_ACTIONS,
  LANGUAGES.HELM,
  LANGUAGES.KUBERNETES,
  LANGUAGES.KUSTOMIZE,
  LANGUAGES.TERRAFORM,
] as const;
export const VALID_MANAGERS = Object.keys(BUILTIN_MANAGERS) as DependencyManager[];
export const VALID_LEVELS = ["patch", "minor", "major"] as const;
export const VALID_MODES = ["verbose", "precise"] as const;
export const VALID_FORMATS = ["json", "markdown", "table"] as const;
export const TARGET_POLICY_FIELDS = [
  "codependencies",
  "permissive",
  "files",
  "ignore",
  "level",
  "mode",
  "rootDir",
] as const;
export const TARGET_FIELDS = ["manager", "lockfile"].concat(TARGET_POLICY_FIELDS);
export const BOOLEAN_OPTION_FIELDS = [
  "update",
  "debug",
  "silent",
  "verbose",
  "quiet",
  "yarnConfig",
  "dryRun",
  "interactive",
  "watch",
  "noCache",
] as const;
export const KNOWN_FIELDS = [
  "$schema",
  "codependencies",
  "permissive",
  "language",
  "files",
  "ignore",
  "level",
  "mode",
  "rootDir",
  "lockfile",
].concat(BOOLEAN_OPTION_FIELDS, ["format", "outputFile", "config", "targets"]);

const nodeManagers = Object.entries(BUILTIN_MANAGERS)
  .filter(([, definition]) => definition.provider === LANGUAGES.NODEJS)
  .map(([manager]) => manager);
const pythonManagers = Object.entries(BUILTIN_MANAGERS)
  .filter(([, definition]) => definition.provider === LANGUAGES.PYTHON)
  .map(([manager]) => manager);
export const NODE_MANAGERS = new Set<string>(nodeManagers);
export const PYTHON_MANAGERS = new Set<string>(pythonManagers);
export const EXPLICIT_PIN_MANAGERS = new Set<string>([
  LANGUAGES.COMPOSE,
  LANGUAGES.CIRCLECI,
  LANGUAGES.HELM,
  LANGUAGES.KUBERNETES,
  LANGUAGES.KUSTOMIZE,
  LANGUAGES.TERRAFORM,
]);
const managerFiles = Object.entries(BUILTIN_MANAGERS).map(([manager, { defaultFiles }]) => [
  manager,
  defaultFiles,
]);
export const DEFAULT_MANAGER_FILES = Object.fromEntries(managerFiles) as Record<
  DependencyManager,
  readonly string[]
>;

export const SPLIT_INITIAL: SplitState = {
  items: [],
  quote: null,
  braceDepth: 0,
  bracketDepth: 0,
  current: "",
};
