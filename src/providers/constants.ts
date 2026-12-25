export type BuiltinManagerDefinition = {
  readonly provider: (typeof LANGUAGES)[keyof typeof LANGUAGES];
  readonly defaultFiles: readonly string[];
  readonly lockfileRequired: boolean;
  readonly lockfiles?: readonly string[];
};

export const LANGUAGES = {
  CIRCLECI: "circleci",
  COMPOSE: "compose",
  DOCKER: "docker",
  GITHUB_ACTIONS: "github-actions",
  GO: "go",
  HELM: "helm",
  JAVA: "java",
  KUBERNETES: "kubernetes",
  KUSTOMIZE: "kustomize",
  NODEJS: "nodejs",
  PYTHON: "python",
  RUBY: "ruby",
  RUST: "rust",
  TERRAFORM: "terraform",
} as const;

export const NODE_PACKAGE_MANAGERS = {
  BUN: "bun",
  NPM: "npm",
  PNPM: "pnpm",
  YARN: "yarn",
} as const;

export const PYTHON_PACKAGE_MANAGERS = {
  CONDA: "conda",
  PIP: "pip",
  PIPENV: "pipenv",
  POETRY: "poetry",
  UV: "uv",
} as const;

export const MANIFEST_FILES = {
  BUN_CONFIG: "bunfig.toml",
  BUN_LOCK: "bun.lock",
  BUN_LOCK_BINARY: "bun.lockb",
  CARGO_LOCK: "Cargo.lock",
  CARGO_TOML: "Cargo.toml",
  CIRCLECI_CONFIG_YAML: ".circleci/config.yaml",
  CIRCLECI_CONFIG_YML: ".circleci/config.yml",
  COMPOSE_YAML: "compose.yaml",
  COMPOSE_YML: "compose.yml",
  DOCKER_COMPOSE_YAML: "docker-compose.yaml",
  DOCKER_COMPOSE_YML: "docker-compose.yml",
  CONDA_ENVIRONMENT_YAML: "environment.yaml",
  CONDA_ENVIRONMENT_YML: "environment.yml",
  DOCKERFILE: "Dockerfile",
  GITHUB_WORKFLOW_YAML: ".github/workflows/*.yaml",
  GITHUB_WORKFLOW_YML: ".github/workflows/*.yml",
  GO_MOD: "go.mod",
  GO_SUM: "go.sum",
  GEMFILE: "Gemfile",
  GEMFILE_LOCK: "Gemfile.lock",
  GEMS_RB: "gems.rb",
  GEMS_LOCKED: "gems.locked",
  BUILD_GRADLE: "build.gradle",
  BUILD_GRADLE_KTS: "build.gradle.kts",
  GRADLE_VERSION_CATALOG: "gradle/libs.versions.toml",
  HELM_CHART: "Chart.yaml",
  HELM_VALUES_YAML: "values.yaml",
  HELM_VALUES_YML: "values.yml",
  KUSTOMIZATION_YAML: "kustomization.yaml",
  KUSTOMIZATION_YML: "kustomization.yml",
  NPM_LOCK: "package-lock.json",
  NPM_SHRINKWRAP: "npm-shrinkwrap.json",
  PACKAGE_JSON: "package.json",
  PIPFILE: "Pipfile",
  POM_XML: "pom.xml",
  PNPM_LOCK: "pnpm-lock.yaml",
  PNPM_WORKSPACE: "pnpm-workspace.yaml",
  PYPROJECT: "pyproject.toml",
  REQUIREMENTS: "requirements.txt",
  TERRAFORM: "*.tf",
  UV_LOCK: "uv.lock",
  YARN_LOCK: "yarn.lock",
  YARN_RC: ".yarnrc",
  YARN_RC_YML: ".yarnrc.yml",
} as const;

export const NODE_PACKAGE_MANAGER_NAMES = Object.values(NODE_PACKAGE_MANAGERS);

