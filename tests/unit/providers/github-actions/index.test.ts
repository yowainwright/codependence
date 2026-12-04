import { afterEach, beforeEach, describe, test, mock } from "node:test";
import assert from "node:assert/strict";
import { assertRejects, assertTextIncludes } from "../../../helpers/assertions";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "fs";
import { join } from "path";
import { checkFiles, requestDeduplicator, versionCache } from "../../../../src/manifest";
import type { CheckFiles } from "../../../../src/types";
import {
  GitHubActionsProvider,
  updateGitHubActionsUsesLine,
} from "../../../../src/providers/github-actions";
import { verifiedTrackingRefs } from "../../../../src/providers/github-actions/utils";

const jsonResponse = (value: unknown, status = 200): Response =>
  new Response(JSON.stringify(value), {
    status,
    headers: { "Content-Type": "application/json" },
  });

afterEach(() => {
  mock.restoreAll();
  requestDeduplicator.clear();
  versionCache.clear();
  verifiedTrackingRefs.clear();
});

// eslint-disable-next-line max-lines-per-function -- Suite registration is declarative; test callbacks remain checked.
describe("GitHubActionsProvider", () => {
  const tmpDir = join(import.meta.dirname, ".tmp-github-actions-test");
  const workflowPath = join(tmpDir, "ci.yml");
  const shaSegment = "0123456789abcdef";
  const sha1Ref = `${shaSegment}${shaSegment}01234567`;
  const sha256Ref = shaSegment.repeat(4);
  const latestSha = "a".repeat(40);
  const policy: CheckFiles = {
    rootDir: tmpDir,
    files: ["ci.yml"],
    language: "github-actions",
    mode: "precise",
    update: true,
    silent: true,
  };

  beforeEach(() => {
    rmSync(tmpDir, { recursive: true, force: true });
    mkdirSync(tmpDir, { recursive: true });
  });

  test("should expose provider metadata", () => {
    const provider = new GitHubActionsProvider();

    assert.strictEqual(provider.language, "github-actions");
    assert.deepStrictEqual(provider.capabilities, {
      supportsLatestResolution: true,
      supportsPreciseMode: true,
      versionStrategy: "exact",
    });
    assert.strictEqual(provider.validatePackageName("actions/checkout"), true);
    assert.strictEqual(provider.validatePackageName("local-action"), false);
  });

  test("should resolve the latest GitHub release", async () => {
    const fetch = mock.fn((url: string) => {
      const isCommitRequest = url.endsWith("/commits/v5.0.0");
      if (isCommitRequest) return Promise.resolve(jsonResponse({ sha: latestSha }));

      return Promise.resolve(jsonResponse({ tag_name: "v5.0.0" }));
    });
    const token = crypto.randomUUID();
    const authorization = `Bearer ${token}`;
    const provider = new GitHubActionsProvider({
      apiUrl: "https://github.example/api/v3/",
      fetch,
      token,
    });

    const version = await provider.getLatestVersion("actions/checkout/sub-action");

    assert.strictEqual(version, latestSha);
    assert.strictEqual(fetch.mock.callCount(), 2);
    assert.strictEqual(
      fetch.mock.calls[0].arguments[0],
      "https://github.example/api/v3/repos/actions/checkout/releases/latest",
    );
    assert.deepStrictEqual(fetch.mock.calls[0].arguments[1].headers, {
      Accept: "application/vnd.github+json",
      Authorization: authorization,
      "User-Agent": "codependence",
    });
    assert.strictEqual(
      fetch.mock.calls[1].arguments[0],
      "https://github.example/api/v3/repos/actions/checkout/commits/v5.0.0",
    );
  });

  test("should fall back to the newest stable repository tag", async () => {
    let requestCount = 0;
    const fetch = mock.fn(() => {
      requestCount += 1;
      const isReleaseRequest = requestCount === 1;
      if (isReleaseRequest) return Promise.resolve(jsonResponse({}, 404));

      const isTagsRequest = requestCount === 2;
      if (isTagsRequest) {
        return Promise.resolve(
          jsonResponse([
            { name: "nightly" },
            { name: "v5" },
            { name: "v5.0.0-beta.1" },
            { name: "v5.0.0" },
            { name: "v4.2.2" },
          ]),
        );
      }

      return Promise.resolve(jsonResponse({ sha: latestSha }));
    });
    const provider = new GitHubActionsProvider({ fetch });

    const version = await provider.getLatestVersion("actions/checkout");

    assert.strictEqual(version, latestSha);
    assert.strictEqual(fetch.mock.callCount(), 3);
  });

  test("should reject a release without a stable fallback tag", async () => {
    let requestCount = 0;
    const fetch = mock.fn(() => {
      requestCount += 1;
      if (requestCount === 1) return Promise.resolve(jsonResponse({}, 200));
      return Promise.resolve(jsonResponse([{ name: "nightly" }]));
    });
    const provider = new GitHubActionsProvider({ fetch });

    await assertRejects(
      provider.getLatestVersion("actions/checkout"),
      "No stable GitHub Action tag found",
    );
  });

  test("should report GitHub API failures", async () => {
    const fetch = mock.fn(() =>
      Promise.resolve(new Response(null, { status: 403, statusText: "Forbidden" })),
    );
    const provider = new GitHubActionsProvider({ fetch });

    await assertRejects(
      provider.getLatestVersion("actions/checkout"),
      "GitHub API request failed for actions/checkout: 403 Forbidden",
    );
  });

  test("should read external action refs", () => {
    const content = `name: ci
jobs:
  test:
    steps:
      - uses: actions/checkout@v4
      - uses: "actions/setup-node@v4"
      - uses: actions/cache@${sha1Ref}
      - uses: actions/upload-artifact@${sha256Ref}
      - uses: ./local-action
      - uses: docker://alpine:3.20
`;
    writeFileSync(workflowPath, content);

    const provider = new GitHubActionsProvider();
    const manifest = provider.readManifest(workflowPath);

    assert.deepStrictEqual(manifest.dependencies, {
      "actions/checkout": "v4",
      "actions/setup-node": "v4",
      "actions/cache": sha1Ref,
      "actions/upload-artifact": sha256Ref,
    });
  });

  test("should preserve every version for repeated action refs", () => {
    const content = `jobs:
  lint:
    steps:
      - uses: actions/checkout@v3
  test:
    steps:
      - uses: actions/checkout@${latestSha}
`;
    writeFileSync(workflowPath, content);

    const provider = new GitHubActionsProvider();
    const manifest = provider.readManifest(workflowPath);

    assert.strictEqual(manifest.dependencies["actions/checkout"], latestSha);
    assert.deepStrictEqual(manifest.dependencyVersions?.["actions/checkout"], ["v3", latestSha]);
  });

  test("should update SHA pins with their release labels", async () => {
    const content = `steps:
  - uses: actions/checkout@${sha1Ref} # v4.0.0
`;
    writeFileSync(workflowPath, content);
    const fetch = mock.fn((url: string) => {
      const isCommitRequest = url.endsWith("/commits/v5.0.0");
      if (isCommitRequest) return Promise.resolve(jsonResponse({ sha: latestSha }));

      return Promise.resolve(jsonResponse({ tag_name: "v5.0.0" }));
    });
    const provider = new GitHubActionsProvider({ fetch });
    const version = await provider.getLatestVersion("actions/checkout");

    provider.writeManifest(workflowPath, {
      filePath: workflowPath,
      dependencies: { "actions/checkout": version },
    });

    const updated = readFileSync(workflowPath, "utf8");
    assertTextIncludes(updated, `uses: actions/checkout@${latestSha} # v5.0.0`);
  });

  test("should update external action refs", () => {
    const content = `steps:
  - uses: actions/checkout@v3
  - uses: "actions/setup-node@v3"
  - uses: actions/cache@${sha1Ref}
  - uses: actions/upload-artifact@${sha256Ref}
  - uses: ./local-action
`;
    writeFileSync(workflowPath, content);

    const provider = new GitHubActionsProvider();
    provider.writeManifest(workflowPath, {
      filePath: workflowPath,
      dependencies: {
        "actions/checkout": "v4",
        "actions/setup-node": "v4",
        "actions/cache": "v5",
        "actions/upload-artifact": "v5",
      },
    });

    const updated = readFileSync(workflowPath, "utf8");

    assert.match(updated, /uses: actions\/checkout@v4/);
    assert.match(updated, /uses: "actions\/setup-node@v4"/);
    assertTextIncludes(updated, `uses: actions/cache@${sha1Ref}`);
    assertTextIncludes(updated, `uses: actions/upload-artifact@${sha256Ref}`);
    assert.match(updated, /uses: \.\/local-action/);
  });

  test("should refresh safe release labels in action refs", () => {
    const unlabeled = updateGitHubActionsUsesLine(
      "      - uses: actions/checkout@v4",
      { "actions/checkout": "v5" },
      { "actions/checkout": "v5.0.0" },
    );
    const invalidComment = updateGitHubActionsUsesLine(
      "      - uses: actions/checkout@v4 # pinned",
      { "actions/checkout": "v5" },
      { "actions/checkout": "v5.0.0" },
    );

    assert.strictEqual(unlabeled, "      - uses: actions/checkout@v5 # v5.0.0");
    assert.strictEqual(invalidComment, "      - uses: actions/checkout@v5 # pinned");
  });

  test("an explicit SHA preserves an unverified comment", () => {
    const line = `- uses: owner/audited@${sha1Ref} # audited`;
    const updated = updateGitHubActionsUsesLine(line, { "owner/audited": latestSha });
    assert.strictEqual(updated, `- uses: owner/audited@${latestSha} # audited`);
  });

  const missingCommentRefs = [
    { status: 404, body: { message: "Not Found" } },
    { status: 422, body: { message: "No commit found for SHA: pinned" } },
  ];

  missingCommentRefs.forEach(({ status, body }) => {
    test(`a missing comment ref (${status}) updates from releases and preserves the note`, async () => {
      const fetch = (url: string): Promise<Response> => {
        if (url.endsWith("/commits/pinned")) return Promise.resolve(jsonResponse(body, status));
        if (url.endsWith("/releases/latest"))
          return Promise.resolve(jsonResponse({ tag_name: "v2.0.0" }));
        assert.ok(url.endsWith("/commits/v2.0.0"));
        return Promise.resolve(jsonResponse({ sha: latestSha }));
      };
      const provider = new GitHubActionsProvider({ fetch });
      const resolve = provider.getLatestVersion.bind(provider);
      mock.method(GitHubActionsProvider.prototype, "getLatestVersion", resolve);
      writeFileSync(workflowPath, `steps:\n  - uses: owner/noted@${sha1Ref} # pinned\n`);

      await checkFiles(policy);

      const expected = `steps:\n  - uses: owner/noted@${latestSha} # pinned\n`;
      assert.strictEqual(readFileSync(workflowPath, "utf8"), expected);
    });
  });

  const commentRefFailures = [
    { status: 401, message: "Bad credentials" },
    { status: 403, message: "Forbidden" },
    { status: 422, message: "Validation failed, or the endpoint has been spammed." },
    { status: 429, message: "Too Many Requests" },
    { status: 500, message: "Internal Server Error" },
  ];

  commentRefFailures.forEach(({ status, message }) => {
    test(`a comment ref failure (${status}) leaves the workflow unchanged`, async () => {
      const fetch = (url: string): Promise<Response> => {
        if (url.endsWith("/commits/main"))
          return Promise.resolve(jsonResponse({ message }, status));
        if (url.endsWith("/releases/latest"))
          return Promise.resolve(jsonResponse({ tag_name: "v2.0.0" }));
        return Promise.resolve(jsonResponse({ sha: latestSha }));
      };
      const provider = new GitHubActionsProvider({ fetch });
      const resolve = provider.getLatestVersion.bind(provider);
      mock.method(GitHubActionsProvider.prototype, "getLatestVersion", resolve);
      const content = `steps:\n  - uses: owner/protected@${sha1Ref} # main\n`;
      writeFileSync(workflowPath, content);

      await assertRejects(
        checkFiles(policy),
        `GitHub API request failed for owner/protected: ${status}`,
      );

      assert.strictEqual(readFileSync(workflowPath, "utf8"), content);
    });
  });

  test("a missing direct branch ref does not fall back to releases", async () => {
    const fetch = (url: string): Promise<Response> => {
      assert.ok(url.endsWith("/commits/missing"));
      return Promise.resolve(jsonResponse({ message: "No commit found for SHA: missing" }, 422));
    };
    const provider = new GitHubActionsProvider({ fetch });

    await assertRejects(provider.getLatestVersion("owner/action", "missing"), "422");
  });

  test("a comment ref network failure leaves the workflow unchanged", async () => {
    const fetch = (url: string): Promise<Response> => {
      if (url.endsWith("/commits/main")) return Promise.reject(new Error("ENOTFOUND"));
      if (url.endsWith("/releases/latest"))
        return Promise.resolve(jsonResponse({ tag_name: "v2.0.0" }));
      return Promise.resolve(jsonResponse({ sha: latestSha }));
    };
    const provider = new GitHubActionsProvider({ fetch });
    const resolve = provider.getLatestVersion.bind(provider);
    mock.method(GitHubActionsProvider.prototype, "getLatestVersion", resolve);
    const content = `steps:\n  - uses: owner/offline@${sha1Ref} # main\n`;
    writeFileSync(workflowPath, content);

    await assertRejects(checkFiles(policy), "ENOTFOUND");

    assert.strictEqual(readFileSync(workflowPath, "utf8"), content);
  });

  test("should pin a named ref and preserve its tracking label", async () => {
    const fetch = (url: string): Promise<Response> => {
      assert.ok(url.endsWith("/commits/release%2Fnext"));
      return Promise.resolve(jsonResponse({ sha: latestSha }));
    };
    const provider = new GitHubActionsProvider({ fetch });
    const version = await provider.getLatestVersion("owner/action", "release/next");
    writeFileSync(workflowPath, "steps:\n  - uses: owner/action@release/next # keep this note\n");

    provider.writeManifest(workflowPath, {
      filePath: workflowPath,
      dependencies: { "owner/action": version },
    });

    const expected = `steps:\n  - uses: owner/action@${latestSha} # release/next # keep this note\n`;
    assert.strictEqual(readFileSync(workflowPath, "utf8"), expected);
  });

  test("an explicit SHA removes verified tracking labels and preserves trailing notes", async () => {
    const action = "owner/pinned";
    const fetch = (): Promise<Response> => Promise.resolve(jsonResponse({ sha: latestSha }));
    const provider = new GitHubActionsProvider({ fetch });
    await provider.getLatestVersion(action, "main");
    const current = `  - uses: ${action}@${sha1Ref}`;
    const pinned = `  - uses: ${action}@${latestSha}`;
    const before = ["steps:", `${current} # main`, `${current} # main # audit`, ""].join("\n");
    writeFileSync(workflowPath, before);

    await checkFiles({ ...policy, mode: "verbose", codependencies: [{ [action]: latestSha }] });

    const expected = ["steps:", pinned, `${pinned} ## audit`, ""].join("\n");
    assert.strictEqual(readFileSync(workflowPath, "utf8"), expected);
    const manifest = new GitHubActionsProvider().readManifest(workflowPath);
    assert.strictEqual(manifest.dependencyRefs?.[action]?.[latestSha], latestSha);
  });

  test("a release label replaces a verified tracking ref and keeps the workflow note", async () => {
    const fetch = (): Promise<Response> => Promise.resolve(jsonResponse({ sha: latestSha }));
    const provider = new GitHubActionsProvider({ fetch });
    await provider.getLatestVersion("owner/release", "main");
    const line = `- uses: owner/release@${sha1Ref} # main # audited`;
    const dependencies = { "owner/release": latestSha };
    const labels = { "owner/release": "v2" };
    const updated = updateGitHubActionsUsesLine(line, dependencies, labels);
    assert.strictEqual(updated, `- uses: owner/release@${latestSha} # v2 # audited`);
  });

  test("a per-ref resolution omits a release label belonging to a different SHA", () => {
    const line = `- uses: owner/mixed@${sha1Ref}`;
    const resolved = { "owner/mixed": { [sha1Ref]: latestSha } };
    const updated = updateGitHubActionsUsesLine(
      line,
      { "owner/mixed": sha256Ref },
      { "owner/mixed": "v3" },
      resolved,
    );
    assert.strictEqual(updated, `- uses: owner/mixed@${latestSha}`);
  });

  test("a numeric-starting branch resolves directly to its commit", async () => {
    const fetch = mock.fn((url: string) => {
      assert.strictEqual(url, "https://github.example/repos/owner/action/commits/2026-maintenance");
      return Promise.resolve(jsonResponse({ sha: latestSha }));
    });
    const provider = new GitHubActionsProvider({ fetch, apiUrl: "https://github.example" });
    const sha = await provider.getLatestVersion("owner/action", "2026-maintenance");

    assert.strictEqual(sha, latestSha);
    assert.strictEqual(fetch.mock.callCount(), 1);
  });

  test("should refresh a branch pin through the manifest policy", async () => {
    const fetch = (url: string): Promise<Response> => {
      assert.ok(url.endsWith("/commits/main"));
      return Promise.resolve(jsonResponse({ sha: latestSha }));
    };
    const provider = new GitHubActionsProvider({ fetch });
    const resolve = provider.getLatestVersion.bind(provider);
    mock.method(GitHubActionsProvider.prototype, "getLatestVersion", resolve);
    writeFileSync(workflowPath, `steps:\n  - uses: owner/action@${sha1Ref} # main\n`);

    await checkFiles(policy);

    const expected = `steps:\n  - uses: owner/action@${latestSha} # main\n`;
    assert.strictEqual(readFileSync(workflowPath, "utf8"), expected);
  });

  test("should preserve independent branches when one action is repeated", async () => {
    const developSha = "b".repeat(40);
    const fetch = (url: string): Promise<Response> => {
      if (url.endsWith("/commits/main")) return Promise.resolve(jsonResponse({ sha: latestSha }));
      assert.ok(url.endsWith("/commits/develop"));
      return Promise.resolve(jsonResponse({ sha: developSha }));
    };
    const provider = new GitHubActionsProvider({ fetch });
    const resolve = provider.getLatestVersion.bind(provider);
    mock.method(GitHubActionsProvider.prototype, "getLatestVersion", resolve);
    const content = `steps:\n  - uses: owner/action@${sha1Ref} # main\n  - uses: owner/action@develop\n`;
    writeFileSync(workflowPath, content);

    await checkFiles(policy);

    const expected = `steps:\n  - uses: owner/action@${latestSha} # main\n  - uses: owner/action@${developSha} # develop\n`;
    assert.strictEqual(readFileSync(workflowPath, "utf8"), expected);
  });

  test("should reject conflicting tracking refs for the same pinned SHA", () => {
    const content = `steps:\n  - uses: owner/action@${sha1Ref} # main\n  - uses: owner/action@${sha1Ref} # develop\n`;
    writeFileSync(workflowPath, content);
    const provider = new GitHubActionsProvider();

    assert.throws(() => provider.readManifest(workflowPath), /Conflicting tracking refs/);
    assert.strictEqual(readFileSync(workflowPath, "utf8"), content);
  });

  test("conflicting tracking refs across workflows leave both files intact", async () => {
    const otherPath = join(tmpDir, "release.yml");
    const current = `- uses: owner/action@${sha1Ref}`;
    const main = `${current} # main\n`;
    const release = `${current} # release\n`;
    writeFileSync(workflowPath, main);
    writeFileSync(otherPath, release);

    await assert.rejects(checkFiles({ ...policy, files: ["ci.yml", "release.yml"] }), {
      message: `Conflicting tracking refs for owner/action@${sha1Ref}`,
    });
    assert.strictEqual(readFileSync(workflowPath, "utf8"), main);
    assert.strictEqual(readFileSync(otherPath, "utf8"), release);
  });

  test("should reject invalid commit responses before pinning a named ref", async () => {
    const fetch = (): Promise<Response> => Promise.resolve(jsonResponse({ sha: "not-a-sha" }));
    const provider = new GitHubActionsProvider({ fetch });

    await assertRejects(provider.getLatestVersion("owner/action", "main"), "SHA");
  });

  test("should not guess a branch when a bare SHA has no stable release", async () => {
    const fetch = (url: string): Promise<Response> => {
      if (url.endsWith("/releases/latest")) return Promise.resolve(jsonResponse({}, 404));
      assert.ok(url.endsWith("/tags?per_page=100"));
      return Promise.resolve(jsonResponse([]));
    };
    const provider = new GitHubActionsProvider({ fetch });

    await assertRejects(
      provider.getLatestVersion("owner/action", sha1Ref),
      "No stable GitHub Action tag",
    );
  });

  test("should recheck a tracking ref when its label changes on the same SHA", async () => {
    const developSha = "b".repeat(40);
    const fetch = (url: string): Promise<Response> => {
      if (url.endsWith("/commits/main")) return Promise.resolve(jsonResponse({ sha: latestSha }));
      assert.ok(url.endsWith("/commits/develop"));
      return Promise.resolve(jsonResponse({ sha: developSha }));
    };
    const provider = new GitHubActionsProvider({ fetch });
    const resolve = provider.getLatestVersion.bind(provider);
    mock.method(GitHubActionsProvider.prototype, "getLatestVersion", resolve);
    writeFileSync(workflowPath, `steps:\n  - uses: owner/action@${sha1Ref} # main\n`);
    await checkFiles({ ...policy, dryRun: true, format: "json" });
    writeFileSync(workflowPath, `steps:\n  - uses: owner/action@${sha1Ref} # develop\n`);

    await checkFiles(policy);

    const expected = `steps:\n  - uses: owner/action@${developSha} # develop\n`;
    assert.strictEqual(readFileSync(workflowPath, "utf8"), expected);
  });

  test("should retain every branch resolution from preview through update", async () => {
    const developSha = "b".repeat(40);
    const fetch = (url: string): Promise<Response> => {
      if (url.endsWith("/commits/main")) return Promise.resolve(jsonResponse({ sha: latestSha }));
      assert.ok(url.endsWith("/commits/develop"));
      return Promise.resolve(jsonResponse({ sha: developSha }));
    };
    const provider = new GitHubActionsProvider({ fetch });
    const resolve = provider.getLatestVersion.bind(provider);
    mock.method(GitHubActionsProvider.prototype, "getLatestVersion", resolve);
    const content = `steps:\n  - uses: owner/action@${sha1Ref} # main\n  - uses: owner/action@develop\n`;
    writeFileSync(workflowPath, content);
    const preview = await checkFiles({ ...policy, dryRun: true, format: "json" });

    const result = await checkFiles({ ...policy, format: "json" });

    assert.deepStrictEqual(result, preview);
    const expected = `steps:\n  - uses: owner/action@${latestSha} # main\n  - uses: owner/action@${developSha} # develop\n`;
    assert.strictEqual(readFileSync(workflowPath, "utf8"), expected);
  });

  test("should keep release labels separate from branch tracking labels", async () => {
    const releaseSha = "b".repeat(40);
    const fetch = (url: string): Promise<Response> => {
      if (url.endsWith("/commits/main")) return Promise.resolve(jsonResponse({ sha: latestSha }));
      if (url.endsWith("/releases/latest"))
        return Promise.resolve(jsonResponse({ tag_name: "v2.0.0" }));
      assert.ok(url.endsWith("/commits/v2.0.0"));
      return Promise.resolve(jsonResponse({ sha: releaseSha }));
    };
    const provider = new GitHubActionsProvider({ fetch });
    const resolve = provider.getLatestVersion.bind(provider);
    mock.method(GitHubActionsProvider.prototype, "getLatestVersion", resolve);
    writeFileSync(workflowPath, "steps:\n  - uses: owner/action@v1\n  - uses: owner/action@main\n");

    await checkFiles(policy);

    const expected = `steps:\n  - uses: owner/action@${releaseSha} # v2.0.0\n  - uses: owner/action@${latestSha} # main\n`;
    assert.strictEqual(readFileSync(workflowPath, "utf8"), expected);
  });

  test("should update only workflows containing a changed branch", async () => {
    const developPath = join(tmpDir, "develop.yml");
    const developSha = "b".repeat(40);
    const fetch = (url: string): Promise<Response> => {
      if (url.endsWith("/commits/main")) return Promise.resolve(jsonResponse({ sha: latestSha }));
      assert.ok(url.endsWith("/commits/develop"));
      return Promise.resolve(jsonResponse({ sha: developSha }));
    };
    const provider = new GitHubActionsProvider({ fetch });
    const resolve = provider.getLatestVersion.bind(provider);
    mock.method(GitHubActionsProvider.prototype, "getLatestVersion", resolve);
    const main = `steps:\n  - uses: owner/action@${latestSha} # main\n`;
    writeFileSync(workflowPath, main);
    writeFileSync(developPath, `steps:\n  - uses: owner/action@${sha1Ref} # develop\n`);
    const write = mock.method(GitHubActionsProvider.prototype, "writeManifest");

    await checkFiles({ ...policy, files: ["ci.yml", "develop.yml"] });

    const writtenPaths = write.mock.calls.map((call) => call.arguments[0]);
    assert.deepStrictEqual(writtenPaths, [developPath]);
    assert.strictEqual(readFileSync(workflowPath, "utf8"), main);
    const expected = `steps:\n  - uses: owner/action@${developSha} # develop\n`;
    assert.strictEqual(readFileSync(developPath, "utf8"), expected);
  });

  test("updating a configured action leaves workflows without that action alone", async () => {
    const otherPath = join(tmpDir, "other.yml");
    const other = "- uses: owner/other@v2\n";
    writeFileSync(workflowPath, "- uses: owner/action@main\n");
    writeFileSync(otherPath, other);
    const lookup = mock.method(
      GitHubActionsProvider.prototype,
      "getLatestVersion",
      () => latestSha,
    );
    const write = mock.method(GitHubActionsProvider.prototype, "writeManifest");

    await checkFiles({
      ...policy,
      files: ["ci.yml", "other.yml"],
      mode: "verbose",
      codependencies: ["owner/action"],
    });

    assert.deepStrictEqual(
      lookup.mock.calls.map((call) => call.arguments),
      [["owner/action", "main"]],
    );
    assert.deepStrictEqual(
      write.mock.calls.map((call) => call.arguments[0]),
      [workflowPath],
    );
    assert.strictEqual(readFileSync(otherPath, "utf8"), other);
  });
});
