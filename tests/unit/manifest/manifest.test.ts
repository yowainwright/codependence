import { after, beforeEach, mock, test } from "node:test";
import assert from "node:assert/strict";
import {
  assertCalledWith,
  assertRejects,
  match,
  assertTextExcludes,
} from "../../helpers/assertions";
import fs from "node:fs";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "node:os";
import { dirname, join } from "path";
import { logger } from "../../../src/observability";
import { DockerProvider } from "../../../src/providers/docker";
import { GitHubActionsProvider } from "../../../src/providers/github-actions";
import { NodeJSProvider } from "../../../src/providers/nodejs";
import { versionCache, requestDeduplicator } from "../../../src/manifest";
import * as manifest from "../../../src/manifest";
import { Prompt } from "../../../src/dx";
import { configureBinaryHost } from "../../../src/cli/utils";

const constructJsonWithAllDependencyTypesJson = {
  name: "foo",
  version: "1.0.0",
  dependencies: { dep1: "1.0.0", dep2: "1.0.0" },
  devDependencies: { dev1: "1.0.0", dev2: "1.0.0" },
  peerDependencies: { peer1: "1.0.0", peer2: "1.0.0" },
  path: "./test",
};

const constructJsonWithAllDependencyTypesDepsToUpdate = {
  depList: [
    { name: "dep1", expected: "2.0.0", actual: "1.0.0", exact: "2.0.0" },
    { name: "dep2", expected: "2.0.0", actual: "1.0.0", exact: "2.0.0" },
  ],
  devDepList: [
    { name: "dev1", expected: "2.0.0", actual: "1.0.0", exact: "2.0.0" },
    { name: "dev2", expected: "2.0.0", actual: "1.0.0", exact: "2.0.0" },
  ],
  peerDepList: [
    { name: "peer1", expected: "2.0.0", actual: "1.0.0", exact: "2.0.0" },
    { name: "peer2", expected: "2.0.0", actual: "1.0.0", exact: "2.0.0" },
  ],
};

const constructJsonWithAllDependencyTypesExpected = {
  name: "foo",
  path: "./test",
  version: "1.0.0",
  dependencies: {
    dep1: "2.0.0",
    dep2: "2.0.0",
  },
  devDependencies: {
    dev1: "2.0.0",
    dev2: "2.0.0",
  },
  peerDependencies: {
    peer1: "2.0.0",
    peer2: "2.0.0",
  },
};

const checkFilesSkipsInteractivePromptWhenNothingNeedsUpdatingExpected = {
  name: "interactive-no-diffs",
  version: "1.0.0",
  dependencies: {
    lodash: "1.0.0",
  },
};

const checkFilesAppliesProviderBackedManifestUpdatesExpected = {
  name: "provider-update",
  version: "1.0.0",
  dependencies: {
    lodash: "4.17.0",
  },
};

const checkFilesLogsManifestWritesInTestingUpdateModeExpected = {
  name: "provider-update-testing",
  version: "1.0.0",
  dependencies: {
    lodash: "4.17.0",
  },
};

const checkFilesUpdatesHelmChartDependencyPinsExpected = `apiVersion: v2
name: web
version: 1.0.0
dependencies:
  - name: redis
    version: 20.6.3
    repository: https://charts.bitnami.com/bitnami
`;

const tempDirectories = new Set<string>();

const createTestDirectory = (): string => {
  const directory = mkdtempSync(join(tmpdir(), "codependence-"));
  tempDirectories.add(directory);
  return directory;
};

after(() => {
  tempDirectories.forEach((directory) => {
    rmSync(directory, { recursive: true, force: true });
  });
});

beforeEach(() => {
  versionCache.clear();
  requestDeduplicator.clear();
});

const {
  constructVersionMap,
  constructVersionTypes,
  constructDepsToUpdateList,
  constructDeps,
  constructJson,
  buildUpdateLists,
  checkFiles,
  filterSelectedDeps,
} = manifest;

test("buildUpdateLists => compares repeated versions in every dependency section", () => {
  const versionMap = {
    runtime: "2.0.0",
    development: "2.0.0",
    peer: "2.0.0",
    optional: "2.0.0",
  };
  const result = buildUpdateLists(
    versionMap,
    {
      dependencies: { runtime: "2.0.0" },
      devDependencies: { development: "2.0.0" },
      peerDependencies: { peer: "2.0.0" },
      optionalDependencies: { optional: "2.0.0" },
      dependencyVersions: {
        runtime: ["1.0.0", "2.0.0"],
        development: ["1.0.0", "2.0.0"],
        peer: ["1.0.0", "2.0.0"],
        optional: ["1.0.0", "2.0.0"],
      },
    },
    {},
  );

  assert.deepStrictEqual(
    result.depList.map(({ name }) => name),
    ["runtime"],
  );
  assert.deepStrictEqual(
    result.devDepList.map(({ name }) => name),
    ["development"],
  );
  assert.deepStrictEqual(
    result.peerDepList.map(({ name }) => name),
    ["peer"],
  );
  assert.deepStrictEqual(
    result.optionalDepList.map(({ name }) => name),
    ["optional"],
  );
});

test("buildUpdateLists => compares each resolved Docker tag family", () => {
  const result = buildUpdateLists(
    { node: "24-slim" },
    {
      dependencies: { node: "20-slim" },
      dependencyVersions: { node: ["20-slim", "20-alpine"] },
      resolvedDependencyVersions: {
        node: {
          "20-slim": "24-slim",
          "20-alpine": "24-alpine",
        },
      },
    },
    { versionStrategy: "exact" },
    ["node"],
  );

  assert.deepStrictEqual(result.depList, [
    { name: "node", actual: "20-slim", exact: "24-slim", expected: "24-slim" },
    { name: "node", actual: "20-alpine", exact: "24-alpine", expected: "24-alpine" },
  ]);
});

test("constructVersionMap => pass", async () => {
  const exec = mock.fn(() => ({
    stdout: "4.0.0",
    stderr: "",
  })) as any;
  const validate = mock.fn(() => ({
    validForNewPackages: true,
    validForOldPackages: true,
    errors: [],
  }));
  const result = await constructVersionMap({
    codependencies: ["lodash"],
    exec,
    validate,
  });
  assert.deepStrictEqual(result, { lodash: "4.0.0" });
});

test("constructVersionMap => with object in codependencies", async () => {
  const exec = mock.fn(() => ({
    stdout: "4.0.0",
    stderr: "",
  })) as any;
  const validate = mock.fn(() => ({
    validForNewPackages: true,
    validForOldPackages: true,
    errors: [],
  }));
  const result = await constructVersionMap({
    codependencies: [{ lodash: "4.0.0" }],
    exec,
    validate,
  });
  assert.deepStrictEqual(result, { lodash: "4.0.0" });
});

test("constructVersionMap => with yarnConfig", async () => {
  const exec = mock.fn(() => ({
    stdout: '{"version":"4.0.0"}',
    stderr: "",
  })) as any;
  const validate = mock.fn(() => ({
    validForNewPackages: true,
    validForOldPackages: true,
    errors: [],
  }));
  const result = await constructVersionMap({
    codependencies: ["lodash"],
    exec,
    yarnConfig: true,
    validate,
  });
  assert.deepStrictEqual(result, { lodash: "4.0.0" });
});

test("constructVersionMap => fail", async () => {
  const exec = mock.fn(() => ({
    stdout: "",
    stderr: "",
  })) as any;
  const validate = mock.fn(() => ({
    validForNewPackages: false,
    validForOldPackages: true,
    errors: ["foo-bop", "foo-beep"],
  }));
  const result = await constructVersionMap({
    codependencies: ["lodash"],
    exec,
    isTesting: true,
    validate,
    noCache: true,
  });
  assert.deepStrictEqual(result, {});
});

test("constructVersionMap => with invalid item type", async () => {
  const exec = mock.fn(() => ({
    stdout: "4.0.0",
    stderr: "",
  })) as any;
  const validate = mock.fn(() => ({
    validForNewPackages: true,
    validForOldPackages: true,
    errors: [],
  }));
  const result = await constructVersionMap({
    codependencies: ["lodash with space"],
    exec,
    isTesting: true,
    validate,
  });
  assert.deepStrictEqual(result, {});
});

test("constructVersionMap => returns cached versions and reports progress", async () => {
  versionCache.set("npm:lodash", "4.17.21");

  const exec = mock.fn();
  const validate = mock.fn(() => ({
    validForNewPackages: true,
    validForOldPackages: true,
    errors: [],
  }));
  const onProgress = mock.fn();

  const result = await constructVersionMap({
    codependencies: ["lodash"],
    exec,
    validate,
    onProgress,
  });

  assert.deepStrictEqual(result, { lodash: "4.17.21" });
  assert.strictEqual(exec.mock.callCount(), 0);
  assertCalledWith(onProgress, 1, 1, "lodash");
});

test("constructVersionMap => logs resolver errors in debug mode", async () => {
  const debugSpy = mock.method(logger, "debug", () => {});
  const errorSpy = mock.method(logger, "error", () => {});
  const validate = mock.fn(() => ({
    validForNewPackages: true,
    validForOldPackages: true,
    errors: [],
  }));

  const result = await constructVersionMap({
    codependencies: ["lodash"],
    debug: true,
    isTesting: true,
    noCache: true,
    validate,
    resolveVersion: () => {
      return Promise.reject(new Error("ENOTFOUND registry.npmjs.org"));
    },
  });

  assert.deepStrictEqual(result, {});
  assertCalledWith(debugSpy, "ENOTFOUND registry.npmjs.org");
  assert.ok(errorSpy.mock.callCount() > 0);

  debugSpy.mock.restore();
  errorSpy.mock.restore();
});

test("constructVersionMap => logs validation-style resolver errors directly", async () => {
  const errorSpy = mock.method(logger, "error", () => {});
  const validate = mock.fn(() => ({
    validForNewPackages: true,
    validForOldPackages: true,
    errors: [],
  }));

  const result = await constructVersionMap({
    codependencies: ["lodash"],
    isTesting: true,
    noCache: true,
    validate,
    resolveVersion: () => {
      return Promise.reject(new Error("Invalid package metadata"));
    },
  });

  assert.deepStrictEqual(result, {});
  assertCalledWith(errorSpy, "Invalid package metadata");

  errorSpy.mock.restore();
});

test("constructVersionTypes => with ^", () => {
  const result = constructVersionTypes("^1.2.3");
  assert.deepStrictEqual(result, {
    bumpCharacter: "^",
    bumpVersion: "^1.2.3",
    exactVersion: "1.2.3",
  });
});

test("constructVersionTypes => preserves equality prefix", () => {
  const result = constructVersionTypes("==2.28.0");
  assert.deepStrictEqual(result, {
    bumpCharacter: "==",
    bumpVersion: "==2.28.0",
    exactVersion: "2.28.0",
  });
});

test("constructVersionTypes => does not reuse strict inequality prefix", () => {
  const result = constructVersionTypes("<2.0.0");
  assert.deepStrictEqual(result, {
    bumpCharacter: "",
    bumpVersion: "<2.0.0",
    exactVersion: "2.0.0",
  });
});

test("constructVersionTypes with no specifier", () => {
  const { bumpVersion, exactVersion } = constructVersionTypes("1.2.3");
  assert.deepStrictEqual(bumpVersion, exactVersion);
});

test("constructDepsToUpdateList => returns dep to update list with exact characters", () => {
  const result = constructDepsToUpdateList({ foo: "1.0.0" }, { foo: "2.0.0" });
  assert.deepStrictEqual(result, [
    {
      name: "foo",
      exact: "2.0.0",
      expected: "2.0.0",
      actual: "1.0.0",
    },
  ]);
});

test("constructDepsToUpdateList => returns dep to update list with special characters", () => {
  const result = constructDepsToUpdateList({ foo: "~1.0.0" }, { foo: "2.0.0" });
  assert.deepStrictEqual(result, [
    {
      name: "foo",
      exact: "2.0.0",
      expected: "~2.0.0",
      actual: "~1.0.0",
    },
  ]);
});

