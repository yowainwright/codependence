import {
  parseManifest as parsePythonManifest,
  capabilities as pythonCapabilities,
} from "./python/utils";
import { parseManifest as parseGoManifest, capabilities as goCapabilities } from "./go/utils";
import { parseManifest as parseRustManifest, capabilities as rustCapabilities } from "./rust/utils";
import {
  parseManifest as parseDockerManifest,
  capabilities as dockerCapabilities,
} from "./docker/utils";
import {
  parseManifest as parseGithubActionsManifest,
  capabilities as githubActionsCapabilities,
} from "./github-actions/utils";
import { parseManifest as parseHelmManifest, capabilities as helmCapabilities } from "./helm/utils";
import {
  parseManifest as parseCircleciManifest,
  capabilities as circleciCapabilities,
} from "./circleci/utils";
import {
  parseManifest as parseKubernetesManifest,
  capabilities as kubernetesCapabilities,
} from "./kubernetes/utils";
import {
  parseManifest as parseKustomizeManifest,
  capabilities as kustomizeCapabilities,
} from "./kustomize/utils";
import {
  parseManifest as parseTerraformManifest,
  capabilities as terraformCapabilities,
} from "./terraform/utils";
import { LANGUAGES } from "./constants";
import type { OnboardingProvider } from "./types";
import type { SupportedLanguage } from "../types";
import { parseManifest as parseRubyManifest, capabilities as rubyCapabilities } from "./ruby/utils";
import { parseManifest as parseJavaManifest, capabilities as javaCapabilities } from "./java/utils";
import {
  parseManifest as parseComposeManifest,
  capabilities as composeCapabilities,
} from "./compose/utils";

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

const pythonProvider = { parseManifest: parsePythonManifest, capabilities: pythonCapabilities };
const composeProvider = { parseManifest: parseComposeManifest, capabilities: composeCapabilities };

const goProvider = { parseManifest: parseGoManifest, capabilities: goCapabilities };

const rustProvider = { parseManifest: parseRustManifest, capabilities: rustCapabilities };
const rubyProvider = { parseManifest: parseRubyManifest, capabilities: rubyCapabilities };
const javaProvider = { parseManifest: parseJavaManifest, capabilities: javaCapabilities };

const dockerProvider = { parseManifest: parseDockerManifest, capabilities: dockerCapabilities };

const githubActionsProvider = {
  parseManifest: parseGithubActionsManifest,
  capabilities: githubActionsCapabilities,
};

const helmProvider = { parseManifest: parseHelmManifest, capabilities: helmCapabilities };

const circleciProvider = {
  parseManifest: parseCircleciManifest,
  capabilities: circleciCapabilities,
};

const kubernetesProvider = {
  parseManifest: parseKubernetesManifest,
  capabilities: kubernetesCapabilities,
};

const kustomizeProvider = {
  parseManifest: parseKustomizeManifest,
  capabilities: kustomizeCapabilities,
};

const terraformProvider = {
  parseManifest: parseTerraformManifest,
  capabilities: terraformCapabilities,
};

export const PROVIDER_DEFINITIONS = {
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
} satisfies Record<Exclude<SupportedLanguage, typeof LANGUAGES.NODEJS>, OnboardingProvider>;
