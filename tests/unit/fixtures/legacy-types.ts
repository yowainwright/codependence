import { checkFiles } from "codependence";
import type { CheckFiles, DependencyManager, SupportedLanguage } from "codependence";

const shared = {
  circleci: "circleci",
  compose: "compose",
  docker: "docker",
  "github-actions": "github-actions",
  go: "go",
  helm: "helm",
  kubernetes: "kubernetes",
  kustomize: "kustomize",
  rust: "rust",
  terraform: "terraform",
} as const;

const managers: Record<DependencyManager, SupportedLanguage> = {
  ...shared,
  bun: "nodejs",
  bundler: "ruby",
  conda: "python",
  npm: "nodejs",
  pip: "python",
  pipenv: "python",
  pnpm: "nodejs",
  poetry: "python",
  uv: "python",
  yarn: "nodejs",
};

const languages: Record<SupportedLanguage, DependencyManager> = {
  ...shared,
  nodejs: "npm",
  python: "pip",
  ruby: "bundler",
};

declare const options: CheckFiles;

export const language = options.packageManager && managers[options.packageManager];
export const manager = options.language && languages[options.language];

void checkFiles(options);