test("constructDepsToUpdateList => preserves caret prefix", () => {
  const result = constructDepsToUpdateList({ foo: "^1.0.0" }, { foo: "2.0.0" });
  assert.deepStrictEqual(result, [
    {
      name: "foo",
      exact: "2.0.0",
      expected: "^2.0.0",
      actual: "^1.0.0",
    },
  ]);
});

test("constructDepsToUpdateList => preserves equality prefix once", () => {
  const result = constructDepsToUpdateList({ requests: "==2.28.0" }, { requests: "==2.31.0" });
  assert.deepStrictEqual(result, [
    {
      name: "requests",
      exact: "2.31.0",
      expected: "==2.31.0",
      actual: "==2.28.0",
    },
  ]);
});

test("constructDepsToUpdateList => enforces explicit object target prefix", () => {
  const result = constructDepsToUpdateList({ foo: "1.0.0" }, { foo: "^1.0.0" });
  assert.deepStrictEqual(result, [
    {
      name: "foo",
      exact: "1.0.0",
      expected: "^1.0.0",
      actual: "1.0.0",
    },
  ]);
});

test("constructDepsToUpdateList => updates mismatched prefixes to explicit object target", () => {
  const result = constructDepsToUpdateList({ foo: "~1.0.0" }, { foo: "^1.0.0" });
  assert.deepStrictEqual(result, [
    {
      name: "foo",
      exact: "1.0.0",
      expected: "^1.0.0",
      actual: "~1.0.0",
    },
  ]);
});

test("constructDepsToUpdateList => skips matching explicit object target", () => {
  const result = constructDepsToUpdateList({ foo: "^1.0.0" }, { foo: "^1.0.0" });
  assert.deepStrictEqual(result, []);
});

test("constructDepsToUpdateList => does not preserve strict less-than prefix", () => {
  const result = constructDepsToUpdateList({ foo: "<2.0.0" }, { foo: "3.0.0" });
  assert.deepStrictEqual(result, [
    {
      name: "foo",
      exact: "3.0.0",
      expected: "3.0.0",
      actual: "<2.0.0",
    },
  ]);
});

test("constructDepsToUpdateList => does not preserve strict greater-than prefix", () => {
  const result = constructDepsToUpdateList({ foo: ">2.0.0" }, { foo: "3.0.0" });
  assert.deepStrictEqual(result, [
    {
      name: "foo",
      exact: "3.0.0",
      expected: "3.0.0",
      actual: ">2.0.0",
    },
  ]);
});

test("constructDepsToUpdateList => handles multiple caret prefixes correctly", () => {
  const result = constructDepsToUpdateList({ foo: "^^1.0.0" }, { foo: "2.0.0" });
  assert.deepStrictEqual(result, [
    {
      name: "foo",
      exact: "2.0.0",
      expected: "^2.0.0", // Should only have one ^ character
      actual: "^^1.0.0",
    },
  ]);
});

test("constructDepsToUpdateList => handles multiple tilde prefixes correctly", () => {
  const result = constructDepsToUpdateList({ foo: "~~~1.0.0" }, { foo: "2.0.0" });
  assert.deepStrictEqual(result, [
    {
      name: "foo",
      exact: "2.0.0",
      expected: "~2.0.0", // Should only have one ~ character
      actual: "~~~1.0.0",
    },
  ]);
});

test("constructDepsToUpdateList => handles mixed special characters correctly", () => {
  const result = constructDepsToUpdateList({ foo: "^~^1.0.0" }, { foo: "2.0.0" });
  assert.deepStrictEqual(result, [
    {
      name: "foo",
      exact: "2.0.0",
      expected: "^2.0.0", // Should use the first character (^)
      actual: "^~^1.0.0",
    },
  ]);
});

test("constructPermissiveDepsToUpdateList => updates all deps except codependencies with resolved versions", () => {
  const deps = { lodash: "^4.0.0", express: "~4.18.0", react: "18.0.0" };
  const codependencies = ["react"];
  const versionMap = { lodash: "4.17.21", express: "4.19.0", react: "18.3.0" };
  const result = manifest.constructPermissiveDepsToUpdateList(deps, codependencies, versionMap);

  assert.deepStrictEqual(result, [
    {
      name: "lodash",
      actual: "^4.0.0",
      exact: "4.17.21",
      expected: "^4.17.21",
    },
    {
      name: "express",
      actual: "~4.18.0",
      exact: "4.19.0",
      expected: "~4.19.0",
    },
  ]);
});

test("constructPermissiveDepsToUpdateList => handles empty dependencies", () => {
  const result = manifest.constructPermissiveDepsToUpdateList({}, ["react"], {});
  assert.deepStrictEqual(result, []);
});

test("constructPermissiveDepsToUpdateList => handles no codependencies", () => {
  const deps = { lodash: "^4.0.0", express: "4.18.0" };
  const versionMap = { lodash: "4.17.21", express: "4.19.0" };
  const result = manifest.constructPermissiveDepsToUpdateList(deps, [], versionMap);

  assert.deepStrictEqual(result, [
    {
      name: "lodash",
      actual: "^4.0.0",
      exact: "4.17.21",
      expected: "^4.17.21",
    },
    {
      name: "express",
      actual: "4.18.0",
      exact: "4.19.0",
      expected: "4.19.0",
    },
  ]);
});

test("constructDepsToUpdateList => preserves tilde prefix", () => {
  const result = constructDepsToUpdateList({ foo: "~1.0.0" }, { foo: "2.0.0" });
  assert.deepStrictEqual(result, [
    {
      name: "foo",
      exact: "2.0.0",
      expected: "~2.0.0",
      actual: "~1.0.0",
    },
  ]);
});

test("constructDepsToUpdateList => with empty dependency object", () => {
  const result = constructDepsToUpdateList({}, { foo: "2.0.0" });
  assert.deepStrictEqual(result, []);
});

test("constructDepsToUpdateList => with dependency not in versionMap", () => {
  const result = constructDepsToUpdateList({ bar: "1.0.0" }, { foo: "2.0.0" });
  assert.deepStrictEqual(result, []);
});

test("constructDepsToUpdateList => with same version in versionMap", () => {
  const result = constructDepsToUpdateList({ foo: "2.0.0" }, { foo: "2.0.0" });
  assert.deepStrictEqual(result, []);
});

test("constructVersionTypes => normalizes multiple special characters to a single one", () => {
  const result = constructVersionTypes("^^1.2.3");
  // Should only extract the first ^ as the bumpCharacter and remove all special characters from exactVersion
  assert.deepStrictEqual(result, {
    bumpCharacter: "^",
    bumpVersion: "^^1.2.3",
    exactVersion: "1.2.3",
  });
});

test("constructVersionTypes => normalizes multiple tilde characters to a single one", () => {
  const result = constructVersionTypes("~~~1.2.3");
  assert.deepStrictEqual(result, {
    bumpCharacter: "~",
    bumpVersion: "~~~1.2.3",
    exactVersion: "1.2.3",
  });
});

test("constructVersionTypes => handles mixed special characters correctly", () => {
  const result = constructVersionTypes("^~^1.2.3");
  // Should use the first character as the bumpCharacter
  assert.deepStrictEqual(result, {
    bumpCharacter: "^",
    bumpVersion: "^~^1.2.3",
    exactVersion: "1.2.3",
  });
});

test("constructVersionTypes => handles empty string", () => {
  const result = constructVersionTypes("");
  assert.deepStrictEqual(result, {
    bumpCharacter: "",
    bumpVersion: "",
    exactVersion: "",
  });
});

test("constructVersionTypes => handles version with only special characters", () => {
  const result = constructVersionTypes("^^^");
  assert.deepStrictEqual(result, {
    bumpCharacter: "^",
    bumpVersion: "^^^",
    exactVersion: "",
  });
});

test("constructDeps => with update", () => {
  const json = {
    name: "foo",
    version: "1.0.0",
    dependencies: { bar: "1.0.0" },
    path: "./test",
  };
  const depName = "dependencies";
  const depList = [{ name: "bar", expected: "2.0.0", actual: "1.0.0", exact: "2.0.0" }];
  const result = constructDeps(json, depName, depList);
  assert.deepStrictEqual(result, { bar: "2.0.0" });
});

test("constructDeps => with no deplist", () => {
  const json = {
    name: "foo",
    version: "1.0.0",
    dependencies: { bar: "1.0.0" },
    path: "./test",
  };
  const depName = "dependencies";
  const depList: Array<{
    name: string;
    expected: string;
    actual: string;
    exact: string;
  }> = [];
  const result = constructDeps(json, depName, depList);
  assert.strictEqual(result, json.dependencies);
});

test("constructDeps => with more deps", () => {
  const json = {
    name: "foo",
    version: "1.0.0",
    dependencies: { bar: "1.0.0", biz: "1.0.0" },
    path: "./test",
  };
  const depName = "dependencies";
  const depList = [
    { name: "bar", expected: "2.0.0", actual: "1.0.0", exact: "2.0.0" },
    { name: "biz", expected: "2.0.0", actual: "1.0.0", exact: "2.0.0" },
  ];
  const result = constructDeps(json, depName, depList);
  assert.deepStrictEqual(result, { bar: "2.0.0", biz: "2.0.0" });
});

test("constructDeps => preserves inputs and uses the last update for duplicate names", () => {
  const dependencies = Object.freeze({ bar: "1.0.0", unchanged: "^3.0.0" });
  const json = Object.freeze({ dependencies });
  const depList = [
    { name: "bar", expected: "2.0.0", actual: "1.0.0", exact: "2.0.0" },
    { name: "added", expected: "1.0.0", actual: "", exact: "1.0.0" },
    { name: "bar", expected: "3.0.0", actual: "1.0.0", exact: "3.0.0" },
  ];
  const originalUpdates = structuredClone(depList);
  const result = constructDeps(json, "dependencies", depList);
  assert.deepStrictEqual(result, { bar: "3.0.0", unchanged: "^3.0.0", added: "1.0.0" });
  assert.notStrictEqual(result, dependencies);
  assert.deepStrictEqual(depList, originalUpdates);
});

test("constructDeps => leaves an absent section undefined without updates", () => {
  assert.strictEqual(constructDeps({}, "dependencies", []), undefined);
});

test("constructDeps => creates an absent section when updates exist", () => {
  const depList = [{ name: "bar", expected: "2.0.0", actual: "", exact: "2.0.0" }];
  assert.deepStrictEqual(constructDeps({}, "dependencies", depList), { bar: "2.0.0" });
});

test("constructJson => with updates", () => {
  const json = {
    name: "foo",
    version: "1.0.0",
    dependencies: { bar: "1.0.0", biz: "1.0.0" },
    path: "./test",
  };
  const depsToUpdate = {
    depList: [
      { name: "bar", expected: "2.0.0", actual: "1.0.0", exact: "2.0.0" },
      { name: "biz", expected: "2.0.0", actual: "1.0.0", exact: "2.0.0" },
    ],
    peerDepList: [],
    devDepList: [],
  };
  const result = constructJson(json, depsToUpdate);
  assert.deepStrictEqual(result, {
    name: "foo",
    path: "./test",
    version: "1.0.0",
    dependencies: {
      bar: "2.0.0",
      biz: "2.0.0",
    },
  });
});

test("constructJson => with devDependencies", () => {
  const json = {
    name: "foo",
    version: "1.0.0",
    devDependencies: { bar: "1.0.0", biz: "1.0.0" },
    path: "./test",
  };
  const depsToUpdate = {
    depList: [],
    peerDepList: [],
    devDepList: [
      { name: "bar", expected: "2.0.0", actual: "1.0.0", exact: "2.0.0" },
      { name: "biz", expected: "2.0.0", actual: "1.0.0", exact: "2.0.0" },
    ],
  };
  const result = constructJson(json, depsToUpdate);
  assert.deepStrictEqual(result, {
    name: "foo",
    path: "./test",
    version: "1.0.0",
    devDependencies: {
      bar: "2.0.0",
      biz: "2.0.0",
    },
  });
});

