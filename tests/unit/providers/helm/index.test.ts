import { beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "fs";
import { join } from "path";
import { HelmProvider } from "../../../../src/providers/helm";
import { isChartManifest, parseManifest } from "../../../../src/providers/helm/utils";

test("reads Windows chart paths as chart dependencies", () => {
  const chartPath = "C:\\repo\\charts\\api\\Chart.yaml";
  const content =
    "apiVersion: v2\nname: api\ndependencies:\n  - name: redis\n    version: 20.6.3\n    repository: https://charts.bitnami.com/bitnami\n";
  assert.strictEqual(isChartManifest(chartPath), true);
  assert.strictEqual(isChartManifest("C:\\repo\\charts\\api\\values.yaml"), false);
  assert.deepStrictEqual(parseManifest(chartPath, content).dependencies, { redis: "20.6.3" });
});

const readAndUpdateExplicitValuesImageTagsContent = `image:
  registry: docker.io
  repository: bitnami/nginx
  tag: "1.27.0" # deployed image
sidecar:
  image:
    repository: redis
    tag: 7.2.4
templated:
  image:
    repository: "{{ .Values.image.repository }}"
    tag: latest
`;

const readAndUpdateExplicitValuesImageTagsExpected = `image:
  registry: docker.io
  repository: bitnami/nginx
  tag: "1.27.1" # deployed image
sidecar:
  image:
    repository: redis
    tag: 7.2.5
templated:
  image:
    repository: "{{ .Values.image.repository }}"
    tag: latest
`;

const ignoreNonImageRepositoryTagMappingsInValuesContent = `chartRepository:
  repository: https://charts.bitnami.com/bitnami
  tag: stable
image:
  repository: bitnami/nginx
  tag: "1.27.0"
  metadata:
    repository: ignored/repo
    tag: 9.9.9
`;

const ignoreNonImageRepositoryTagMappingsInValuesExpected = `chartRepository:
  repository: https://charts.bitnami.com/bitnami
  tag: stable
image:
  repository: bitnami/nginx
  tag: "1.27.1"
  metadata:
    repository: ignored/repo
    tag: 9.9.9
`;

// eslint-disable-next-line max-lines-per-function -- Suite registration is declarative; test callbacks remain checked.
describe("HelmProvider", () => {
  const tmpDir = join(import.meta.dirname, ".tmp-helm-test");
  const chartDir = join(tmpDir, "payments");
  const chartPath = join(chartDir, "Chart.yaml");

  beforeEach(() => {
    rmSync(tmpDir, { recursive: true, force: true });
    mkdirSync(chartDir, { recursive: true });
  });

  test("should expose provider metadata", () => {
    const provider = new HelmProvider();

    assert.strictEqual(provider.language, "helm");
    assert.deepStrictEqual(provider.capabilities, {
      supportsLatestResolution: false,
      supportsPreciseMode: false,
      versionStrategy: "semver",
    });
    assert.strictEqual(provider.validatePackageName("bitnami/redis"), true);
    assert.strictEqual(provider.validatePackageName("bad chart"), false);
  });

  test("should reject automatic version resolution", async () => {
    const provider = new HelmProvider();

    await assert.rejects(() => provider.getLatestVersion("redis"), /Helm provider requires/);
  });

  test("a direct Helm write rejects one pin for two chart repositories", () => {
    const content = [
      "dependencies:",
      "  - name: redis",
      "    repository: https://charts.example.com/one",
      "    version: '1.0.0'",
      "  - name: redis",
      "    repository: https://charts.example.com/two",
      "    version: '1.0.0'",
    ].join("\r\n");
    writeFileSync(chartPath, content);
    const provider = new HelmProvider();
    const manifest = { filePath: chartPath, dependencies: { redis: "2.0.0" } };
    assert.throws(
      () => provider.writeManifest(chartPath, manifest),
      /Ambiguous dependency "redis"/,
    );
    assert.equal(readFileSync(chartPath, "utf8"), content);
  });

  test("should read Chart.yaml dependency versions", () => {
    const content = `apiVersion: v2
name: chart-name
version: 1.0.0
appVersion: "2.0.0"
dependencies:
  - name: redis
    version: 20.6.3
    repository: https://charts.bitnami.com/bitnami
  - name: postgresql
    repository: https://charts.bitnami.com/bitnami
    version: "15.1.0"
`;
    writeFileSync(chartPath, content);
    const provider = new HelmProvider();

    assert.deepStrictEqual(provider.readManifest(chartPath), {
      filePath: chartPath,
      name: "payments",
      version: "1.0.0",
      dependencies: {
        postgresql: "15.1.0",
        redis: "20.6.3",
      },
    });
  });

  test("should update Chart.yaml dependency versions and preserve unrelated content", () => {
    const content = `apiVersion: v2
name: chart-name
version: 1.0.0
appVersion: "2.0.0"
dependencies:
  - name: redis # cache chart
    version: 20.6.3 # keep suffix
    repository: https://charts.bitnami.com/bitnami
`;
    writeFileSync(chartPath, content);
    const provider = new HelmProvider();

    provider.writeManifest(chartPath, {
      filePath: chartPath,
      name: "payments",
      version: "1.0.0",
      dependencies: { redis: "20.7.0" },
    });

    assert.strictEqual(
      readFileSync(chartPath, "utf8"),
      `apiVersion: v2
name: chart-name
version: 1.0.0
appVersion: "2.0.0"
dependencies:
  - name: redis # cache chart
    version: 20.7.0 # keep suffix
    repository: https://charts.bitnami.com/bitnami
`,
    );
  });

  test("should update Chart.yaml dependency versions before dependency names", () => {
    const content = `apiVersion: v2
name: chart-name
version: 1.0.0
dependencies:
  - version: 20.6.3 # keep suffix
    repository: https://charts.bitnami.com/bitnami
    name: redis # cache chart
`;
    writeFileSync(chartPath, content);
    const provider = new HelmProvider();

    provider.writeManifest(chartPath, {
      filePath: chartPath,
      name: "payments",
      version: "1.0.0",
      dependencies: { redis: "20.7.0" },
    });

    assert.strictEqual(
      readFileSync(chartPath, "utf8"),
      `apiVersion: v2
name: chart-name
version: 1.0.0
dependencies:
  - version: 20.7.0 # keep suffix
    repository: https://charts.bitnami.com/bitnami
    name: redis # cache chart
`,
    );
  });

  test("retains skipped chart declarations without exposing them as editable pins", () => {
    const digest = `sha256:${"a".repeat(64)}`;
    const content = [
      "dependencies:",
      "  - name: redis",
      "    repository: file://../redis",
      "    version: 1.0.0",
      "  - name: redis",
      "    repository: https://charts.example.com",
      `    version: "${digest}"`,
    ].join("\r\n");
    writeFileSync(chartPath, content);
    const { deps, manifest } = new HelmProvider().readPackageFile(chartPath);
    assert.deepEqual(manifest.dependencies, {});
    assert.equal(deps[0].skipReason, "local-dependency");
    assert.equal(deps[1].currentDigest, digest);
    assert.equal(deps[1].lineNumber, 7);
    assert.ok(deps[1].skipReason);
  });

  test("skips nameless charts and reports missing versions and invalid names", () => {
    const content = [
      "dependencies:",
      "  - version: 2.0.0",
      "    repository: https://charts.example.com",
      "  - name: redis",
      "    repository: https://charts.example.com",
      "  - name: bad chart",
      "    version: 1.2.3",
      "    repository: https://charts.example.com",
    ].join("\n");
    writeFileSync(chartPath, content);
    const { deps, manifest } = new HelmProvider().readPackageFile(chartPath);
    assert.deepEqual(manifest.dependencies, {});
    assert.deepEqual(
      deps.map(({ depName, lineNumber, skipReason }) => [depName, lineNumber, skipReason]),
      [
        ["redis", 4, "unspecified-version"],
        ["bad chart", 7, "invalid-name"],
      ],
    );
  });

  test("should ignore unsafe Chart.yaml dependencies", () => {
    const content = `apiVersion: v2
name: chart-name
version: "{{ .Values.version }}"
dependencies:
  - name: redis
    version: 20.6.3
    repository: file://../redis
  - name: templated
    version: "{{ .Values.templated }}"
    repository: https://charts.example.com
  - name: digest
    version: sha256:aaaaaaaa
    repository: https://charts.example.com
  - name: safe
    condition: safe.enabled
    repository: https://charts.example.com
    version: 1.2.3
maintainers:
  - name: Team
`;
    writeFileSync(chartPath, content);
    const provider = new HelmProvider();

    assert.deepStrictEqual(provider.readManifest(chartPath), {
      filePath: chartPath,
      name: "payments",
      dependencies: {
        safe: "1.2.3",
      },
    });
  });

  test("updates only the selected inline image tag and preserves formatting", () => {
    const valuesPath = join(chartDir, "values.yaml");
    const content = 'api:\r\n  image: "redis:7.2.4" # keep\r\nworker:\r\n  image: redis:7.0.0\r\n';
    writeFileSync(valuesPath, content);
    const provider = new HelmProvider();
    const { manifest } = provider.readPackageFile(valuesPath);
    assert.deepEqual(manifest.dependencyVersions?.redis, ["7.2.4", "7.0.0"]);

    provider.writeManifest(valuesPath, {
      ...manifest,
      dependencies: { redis: "7.2.5" },
      resolvedDependencyVersions: { redis: { "7.2.4": "7.2.5", "7.0.0": "7.0.0" } },
    });
    assert.equal(readFileSync(valuesPath, "utf8"), content.replace("7.2.4", "7.2.5"));
  });

  test("leaves images with missing or invalid tags untouched", () => {
    const valuesPath = join(chartDir, "values.yaml");
    const content =
      "cache:\n  image:\n    repository: redis\nworker:\n  image:\n    repository: redis\n    tag: invalid tag\n";
    writeFileSync(valuesPath, content);
    const provider = new HelmProvider();
    assert.deepEqual(provider.readPackageFile(valuesPath).deps, []);
    provider.writeManifest(valuesPath, { filePath: valuesPath, dependencies: { redis: "7.2.5" } });
    assert.equal(readFileSync(valuesPath, "utf8"), content);
  });

  test("should read and update explicit values image tags", () => {
    const valuesPath = join(chartDir, "values.yaml");

    writeFileSync(valuesPath, readAndUpdateExplicitValuesImageTagsContent);
    const provider = new HelmProvider();

    assert.deepStrictEqual(provider.readManifest(valuesPath), {
      filePath: valuesPath,
      name: "payments",
      dependencies: {
        "docker.io/bitnami/nginx": "1.27.0",
        redis: "7.2.4",
      },
      dependencyVersions: {
        "docker.io/bitnami/nginx": ["1.27.0"],
        redis: ["7.2.4"],
      },
    });

    provider.writeManifest(valuesPath, {
      filePath: valuesPath,
      dependencies: {
        "docker.io/bitnami/nginx": "1.27.1",
        redis: "7.2.5",
      },
    });

    assert.strictEqual(
      readFileSync(valuesPath, "utf8"),
      readAndUpdateExplicitValuesImageTagsExpected,
    );
  });

  test("should ignore non-image repository tag mappings in values", () => {
    const valuesPath = join(chartDir, "values.yaml");

    writeFileSync(valuesPath, ignoreNonImageRepositoryTagMappingsInValuesContent);
    const provider = new HelmProvider();

    assert.deepStrictEqual(provider.readManifest(valuesPath), {
      filePath: valuesPath,
      name: "payments",
      dependencies: {
        "bitnami/nginx": "1.27.0",
      },
      dependencyVersions: {
        "bitnami/nginx": ["1.27.0"],
      },
    });

    provider.writeManifest(valuesPath, {
      filePath: valuesPath,
      dependencies: {
        "bitnami/nginx": "1.27.1",
        "https://charts.bitnami.com/bitnami": "latest",
        "ignored/repo": "10.0.0",
      },
    });

    assert.strictEqual(
      readFileSync(valuesPath, "utf8"),
      ignoreNonImageRepositoryTagMappingsInValuesExpected,
    );
  });

  test("should keep values image tags when no matching dependency exists", () => {
    const valuesPath = join(chartDir, "values.yaml");
    const content = `image:
  repository: bitnami/nginx
  pullPolicy: IfNotPresent
  tag: 1.27.0
`;
    writeFileSync(valuesPath, content);
    const provider = new HelmProvider();

    provider.writeManifest(valuesPath, {
      filePath: valuesPath,
      dependencies: {},
    });

    assert.strictEqual(readFileSync(valuesPath, "utf8"), content);
  });
});
