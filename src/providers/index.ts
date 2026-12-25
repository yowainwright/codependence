import * as composeProvider from "./compose/utils";
import * as pythonProvider from "./python/utils";
import * as goProvider from "./go/utils";
import * as rustProvider from "./rust/utils";
import * as rubyProvider from "./ruby/utils";
import * as javaProvider from "./java/utils";
import * as dockerProvider from "./docker/utils";
import * as githubActionsProvider from "./github-actions/utils";
import * as helmProvider from "./helm/utils";
import * as circleciProvider from "./circleci/utils";
import * as kubernetesProvider from "./kubernetes/utils";
import * as kustomizeProvider from "./kustomize/utils";
import * as terraformProvider from "./terraform/utils";
import { LANGUAGES } from "./constants";
import type { OnboardingProvider } from "./types";
import type { ProviderLanguage } from "../types";

export { NodeJSProvider } from "./nodejs";
export { ComposeProvider } from "./compose";
export { GoProvider } from "./go";
export { PythonProvider } from "./python";
export { RustProvider } from "./rust";
export { RubyProvider } from "./ruby";
export { JavaProvider } from "./java";
export { CircleCIProvider } from "./circleci";
export { DockerProvider } from "./docker";
export { GitHubActionsProvider } from "./github-actions";
export { HelmProvider } from "./helm";
export { KubernetesProvider } from "./kubernetes";
export { KustomizeProvider } from "./kustomize";
export { TerraformProvider } from "./terraform";

export * from "./constants";
export * from "./types";
export * from "./utils";

type NonNodeLanguage = Exclude<ProviderLanguage, typeof LANGUAGES.NODEJS>;

export const PROVIDER_DEFINITIONS: Record<NonNodeLanguage, OnboardingProvider> = {
  [LANGUAGES.COMPOSE]: composeProvider,
  [LANGUAGES.PYTHON]: pythonProvider,
  [LANGUAGES.GO]: goProvider,
  [LANGUAGES.RUST]: rustProvider,
  [LANGUAGES.RUBY]: rubyProvider,
  [LANGUAGES.JAVA]: javaProvider,
  [LANGUAGES.DOCKER]: dockerProvider,
  [LANGUAGES.GITHUB_ACTIONS]: githubActionsProvider,
  [LANGUAGES.HELM]: helmProvider,
  [LANGUAGES.CIRCLECI]: circleciProvider,
  [LANGUAGES.KUBERNETES]: kubernetesProvider,
  [LANGUAGES.KUSTOMIZE]: kustomizeProvider,
  [LANGUAGES.TERRAFORM]: terraformProvider,
};
