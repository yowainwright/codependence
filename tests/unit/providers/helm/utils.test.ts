import assert from "node:assert/strict";
import { test } from "node:test";
import type { DependencyManifest } from "../../../../src/providers/types";
import { parseManifest, updateHelmManifest } from "../../../../src/providers/helm/utils";

interface HelmCase {
  name: string;
  content: string;
  expected: DependencyManifest;
  keys: string[];
  pins: Record<string, string>;
  written: string;
}

const filePath = "/repo/payments/Chart.yaml";

const cases: HelmCase[] = [
  {
    name: "keeps the last duplicate dependency version and updates every safe occurrence",
    content:
      "dependencies:\n  - name: redis\n    repository: https://charts.example.com\n    version: 1.2.3 # first\n  - name: postgresql\n    repository: https://charts.example.com\n    version: 7.8.9\n  - version: 2.3.4 # last\n    repository: https://charts.example.com\n    name: redis\n",
    expected: { filePath, name: "payments", dependencies: { redis: "2.3.4", postgresql: "7.8.9" } },
    keys: ["redis", "postgresql"],
    pins: { redis: "3.0.0" },
    written:
      "dependencies:\n  - name: redis\n    repository: https://charts.example.com\n    version: 3.0.0 # first\n  - name: postgresql\n    repository: https://charts.example.com\n    version: 7.8.9\n  - version: 3.0.0 # last\n    repository: https://charts.example.com\n    name: redis\n",
  },
  {
    name: "finalizes the last dependency without a trailing newline",
    content:
      "dependencies:\n  - name: redis\n    repository: https://charts.example.com\n    version: '1.2.3' # keep",
    expected: { filePath, name: "payments", dependencies: { redis: "1.2.3" } },
    keys: ["redis"],
    pins: { redis: "1.2.4" },
    written:
      "dependencies:\n  - name: redis\n    repository: https://charts.example.com\n    version: '1.2.4' # keep",
  },
  {
    name: "preserves indentless dependency sequences",
    content:
      "dependencies:\n- name: redis\n  repository: https://charts.example.com\n  version: 1.2.3 # keep\nappVersion: 9.0.0\n",
    expected: { filePath, name: "payments", dependencies: { redis: "1.2.3" } },
    keys: ["redis"],
    pins: { redis: "1.2.4" },
    written:
      "dependencies:\n- name: redis\n  repository: https://charts.example.com\n  version: 1.2.4 # keep\nappVersion: 9.0.0\n",
  },
  {
    name: "stops at root sections and preserves chart metadata",
    content:
      "name: chart-name\nversion: 1.0.0\ndependencies:\n  - name: redis\n    repository: https://charts.example.com\n    version: 1.2.3 # dependency\nversion: 1.1.0 # chart\nmaintainers:\n  - name: ignored\n    version: 9.9.9\n",
    expected: { filePath, name: "payments", version: "1.1.0", dependencies: { redis: "1.2.3" } },
    keys: ["redis"],
    pins: { redis: "1.2.4" },
    written:
      "name: chart-name\nversion: 1.0.0\ndependencies:\n  - name: redis\n    repository: https://charts.example.com\n    version: 1.2.4 # dependency\nversion: 1.1.0 # chart\nmaintainers:\n  - name: ignored\n    version: 9.9.9\n",
  },
  {
    name: "records the last nonempty version field in a dependency",
    content:
      "dependencies:\n  - name: redis\n    repository: https://charts.example.com\n    version: 1.2.3 # first\n    version: 1.2.4 # selected\n    version:\n",
    expected: { filePath, name: "payments", dependencies: { redis: "1.2.4" } },
    keys: ["redis"],
    pins: { redis: "1.2.5" },
    written:
      "dependencies:\n  - name: redis\n    repository: https://charts.example.com\n    version: 1.2.3 # first\n    version: 1.2.5 # selected\n    version:\n",
  },
  {
    name: "skips unsafe entries when updating a repeated dependency name",
    content:
      'dependencies:\n  - name: redis\n    repository: https://charts.example.com\n    version: 1.2.3 # safe\n  - name: redis\n    repository: file://../redis\n    version: 2.0.0 # local\n  - name: redis\n    repository: https://charts.example.com\n    version: "{{ .Values.redis }}" # template\n  - name: redis\n    repository: https://charts.example.com\n    version: "sha256:abcdef" # digest\n',
    expected: { filePath, name: "payments", dependencies: { redis: "1.2.3" } },
    keys: ["redis"],
    pins: { redis: "1.2.4" },
    written:
      'dependencies:\n  - name: redis\n    repository: https://charts.example.com\n    version: 1.2.4 # safe\n  - name: redis\n    repository: file://../redis\n    version: 2.0.0 # local\n  - name: redis\n    repository: https://charts.example.com\n    version: "{{ .Values.redis }}" # template\n  - name: redis\n    repository: https://charts.example.com\n    version: "sha256:abcdef" # digest\n',
  },
  {
    name: "preserves quoted dependency updates and unrelated pins",
    content:
      "dependencies:\n  - name: redis\n    repository: https://charts.example.com\n    version: '1.2.3' # single\n  - name: postgresql\n    repository: https://charts.example.com\n    version: \"7.8.9\" # double\n  - name: nginx\n    repository: https://charts.example.com\n    version: 4.5.6 # unrequested\n",
    expected: {
      filePath,
      name: "payments",
      dependencies: { redis: "1.2.3", postgresql: "7.8.9", nginx: "4.5.6" },
    },
    keys: ["redis", "postgresql", "nginx"],
    pins: { postgresql: "7.9.0", absent: "9.9.9", redis: "1.2.4" },
    written:
      "dependencies:\n  - name: redis\n    repository: https://charts.example.com\n    version: '1.2.4' # single\n  - name: postgresql\n    repository: https://charts.example.com\n    version: \"7.9.0\" # double\n  - name: nginx\n    repository: https://charts.example.com\n    version: 4.5.6 # unrequested\n",
  },
];

cases.forEach(({ name, content, expected, keys, pins, written }) => {
  test(name, () => {
    const requested = Object.freeze({ ...pins });
    const manifest = parseManifest(filePath, content);
    assert.deepEqual(manifest, expected);
    assert.deepEqual(Object.keys(manifest.dependencies), keys);
    assert.equal(updateHelmManifest(content, requested), written);
    assert.deepEqual(requested, pins);
  });
});

test("preserves CRLF chart bytes when no pin matches", () => {
  const content =
    'version: 1.0.0\r\ndependencies:\r\n  - name: redis\r\n    repository: https://charts.example.com\r\n    version: "1.2.3" # keep\r\n\r\n';
  const pins = Object.freeze({ postgresql: "7.9.0" });
  assert.equal(updateHelmManifest(content, pins), content);
  assert.deepEqual(pins, { postgresql: "7.9.0" });
});