export const NODE_PACKAGE_MANAGER_LOCKFILES = {
  [NODE_PACKAGE_MANAGERS.BUN]: [
    MANIFEST_FILES.BUN_LOCK,
    MANIFEST_FILES.BUN_LOCK_BINARY,
    MANIFEST_FILES.BUN_CONFIG,
  ],
  [NODE_PACKAGE_MANAGERS.NPM]: [MANIFEST_FILES.NPM_LOCK, MANIFEST_FILES.NPM_SHRINKWRAP],
  [NODE_PACKAGE_MANAGERS.PNPM]: [MANIFEST_FILES.PNPM_LOCK, MANIFEST_FILES.PNPM_WORKSPACE],
  [NODE_PACKAGE_MANAGERS.YARN]: [
    MANIFEST_FILES.YARN_LOCK,
    MANIFEST_FILES.YARN_RC,
    MANIFEST_FILES.YARN_RC_YML,
  ],
} as const;

export const PYTHON_MANIFEST_FILES = [
  MANIFEST_FILES.REQUIREMENTS,
  MANIFEST_FILES.PYPROJECT,
  MANIFEST_FILES.PIPFILE,
  MANIFEST_FILES.CONDA_ENVIRONMENT_YML,
  MANIFEST_FILES.CONDA_ENVIRONMENT_YAML,
] as const;

export const CONDA_MANIFEST_FILES = [
  MANIFEST_FILES.CONDA_ENVIRONMENT_YML,
  MANIFEST_FILES.CONDA_ENVIRONMENT_YAML,
] as const;

export const MAVEN_MANIFEST_FILES = [
  MANIFEST_FILES.POM_XML,
  `**/${MANIFEST_FILES.POM_XML}`,
] as const;

export const GRADLE_MANIFEST_FILES = [
  MANIFEST_FILES.GRADLE_VERSION_CATALOG,
  MANIFEST_FILES.BUILD_GRADLE,
  MANIFEST_FILES.BUILD_GRADLE_KTS,
  `**/${MANIFEST_FILES.BUILD_GRADLE}`,
  `**/${MANIFEST_FILES.BUILD_GRADLE_KTS}`,
] as const;

export const KUBERNETES_DIRECTORIES = ["k8s", "kubernetes", "manifests"] as const;

export const DEFAULT_LANGUAGE_MANIFESTS = {
  [LANGUAGES.COMPOSE]: [
    MANIFEST_FILES.COMPOSE_YAML,
    MANIFEST_FILES.COMPOSE_YML,
    MANIFEST_FILES.DOCKER_COMPOSE_YAML,
    MANIFEST_FILES.DOCKER_COMPOSE_YML,
  ],
  [LANGUAGES.CIRCLECI]: [MANIFEST_FILES.CIRCLECI_CONFIG_YML, MANIFEST_FILES.CIRCLECI_CONFIG_YAML],
  [LANGUAGES.DOCKER]: [
    MANIFEST_FILES.DOCKERFILE,
    `${MANIFEST_FILES.DOCKERFILE}.*`,
    `**/${MANIFEST_FILES.DOCKERFILE}`,
    `**/${MANIFEST_FILES.DOCKERFILE}.*`,
  ],
  [LANGUAGES.GITHUB_ACTIONS]: [
    MANIFEST_FILES.GITHUB_WORKFLOW_YML,
    MANIFEST_FILES.GITHUB_WORKFLOW_YAML,
  ],
  [LANGUAGES.HELM]: [
    MANIFEST_FILES.HELM_CHART,
    `**/${MANIFEST_FILES.HELM_CHART}`,
    MANIFEST_FILES.HELM_VALUES_YAML,
    MANIFEST_FILES.HELM_VALUES_YML,
    `**/${MANIFEST_FILES.HELM_VALUES_YAML}`,
    `**/${MANIFEST_FILES.HELM_VALUES_YML}`,
  ],
  [LANGUAGES.KUBERNETES]: KUBERNETES_DIRECTORIES.flatMap((directory) => [
    `${directory}/**/*.yaml`,
    `${directory}/**/*.yml`,
  ]),
  [LANGUAGES.KUSTOMIZE]: [
    MANIFEST_FILES.KUSTOMIZATION_YAML,
    MANIFEST_FILES.KUSTOMIZATION_YML,
    `**/${MANIFEST_FILES.KUSTOMIZATION_YAML}`,
    `**/${MANIFEST_FILES.KUSTOMIZATION_YML}`,
  ],
  [LANGUAGES.JAVA]: [...MAVEN_MANIFEST_FILES, ...GRADLE_MANIFEST_FILES],
  [LANGUAGES.NODEJS]: [MANIFEST_FILES.PACKAGE_JSON],
  [LANGUAGES.GO]: [MANIFEST_FILES.GO_MOD],
  [LANGUAGES.PYTHON]: PYTHON_MANIFEST_FILES,
  [LANGUAGES.RUST]: [MANIFEST_FILES.CARGO_TOML, "**/Cargo.toml"],
  [LANGUAGES.RUBY]: [MANIFEST_FILES.GEMFILE, MANIFEST_FILES.GEMS_RB],
  [LANGUAGES.TERRAFORM]: [MANIFEST_FILES.TERRAFORM, "**/*.tf"],
} as const;

