import { test, describe, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import { assertThrows } from "../../helpers/assertions";
import { loadConfig, validateConfig } from "../../../src/config";
import { writeFileSync, mkdirSync, rmSync } from "fs";
import { join, parse } from "path";
import { tmpdir } from "os";

// eslint-disable-next-line max-lines-per-function -- Suite registration is declarative; test callbacks remain checked.
describe("Config Loading", () => {
  const tmpDir = join(
    tmpdir(),
    `codependence-config-test-${Date.now()}-${Math.random().toString(36).slice(2)}`,
  );

  beforeEach(() => {
    rmSync(tmpDir, { recursive: true, force: true });
    mkdirSync(tmpDir, { recursive: true });
  });
  after(() => rmSync(tmpDir, { recursive: true, force: true }));

  // eslint-disable-next-line max-lines-per-function -- Suite registration is declarative; test callbacks remain checked.
  describe("loadConfig", () => {
    test("should load config from .codependencerc file", () => {
      const rcPath = join(tmpDir, ".codependencerc");
      const config = {
        codependencies: ["lodash", "axios"],
        permissive: true,
      };

      writeFileSync(rcPath, JSON.stringify(config));

      const result = loadConfig(rcPath);

      assert.notStrictEqual(result, null);
      assert.deepStrictEqual(result?.config, config);
      assert.strictEqual(result?.filepath, rcPath);
    });

    test("should load config from package.json codependence field", () => {
      const pkgPath = join(tmpDir, "package.json");
      const pkg = {
        name: "test",
        codependence: {
          codependencies: ["react", "vue"],
        },
      };

      writeFileSync(pkgPath, JSON.stringify(pkg));

      const result = loadConfig(pkgPath);

      assert.notStrictEqual(result, null);
      assert.deepStrictEqual(result?.config, pkg.codependence);
      assert.strictEqual(result?.filepath, pkgPath);
    });

    test("should load a config referenced by package.json", () => {
      const pkgPath = join(tmpDir, "package.json");
      const configPath = join(tmpDir, "codependence.json");
      const config = { config: { web: { path: "package.json", manager: "pnpm" } } };

      writeFileSync(pkgPath, JSON.stringify({ codependence: "./codependence.json" }));
      writeFileSync(configPath, JSON.stringify(config));

      const result = loadConfig(pkgPath);

      assert.deepStrictEqual(result?.config, config);
      assert.strictEqual(result?.filepath, configPath);
    });

    test("should not ignore a broken package.json config reference", () => {
      const pkgPath = join(tmpDir, "package.json");
      const rcPath = join(tmpDir, ".codependencerc");

      writeFileSync(pkgPath, JSON.stringify({ codependence: "./missing.json" }));
      writeFileSync(rcPath, JSON.stringify({ permissive: true }));

      assertThrows(
        () => loadConfig(undefined, tmpDir),
        "referenced config does not exist: ./missing.json",
      );
    });

    test("should return null if file not found", () => {
      const result = loadConfig(join(tmpDir, "nonexistent.json"));

      assert.strictEqual(result, null);
    });

    test("should throw on JSON parse error for explicit config", () => {
      const badPath = join(tmpDir, "bad.json");
      writeFileSync(badPath, "{ invalid json");

      assertThrows(() => loadConfig(badPath), "Failed to load config");
    });

    test("should search for config if no path provided", () => {
      writeFileSync(join(tmpDir, ".codependencerc"), JSON.stringify({}));

      const result = loadConfig(undefined, tmpDir);

      assert.notStrictEqual(result, null);
      assert.strictEqual(result?.filepath, join(tmpDir, ".codependencerc"));
    });

    test("should return null for package.json without codependence field", () => {
      const pkgPath = join(tmpDir, "package.json");
      const pkg = {
        name: "minimal",
        version: "1.0.0",
      };

      writeFileSync(pkgPath, JSON.stringify(pkg));

      const result = loadConfig(pkgPath);

      assert.strictEqual(result, null);
    });

    test("should load empty codependence object", () => {
      const pkgPath = join(tmpDir, "package.json");
      const pkg = {
        name: "test",
        codependence: {},
      };

      writeFileSync(pkgPath, JSON.stringify(pkg));

      const result = loadConfig(pkgPath);

      assert.notStrictEqual(result, null);
      assert.deepStrictEqual(result?.config, {});
      assert.strictEqual(result?.filepath, pkgPath);
    });

    test("should load from .codependencerc.json", () => {
      const rcPath = join(tmpDir, ".codependencerc.json");
      const config = { permissive: true };

      writeFileSync(rcPath, JSON.stringify(config));

      const result = loadConfig(rcPath);

      assert.notStrictEqual(result, null);
      assert.deepStrictEqual(result?.config, config);
    });

    test("should load from .codependencerc.yaml", () => {
      const rcPath = join(tmpDir, ".codependencerc.yaml");
      writeFileSync(
        rcPath,
        [
          "codependencies:",
          "  - lodash",
          "  - react: 18.2.0",
          "permissive: false",
          "mode: verbose",
        ].join("\n"),
      );

      const result = loadConfig(rcPath);

      assert.notStrictEqual(result, null);
      assert.deepStrictEqual(result?.config, {
        codependencies: ["lodash", { react: "18.2.0" }],
        permissive: false,
        mode: "verbose",
      });
    });

    test("YAML keeps colons in Java coordinates and separates version pins", () => {
      const rcPath = join(tmpDir, ".codependencerc.yaml");
      const config = [
        "targets:",
        "  - manager: maven",
        "    mode: precise",
        "    codependencies:",
        "      - g:a",
        '      - g:b: "2"',
        '      - { g:c: "3" }',
        "  - manager: gradle",
        '    codependencies: [g:a, g:b: "2", {"g:c":"3"}]',
      ];
      writeFileSync(rcPath, config.join("\n"));
      const codependencies = ["g:a", { "g:b": "2" }, { "g:c": "3" }];
      assert.deepEqual(loadConfig(rcPath)?.config.targets, [
        { manager: "maven", mode: "precise", codependencies },
        { manager: "gradle", codependencies },
      ]);
    });

    test("should load JSON syntax from a YAML config file", () => {
      const rcPath = join(tmpDir, ".codependencerc.yaml");
      const config = { config: { api: { path: "go.mod", manager: "go" } } };

      writeFileSync(rcPath, JSON.stringify(config));

      assert.deepStrictEqual(loadConfig(rcPath)?.config, config);
    });

    test("should load unindented YAML block arrays", () => {
      const rcPath = join(tmpDir, ".codependencerc.yaml");
      writeFileSync(
        rcPath,
        ["codependencies:", "- lodash", "- react: 18.2.0", "permissive: false"].join("\n"),
      );

      const result = loadConfig(rcPath);

      assert.deepStrictEqual(result?.config, {
        codependencies: ["lodash", { react: "18.2.0" }],
        permissive: false,
      });
    });

    test("should load multiline YAML manager targets", () => {
      const rcPath = join(tmpDir, ".codependencerc.yml");
      writeFileSync(
        rcPath,
        [
          "targets:",
          "  - manager: bun",
          "    files:",
          "      - package.json",
          "    codependencies:",
          "      - typescript",
          "  - manager: github-actions",
          "    files:",
          "      - .github/workflows/*.yml",
          "    mode: precise",
          "update: true",
        ].join("\n"),
      );

      const result = loadConfig(rcPath);

      assert.deepStrictEqual(result?.config, {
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
        update: true,
      });
      assert.deepStrictEqual(validateConfig(result?.config), {
        valid: true,
        errors: [],
      });
    });

    test("should load YAML objects after bare array markers", () => {
      const rcPath = join(tmpDir, ".codependencerc.yml");
      writeFileSync(
        rcPath,
        [
          "targets:",
          "  -",
          "    manager: bun",
          "    files:",
          "      - package.json",
          "update: true",
        ].join("\n"),
      );

      const result = loadConfig(rcPath);

      assert.deepStrictEqual(result?.config, {
        targets: [{ manager: "bun", files: ["package.json"] }],
        update: true,
      });
    });

    test("should reject malformed YAML array object fields", () => {
      const rcPath = join(tmpDir, ".codependencerc.yml");
      writeFileSync(rcPath, ["targets:", "  - manager: bun", "    invalid"].join("\n"));

      assertThrows(() => loadConfig(rcPath), "Failed to load config");
    });

    test("should load bare YAML keys as null", () => {
      const rcPath = join(tmpDir, ".codependencerc.yaml");
      writeFileSync(rcPath, ["codependencies:", "permissive: true"].join("\n"));

      const result = loadConfig(rcPath);

      assert.deepStrictEqual(result?.config, {
        codependencies: null,
        permissive: true,
      });
    });

    test("should load inline YAML values for the config API", () => {
      const rcPath = join(tmpDir, ".codependencerc.yml");
      writeFileSync(
        rcPath,
        [
          'codependencies: ["lodash", { react: "18.2.0" }]',
          'files: ["package.json", "packages/*/package.json"]',
          'ignore: ["**/node_modules/**"]',
          "level: minor",
        ].join("\n"),
      );

      const result = loadConfig(rcPath);

      assert.deepStrictEqual(result?.config, {
        codependencies: ["lodash", { react: "18.2.0" }],
        files: ["package.json", "packages/*/package.json"],
        ignore: ["**/node_modules/**"],
        level: "minor",
      });
    });

    test("should load implicit mappings from inline YAML arrays", () => {
      const rcPath = join(tmpDir, ".codependencerc.yml");
      writeFileSync(rcPath, "codependencies: [react: 18.2.0]");

      const result = loadConfig(rcPath);

      assert.deepStrictEqual(result?.config, {
        codependencies: [{ react: "18.2.0" }],
      });
    });

    test("should preserve multi-key inline YAML objects for validation", () => {
      const rcPath = join(tmpDir, ".codependencerc.yml");
      writeFileSync(rcPath, "codependencies: [{ lodash: 4.17.21, react: 18.2.0 }]");

      const result = loadConfig(rcPath);

      assert.deepStrictEqual(result?.config, {
        codependencies: [{ lodash: "4.17.21", react: "18.2.0" }],
      });
    });

    test("should strip separated YAML comments and preserve inline hashes", () => {
      const rcPath = join(tmpDir, ".codependencerc.yml");
      writeFileSync(
        rcPath,
        [
          "# full-line comment",
          "codependencies:",
          "  - lodash # pinned by policy",
          "  - left#right",
          "permissive: false # use explicit policies",
        ].join("\n"),
      );

      const result = loadConfig(rcPath);

      assert.deepStrictEqual(result?.config, {
        codependencies: ["lodash", "left#right"],
        permissive: false,
      });
    });

    test("should preserve invalid JSON escapes in double quoted YAML scalars", () => {
      const rcPath = join(tmpDir, ".codependencerc.yml");
      writeFileSync(rcPath, ['rootDir: "bad \\q path"', "permissive: true"].join("\n"));

      const result = loadConfig(rcPath);

      assert.deepStrictEqual(result?.config, {
        rootDir: "bad \\q path",
        permissive: true,
      });
    });
  });

  // eslint-disable-next-line max-lines-per-function -- Suite registration is declarative; test callbacks remain checked.
  describe("searchForConfig behavior", () => {
    test("should find .codependencerc in current directory", () => {
      writeFileSync(join(tmpDir, ".codependencerc"), JSON.stringify({}));

      const result = loadConfig(undefined, tmpDir);

      assert.notStrictEqual(result, null);
      assert.strictEqual(result?.filepath, join(tmpDir, ".codependencerc"));
    });

    test("should find .codependencerc.json in current directory", () => {
      writeFileSync(join(tmpDir, ".codependencerc.json"), JSON.stringify({}));

      const result = loadConfig(undefined, tmpDir);

      assert.strictEqual(result?.filepath, join(tmpDir, ".codependencerc.json"));
    });

    test("should find legacy yaml rc files in current directory", () => {
      writeFileSync(join(tmpDir, ".codependencerc.yml"), "codependencies:\n  - lodash\n");

      const result = loadConfig(undefined, tmpDir);

      assert.strictEqual(result?.filepath, join(tmpDir, ".codependencerc.yml"));
      assert.deepStrictEqual(result?.config, { codependencies: ["lodash"] });
    });

    test("should find package.json with codependence field", () => {
      const pkg = {
        name: "test",
        codependence: { codependencies: [] },
      };
      writeFileSync(join(tmpDir, "package.json"), JSON.stringify(pkg));

      const result = loadConfig(undefined, tmpDir);

      assert.strictEqual(result?.filepath, join(tmpDir, "package.json"));
    });

    test("should skip a package without a codependence field and find the parent config", () => {
      const pkg = { name: "test" };
      const child = join(tmpDir, "child");
      mkdirSync(child);
      writeFileSync(join(child, "package.json"), JSON.stringify(pkg));
      const parentConfig = join(tmpDir, ".codependencerc");
      writeFileSync(parentConfig, "{}");

      const result = loadConfig(undefined, child);

      assert.strictEqual(result?.filepath, parentConfig);
    });

    test("should return null at the filesystem root", () => {
      const { root } = parse(tmpDir);
      const result = loadConfig(undefined, root);

      assert.strictEqual(result, null);
    });

    test("should prioritize .codependencerc over .codependencerc.json", () => {
      writeFileSync(join(tmpDir, ".codependencerc"), JSON.stringify({}));
      writeFileSync(join(tmpDir, ".codependencerc.json"), JSON.stringify({}));

      const result = loadConfig(undefined, tmpDir);

      assert.strictEqual(result?.filepath, join(tmpDir, ".codependencerc"));
    });

    test("should prioritize package.json over .codependencerc", () => {
      writeFileSync(join(tmpDir, ".codependencerc"), "{ invalid json");
      const pkg = { name: "test", codependence: {} };
      writeFileSync(join(tmpDir, "package.json"), JSON.stringify(pkg));

      const result = loadConfig(undefined, tmpDir);

      assert.strictEqual(result?.filepath, join(tmpDir, "package.json"));
    });

    test("should search parent directories", () => {
      const nestedDir = join(tmpDir, "nested", "deeper");
      mkdirSync(nestedDir, { recursive: true });

      writeFileSync(join(tmpDir, ".codependencerc"), JSON.stringify({}));

      const result = loadConfig(undefined, nestedDir);

      assert.strictEqual(result?.filepath, join(tmpDir, ".codependencerc"));
    });

    test("should throw for malformed package.json during config search", () => {
      writeFileSync(join(tmpDir, "package.json"), "{ invalid json");

      assertThrows(() => loadConfig(undefined, tmpDir), "package.json is not valid JSON");
    });

    test("should throw for malformed discovered rc files instead of falling back", () => {
      writeFileSync(join(tmpDir, ".codependencerc"), "{ invalid json");
      writeFileSync(join(tmpDir, "package.json"), JSON.stringify({ name: "test" }));

      assertThrows(() => loadConfig(undefined, tmpDir), "Failed to load config");
    });
  });

  describe("Edge cases and error handling", () => {
    test("should handle config with large arrays", () => {
      const rcPath = join(tmpDir, ".codependencerc");
      const largeDeps = Array.from({ length: 1000 }, (_, i) => `package-${i}`);
      const config = { codependencies: largeDeps };

      writeFileSync(rcPath, JSON.stringify(config));

      const result = loadConfig(rcPath);

      assert.strictEqual(result?.config?.codependencies?.length, 1000);
    });

    test("should handle config with special characters", () => {
      const rcPath = join(tmpDir, ".codependencerc");
      const config = {
        codependencies: ["@scope/package", "lodash-es"],
        rootDir: "/path/with/spaces and (parens)",
      };

      writeFileSync(rcPath, JSON.stringify(config));

      const result = loadConfig(rcPath);

      assert.deepStrictEqual(result?.config, config);
    });

    test("should throw for empty file", () => {
      const rcPath = join(tmpDir, ".codependencerc");
      writeFileSync(rcPath, "");

      assertThrows(() => loadConfig(rcPath), "Failed to load config");
    });

    test("should throw for file with only whitespace", () => {
      const rcPath = join(tmpDir, ".codependencerc");
      writeFileSync(rcPath, "   \n  \t  ");

      assertThrows(() => loadConfig(rcPath), "Failed to load config");
    });
  });
});
