import { beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { assertRejects } from "../../helpers/assertions";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "fs";
import { join } from "path";
import {
  DockerProvider,
  ComposeProvider,
  GitHubActionsProvider,
  GoProvider,
  NodeJSProvider,
  PythonProvider,
  RustProvider,
  RubyProvider,
  JavaProvider,
  CircleCIProvider,
  HelmProvider,
  KubernetesProvider,
  KustomizeProvider,
  TerraformProvider,
} from "../../../src/providers";
import type { DependencyProvider } from "../../../src/providers";
import { isWithinLevel } from "../../../src/manifest";
import * as providerConstants from "../../../src/providers/constants";
import * as registeredProviders from "../../../src/providers";
import { ACTION_MANAGERS } from "../../../src/cli/constants";
import { DEFAULT_MANAGER_FILES, VALID_MANAGERS } from "../../../src/config/constants";
import { STANDARD_LOCKFILES } from "../../../src/manifest/constants";
import schema from "../../../src/config/schema.json" with { type: "json" };

const providers = (): DependencyProvider[] => [
  new NodeJSProvider({ isTesting: true }),
  new GoProvider({ isTesting: true }),
  new PythonProvider("requirements.txt", "pip", { isTesting: true }),
  new RustProvider({ isTesting: true }),
  new RubyProvider("Gemfile", { isTesting: true }),
  new JavaProvider({ isTesting: true }),
  new DockerProvider(),
  new ComposeProvider(),
  new GitHubActionsProvider(),
  new CircleCIProvider(),
  new HelmProvider(),
  new KubernetesProvider(),
  new KustomizeProvider(),
  new TerraformProvider(),
];

// eslint-disable-next-line max-lines-per-function -- Suite registration is declarative; test callbacks remain checked.
describe("provider contracts", () => {
  const tmpDir = join(import.meta.dirname, ".tmp-provider-contracts");

  beforeEach(() => {
    rmSync(tmpDir, { recursive: true, force: true });
    mkdirSync(tmpDir, { recursive: true });
  });

  test("all providers declare resolution capabilities", () => {
    providers().forEach((provider) => {
      assert.strictEqual(typeof provider.capabilities.supportsLatestResolution, "boolean");
      assert.strictEqual(typeof provider.capabilities.supportsPreciseMode, "boolean");
      assert.ok(
        ["semver", "exact", "ruby", "java"].includes(provider.capabilities.versionStrategy),
      );
    });
  });

  test("every schema manager routes to a registered provider", () => {
    const managers = providerConstants.BUILTIN_MANAGERS;
    assert.ok(managers, "built-in manager definitions must be registered");
    const names = Object.keys(managers).sort();
    assert.deepStrictEqual(names, schema.definitions.manager.enum.toSorted());
    assert.deepStrictEqual(names, VALID_MANAGERS.toSorted());
    assert.deepStrictEqual(names, Array.from(ACTION_MANAGERS).sort());
    const languages = new Set(providers().map(({ language }) => language));
    Object.values(managers).forEach(({ provider }) => assert.ok(languages.has(provider)));
  });

  test("every non-Node provider registers its existing capabilities", () => {
    const definitions = registeredProviders.PROVIDER_DEFINITIONS;
    assert.ok(definitions, "shared parser definitions must be registered");
    const nonNode = providers().filter(({ language }) => language !== "nodejs");
    assert.strictEqual(Object.keys(definitions).length, nonNode.length);
    nonNode.forEach((provider) => {
      assert.deepStrictEqual(definitions[provider.language].capabilities, provider.capabilities);
    });
  });

  test("registered parsers match the runtime providers", () => {
    const definitions = registeredProviders.PROVIDER_DEFINITIONS;
    assert.ok(definitions, "shared parser definitions must be registered");
    const fixtures = {
      python: ["requirements.txt", "requests==2.32.0\n"],
      go: ["go.mod", "module example.com/api\nrequire example.com/lib v1.2.3\n"],
      rust: ["Cargo.toml", '[dependencies]\nserde = "1.0.210"\n'],
      ruby: ["Gemfile", 'source "https://rubygems.org"\ngem "rack", "3.0.0"\n'],
      java: [
        "pom.xml",
        "<project><dependencies><dependency><groupId>com.google.guava</groupId><artifactId>guava</artifactId><version>32.1.3-jre</version></dependency></dependencies></project>\n",
      ],
      docker: ["Dockerfile", "FROM node:24-slim\n"],
      compose: ["compose.yaml", "services:\n  web:\n    image: nginx:1.27\n"],
      "github-actions": ["ci.yml", "steps:\n  - uses: actions/checkout@v5\n"],
      circleci: ["config.yml", "orbs:\n  node: circleci/node@7.2.0\n"],
      helm: ["Chart.yaml", "dependencies:\n  - name: redis\n    version: 20.6.3\n"],
      kubernetes: ["deployment.yaml", "image: nginx:1.27\n"],
      kustomize: ["kustomization.yaml", "images:\n  - name: alpine\n    newTag: 3.19\n"],
      terraform: [
        "main.tf",
        'module "vpc" {\n source = "terraform-aws-modules/vpc/aws"\n version = "5.1.0"\n}\n',
      ],
    };
    providers().forEach((provider) => {
      const fixture = fixtures[provider.language];
      if (!fixture) return;
      const [file, content] = fixture;
      const path = join(tmpDir, file);
      writeFileSync(path, content);
      const parsed = definitions[provider.language].parseManifest(path, content);
      assert.deepStrictEqual(parsed, provider.readManifest(path));
    });
  });

  test("manager metadata preserves target defaults and real lockfiles", () => {
    const managers = providerConstants.BUILTIN_MANAGERS;
    assert.ok(managers, "built-in manager definitions must be registered");
    assert.deepStrictEqual(managers.pnpm, {
      provider: "nodejs",
      defaultFiles: ["package.json"],
      lockfileRequired: true,
      lockfiles: ["pnpm-lock.yaml"],
    });
    assert.deepStrictEqual(managers.uv, {
      provider: "python",
      defaultFiles: ["pyproject.toml"],
      lockfileRequired: true,
      lockfiles: ["uv.lock"],
    });
    Object.entries(managers).forEach(([manager, definition]) => {
      assert.deepStrictEqual(DEFAULT_MANAGER_FILES[manager], definition.defaultFiles);
      assert.deepStrictEqual(STANDARD_LOCKFILES[manager], definition.lockfiles);
    });
  });

  test("Pip and Conda require explicit lockfile policies while infrastructure is exempt", () => {
    const managers = providerConstants.BUILTIN_MANAGERS;
    assert.ok(managers, "built-in manager definitions must be registered");
    assert.strictEqual(managers.pip.lockfileRequired, true);
    assert.strictEqual(managers.conda.lockfileRequired, true);
    const infrastructure = [
      "circleci",
      "compose",
      "docker",
      "github-actions",
      "helm",
      "kubernetes",
      "kustomize",
      "terraform",
    ];
    infrastructure.forEach((manager) =>
      assert.strictEqual(managers[manager].lockfileRequired, false),
    );
  });

  test("providers without latest resolution fail before registry lookup", async () => {
    const unsupportedProviders = providers().filter(
      (provider) => !provider.capabilities.supportsLatestResolution,
    );
    assert.strictEqual(unsupportedProviders.length, 6);

    for (const provider of unsupportedProviders) {
      await assertRejects(provider.getLatestVersion("example"), "requires explicit version pins");
    }
  });

  test("exact-version providers ignore semver level gates", () => {
    const exactProviders = providers().filter(
      (provider) => provider.capabilities.versionStrategy === "exact",
    );

    exactProviders.forEach((provider) => {
      const isAllowed = isWithinLevel("v1", "v9", "patch", provider.capabilities.versionStrategy);
      assert.strictEqual(isAllowed, true);
    });
  });

  test("text providers can write their own parsed manifest without changing files", () => {
    const cases = [
      {
        provider: new JavaProvider({ packageManager: "gradle" }),
        file: "build.gradle.kts",
        content: 'implementation("g:a:1")\ntestImplementation("g:a:2")\n',
      },
      {
        provider: new DockerProvider(),
        file: "Dockerfile",
        content: "FROM node:24-slim\nFROM alpine:${ALPINE_VERSION}\n",
      },
      {
        provider: new GitHubActionsProvider(),
        file: "ci.yml",
        content: "steps:\n  - uses: actions/checkout@v5\n  - uses: ./local\n",
      },
      {
        provider: new RustProvider({ isTesting: true }),
        file: "Cargo.toml",
        content: '[dependencies]\nserde = "1.0.210"\nlocal = { path = "../local" }\n',
      },
    ];

    cases.forEach(({ provider, file, content }) => {
      const filePath = join(tmpDir, file);
      writeFileSync(filePath, content);

      const manifest = provider.readManifest(filePath);
      provider.writeManifest(filePath, manifest);

      assert.strictEqual(readFileSync(filePath, "utf8"), content);
    });
  });
});