export const BUILTIN_MANAGERS = {
  bundler: {
    provider: LANGUAGES.RUBY,
    defaultFiles: DEFAULT_LANGUAGE_MANIFESTS[LANGUAGES.RUBY],
    lockfileRequired: true,
    lockfiles: [MANIFEST_FILES.GEMFILE_LOCK, MANIFEST_FILES.GEMS_LOCKED],
  },
  [LANGUAGES.COMPOSE]: {
    provider: LANGUAGES.COMPOSE,
    defaultFiles: DEFAULT_LANGUAGE_MANIFESTS[LANGUAGES.COMPOSE],
    lockfileRequired: false,
  },
  gradle: {
    provider: LANGUAGES.JAVA,
    defaultFiles: GRADLE_MANIFEST_FILES,
    lockfileRequired: false,
  },
  maven: {
    provider: LANGUAGES.JAVA,
    defaultFiles: MAVEN_MANIFEST_FILES,
    lockfileRequired: false,
  },
  [NODE_PACKAGE_MANAGERS.BUN]: {
    provider: LANGUAGES.NODEJS,
    defaultFiles: DEFAULT_LANGUAGE_MANIFESTS[LANGUAGES.NODEJS],
    lockfileRequired: true,
    lockfiles: [MANIFEST_FILES.BUN_LOCK, MANIFEST_FILES.BUN_LOCK_BINARY],
  },
  [NODE_PACKAGE_MANAGERS.NPM]: {
    provider: LANGUAGES.NODEJS,
    defaultFiles: DEFAULT_LANGUAGE_MANIFESTS[LANGUAGES.NODEJS],
    lockfileRequired: true,
    lockfiles: [MANIFEST_FILES.NPM_LOCK, MANIFEST_FILES.NPM_SHRINKWRAP],
  },
  [NODE_PACKAGE_MANAGERS.PNPM]: {
    provider: LANGUAGES.NODEJS,
    defaultFiles: DEFAULT_LANGUAGE_MANIFESTS[LANGUAGES.NODEJS],
    lockfileRequired: true,
    lockfiles: [MANIFEST_FILES.PNPM_LOCK],
  },
  [NODE_PACKAGE_MANAGERS.YARN]: {
    provider: LANGUAGES.NODEJS,
    defaultFiles: DEFAULT_LANGUAGE_MANIFESTS[LANGUAGES.NODEJS],
    lockfileRequired: true,
    lockfiles: [MANIFEST_FILES.YARN_LOCK],
  },
  [PYTHON_PACKAGE_MANAGERS.CONDA]: {
    provider: LANGUAGES.PYTHON,
    defaultFiles: CONDA_MANIFEST_FILES,
    lockfileRequired: true,
  },
  [PYTHON_PACKAGE_MANAGERS.PIP]: {
    provider: LANGUAGES.PYTHON,
    defaultFiles: [MANIFEST_FILES.REQUIREMENTS],
    lockfileRequired: true,
  },
  [PYTHON_PACKAGE_MANAGERS.PIPENV]: {
    provider: LANGUAGES.PYTHON,
    defaultFiles: [MANIFEST_FILES.PIPFILE],
    lockfileRequired: true,
    lockfiles: ["Pipfile.lock"],
  },
  [PYTHON_PACKAGE_MANAGERS.POETRY]: {
    provider: LANGUAGES.PYTHON,
    defaultFiles: [MANIFEST_FILES.PYPROJECT],
    lockfileRequired: true,
    lockfiles: ["poetry.lock"],
  },
  [PYTHON_PACKAGE_MANAGERS.UV]: {
    provider: LANGUAGES.PYTHON,
    defaultFiles: [MANIFEST_FILES.PYPROJECT],
    lockfileRequired: true,
    lockfiles: [MANIFEST_FILES.UV_LOCK],
  },
  [LANGUAGES.GO]: {
    provider: LANGUAGES.GO,
    defaultFiles: DEFAULT_LANGUAGE_MANIFESTS[LANGUAGES.GO],
    lockfileRequired: true,
    lockfiles: [MANIFEST_FILES.GO_SUM],
  },
  [LANGUAGES.RUST]: {
    provider: LANGUAGES.RUST,
    defaultFiles: DEFAULT_LANGUAGE_MANIFESTS[LANGUAGES.RUST],
    lockfileRequired: true,
    lockfiles: [MANIFEST_FILES.CARGO_LOCK],
  },
  [LANGUAGES.CIRCLECI]: {
    provider: LANGUAGES.CIRCLECI,
    defaultFiles: DEFAULT_LANGUAGE_MANIFESTS[LANGUAGES.CIRCLECI],
    lockfileRequired: false,
  },
  [LANGUAGES.DOCKER]: {
    provider: LANGUAGES.DOCKER,
    defaultFiles: DEFAULT_LANGUAGE_MANIFESTS[LANGUAGES.DOCKER],
    lockfileRequired: false,
  },
  [LANGUAGES.GITHUB_ACTIONS]: {
    provider: LANGUAGES.GITHUB_ACTIONS,
    defaultFiles: DEFAULT_LANGUAGE_MANIFESTS[LANGUAGES.GITHUB_ACTIONS],
    lockfileRequired: false,
  },
  [LANGUAGES.HELM]: {
    provider: LANGUAGES.HELM,
    defaultFiles: DEFAULT_LANGUAGE_MANIFESTS[LANGUAGES.HELM],
    lockfileRequired: false,
  },
  [LANGUAGES.KUBERNETES]: {
    provider: LANGUAGES.KUBERNETES,
    defaultFiles: DEFAULT_LANGUAGE_MANIFESTS[LANGUAGES.KUBERNETES],
    lockfileRequired: false,
  },
  [LANGUAGES.KUSTOMIZE]: {
    provider: LANGUAGES.KUSTOMIZE,
    defaultFiles: DEFAULT_LANGUAGE_MANIFESTS[LANGUAGES.KUSTOMIZE],
    lockfileRequired: false,
  },
  [LANGUAGES.TERRAFORM]: {
    provider: LANGUAGES.TERRAFORM,
    defaultFiles: DEFAULT_LANGUAGE_MANIFESTS[LANGUAGES.TERRAFORM],
    lockfileRequired: false,
  },
} as const satisfies Record<string, BuiltinManagerDefinition>;