test("constructJson => with peerDependencies", () => {
  const json = {
    name: "foo",
    version: "1.0.0",
    peerDependencies: { bar: "1.0.0", biz: "1.0.0" },
    path: "./test",
  };
  const depsToUpdate = {
    depList: [],
    devDepList: [],
    peerDepList: [
      { name: "bar", expected: "2.0.0", actual: "1.0.0", exact: "2.0.0" },
      { name: "biz", expected: "2.0.0", actual: "1.0.0", exact: "2.0.0" },
    ],
  };
  const result = constructJson(json, depsToUpdate);
  assert.deepStrictEqual(result, {
    name: "foo",
    path: "./test",
    version: "1.0.0",
    peerDependencies: {
      bar: "2.0.0",
      biz: "2.0.0",
    },
  });
});

test("constructJson => with all dependency types", () => {
  const result = constructJson(
    constructJsonWithAllDependencyTypesJson,
    constructJsonWithAllDependencyTypesDepsToUpdate,
  );
  assert.deepStrictEqual(result, constructJsonWithAllDependencyTypesExpected);
});

test("checkFiles => with no updates", async () => {
  const logCheckFilesNoUpdates = mock.method(console, "log");
  const codependencies = [{ lodash: "4.17.21" }, { "fs-extra": "10.1.0" }];
  const rootDir = "./tests/unit/fixtures/";
  const files = ["test-pass-package.json"];
  try {
    await checkFiles({ codependencies, rootDir, files });
  } catch {
    // out-of-date deps throw in non-CLI mode
  }
  assert.ok(logCheckFilesNoUpdates.mock.callCount() > 0);
  logCheckFilesNoUpdates.mock.restore();
});

test("checkFiles => respects an explicit Node package manager", async () => {
  const result = await checkFiles({
    codependencies: [{ lodash: "^4.17.21" }, { "fs-extra": "^10.1.0" }],
    rootDir: "./tests/unit/fixtures/",
    files: ["test-pass-package.json"],
    packageManager: "bun",
    isTesting: true,
    silent: true,
  });

  assert.deepStrictEqual(result, []);
});

test("checkFiles => with updates (verbose mode)", async () => {
  const logCheckFilesWithUpdates = mock.method(console, "log");
  const codependencies = [{ lodash: "4.18.0" }, { "fs-extra": "5.0.0" }];
  const rootDir = "./tests/unit/fixtures/";
  const files = ["test-fail-package.json"];
  try {
    await checkFiles({ codependencies, rootDir, files, permissive: false });
  } catch {
    // out-of-date deps throw in non-CLI mode
  }
  const output = logCheckFilesWithUpdates.mock.calls.flatMap((call) => call.arguments).join("\n");
  assert.match(output, /Dependency Updates Available/);
  assert.doesNotMatch(output, /Found 2 dependency issues/);
  logCheckFilesWithUpdates.mock.restore();
});

test("checkFiles => defaults codependencies to 0.x compatible verbose mode", async () => {
  const codependencies = [{ lodash: "4.18.0" }];
  const rootDir = "./tests/unit/fixtures/";
  const files = ["test-fail-package.json"];
  const diffs = await checkFiles({ codependencies, rootDir, files, format: "json" });

  assert.deepStrictEqual(
    diffs?.map((diff) => diff.package),
    ["lodash"],
  );
});

test("checkFiles => an empty codependencies list selects nothing by default", async (t) => {
  const rootDir = createTestDirectory();
  const path = join(rootDir, "package.json");
  const content = readFileSync("tests/fixtures/0.3.1/package.json", "utf8");
  writeFileSync(path, content);
  const lookup = t.mock.method(NodeJSProvider.prototype, "getLatestVersion", () =>
    Promise.resolve("20.0.0"),
  );

  const diffs = await checkFiles({ rootDir, codependencies: [], update: true, format: "json" });

  assert.strictEqual(lookup.mock.callCount(), 0);
  assert.deepStrictEqual(diffs, []);
  assert.strictEqual(readFileSync(path, "utf8"), content);
});

test("checkFiles => sets exit code for formatted CLI failures", async () => {
  // eslint-disable-next-line legibility/no-single-use-renaming-alias -- Snapshot the original value before the test mutates it.
  const previousExitCode = process.exitCode;
  const onDeferredFailure = mock.fn();
  process.exitCode = undefined;

  try {
    const codependencies = [{ lodash: "4.18.0" }];
    const rootDir = "./tests/unit/fixtures/";
    const files = ["test-fail-package.json"];
    const diffs = await checkFiles({
      codependencies,
      rootDir,
      files,
      format: "json",
      isCLI: true,
      onDeferredFailure,
    });

    assert.deepStrictEqual(
      diffs?.map((diff) => diff.package),
      ["lodash"],
    );
    assert.strictEqual(onDeferredFailure.mock.callCount(), 1);
    assert.strictEqual(process.exitCode, 1);
  } finally {
    process.exitCode = previousExitCode ?? 0;
  }
});

test("checkFiles => with permissive mode only", async () => {
  const logCheckFilesPermissive = mock.method(console, "log");
  const codependencies = null;
  const getLatestVersionSpy = mock.method(
    NodeJSProvider.prototype,
    "getLatestVersion",
    (packageName: string) => Promise.resolve(packageName === "lodash" ? "4.18.0" : "10.1.0"),
  );
  const rootDir = "./tests/unit/fixtures/";
  const files = ["test-fail-package.json"];
  try {
    await checkFiles({ codependencies, rootDir, files, permissive: true } as any);
  } catch {
    // out-of-date deps throw in non-CLI mode
  }
  const output = logCheckFilesPermissive.mock.calls.flatMap((call) => call.arguments).join("\n");
  assert.match(output, /Dependency Updates Available/);
  assert.doesNotMatch(output, /Found 2 dependency issues/);
  getLatestVersionSpy.mock.restore();
  logCheckFilesPermissive.mock.restore();
});

test("checkFiles => with permissive mode and codependencies", async () => {
  const logCheckFilesPermissiveWithCodependencies = mock.method(console, "log");
  const codependencies = [{ lodash: "4.17.21" }];
  const getLatestVersionSpy = mock.method(
    NodeJSProvider.prototype,
    "getLatestVersion",
    (packageName: string) => Promise.resolve(packageName === "fs-extra" ? "10.1.0" : "4.17.21"),
  );
  const rootDir = "./tests/unit/fixtures/";
  const files = ["test-fail-package.json"];
  try {
    await checkFiles({ codependencies, rootDir, files, permissive: true });
  } catch {
    // out-of-date deps throw in non-CLI mode
  }
  const output = logCheckFilesPermissiveWithCodependencies.mock.calls
    .flatMap((call) => call.arguments)
    .join("\n");
  assert.match(output, /Dependency Updates Available/);
  assert.doesNotMatch(output, /Found 1 dependency issue/);
  getLatestVersionSpy.mock.restore();
  logCheckFilesPermissiveWithCodependencies.mock.restore();
});

test("checkFiles => warns on stale codependencies", async () => {
  const warnSpy = mock.method(console, "warn");
  const codependencies = [{ lodash: "4.17.21" }, { "stale-nonexistent-package": "1.0.0" }];
  const rootDir = "./tests/unit/fixtures/";
  const files = ["test-pass-package.json"];
  try {
    await checkFiles({
      codependencies,
      rootDir,
      files,
      isTesting: true,
      permissive: false,
    });
  } catch {
    // may throw for out-of-date deps
  }
  assert.ok(warnSpy.mock.callCount() > 0);
  warnSpy.mock.restore();
});

test("checkFiles => with dryRun shows diffs", async () => {
  const logSpy = mock.method(console, "log");
  const codependencies = [{ lodash: "4.18.0" }, { "fs-extra": "5.0.0" }];
  const rootDir = "./tests/unit/fixtures/";
  const files = ["test-fail-package.json"];
  try {
    await checkFiles({ codependencies, rootDir, files, dryRun: true, isTesting: true });
  } catch {
    // may throw for out-of-date deps
  }
  const output = logSpy.mock.calls.flatMap((call) => call.arguments).join("\n");
  assert.match(output, /Dependency Updates Available/);
  assert.match(output, /Current/);
  assert.match(output, /Available/);
  assert.doesNotMatch(output, /Updated Dependencies/);
  assert.doesNotMatch(output, /Found 2 dependency issues/);
  logSpy.mock.restore();
});

test("checkFiles => with update shows dependency issue table only", async () => {
  const logSpy = mock.method(console, "log");
  const codependencies = [{ lodash: "4.18.0" }, { "fs-extra": "5.0.0" }];
  const rootDir = "./tests/unit/fixtures/";
  const files = ["test-fail-package.json"];

  await checkFiles({ codependencies, rootDir, files, update: true, isTesting: true });

  const output = logSpy.mock.calls.flatMap((call) => call.arguments).join("\n");
  assert.match(output, /Found 2 dependency issues/);
  assert.match(output, /Updated Dependencies/);
  assert.match(output, /Previous/);
  assert.match(output, /Updated/);
  assert.doesNotMatch(output, /Dependency Updates Available/);
  logSpy.mock.restore();
});

test("checkFiles => update with no issues leaves final success to CLI", async () => {
  const logSpy = mock.method(console, "log");
  const codependencies = [{ lodash: "4.17.21" }, { "fs-extra": "10.1.0" }];
  const rootDir = "./tests/unit/fixtures/";
  const files = ["test-pass-package.json"];

  await checkFiles({ codependencies, rootDir, files, update: true, isTesting: true });

  const output = logSpy.mock.calls.flatMap((call) => call.arguments).join("\n");
  assert.doesNotMatch(output, /No dependency issues found/);
  logSpy.mock.restore();
});

test("constructDepsToUpdateList => respects level=minor constraint", () => {
  const dep = { foo: "^1.0.0", bar: "^1.0.0" };
  const versionMap = { foo: "1.5.0", bar: "2.0.0" };
  const result = constructDepsToUpdateList(dep, versionMap, "minor");
  assert.deepStrictEqual(result, [
    {
      name: "foo",
      actual: "^1.0.0",
      exact: "1.5.0",
      expected: "^1.5.0",
    },
  ]);
});

test("constructDepsToUpdateList => respects level=patch constraint", () => {
  const dep = { foo: "^1.0.0", bar: "^1.0.0" };
  const versionMap = { foo: "1.0.5", bar: "1.1.0" };
  const result = constructDepsToUpdateList(dep, versionMap, "patch");
  assert.deepStrictEqual(result, [
    {
      name: "foo",
      actual: "^1.0.0",
      exact: "1.0.5",
      expected: "^1.0.5",
    },
  ]);
});

test("constructDepsToUpdateList => exact strategy ignores semver level", () => {
  const dep = { "actions/checkout": "v4" };
  const versionMap = { "actions/checkout": "v5" };
  const result = constructDepsToUpdateList(dep, versionMap, "patch", "exact");
  assert.deepStrictEqual(result, [
    {
      name: "actions/checkout",
      actual: "v4",
      exact: "v5",
      expected: "v5",
    },
  ]);
});

test("constructPermissiveDepsToUpdateList => respects level=minor constraint", () => {
  const deps = { lodash: "^4.0.0", express: "^3.0.0" };
  const codependencies: string[] = [];
  const versionMap = { lodash: "4.17.21", express: "5.0.0" };
  const result = manifest.constructPermissiveDepsToUpdateList(deps, codependencies, versionMap, {
    level: "minor",
  });
  assert.deepStrictEqual(result, [
    {
      name: "lodash",
      actual: "^4.0.0",
      exact: "4.17.21",
      expected: "^4.17.21",
    },
  ]);
});

