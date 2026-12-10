import {
  DEFAULT_LANGUAGE_MANIFESTS,
  BUILTIN_MANAGERS,
  LANGUAGES,
  NODE_PACKAGE_MANAGERS,
  PYTHON_MANIFEST_FILES,
} from "../providers/constants";
import type { BuiltinManagerDefinition } from "../providers/constants";
import type { DependencyManager, SupportedLanguage } from "../types";

export const SCOPED_PACKAGE_PATTERN = /^(?:@([^/]+?)[/])?([^/]+?)$/;
export const PACKAGE_NAME_EXCLUSIONS = ["node_modules", "favicon.ico"];
export const VERSION_PREFIXES = ["==", ">=", "<=", "~=", ">", "<", "=", "^", "~"] as const;
export const REPEATING_VERSION_PREFIXES = ["^", "~"] as const;
export const STRICT_INEQUALITY_VERSION_PREFIXES = [">", "<"] as const;

const REPEATING_VERSION_PREFIX_SET = new Set<string>(REPEATING_VERSION_PREFIXES);
export const VERSION_COMPARISON_PREFIXES = VERSION_PREFIXES.filter(
  (prefix) => !REPEATING_VERSION_PREFIX_SET.has(prefix),
);

const REGEX_SPECIAL_CHARS = /[.*+?^${}()|[\]\\]/g;
export const DEP_SECTIONS = [
  "dependencies",
  "devDependencies",
  "peerDependencies",
  "optionalDependencies",
] as const;
export const DEFAULT_FILE_MATCHERS: Record<SupportedLanguage, string[]> = {
  [LANGUAGES.COMPOSE]: DEFAULT_LANGUAGE_MANIFESTS[LANGUAGES.COMPOSE].slice(),
  [LANGUAGES.NODEJS]: DEFAULT_LANGUAGE_MANIFESTS[LANGUAGES.NODEJS].slice(),
  [LANGUAGES.GO]: DEFAULT_LANGUAGE_MANIFESTS[LANGUAGES.GO].slice(),
  [LANGUAGES.PYTHON]: DEFAULT_LANGUAGE_MANIFESTS[LANGUAGES.PYTHON].slice(),
  [LANGUAGES.RUST]: DEFAULT_LANGUAGE_MANIFESTS[LANGUAGES.RUST].slice(),
  [LANGUAGES.RUBY]: DEFAULT_LANGUAGE_MANIFESTS[LANGUAGES.RUBY].slice(),
  [LANGUAGES.JAVA]: DEFAULT_LANGUAGE_MANIFESTS[LANGUAGES.JAVA].slice(),
  [LANGUAGES.CIRCLECI]: DEFAULT_LANGUAGE_MANIFESTS[LANGUAGES.CIRCLECI].slice(),
  [LANGUAGES.DOCKER]: DEFAULT_LANGUAGE_MANIFESTS[LANGUAGES.DOCKER].slice(),
  [LANGUAGES.GITHUB_ACTIONS]: DEFAULT_LANGUAGE_MANIFESTS[LANGUAGES.GITHUB_ACTIONS].slice(),
  [LANGUAGES.HELM]: DEFAULT_LANGUAGE_MANIFESTS[LANGUAGES.HELM].slice(),
  [LANGUAGES.KUBERNETES]: DEFAULT_LANGUAGE_MANIFESTS[LANGUAGES.KUBERNETES].slice(),
  [LANGUAGES.KUSTOMIZE]: DEFAULT_LANGUAGE_MANIFESTS[LANGUAGES.KUSTOMIZE].slice(),
  [LANGUAGES.TERRAFORM]: DEFAULT_LANGUAGE_MANIFESTS[LANGUAGES.TERRAFORM].slice(),
};

export const PYTHON_MANIFEST_NAMES = new Set<string>(PYTHON_MANIFEST_FILES);

export const DEFAULT_IGNORE_PATTERNS = [
  "**/.git/**",
  "**/.next/**",
  "**/.venv/**",
  "**/node_modules/**",
  "**/target/**",
  "**/*.dockerignore",
] as const;

export const VERSION_RESOLUTION_CONCURRENCY = 8;
export const SUPPORTED_LANGUAGE_NAMES = new Set<string>(Object.values(LANGUAGES));
export const NODE_MANAGER_NAMES = new Set<string>(Object.values(NODE_PACKAGE_MANAGERS));
const managerLockfiles = Object.entries<BuiltinManagerDefinition>(BUILTIN_MANAGERS)
  .filter(([, { lockfiles }]) => lockfiles !== undefined)
  .map(([manager, { lockfiles }]) => [manager, lockfiles]);
export const STANDARD_LOCKFILES: Partial<Record<DependencyManager, readonly string[]>> =
  Object.fromEntries(managerLockfiles);
export const escapeRegex = (value: string): string => value.replace(REGEX_SPECIAL_CHARS, "\\$&");

export const createRegexAlternation = (values: readonly string[]): string =>
  values.map(escapeRegex).join("|");
