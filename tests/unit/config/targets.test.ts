import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { assertMatches, assertThrows, match } from "../../helpers/assertions";
import { expandTargets, normalizeConfigShape } from "../../../src/config";

const usesManagerScopedInfrastructureManifestDefaultsExpected = {
  targets: [
    { manager: "circleci", mode: "verbose", codependencies: [{ "circleci/node": "7.2.0" }] },
    { manager: "kubernetes", mode: "verbose", codependencies: [{ nginx: "1.27.1" }] },
    { manager: "kustomize", mode: "verbose", codependencies: [{ nginx: "1.27.1" }] },
    { manager: "terraform", mode: "verbose", codependencies: [{ "hashicorp/aws": "5.31.0" }] },
  ],
};

test("normalizes named manifest config for the existing target runner", () => {
  const config = {
    config: {
      web: {
        name: "@project/web",
        path: "packages/web/package.json",
        manager: "pnpm",
        mode: "precise",
      },
    },
  };

  assert.deepStrictEqual(normalizeConfigShape(config, "/repo"), {
    targets: [
      {
        files: ["packages/web/package.json"],
        manager: "pnpm",
        mode: "precise",
        rootDir: "/repo",
      },
    ],
  });
  assert.deepStrictEqual(normalizeConfigShape(config), {
    targets: [
      {
        files: ["packages/web/package.json"],
        manager: "pnpm",
        mode: "precise",
      },
    ],
  });
});

// eslint-disable-next-line max-lines-per-function -- Suite registration is declarative; test callbacks remain checked.
describe("expandTargets", () => {
  test("routes Compose to its four root manifest defaults", () => {
    const [target] = expandTargets({
      targets: [{ manager: "compose", mode: "verbose", codependencies: [{ nginx: "1.27" }] }],
    });
    assert.strictEqual(target.language, "compose");
    assert.deepStrictEqual(target.files, [
      "compose.yaml",
      "compose.yml",
      "docker-compose.yaml",
      "docker-compose.yml",
    ]);
  });
  test("keeps legacy flat options as one target", () => {
    const options = {
      language: "nodejs" as const,
      files: ["package.json"],
      mode: "precise" as const,
    };

    assert.deepStrictEqual(expandTargets(options), [options]);
  });

  test("maps manager policies to independent provider runs", () => {
    const targets = expandTargets({
      update: true,
      targets: [
        {
          manager: "bun",
          files: ["package.json"],
          codependencies: ["typescript"],
        },
        {
          manager: "github-actions",
          files: [".github/workflows/*.yml"],
          mode: "precise",
        },
      ],
    });

    assertMatches(targets, [
      match.objectContaining({
        language: "nodejs",
        packageManager: "bun",
        files: ["package.json"],
        codependencies: ["typescript"],
        update: true,
      }),
      match.objectContaining({
        language: "github-actions",
        packageManager: "github-actions",
        files: [".github/workflows/*.yml"],
        mode: "precise",
        update: true,
      }),
    ]);
  });

  test("runs only explicitly selected managers", () => {
    const targets = expandTargets({
      target: ["go"],
      targets: [
        { manager: "bun", mode: "precise" },
        { manager: "go", mode: "precise" },
      ],
    });

    assertMatches(targets, [
      match.objectContaining({
        packageManager: "go",
      }),
    ]);
  });

  test("rejects unknown configured target selections", () => {
    assertThrows(
      () =>
        expandTargets({
          target: ["services"],
          targets: [{ manager: "go", mode: "precise" }],
        }),
      "Unknown target manager(s): services",
    );
  });

  test("rejects target selection without named configuration targets", () => {
    assertThrows(
      () =>
        expandTargets({
          target: ["services"],
          language: "go",
          mode: "precise",
        }),
      "Unknown target manager(s): services",
    );
  });

  test("uses manager-scoped Python manifest defaults", () => {
    const targets = expandTargets({
      targets: [
        { manager: "pip", mode: "precise" },
        { manager: "pipenv", mode: "precise" },
        { manager: "poetry", mode: "precise" },
        { manager: "uv", mode: "precise" },
        { manager: "conda", mode: "precise" },
      ],
    });

    assert.deepStrictEqual(
      targets.map(({ files }) => files),
      [
        ["requirements.txt"],
        ["Pipfile"],
        ["pyproject.toml"],
        ["pyproject.toml"],
        ["environment.yml", "environment.yaml"],
      ],
    );
  });

  test("uses manager-scoped Helm manifest defaults", () => {
    const targets = expandTargets({
      targets: [{ manager: "helm", mode: "verbose", codependencies: [{ redis: "20.6.3" }] }],
    });

    assertMatches(targets, [
      match.objectContaining({
        language: "helm",
        packageManager: "helm",
        files: [
          "Chart.yaml",
          "**/Chart.yaml",
          "values.yaml",
          "values.yml",
          "**/values.yaml",
          "**/values.yml",
        ],
      }),
    ]);
  });

  test("uses manager-scoped infrastructure manifest defaults", () => {
    const targets = expandTargets(usesManagerScopedInfrastructureManifestDefaultsExpected);

    assertMatches(targets, [
      match.objectContaining({
        files: [".circleci/config.yml", ".circleci/config.yaml"],
        language: "circleci",
        packageManager: "circleci",
      }),
      match.objectContaining({
        files: [
          "k8s/**/*.yaml",
          "k8s/**/*.yml",
          "kubernetes/**/*.yaml",
          "kubernetes/**/*.yml",
          "manifests/**/*.yaml",
          "manifests/**/*.yml",
        ],
        language: "kubernetes",
        packageManager: "kubernetes",
      }),
      match.objectContaining({
        files: [
          "kustomization.yaml",
          "kustomization.yml",
          "**/kustomization.yaml",
          "**/kustomization.yml",
        ],
        language: "kustomize",
        packageManager: "kustomize",
      }),
      match.objectContaining({
        files: ["*.tf", "**/*.tf"],
        language: "terraform",
        packageManager: "terraform",
      }),
    ]);
  });

  test("inherits shared scope options and allows target overrides", () => {
    const targets = expandTargets({
      rootDir: "/repo",
      ignore: ["**/generated/**"],
      targets: [
        { manager: "go", mode: "precise" },
        {
          manager: "bun",
          mode: "precise",
          rootDir: "/repo/frontend",
          ignore: ["**/.cache/**"],
        },
      ],
    });

    assertMatches(targets, [
      match.objectContaining({
        packageManager: "go",
        rootDir: "/repo",
        ignore: ["**/generated/**"],
      }),
      match.objectContaining({
        packageManager: "bun",
        rootDir: "/repo/frontend",
        ignore: ["**/.cache/**"],
      }),
    ]);
  });

  test("inherits shared lockfile enforcement and allows target opt-out", () => {
    const targets = expandTargets({
      lockfile: true,
      targets: [
        { manager: "bun", mode: "precise" },
        { manager: "go", lockfile: false, mode: "precise" },
      ],
    });

    assert.deepStrictEqual(
      targets.map(({ lockfile }) => lockfile),
      [true, false],
    );
  });
});