test("constructPermissiveDepsToUpdateList => skips deps not in versionMap", () => {
  const deps = { lodash: "^4.0.0", unknown: "^1.0.0" };
  const versionMap = { lodash: "4.17.21" };
  const result = manifest.constructPermissiveDepsToUpdateList(deps, [], versionMap);
  assert.deepStrictEqual(result, [
    {
      name: "lodash",
      actual: "^4.0.0",
      exact: "4.17.21",
      expected: "^4.17.21",
    },
  ]);
});

test("constructPermissiveDepsToUpdateList => with mixed dependency types", () => {
  const deps = {
    "@types/node": "^18.0.0",
    typescript: "~4.9.0",
    lodash: "4.17.21",
    react: "^18.2.0",
  };
  const codependencies = ["react", "typescript"];
  const versionMap = {
    "@types/node": "20.10.0",
    typescript: "5.3.0",
    lodash: "4.17.22",
    react: "18.3.0",
  };
  const result = manifest.constructPermissiveDepsToUpdateList(deps, codependencies, versionMap);

  assert.deepStrictEqual(result, [
    {
      name: "@types/node",
      actual: "^18.0.0",
      exact: "20.10.0",
      expected: "^20.10.0",
    },
    {
      name: "lodash",
      actual: "4.17.21",
      exact: "4.17.22",
      expected: "4.17.22",
    },
  ]);
});

test("constructPermissiveDepsToUpdateList => compares explicit latest specs", () => {
  const result = manifest.constructPermissiveDepsToUpdateList({ lodash: "4.17.0" }, [], {
    lodash: "=4.17.21",
  });

  assert.deepStrictEqual(result, [
    {
      name: "lodash",
      actual: "4.17.0",
      exact: "4.17.21",
      expected: "=4.17.21",
    },
  ]);
});

test("filterSelectedDeps => no packages selected", () => {
  const result = filterSelectedDeps([], ["lodash", "react"], { lodash: "4.18.0", react: "18.0.0" });
  assert.strictEqual(result.shouldUpdate, false);
  assert.deepStrictEqual(result.depNames, ["lodash", "react"]);
});

test("filterSelectedDeps => packages selected", () => {
  const result = filterSelectedDeps(["lodash"], ["lodash", "react"], {
    lodash: "4.18.0",
    react: "18.0.0",
  });
  assert.strictEqual(result.shouldUpdate, true);
  assert.deepStrictEqual(result.depNames, ["lodash"]);
  assert.deepStrictEqual(result.versionMap, { lodash: "4.18.0" });
});

test("checkFiles => throws when no codependencies and not precise mode", async () => {
  await assert.rejects(
    checkFiles({
      codependencies: undefined,
      permissive: false,
      rootDir: "./tests/unit/fixtures/",
      files: ["test-pass-package.json"],
    } as never),
    (error) => {
      assert.match(String(error), /codependencies/);
      return true;
    },
  );
});

test("checkFiles => defaults to precise mode without codependencies", async () => {
  const latestVersionSpy = mock.method(NodeJSProvider.prototype, "getLatestVersion", (name) =>
    Promise.resolve(name === "lodash" ? "4.17.21" : "10.1.0"),
  );

  try {
    const result = await checkFiles({
      rootDir: "./tests/unit/fixtures/",
      files: ["test-pass-package.json"],
      silent: true,
    });

    assert.strictEqual(latestVersionSpy.mock.callCount(), 2);
    assert.deepStrictEqual(result, []);
  } finally {
    latestVersionSpy.mock.restore();
  }
});

test("checkFiles => interactive mode invokes prompt selection", async () => {
  const selectSpy = mock.method(Prompt.prototype, "select", () => Promise.resolve([]));
  const closeSpy = mock.method(Prompt.prototype, "close");
  const codependencies = [{ lodash: "4.18.0" }, { "fs-extra": "5.0.0" }];
  const rootDir = "./tests/unit/fixtures/";
  const files = ["test-fail-package.json"];
  try {
    await checkFiles({
      codependencies,
      rootDir,
      files,
      interactive: true,
      update: true,
      isTesting: false,
      permissive: false,
    });
  } catch {
    // throws because deps are out of date in non-CLI mode
  }
  assert.ok(selectSpy.mock.callCount() > 0);
  selectSpy.mock.restore();
  closeSpy.mock.restore();
});

test("checkFiles => prompts before updating an outdated duplicate and honors no selection", async () => {
  const rootDir = createTestDirectory();
  const currentPath = join(rootDir, "a-current.json");
  const outdatedPath = join(rootDir, "b-outdated.json");
  const currentContent = JSON.stringify({ dependencies: { lodash: "2.0.0" } });
  const outdatedContent = JSON.stringify({ dependencies: { lodash: "1.0.0" } });
  writeFileSync(currentPath, currentContent);
  writeFileSync(outdatedPath, outdatedContent);
  const selectSpy = mock.method(Prompt.prototype, "select", () => Promise.resolve([]));
  const writeSpy = mock.method(NodeJSProvider.prototype, "writeManifest", () => {});

  try {
    await assert.rejects(
      checkFiles({
        rootDir,
        files: ["a-current.json", "b-outdated.json"],
        language: "nodejs",
        codependencies: [{ lodash: "2.0.0" }],
        mode: "verbose",
        interactive: true,
        update: true,
        silent: true,
      }),
      /Dependencies are not correct/,
    );

    assert.strictEqual(selectSpy.mock.callCount(), 1);
    assert.deepStrictEqual(selectSpy.mock.calls[0].arguments[1], [
      { name: "lodash (1.0.0 -> 2.0.0)", value: "lodash" },
    ]);
    assert.strictEqual(writeSpy.mock.callCount(), 0);
    assert.strictEqual(readFileSync(currentPath, "utf8"), currentContent);
    assert.strictEqual(readFileSync(outdatedPath, "utf8"), outdatedContent);
  } finally {
    selectSpy.mock.restore();
    writeSpy.mock.restore();
  }
});

test("checkFiles => skips interactive prompt when nothing needs updating", async () => {
  const tempDir = createTestDirectory();
  rmSync(tempDir, { recursive: true, force: true });
  mkdirSync(tempDir, { recursive: true });
  writeFileSync(
    join(tempDir, "package.json"),
    JSON.stringify(checkFilesSkipsInteractivePromptWhenNothingNeedsUpdatingExpected, null, 2),
  );

  const selectSpy = mock.method(Prompt.prototype, "select", () => Promise.resolve(["lodash"]));
  const closeSpy = mock.method(Prompt.prototype, "close");

  try {
    await assert.deepStrictEqual(
      await checkFiles({
        codependencies: [{ lodash: "2.0.0" }],
        rootDir: tempDir,
        files: ["package.json"],
        interactive: true,
        update: true,
        permissive: false,
        isTesting: false,
        level: "patch",
      }),
      [
        {
          current: "1.0.0",
          installed: "2.0.0",
          isPinned: true,
          latest: "2.0.0",
          package: "lodash",
          willUpdate: false,
        },
      ],
    );
    assert.strictEqual(selectSpy.mock.callCount(), 0);
  } finally {
    selectSpy.mock.restore();
    closeSpy.mock.restore();
    rmSync(tempDir, { recursive: true, force: true });
  }
});

test("checkFiles => falls back to explicit language provider when no manifests match", async () => {
  const tempDir = createTestDirectory();
  rmSync(tempDir, { recursive: true, force: true });
  mkdirSync(tempDir, { recursive: true });
  writeFileSync(
    join(tempDir, "package.json"),
    JSON.stringify(
      {
        name: "provider-fallback",
        version: "1.0.0",
        dependencies: {
          lodash: "4.17.21",
        },
      },
      null,
      2,
    ),
  );

  try {
    await assert.deepStrictEqual(
      await checkFiles({
        codependencies: [{ lodash: "4.17.21" }],
        rootDir: tempDir,
        files: ["missing-package.json"],
        language: "nodejs",
        permissive: false,
        isTesting: true,
      }),
      [],
    );
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
});

test("checkFiles => handles rootDir without trailing slash", async () => {
  const tempDir = createTestDirectory();
  rmSync(tempDir, { recursive: true, force: true });
  mkdirSync(tempDir, { recursive: true });
  writeFileSync(
    join(tempDir, "package.json"),
    JSON.stringify(
      {
        name: "root-dir-test",
        version: "1.0.0",
        dependencies: {
          lodash: "4.17.21",
        },
      },
      null,
      2,
    ),
  );

  const logSpy = mock.method(console, "log");
  try {
    await checkFiles({
      codependencies: [{ lodash: "4.17.21" }],
      rootDir: tempDir,
      permissive: false,
      isTesting: true,
    });
  } finally {
    assert.ok(logSpy.mock.callCount() > 0);
    logSpy.mock.restore();
    rmSync(tempDir, { recursive: true, force: true });
  }
});

test("checkFiles => applies provider-backed manifest updates", async () => {
  const tempDir = createTestDirectory();
  const packageJsonPath = join(tempDir, "package.json");
  rmSync(tempDir, { recursive: true, force: true });
  mkdirSync(tempDir, { recursive: true });
  writeFileSync(
    packageJsonPath,
    JSON.stringify(checkFilesAppliesProviderBackedManifestUpdatesExpected, null, 2),
  );

  const debugSpy = mock.method(logger, "debug", () => {});

  try {
    await checkFiles({
      codependencies: [{ lodash: "4.17.21" }],
      rootDir: tempDir,
      files: ["package.json"],
      update: true,
      debug: true,
      permissive: false,
      isTesting: false,
    });

    const updatedPackageJson = JSON.parse(fs.readFileSync(packageJsonPath, "utf8")) as {
      dependencies: Record<string, string>;
    };

    assert.strictEqual(updatedPackageJson.dependencies.lodash, "4.17.21");
    assertCalledWith(debugSpy, "checkManifestDependenciesForVersion debug info", match.any(Object));
    assertCalledWith(debugSpy, "see updates", {
      packagesNeedingUpdate: ["package.json"],
    });
  } finally {
    debugSpy.mock.restore();
    rmSync(tempDir, { recursive: true, force: true });
  }
});

test("checkFiles => logs manifest writes in testing update mode", async () => {
  const tempDir = createTestDirectory();
  const packageJsonPath = join(tempDir, "package.json");
  rmSync(tempDir, { recursive: true, force: true });
  mkdirSync(tempDir, { recursive: true });
  writeFileSync(
    packageJsonPath,
    JSON.stringify(checkFilesLogsManifestWritesInTestingUpdateModeExpected, null, 2),
  );

  const infoSpy = mock.method(logger, "info", () => {});

  try {
    await checkFiles({
      codependencies: [{ lodash: "4.17.21" }],
      rootDir: tempDir,
      files: ["package.json"],
      update: true,
      permissive: false,
      isTesting: true,
    });

    assertCalledWith(infoSpy, `test-writeFileSync: ${packageJsonPath}`);
    assert.deepStrictEqual(JSON.parse(fs.readFileSync(packageJsonPath, "utf8")), {
      name: "provider-update-testing",
      version: "1.0.0",
      dependencies: {
        lodash: "4.17.0",
      },
    });
  } finally {
    infoSpy.mock.restore();
    rmSync(tempDir, { recursive: true, force: true });
  }
});

test("checkFiles => auto-detects python manifests", async () => {
  const tempDir = createTestDirectory();
  rmSync(tempDir, { recursive: true, force: true });
  mkdirSync(tempDir, { recursive: true });
  writeFileSync(join(tempDir, "requirements.txt"), "requests==2.28.0\nflask==2.0.0\n");

  const logSpy = mock.method(console, "log");
  try {
    await checkFiles({
      codependencies: [{ requests: "==2.28.0" }],
      rootDir: tempDir,
      permissive: false,
      isTesting: true,
    });
  } finally {
    assert.ok(logSpy.mock.callCount() > 0);
    logSpy.mock.restore();
    rmSync(tempDir, { recursive: true, force: true });
  }
});

test("checkFiles => respects explicit go language", async () => {
  const tempDir = createTestDirectory();
  rmSync(tempDir, { recursive: true, force: true });
  mkdirSync(tempDir, { recursive: true });
  writeFileSync(
    join(tempDir, "go.mod"),
    `module github.com/example/test

go 1.21

require (
\tgithub.com/gin-gonic/gin v1.9.0
)
`,
  );

  const logSpy = mock.method(console, "log");
  try {
    await checkFiles({
      codependencies: [{ "github.com/gin-gonic/gin": "v1.9.0" }],
      rootDir: tempDir,
      language: "go",
      permissive: false,
      isTesting: true,
    });
  } finally {
    assert.ok(logSpy.mock.callCount() > 0);
    logSpy.mock.restore();
    rmSync(tempDir, { recursive: true, force: true });
  }
});

test("checkFiles => auto-detects rust manifests", async () => {
  const tempDir = createTestDirectory();
  rmSync(tempDir, { recursive: true, force: true });
  mkdirSync(tempDir, { recursive: true });
  writeFileSync(
    join(tempDir, "Cargo.toml"),
    '[package]\nname = "rust-detect"\n\n[dependencies]\nserde = "1.0.190"\n',
  );

  try {
    await assert.deepStrictEqual(
      await checkFiles({
        codependencies: [{ serde: "1.0.190" }],
        rootDir: tempDir,
        files: ["Cargo.toml"],
        permissive: false,
        isTesting: true,
        silent: true,
      }),
      [],
    );
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
});

test("checkFiles => updates rust manifests with normalized package names", async () => {
  const tempDir = createTestDirectory();
  const cargoPath = join(tempDir, "Cargo.toml");
  rmSync(tempDir, { recursive: true, force: true });
  mkdirSync(tempDir, { recursive: true });
  writeFileSync(
    cargoPath,
    '[package]\nname = "rust-normalized"\n\n[dependencies]\nserde_json = "1.0.100"\n',
  );

  try {
    await checkFiles({
      codependencies: [{ "serde-json": "1.0.145" }],
      rootDir: tempDir,
      files: ["Cargo.toml"],
      update: true,
      silent: true,
    });

    const updated = fs.readFileSync(cargoPath, "utf8");
    assert.match(updated, /serde_json = "1\.0\.145"/);
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
});

test("checkFiles => preserves unselected Cargo declarations and applies the level to each requirement", async () => {
  const rootDir = createTestDirectory();
  const path = join(rootDir, "Cargo.toml");
  const content = `[dependencies]
log = "0.4.20"
old_itoa = { package = "itoa", version = "0.4" }
[dependencies.itoa]
version = "1.0.9"
[dev-dependencies.test_itoa]
package = "itoa"
version = "1.0.8"
`;
  writeFileSync(path, content);

  const options = { rootDir, update: true, silent: true, level: "patch" } as const;
  await checkFiles({ ...options, codependencies: [{ log: "0.4.21" }] });
  const logUpdated = content.replace("0.4.20", "0.4.21");
  assert.strictEqual(readFileSync(path, "utf8"), logUpdated);

  await checkFiles({ ...options, codependencies: [{ itoa: "1.0.10" }] });
  const expected = logUpdated.replace("1.0.9", "1.0.10").replace("1.0.8", "1.0.10");
  assert.strictEqual(readFileSync(path, "utf8"), expected);
});

test("checkFiles => preserves compound Cargo requirements in every declaration form", async () => {
  const rootDir = createTestDirectory();
  const path = join(rootDir, "Cargo.toml");
  const content = `[dependencies]
semver = ">=1.0.2, <1.0.10"
itoa = { version = ">=1.0.2, <1.0.10" }
serde = "1.0.200"
[dependencies.log]
version = ">=0.4.20, <0.4.25"
`;
  writeFileSync(path, content);

  const codependencies = [
    { semver: "1.0.9" },
    { itoa: "1.0.9" },
    { log: "0.4.24" },
    { serde: "1.0.201" },
  ];
  await checkFiles({ rootDir, codependencies, update: true, silent: true, level: "patch" });
  assert.strictEqual(readFileSync(path, "utf8"), content.replace("1.0.200", "1.0.201"));
});

test("checkFiles => updates an implicit crates.io dependency when Cargo search defaults to a private registry", async () => {
  const rootDir = createTestDirectory();
  const path = join(rootDir, "Cargo.toml");
  const content = '[dependencies]\nitoa = "1.0.2"\n';
  writeFileSync(path, content);

  const execute = (_command: string, args: string[]) => {
    const latest = args.includes("--registry=crates-io") ? "1.0.9" : "2.0.0";
    return Promise.resolve(JSON.stringify({ stdout: `itoa = "${latest}"` }));
  };
  const restore = configureBinaryHost(
    execute,
    () => "{}",
    () => Promise.resolve(""),
  );
  try {
    await checkFiles({ rootDir, update: true, silent: true, codependencies: ["itoa"] });
    assert.strictEqual(readFileSync(path, "utf8"), content.replace("1.0.2", "1.0.9"));
  } finally {
    restore();
  }
});

test("checkFiles => resolves Cargo versions from each declared registry", async () => {
  const rootDir = createTestDirectory();
  const path = join(rootDir, "Cargo.toml");
  const content = `[dependencies.serde_json]
version = "1.0.100"
[dev-dependencies.internal_json]
package = "serde_json"
registry = "internal"
version = "1.0.101"
`;
  writeFileSync(path, content);
  const calls: string[][] = [];
  const execute = (command: string, args: string[], cwd: string) => {
    calls[calls.length] = [command, ...args, cwd];
    const latest = args.includes("--registry=internal") ? "1.0.111" : "1.0.110";
    return Promise.resolve(JSON.stringify({ stdout: `serde_json = "${latest}"` }));
  };
  const restore = configureBinaryHost(
    execute,
    () => "{}",
    () => Promise.resolve(""),
  );
  try {
    await checkFiles({ rootDir, update: true, silent: true, codependencies: ["serde-json"] });
    const expected = content.replace("1.0.100", "1.0.110").replace("1.0.101", "1.0.111");
    assert.strictEqual(readFileSync(path, "utf8"), expected);
    assert.deepStrictEqual(calls, [
      ["cargo", "search", "serde-json", "--limit", "1", "--registry=crates-io", rootDir],
      ["cargo", "search", "serde-json", "--limit", "1", "--registry=internal", rootDir],
    ]);
  } finally {
    restore();
  }
});

test("checkFiles => leaves Cargo files unchanged when registries disagree on the same requirement", async () => {
  const rootDir = createTestDirectory();
  const path = join(rootDir, "Cargo.toml");
  const content = `[dependencies]
log = "0.4.20"
serde = "1.0.100"
[dev-dependencies.internal_serde]
package = "serde"
registry = "internal"
version = "1.0.100"
`;
  writeFileSync(path, content);
  const execute = (_command: string, args: string[]) => {
    const latest = args.includes("--registry=internal") ? "1.0.111" : "1.0.110";
    return Promise.resolve(JSON.stringify({ stdout: `serde = "${latest}"` }));
  };
  const restore = configureBinaryHost(
    execute,
    () => "{}",
    () => Promise.resolve(""),
  );
  try {
    const codependencies = [{ log: "0.4.21" }, "serde"];
    const result = checkFiles({ rootDir, update: true, silent: true, codependencies });
    await assert.rejects(result, /Conflicting Cargo registry versions for serde@1\.0\.100/);
    assert.strictEqual(readFileSync(path, "utf8"), content);
  } finally {
    restore();
  }
});

test("checkFiles => leaves a Cargo requirement alone when its registry has no matching crate", async () => {
  const rootDir = createTestDirectory();
  const path = join(rootDir, "Cargo.toml");
  const content = `[dependencies]
serde = "1.0.100"
[dev-dependencies.internal_serde]
package = "serde"
registry = "internal"
version = "1.0.101"
`;
  writeFileSync(path, content);
  const execute = (_command: string, args: string[]) => {
    const stdout = args.includes("--registry=internal") ? "" : 'serde = "1.0.110"';
    return Promise.resolve(JSON.stringify({ stdout }));
  };
  const restore = configureBinaryHost(
    execute,
    () => "{}",
    () => Promise.resolve(""),
  );
  try {
    await checkFiles({ rootDir, update: true, silent: true, codependencies: ["serde"] });
    assert.strictEqual(readFileSync(path, "utf8"), content.replace("1.0.100", "1.0.110"));
  } finally {
    restore();
  }
});

test("checkFiles => updates a Cargo crate named constructor alongside repeated requirements", async () => {
  const rootDir = createTestDirectory();
  const path = join(rootDir, "Cargo.toml");
  const content = `[dependencies]
constructor = "1.0.2"
serde = "1.0.190"
[dev-dependencies]
serde = "1.0.191"
`;
  writeFileSync(path, content);

  const restore = configureBinaryHost(
    () => Promise.resolve(JSON.stringify({ stdout: 'constructor = "1.0.9"' })),
    () => "{}",
    () => Promise.resolve(""),
  );
  try {
    await checkFiles({ rootDir, update: true, silent: true, codependencies: ["constructor"] });
    assert.strictEqual(readFileSync(path, "utf8"), content.replace("1.0.2", "1.0.9"));
  } finally {
    restore();
  }
});

test("checkFiles => auto-detects Docker manifests", async () => {
  const tempDir = createTestDirectory();
  rmSync(tempDir, { recursive: true, force: true });
  mkdirSync(tempDir, { recursive: true });
  writeFileSync(join(tempDir, "Dockerfile"), "FROM node:20.11.1\n");

  try {
    await assert.deepStrictEqual(
      await checkFiles({
        codependencies: [{ node: "20.11.1" }],
        rootDir: tempDir,
        files: ["Dockerfile"],
        permissive: false,
        isTesting: true,
        silent: true,
      }),
      [],
    );
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
});

test("checkFiles => discovers suffixed Dockerfiles by default", async () => {
  const tempDir = createTestDirectory();
  rmSync(tempDir, { recursive: true, force: true });
  mkdirSync(tempDir, { recursive: true });
  writeFileSync(join(tempDir, "Dockerfile.gcp"), "FROM node:20.11.1\n");

  try {
    await assert.deepStrictEqual(
      await checkFiles({
        codependencies: [{ node: "20.11.1" }],
        rootDir: tempDir,
        language: "docker",
        mode: "verbose",
        isTesting: true,
        silent: true,
      }),
      [],
    );
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
});

test("checkFiles => ignores generated manifests by default", async () => {
  const tempDir = createTestDirectory();
  const nextDir = join(tempDir, ".next", "build");
  rmSync(tempDir, { recursive: true, force: true });
  mkdirSync(nextDir, { recursive: true });
  writeFileSync(join(tempDir, "package.json"), '{"dependencies":{"lodash":"4.17.21"}}\n');
  writeFileSync(join(nextDir, "package.json"), '{"dependencies":{"lodash":"4.17.0"}}\n');

  try {
    await assert.deepStrictEqual(
      await checkFiles({
        codependencies: [{ lodash: "4.17.21" }],
        rootDir: tempDir,
        files: ["**/package.json"],
        mode: "verbose",
        isTesting: true,
        silent: true,
      }),
      [],
    );
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
});

test("checkFiles => explicit ignore patterns replace compatibility defaults", async () => {
  const tempDir = createTestDirectory();
  const nextDir = join(tempDir, ".next", "build");
  rmSync(tempDir, { recursive: true, force: true });
  mkdirSync(nextDir, { recursive: true });
  writeFileSync(join(tempDir, "package.json"), '{"dependencies":{"lodash":"4.17.21"}}\n');
  writeFileSync(join(nextDir, "package.json"), '{"dependencies":{"lodash":"4.17.0"}}\n');

  try {
    const diffs = await checkFiles({
      codependencies: [{ lodash: "4.17.21" }],
      rootDir: tempDir,
      files: ["**/package.json"],
      ignore: ["**/dist/**"],
      mode: "verbose",
      format: "json",
      isTesting: true,
      silent: true,
    });

    assert.deepStrictEqual(
      diffs?.map((diff) => diff.package),
      ["lodash"],
    );
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
});

test("checkFiles => supports Docker precise mode", async () => {
  const tempDir = createTestDirectory();
  const dockerfilePath = join(tempDir, "Dockerfile");
  rmSync(tempDir, { recursive: true, force: true });
  mkdirSync(tempDir, { recursive: true });
  writeFileSync(dockerfilePath, "FROM node:20.11.1\n");
  const latestVersionSpy = mock.method(DockerProvider.prototype, "getLatestVersion", () =>
    Promise.resolve("24.0.0"),
  );

  try {
    await assert.deepStrictEqual(
      await checkFiles({
        rootDir: tempDir,
        files: ["Dockerfile"],
        mode: "precise",
        update: true,
        silent: true,
      }),
      [],
    );
    assertCalledWith(latestVersionSpy, "node", "20.11.1");
    assert.strictEqual(readFileSync(dockerfilePath, "utf8"), "FROM node:24.0.0\n");
  } finally {
    latestVersionSpy.mock.restore();
    rmSync(tempDir, { recursive: true, force: true });
  }
});

test("checkFiles => supports Docker string codependencies", async () => {
  const tempDir = createTestDirectory();
  const dockerfilePath = join(tempDir, "Dockerfile");
  rmSync(tempDir, { recursive: true, force: true });
  mkdirSync(tempDir, { recursive: true });
  writeFileSync(dockerfilePath, "FROM node:20.11.1\n");
  const latestVersionSpy = mock.method(DockerProvider.prototype, "getLatestVersion", () =>
    Promise.resolve("24.0.0"),
  );

  try {
    await assert.deepStrictEqual(
      await checkFiles({
        codependencies: ["node"],
        rootDir: tempDir,
        files: ["Dockerfile"],
        mode: "verbose",
        update: true,
        silent: true,
      }),
      [],
    );
    assert.strictEqual(readFileSync(dockerfilePath, "utf8"), "FROM node:24.0.0\n");
  } finally {
    latestVersionSpy.mock.restore();
    rmSync(tempDir, { recursive: true, force: true });
  }
});

test("checkFiles => resolves Docker string codependencies in Node roots", async () => {
  const tempDir = createTestDirectory();
  const dockerfilePath = join(tempDir, "Dockerfile");
  rmSync(tempDir, { recursive: true, force: true });
  mkdirSync(tempDir, { recursive: true });
  writeFileSync(join(tempDir, "package.json"), '{"dependencies":{"lodash":"4.17.21"}}\n');
  writeFileSync(dockerfilePath, "FROM node:20.11.1\n");
  const latestVersionSpy = mock.method(DockerProvider.prototype, "getLatestVersion", () =>
    Promise.resolve("24.0.0"),
  );

  try {
    await assert.deepStrictEqual(
      await checkFiles({
        codependencies: ["node"],
        rootDir: tempDir,
        files: ["Dockerfile"],
        mode: "verbose",
        update: true,
        silent: true,
      }),
      [],
    );
    assert.strictEqual(readFileSync(dockerfilePath, "utf8"), "FROM node:24.0.0\n");
  } finally {
    latestVersionSpy.mock.restore();
    rmSync(tempDir, { recursive: true, force: true });
  }
});

test("checkFiles => resolves multiple current Docker tags independently", async () => {
  const tempDir = createTestDirectory();
  const dockerfilePath = join(tempDir, "Dockerfile");
  rmSync(tempDir, { recursive: true, force: true });
  mkdirSync(tempDir, { recursive: true });
  writeFileSync(dockerfilePath, "FROM node:20-slim\nFROM node:20-alpine\n");
  const latestVersionSpy = mock.method(
    DockerProvider.prototype,
    "getLatestVersion",
    (_name, currentVersion) => {
      if (currentVersion === "20-slim") return Promise.resolve("24-slim");
      return Promise.resolve("24-alpine");
    },
  );

  try {
    await assert.deepStrictEqual(
      await checkFiles({
        codependencies: ["node"],
        rootDir: tempDir,
        files: ["Dockerfile"],
        mode: "verbose",
        update: true,
        silent: true,
      }),
      [],
    );
    assertCalledWith(latestVersionSpy, "node", "20-slim");
    assertCalledWith(latestVersionSpy, "node", "20-alpine");
    assert.strictEqual(
      readFileSync(dockerfilePath, "utf8"),
      "FROM node:24-slim\nFROM node:24-alpine\n",
    );
  } finally {
    latestVersionSpy.mock.restore();
    rmSync(tempDir, { recursive: true, force: true });
  }
});

const chartImageConflicts = [
  {
    file: "values.yaml",
    image: "image:\n  repository: redis\n  tag: 7.2.4\n",
    conflict: /Ambiguous dependency "redis".*Chart\.yaml:6.*values\.yaml:3/,
  },
  {
    file: "k8s/deployment.yaml",
    image: "containers:\n  - name: cache\n    image: redis:7.2.4\n",
    conflict: /Ambiguous dependency "redis".*Chart\.yaml:6.*deployment\.yaml:3/,
  },
];

chartImageConflicts.forEach(({ file, image, conflict }) => {
  test(`checkFiles rejects a pin shared by a Helm chart and ${file} before writing`, async () => {
    const rootDir = createTestDirectory();
    const files = ["Chart.yaml", file];
    const chart = join(rootDir, files[0]);
    const imagePath = join(rootDir, file);
    mkdirSync(dirname(imagePath), { recursive: true });
    writeFileSync(chart, checkFilesUpdatesHelmChartDependencyPinsExpected);
    writeFileSync(imagePath, image);
    const codependencies = [{ redis: "20.7.0" }];
    const options = { rootDir, files, codependencies, update: true, silent: true };
    await assert.rejects(checkFiles({ ...options, dryRun: true }), conflict);
    await assert.rejects(checkFiles(options), conflict);
    assert.equal(readFileSync(chart, "utf8"), checkFilesUpdatesHelmChartDependencyPinsExpected);
    assert.equal(readFileSync(imagePath, "utf8"), image);
  });
});

test("only a selected chart name must be unambiguous across repositories", async () => {
  const rootDir = createTestDirectory();
  const chart = join(rootDir, "Chart.yaml");
  const content =
    checkFilesUpdatesHelmChartDependencyPinsExpected +
    "  - name: redis\n    version: 1.0.0\n    repository: https://example.com/charts\n" +
    "  - name: api\n    version: 3.0.0\n    repository: https://example.com/charts\n";
  writeFileSync(chart, content);
  const options = { rootDir, files: ["Chart.yaml"], update: true, silent: true };
  const conflict = checkFiles({ ...options, codependencies: [{ redis: "1.0.0" }] });
  await assert.rejects(conflict, /Ambiguous dependency "redis".*Chart.yaml:6.*Chart.yaml:9/);
  assert.equal(readFileSync(chart, "utf8"), content);
  await checkFiles({ ...options, codependencies: [{ api: "3.0.1" }] });
  assert.equal(readFileSync(chart, "utf8"), content.replace("3.0.0", "3.0.1"));
});

test("a chart pin matching the last occurrence still updates earlier ones from the same repository", async () => {
  const rootDir = createTestDirectory();
  const chart = join(rootDir, "Chart.yaml");
  const content =
    checkFilesUpdatesHelmChartDependencyPinsExpected +
    "  - name: redis\n    alias: cache\n    version: 20.7.0\n    repository: https://charts.bitnami.com/bitnami\n";
  writeFileSync(chart, content);
  const codependencies = [{ redis: "20.7.0" }];
  const options = { rootDir, codependencies, files: ["Chart.yaml"], silent: true, format: "json" };
  const preview = await checkFiles({ ...options, dryRun: true });
  assert.ok(preview.some((diff) => diff.current === "20.6.3" && diff.willUpdate));
  assert.equal(readFileSync(chart, "utf8"), content);
  await checkFiles({ ...options, update: true });
  assert.equal(readFileSync(chart, "utf8"), content.replace("20.6.3", "20.7.0"));
});

test("Helm applies the update level to each version of the selected chart", async () => {
  const rootDir = createTestDirectory();
  const chart = join(rootDir, "Chart.yaml");
  const content =
    checkFilesUpdatesHelmChartDependencyPinsExpected +
    "  - name: redis\n    alias: old\n    version: 19.0.0\n    repository: https://charts.bitnami.com/bitnami\n";
  writeFileSync(chart, content);
  await checkFiles({
    rootDir,
    files: ["Chart.yaml"],
    codependencies: [{ redis: "20.6.4" }],
    level: "patch",
    update: true,
    silent: true,
  });
  assert.equal(readFileSync(chart, "utf8"), content.replace("20.6.3", "20.6.4"));
});

test("checkFiles => updates Helm chart dependency pins", async () => {
  const tempDir = createTestDirectory();
  const chartPath = join(tempDir, "Chart.yaml");
  rmSync(tempDir, { recursive: true, force: true });
  mkdirSync(tempDir, { recursive: true });
  writeFileSync(chartPath, checkFilesUpdatesHelmChartDependencyPinsExpected);

  try {
    await assert.deepStrictEqual(
      await checkFiles({
        codependencies: [{ redis: "20.7.0" }],
        rootDir: tempDir,
        files: ["Chart.yaml"],
        mode: "verbose",
        update: true,
        silent: true,
      }),
      [],
    );
    assert.strictEqual(
      readFileSync(chartPath, "utf8"),
      `apiVersion: v2
name: web
version: 1.0.0
dependencies:
  - name: redis
    version: 20.7.0
    repository: https://charts.bitnami.com/bitnami
`,
    );
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
});

test("checkFiles => updates Helm values image pins", async () => {
  const tempDir = createTestDirectory();
  const valuesPath = join(tempDir, "values.yaml");
  rmSync(tempDir, { recursive: true, force: true });
  mkdirSync(tempDir, { recursive: true });
  writeFileSync(
    valuesPath,
    `image:
  repository: nginx
  tag: 1.27.0
`,
  );

  try {
    await assert.deepStrictEqual(
      await checkFiles({
        codependencies: [{ nginx: "1.27.1" }],
        files: ["values.yaml"],
        mode: "verbose",
        rootDir: tempDir,
        silent: true,
        update: true,
      }),
      [],
    );
    assert.strictEqual(
      readFileSync(valuesPath, "utf8"),
      "image:\n  repository: nginx\n  tag: 1.27.1\n",
    );
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
});

test("checkFiles => updates CircleCI orb and image pins", async () => {
  const tempDir = createTestDirectory();
  const configDir = join(tempDir, ".circleci");
  const configPath = join(configDir, "config.yml");
  rmSync(tempDir, { recursive: true, force: true });
  mkdirSync(configDir, { recursive: true });
  writeFileSync(
    configPath,
    "orbs:\n  node: circleci/node@7.1.0\njobs:\n  test:\n    docker:\n      - image: cimg/node:22.11\n",
  );

  try {
    await assert.deepStrictEqual(
      await checkFiles({
        codependencies: [{ "circleci/node": "7.2.0" }, { "cimg/node": "22.12" }],
        files: [".circleci/config.yml"],
        language: "circleci",
        mode: "verbose",
        rootDir: tempDir,
        silent: true,
        update: true,
      }),
      [],
    );
    assert.match(readFileSync(configPath, "utf8"), /circleci\/node@7\.2\.0/);
    assert.match(readFileSync(configPath, "utf8"), /cimg\/node:22\.12/);
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
});

test("checkFiles => auto-detects CircleCI config paths", async () => {
  const tempDir = createTestDirectory();
  const configDir = join(tempDir, ".circleci");
  const configPath = join(configDir, "config.yml");
  rmSync(tempDir, { recursive: true, force: true });
  mkdirSync(configDir, { recursive: true });
  writeFileSync(configPath, "orbs:\n  node: circleci/node@7.1.0\n");

  try {
    await checkFiles({
      codependencies: [{ "circleci/node": "7.2.0" }],
      files: [".circleci/config.yml"],
      rootDir: tempDir,
      silent: true,
      update: true,
    });

    assert.match(readFileSync(configPath, "utf8"), /circleci\/node@7\.2\.0/);
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
});

test("checkFiles => updates Kubernetes image pins", async () => {
  const tempDir = createTestDirectory();
  const manifestPath = join(tempDir, "deployment.yaml");
  rmSync(tempDir, { recursive: true, force: true });
  mkdirSync(tempDir, { recursive: true });
  writeFileSync(manifestPath, "containers:\n  - name: app\n    image: ghcr.io/acme/web:2.4.0\n");

  try {
    await assert.deepStrictEqual(
      await checkFiles({
        codependencies: [{ "ghcr.io/acme/web": "2.5.0" }],
        files: ["deployment.yaml"],
        language: "kubernetes",
        mode: "verbose",
        rootDir: tempDir,
        silent: true,
        update: true,
      }),
      [],
    );
    assert.match(readFileSync(manifestPath, "utf8"), /ghcr\.io\/acme\/web:2\.5\.0/);
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
});

test("checkFiles => updates Kustomize image pins", async () => {
  const tempDir = createTestDirectory();
  const manifestPath = join(tempDir, "kustomization.yaml");
  rmSync(tempDir, { recursive: true, force: true });
  mkdirSync(tempDir, { recursive: true });
  writeFileSync(manifestPath, "images:\n  - name: nginx\n    newTag: 1.27.0\n");

  try {
    await assert.deepStrictEqual(
      await checkFiles({
        codependencies: [{ nginx: "1.27.1" }],
        files: ["kustomization.yaml"],
        language: "kustomize",
        mode: "verbose",
        rootDir: tempDir,
        silent: true,
        update: true,
      }),
      [],
    );
    assert.match(readFileSync(manifestPath, "utf8"), /newTag: 1\.27\.1/);
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
});

const currentVpc = `module "current" {
  source = "terraform-aws-modules/vpc/aws"
  version = "5.0.0"
}
`;
const legacyVpc = `module "legacy" {
  source = "terraform-aws-modules/vpc/aws"
  version = "4.0.0"
}
`;

["5.0.0", "~> 5.0.0", "~>5.0.0"].forEach((version) => {
  test(`Terraform applies patch limits to ${version} in either order`, async () => {
    const rootDir = createTestDirectory();
    const path = join(rootDir, "main.tf");
    const codependencies = [{ "terraform-aws-modules/vpc/aws": "5.0.1" }];
    const options = { rootDir, files: ["main.tf"], codependencies, silent: true };
    const policy = { ...options, language: "terraform", level: "patch", format: "json" } as const;
    const module = currentVpc.replace("5.0.0", version);
    for (const content of [module + legacyVpc, legacyVpc + module]) {
      writeFileSync(path, content);
      const preview = await checkFiles({ ...policy, dryRun: true });
      assert.ok(preview);
      const updates = preview.map(({ current, willUpdate }) => [current, willUpdate]);
      assert.deepEqual(Object.fromEntries(updates), { [version]: true, "4.0.0": false });
      assert.equal(readFileSync(path, "utf8"), content);
      await checkFiles({ ...policy, update: true });
      assert.equal(readFileSync(path, "utf8"), content.replace("5.0.0", "5.0.1"));
    }
  });
});

const terraformComments = [
  ["braces in # comments", '# Example {\n  version = "5.0.0"\n  # }'],
  ["braces in // comments", '// Example {\n  version = "5.0.0"\n  // }'],
  ["braces in /* */ comments", '/* Example\n  { */ version = "5.0.0" /* } */'],
  [
    "a quoted comment marker inside an interpolation",
    'name = "${replace(var.name, "/*", "")}"\n  version = "5.0.0" /* pin */',
  ],
  ["a literal quote in a heredoc", 'name = <<EOT\nSize 18"\nEOT\n  version = "5.0.0" /* pin */'],
  [
    "a comment marker in a heredoc",
    'name = <<EOT\n/* example\nEOT\n  version = "5.0.0"\n  /* actual comment */',
  ],
  [
    "nested heredocs with the same delimiter",
    'name = <<EOT\n${<<EOT\ninner value\nEOT\n}\nEOT\n  version = "5.0.0"',
  ],
];

terraformComments.forEach(([scenario, assignment]) => {
  test(`Terraform updates the module version alongside ${scenario}`, async () => {
    const rootDir = createTestDirectory();
    const path = join(rootDir, "main.tf");
    const content = currentVpc.replace('version = "5.0.0"', assignment);
    writeFileSync(path, content);
    const codependencies = [{ "terraform-aws-modules/vpc/aws": "5.0.1" }];
    const options = { rootDir, files: ["main.tf"], codependencies, silent: true };
    const policy = { ...options, language: "terraform", format: "json" } as const;
    const preview = await checkFiles({ ...policy, dryRun: true });
    assert.equal(preview?.[0]?.willUpdate, true);
    await checkFiles({ ...policy, update: true });
    assert.equal(readFileSync(path, "utf8"), content.replace("5.0.0", "5.0.1"));
  });
});

test("Terraform leaves a version inside an unfinished template untouched", async () => {
  const rootDir = createTestDirectory();
  const path = join(rootDir, "main.tf");
  const unfinished = 'name = "${jsonencode({\n    version = "5.0.0"';
  const content = currentVpc.replace('version = "5.0.0"', unfinished);
  writeFileSync(path, content);
  const codependencies = [{ "terraform-aws-modules/vpc/aws": "5.0.1" }];
  const options = { rootDir, files: ["main.tf"], codependencies, silent: true, update: true };
  const updates = await checkFiles({ ...options, language: "terraform", format: "json" });
  assert.deepEqual(updates, []);
  assert.equal(readFileSync(path, "utf8"), content);
});

test("Terraform updates the module version and preserves nested tags.version", async () => {
  const rootDir = createTestDirectory();
  const path = join(rootDir, "main.tf");
  const taggedVpc = `module "current" {
  source = "terraform-aws-modules/vpc/aws"
  version = "5.8.0"
  tags = {
    version = "5.8.0"
  }
}
`;
  const content = legacyVpc + taggedVpc;
  writeFileSync(path, content);
  const codependencies = [{ "terraform-aws-modules/vpc/aws": "5.8.1" }];
  const options = { rootDir, files: ["main.tf"], codependencies, silent: true };
  await checkFiles({ ...options, language: "terraform", level: "patch", update: true });
  assert.equal(readFileSync(path, "utf8"), content.replace("5.8.0", "5.8.1"));
});

test("Terraform replaces the current operator with an explicit exclusion", async () => {
  const rootDir = createTestDirectory();
  const path = join(rootDir, "main.tf");
  const content = legacyVpc + currentVpc.replace("5.0.0", "~> 5.8.0");
  writeFileSync(path, content);
  const target = "!= 5.8.1";
  const codependencies = [{ "terraform-aws-modules/vpc/aws": target }];
  const options = { rootDir, files: ["main.tf"], codependencies, silent: true, update: true };
  const updates = await checkFiles({ ...options, language: "terraform", format: "json" });
  const expected = content.replace("4.0.0", target).replace("~> 5.8.0", target);
  assert.equal(readFileSync(path, "utf8"), expected);
  assert.ok(updates);
  const versions = updates.map(({ installed }) => installed);
  assert.deepEqual(versions, [target, target]);
});

test("Terraform leaves an unversioned module untouched when its source is pinned", async () => {
  const rootDir = createTestDirectory();
  const path = join(rootDir, "main.tf");
  const content = 'module "vpc" {\n  source = "terraform-aws-modules/vpc/aws"\n}\n';
  writeFileSync(path, content);
  const codependencies = [{ "terraform-aws-modules/vpc/aws": "5.0.1" }];
  const options = { rootDir, files: ["main.tf"], codependencies, silent: true, update: true };
  const updates = await checkFiles({ ...options, language: "terraform", format: "json" });
  assert.deepEqual(updates, []);
  assert.equal(readFileSync(path, "utf8"), content);
});

test("Terraform rejects compound constraints before updating any file", async () => {
  const rootDir = createTestDirectory();
  const files = ["first.tf", "main.tf"];
  const first = join(rootDir, files[0]);
  const main = join(rootDir, files[1]);
  const content = currentVpc.replace("5.0.0", ">= 5.10, < 6.0") + legacyVpc;
  writeFileSync(first, currentVpc);
  writeFileSync(main, content);
  const codependencies = [{ "terraform-aws-modules/vpc/aws": "5.0.1" }];
  const options = { rootDir, files, codependencies, silent: true, update: true };
  const policy = { ...options, language: "terraform", level: "patch", format: "json" } as const;
  const conflict = /compound Terraform constraint.*vpc\/aws.*main\.tf/i;
  await assert.rejects(checkFiles({ ...policy, dryRun: true }), conflict);
  await assert.rejects(checkFiles(policy), conflict);
  assert.equal(readFileSync(first, "utf8"), currentVpc);
  assert.equal(readFileSync(main, "utf8"), content);
});

test("Terraform updates Git module refs containing commas", async () => {
  const rootDir = createTestDirectory();
  const path = join(rootDir, "main.tf");
  const content = 'module "app" {\n  source = "git::https://github.com/acme/app.git?ref=TAG"\n}\n';
  const files = ["main.tf"];
  const options = { rootDir, files, language: "terraform", silent: true } as const;
  writeFileSync(path, content.replace("TAG", "release-stable"));
  for (const tag of ["release,stable", "release-stable"]) {
    const codependencies = [{ "github.com/acme/app": tag }];
    const policy = { ...options, codependencies, format: "json" } as const;
    const preview = await checkFiles({ ...policy, dryRun: true });
    assert.equal(preview?.[0]?.willUpdate, true);
    await checkFiles({ ...policy, update: true });
    assert.equal(readFileSync(path, "utf8"), content.replace("TAG", encodeURIComponent(tag)));
  }
});

const terraformModules =
  currentVpc +
  legacyVpc +
  'module "cache" {\n  source = "git::https://github.com/acme/redis.git?ref=7.0.0"\n}\n';

const repeatedPins = [
  {
    language: "circleci",
    file: ".circleci/config.yml",
    name: "redis",
    content:
      "jobs:\n  test:\n    docker:\n      - image: node:20\n      - image: redis:7.0.0\n" +
      "  build:\n    docker:\n      - image: node:22\n",
  },
  {
    language: "kustomize",
    file: "kustomization.yaml",
    name: "redis",
    content:
      'images:\n  - name: old\n    newName: node\n    newTag: "20"\n' +
      '  - name: new\n    newName: node\n    newTag: "22"\n  - name: redis\n    newTag: "7.0.0"\n',
  },
  {
    language: "terraform",
    file: "main.tf",
    name: "github.com/acme/redis",
    content: terraformModules,
  },
] as const;

repeatedPins.forEach(({ language, file, name, content }) => {
  test(`${language} preserves unrelated repeated versions when updating a pin`, async () => {
    const rootDir = createTestDirectory();
    const path = join(rootDir, file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content);
    const codependencies = [{ [name]: "7.0.1" }];
    const files = [file];
    await checkFiles({ rootDir, language, files, codependencies, update: true, silent: true });
    assert.equal(readFileSync(path, "utf8"), content.replace("7.0.0", "7.0.1"));
  });
});

test("checkFiles => updates Terraform provider and module pins", async () => {
  const tempDir = createTestDirectory();
  const manifestPath = join(tempDir, "main.tf");
  rmSync(tempDir, { recursive: true, force: true });
  mkdirSync(tempDir, { recursive: true });
  writeFileSync(
    manifestPath,
    `terraform {
  required_providers {
    aws = {
      source = "hashicorp/aws"
      version = "5.30.0"
    }
  }
}

module "app" {
  source = "git::https://github.com/acme/app.git?ref=v1.2.3"
}
`,
  );

  try {
    await assert.deepStrictEqual(
      await checkFiles({
        codependencies: [{ "hashicorp/aws": "5.31.0" }, { "github.com/acme/app": "v1.2.4" }],
        files: ["main.tf"],
        language: "terraform",
        mode: "verbose",
        rootDir: tempDir,
        silent: true,
        update: true,
      }),
      [],
    );
    const content = readFileSync(manifestPath, "utf8");
    assert.match(content, /version = "5\.31\.0"/);
    assert.match(content, /github\.com\/acme\/app\.git\?ref=v1\.2\.4/);
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
});

test("checkFiles => scopes Docker version cache by current tag", async () => {
  const tempDir = createTestDirectory();
  const slimDir = join(tempDir, "slim");
  const alpineDir = join(tempDir, "alpine");
  rmSync(tempDir, { recursive: true, force: true });
  mkdirSync(slimDir, { recursive: true });
  mkdirSync(alpineDir, { recursive: true });
  writeFileSync(join(slimDir, "Dockerfile"), "FROM node:20-slim\n");
  writeFileSync(join(alpineDir, "Dockerfile"), "FROM node:20-alpine\n");
  const latestVersionSpy = mock.method(
    DockerProvider.prototype,
    "getLatestVersion",
    (_name, currentVersion) => {
      if (currentVersion === "20-slim") return Promise.resolve("24-slim");
      return Promise.resolve("24-alpine");
    },
  );

  try {
    const options = {
      codependencies: ["node"],
      files: ["Dockerfile"],
      silent: true,
      update: true,
    };
    await checkFiles({ ...options, rootDir: slimDir });
    await checkFiles({ ...options, rootDir: alpineDir });
    assert.strictEqual(latestVersionSpy.mock.callCount(), 2);
  } finally {
    latestVersionSpy.mock.restore();
    rmSync(tempDir, { recursive: true, force: true });
  }
});

test("checkFiles => auto-detects GitHub Actions manifests", async () => {
  const tempDir = createTestDirectory();
  const workflowDir = join(tempDir, ".github", "workflows");
  rmSync(tempDir, { recursive: true, force: true });
  mkdirSync(workflowDir, { recursive: true });
  writeFileSync(
    join(workflowDir, "ci.yml"),
    "name: ci\njobs:\n  test:\n    steps:\n      - uses: actions/checkout@v4\n",
  );

  try {
    await assert.deepStrictEqual(
      await checkFiles({
        codependencies: [{ "actions/checkout": "v4" }],
        rootDir: tempDir,
        files: [".github/workflows/ci.yml"],
        permissive: false,
        isTesting: true,
        silent: true,
      }),
      [],
    );
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
});

test("checkFiles => supports GitHub Actions precise mode", async () => {
  const tempDir = createTestDirectory();
  const workflowDir = join(tempDir, ".github", "workflows");
  const workflowPath = join(workflowDir, "ci.yml");
  const currentSha = "1".repeat(40);
  const latestSha = "2".repeat(40);
  rmSync(tempDir, { recursive: true, force: true });
  mkdirSync(workflowDir, { recursive: true });
  writeFileSync(
    workflowPath,
    `name: ci\njobs:\n  test:\n    steps:\n      - uses: actions/checkout@${currentSha}\n`,
  );
  const latestVersionSpy = mock.method(GitHubActionsProvider.prototype, "getLatestVersion", () =>
    Promise.resolve(latestSha),
  );

  try {
    await assert.deepStrictEqual(
      await checkFiles({
        rootDir: tempDir,
        files: [".github/workflows/ci.yml"],
        mode: "precise",
        update: true,
        silent: true,
      }),
      [],
    );
    assert.ok(readFileSync(workflowPath, "utf8").includes(`uses: actions/checkout@${latestSha}`));
  } finally {
    latestVersionSpy.mock.restore();
    rmSync(tempDir, { recursive: true, force: true });
  }
});

test("checkFiles => updates every repeated GitHub Action ref", async () => {
  const tempDir = createTestDirectory();
  const workflowDir = join(tempDir, ".github", "workflows");
  const workflowPath = join(workflowDir, "ci.yml");
  const staleSha = "1".repeat(40);
  const latestSha = "2".repeat(40);
  rmSync(tempDir, { recursive: true, force: true });
  mkdirSync(workflowDir, { recursive: true });
  writeFileSync(
    workflowPath,
    `jobs:
  lint:
    steps:
      - uses: actions/checkout@${staleSha}
  test:
    steps:
      - uses: actions/checkout@${latestSha}
`,
  );
  const latestVersionSpy = mock.method(GitHubActionsProvider.prototype, "getLatestVersion", () =>
    Promise.resolve(latestSha),
  );

  try {
    await checkFiles({
      rootDir: tempDir,
      files: [".github/workflows/ci.yml"],
      mode: "precise",
      update: true,
      silent: true,
    });

    const updated = readFileSync(workflowPath, "utf8");
    assertTextExcludes(updated, staleSha);
    assert.strictEqual(updated.match(new RegExp(latestSha, "g")).length, 2);
  } finally {
    latestVersionSpy.mock.restore();
    rmSync(tempDir, { recursive: true, force: true });
  }
});

test("checkFiles => supports GitHub Actions string codependencies", async () => {
  const tempDir = createTestDirectory();
  const workflowDir = join(tempDir, ".github", "workflows");
  const workflowPath = join(workflowDir, "ci.yml");
  rmSync(tempDir, { recursive: true, force: true });
  mkdirSync(workflowDir, { recursive: true });
  writeFileSync(
    workflowPath,
    "name: ci\njobs:\n  test:\n    steps:\n      - uses: actions/checkout@v4\n",
  );
  const latestVersionSpy = mock.method(GitHubActionsProvider.prototype, "getLatestVersion", () =>
    Promise.resolve("v5"),
  );

  try {
    await assert.deepStrictEqual(
      await checkFiles({
        codependencies: ["actions/checkout"],
        rootDir: tempDir,
        files: [".github/workflows/ci.yml"],
        mode: "verbose",
        update: true,
        silent: true,
      }),
      [],
    );
    assert.match(readFileSync(workflowPath, "utf8"), /uses: actions\/checkout@v5/);
  } finally {
    latestVersionSpy.mock.restore();
    rmSync(tempDir, { recursive: true, force: true });
  }
});

test("checkFiles => resolves GitHub Actions dependencies in Node roots", async () => {
  const tempDir = createTestDirectory();
  const workflowDir = join(tempDir, ".github", "workflows");
  const workflowPath = join(workflowDir, "ci.yml");
  rmSync(tempDir, { recursive: true, force: true });
  mkdirSync(workflowDir, { recursive: true });
  writeFileSync(join(tempDir, "package.json"), '{"dependencies":{"lodash":"4.17.21"}}\n');
  writeFileSync(
    workflowPath,
    "name: ci\njobs:\n  test:\n    steps:\n      - uses: actions/checkout@v4\n",
  );
  const latestVersionSpy = mock.method(GitHubActionsProvider.prototype, "getLatestVersion", () =>
    Promise.resolve("v5"),
  );

  try {
    await assert.deepStrictEqual(
      await checkFiles({
        codependencies: ["actions/checkout"],
        rootDir: tempDir,
        files: [".github/workflows/ci.yml"],
        mode: "verbose",
        update: true,
        silent: true,
      }),
      [],
    );
    assert.match(readFileSync(workflowPath, "utf8"), /uses: actions\/checkout@v5/);
  } finally {
    latestVersionSpy.mock.restore();
    rmSync(tempDir, { recursive: true, force: true });
  }
});

test("checkFiles => auto-detects absolute GitHub Actions manifest paths", async () => {
  const tempDir = createTestDirectory();
  const workflowDir = join(tempDir, ".github", "workflows");
  const workflowPath = join(workflowDir, "ci.yml");
  rmSync(tempDir, { recursive: true, force: true });
  mkdirSync(workflowDir, { recursive: true });
  writeFileSync(
    workflowPath,
    "name: ci\njobs:\n  test:\n    steps:\n      - uses: actions/checkout@v4\n",
  );

  try {
    await assert.deepStrictEqual(
      await checkFiles({
        codependencies: [{ "actions/checkout": "v4" }],
        rootDir: process.cwd(),
        files: [workflowPath],
        permissive: false,
        isTesting: true,
        silent: true,
      }),
      [],
    );
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
});

test("checkFiles => rejects mixed-provider precise mode", async () => {
  const tempDir = createTestDirectory();
  rmSync(tempDir, { recursive: true, force: true });
  mkdirSync(tempDir, { recursive: true });
  writeFileSync(join(tempDir, "package.json"), '{"dependencies":{"lodash":"4.17.21"}}\n');
  writeFileSync(
    join(tempDir, "Cargo.toml"),
    '[package]\nname = "mixed-provider"\n\n[dependencies]\nserde = "1.0.0"\n',
  );

  try {
    await assertRejects(
      checkFiles({
        rootDir: tempDir,
        files: ["package.json", "Cargo.toml"],
        mode: "precise",
        isTesting: true,
        silent: true,
      }),
      "Latest resolution currently supports one provider",
    );
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
});

test("checkFiles => rejects mixed-provider string codependencies", async () => {
  const tempDir = createTestDirectory();
  rmSync(tempDir, { recursive: true, force: true });
  mkdirSync(tempDir, { recursive: true });
  writeFileSync(join(tempDir, "package.json"), '{"dependencies":{"lodash":"4.17.21"}}\n');
  writeFileSync(
    join(tempDir, "Cargo.toml"),
    '[package]\nname = "mixed-provider"\n\n[dependencies]\nserde = "1.0.0"\n',
  );

  try {
    await assertRejects(
      checkFiles({
        codependencies: ["lodash"],
        rootDir: tempDir,
        files: ["package.json", "Cargo.toml"],
        mode: "verbose",
        isTesting: true,
        silent: true,
      }),
      "Latest resolution currently supports one provider",
    );
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
});

test("checkFiles => allows mixed-provider explicit pins", async () => {
  const tempDir = createTestDirectory();
  const workflowDir = join(tempDir, ".github", "workflows");
  rmSync(tempDir, { recursive: true, force: true });
  mkdirSync(workflowDir, { recursive: true });
  writeFileSync(join(tempDir, "package.json"), '{"dependencies":{"lodash":"4.17.21"}}\n');
  writeFileSync(join(tempDir, "Dockerfile"), "FROM alpine:3.20\n");
  writeFileSync(
    join(workflowDir, "ci.yml"),
    "name: ci\njobs:\n  test:\n    steps:\n      - uses: actions/checkout@v4\n",
  );

  try {
    await assert.deepStrictEqual(
      await checkFiles({
        codependencies: [{ lodash: "4.17.21" }, { alpine: "3.20" }, { "actions/checkout": "v4" }],
        rootDir: tempDir,
        files: ["package.json", "Dockerfile", ".github/workflows/ci.yml"],
        mode: "verbose",
        isTesting: true,
        silent: true,
      }),
      [],
    );
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
});

test("checkFiles => logs thrown errors in debug mode", async () => {
  const tempDir = createTestDirectory();
  rmSync(tempDir, { recursive: true, force: true });
  mkdirSync(tempDir, { recursive: true });
  writeFileSync(join(tempDir, "package.json"), "{ invalid json");

  const debugSpy = mock.method(logger, "debug", () => {});
  try {
    await assertRejects(
      checkFiles({
        codependencies: [{ lodash: "4.17.21" }],
        rootDir: tempDir,
        files: ["package.json"],
        debug: true,
        permissive: false,
        isTesting: true,
      }),
    );
    assertCalledWith(debugSpy, match.stringContaining("SyntaxError"));
  } finally {
    debugSpy.mock.restore();
    rmSync(tempDir, { recursive: true, force: true });
  }
});
