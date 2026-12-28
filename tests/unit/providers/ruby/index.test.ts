import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { RubyProvider } from "../../../../src/providers/ruby";
import { parseManifest, rubyLockfilePath } from "../../../../src/providers/ruby/utils";
import { checkFiles } from "../../../../src/manifest";
import { expandTargets } from "../../../../src/config";
import { detectLanguage } from "../../../../src/providers";
import { configureBinaryHost } from "../../../../src/cli/utils";
import {
  buildVersionDiff,
  constructExpectedVersion,
  isWithinLevel,
} from "../../../../src/manifest/utils";

const root = join(import.meta.dirname, ".tmp-ruby");
const source = 'source "https://rubygems.org"\n';
const repository = join(root, "repository");
let fixtureLock: Buffer | undefined;
const gemRepositoryScript = `require "rubygems"; require "zlib"; require "fileutils"; require "json"
Dir.chdir(ARGV[0]) do
  FileUtils.mkdir_p("quick/Marshal.4.8")
  versions = ARGV[2] ? JSON.parse(ARGV[2]) : ["1.0.0", "1.1.0", "2.0.0", "3.0.0.beta"]
  specs = versions.map do |version|
    spec = Gem::Specification.new do |gem|
      gem.name = ARGV[1] || "cdp-ruby-fixture"; gem.version = version
      gem.summary = "Codependence test fixture"; gem.authors = ["Codependence"]
      gem.files = []; gem.license = "MIT"
    end
    File.binwrite("quick/Marshal.4.8/#{spec.full_name}.gemspec.rz", Zlib::Deflate.deflate(Marshal.dump(spec)))
    [spec.name, spec.version, "ruby"]
  end
  stable, prereleases = specs.partition { |_, version, _| !version.prerelease? }
  { "specs" => stable, "latest_specs" => [stable.last], "prerelease_specs" => prereleases }.each do |name, entries|
    Zlib::GzipWriter.open("#{name}.4.8.gz") { |gzip| gzip.write(Marshal.dump(entries)) }
  end
end`;

before(() => {
  mkdirSync(repository, { recursive: true });
  execFileSync("ruby", ["-e", gemRepositoryScript, repository], { stdio: "pipe" });
});
after(() => rmSync(root, { recursive: true, force: true }));

const localProject = (name: string, filename = "Gemfile"): string => {
  const project = join(root, name);
  mkdirSync(project, { recursive: true });
  const path = join(project, filename);
  writeFileSync(
    path,
    `source ${JSON.stringify(`file://${repository}`)}\ngem "cdp-ruby-fixture", "1.0.0"\n`,
  );
  const lockfile = rubyLockfilePath(path);
  if (fixtureLock) {
    writeFileSync(lockfile, fixtureLock);
    return path;
  }
  execFileSync("bundle", ["lock", "--gemfile", path], { stdio: "pipe" });
  fixtureLock = readFileSync(lockfile);
  return path;
};

test("Ruby parser recognizes real gem calls, groups and multiline requirements", () => {
  const content =
    `${source}# gem "commented", "99"\n` +
    'group :development, :test do\n  gem("rspec", "~> 3.13")\nend\n' +
    'gem "rack",\n  ">= 3.0", "< 4.0", require: false\n';
  const manifest = parseManifest("Gemfile", content);
  assert.deepStrictEqual(manifest.dependencies, { rack: ">= 3.0, < 4.0" });
  assert.deepStrictEqual(manifest.devDependencies, { rspec: "~> 3.13" });
});

test("onboarding does not evaluate Ruby code", () => {
  const marker = join(root, "executed");
  const content = `${source}File.write(${JSON.stringify(marker)}, "bad")\ngem "rack", "3.0"\n`;
  assert.deepStrictEqual(parseManifest("Gemfile", content).dependencies, { rack: "3.0" });
  assert.throws(() => readFileSync(marker));
});

test("Ruby parsing uses native stdout through the binary host", (context) => {
  const execute = context.mock.fn((command: string, args: string[], cwd: string) => {
    const stdout = execFileSync(command, args, { cwd, encoding: "utf8" });
    return JSON.stringify({ stdout, stderr: "" });
  });
  const restore = configureBinaryHost(
    () => Promise.resolve("{}"),
    execute,
    () => Promise.resolve(""),
  );
  try {
    const manifest = parseManifest("Gemfile", 'gem "rack", "3.0.0"\n');
    assert.deepStrictEqual(manifest.dependencies, { rack: "3.0.0" });
    assert.strictEqual(execute.mock.calls[0].arguments[0], "ruby");
    assert.strictEqual(execute.mock.calls[0].arguments[2], process.cwd());
  } finally {
    restore();
  }
});

test("missing Ruby reports the runtime requirement for parsing and version lookup", async () => {
  const originalPath = process.env.PATH;
  try {
    process.env.PATH = root;
    assert.throws(() => parseManifest("Gemfile", ""), /requires Ruby 3\.3\+ and Bundler/);
    const provider = new RubyProvider(join(root, "Gemfile"));
    await assert.rejects(provider.getLatestVersion("rack"), /requires Ruby 3\.3\+ and Bundler/);
  } finally {
    if (originalPath === undefined) delete process.env.PATH;
    else process.env.PATH = originalPath;
  }
});

test("Ruby version lookup rejects invalid names and reports native failures", async () => {
  const path = join(root, "missing.Gemfile");
  const provider = new RubyProvider(path);
  assert.throws(() => provider.getLatestVersion("rack;echo"), /Invalid Ruby gem name/);
  await assert.rejects(provider.getLatestVersion("rack"), /Ruby\/Bundler:.*missing\.Gemfile/s);
});

test("Bundler targets route to Ruby and Gemfile discovery", () => {
  const project = join(root, "discovery");
  mkdirSync(project, { recursive: true });
  writeFileSync(join(project, "Gemfile"), `${source}gem "rack", "3.0.0"\n`);
  const [target] = expandTargets({ targets: [{ manager: "bundler", codependencies: ["rack"] }] });
  assert.strictEqual(target.language, "ruby");
  assert.deepStrictEqual(target.files, ["Gemfile", "gems.rb"]);
  assert.strictEqual(detectLanguage(project)[0].packageManager, "bundler");
});

test("shared dry-run and update preserve Ruby range precision", async () => {
  const project = join(root, "shared");
  mkdirSync(project, { recursive: true });
  const path = join(project, "Gemfile");
  const content = `${source}gem "rack", "~> 1.4"\n`;
  writeFileSync(path, content);
  const options = {
    rootDir: project,
    language: "ruby" as const,
    files: ["Gemfile"],
    codependencies: [{ rack: "1.5.3" }],
    update: true,
    lockfile: false,
    silent: true,
    format: "json" as const,
  };
  const preview = await checkFiles({ ...options, dryRun: true });
  assert.strictEqual(preview[0].installed, "~> 1.5");
  assert.strictEqual(readFileSync(path, "utf8"), content);
  await checkFiles(options);
  assert.strictEqual(readFileSync(path, "utf8"), `${source}gem "rack", "~> 1.5"\n`);
});

[
  { target: "2", expected: "~> 2.0.0" },
  { target: "2.0", expected: "~> 2.0.0" },
  { target: "2.0.beta1", expected: "~> 2.0.0.beta.1" },
].forEach(({ target, expected }) => {
  test(`pessimistic updates preserve precision for shortened target ${target}`, async () => {
    const project = join(root, `pessimistic-${target}`);
    mkdirSync(project, { recursive: true });
    const path = join(project, "Gemfile");
    const content = `${source}gem "rack", "~> 1.4.0"\n`;
    writeFileSync(path, content);
    const options = {
      rootDir: project,
      language: "ruby" as const,
      codependencies: [{ rack: target }],
      update: true,
      lockfile: false,
      silent: true,
      format: "json" as const,
    };
    const preview = await checkFiles({ ...options, dryRun: true });
    assert.strictEqual(preview[0].installed, expected);
    assert.strictEqual(readFileSync(path, "utf8"), content);
    await checkFiles(options);
    assert.strictEqual(readFileSync(path, "utf8"), `${source}gem "rack", "${expected}"\n`);
  });
});

test("Ruby writer preserves groups, comments, CRLF and unrelated code", () => {
  const path = join(root, "Gemfile");
  const content = `${source}group :test do\n  gem("rack", "~> 3.0.0", require: false) # keep\nend\n`;
  writeFileSync(path, content.replaceAll("\n", "\r\n"));
  const provider = new RubyProvider(path, { regenerateLockfile: false });
  const manifest = provider.readManifest(path);
  manifest.devDependencies.rack = "~> 3.1.0";
  provider.writeManifest(path, manifest);
  const expected = content.replace("~> 3.0.0", "~> 3.1.0").replaceAll("\n", "\r\n");
  assert.strictEqual(readFileSync(path, "utf8"), expected);
});

test("Ruby evaluates the Gemfile once when rewriting a dependency", () => {
  const project = join(root, "single-evaluation");
  mkdirSync(project, { recursive: true });
  const path = join(project, "Gemfile");
  const log = join(project, "evaluations");
  const content = `${source}File.open("evaluations", "a") { |file| file.puts("evaluated") }\ngem "rack", "1.0.0"\n`;
  writeFileSync(path, content);

  const provider = new RubyProvider(path, { regenerateLockfile: false });
  provider.writeManifest(path, { filePath: path, dependencies: { rack: "1.0.1" } });

  assert.strictEqual(readFileSync(log, "utf8"), "evaluated\n");
  assert.strictEqual(readFileSync(path, "utf8"), content.replace("1.0.0", "1.0.1"));
});

test("native Bundler evaluates computed names and included Gemfiles", () => {
  const path = join(root, "dynamic.Gemfile");
  writeFileSync(join(root, "extra.rb"), 'gem "rake", "13.2.1"\n');
  writeFileSync(path, `${source}name = "rack"\ngem name, "3.0.0"\neval_gemfile "extra.rb"\n`);
  const manifest = new RubyProvider(path).readManifest(path);
  assert.deepStrictEqual(manifest.dependencies, { rack: "3.0.0", rake: "13.2.1" });
});

test("failed Ruby rewrites preserve the original manifest", () => {
  const path = join(root, "computed.Gemfile");
  const content = `${source}version = "3.0.0"\ngem "rack", version\n`;
  writeFileSync(path, content);
  const provider = new RubyProvider(path, { regenerateLockfile: false });
  const manifest = provider.readManifest(path);
  manifest.dependencies.rack = "3.1.0";
  assert.throws(() => provider.writeManifest(path, manifest), /computed|dynamic/i);
  assert.strictEqual(readFileSync(path, "utf8"), content);
});

test("exclusive lower bounds admit an explicit target at the boundary", async () => {
  const project = join(root, "exclusive-bound");
  mkdirSync(project, { recursive: true });
  const path = join(project, "Gemfile");
  const content = `${source}gem "rack", "> 1.0"\n`;
  writeFileSync(path, content);
  const options = {
    rootDir: project,
    language: "ruby" as const,
    codependencies: [{ rack: "1.0" }],
    lockfile: false,
    silent: true,
    format: "json" as const,
  };
  const preview = await checkFiles(options);
  assert.strictEqual(preview[0].willUpdate, true);
  assert.strictEqual(preview[0].installed, ">= 1.0");
  await checkFiles({ ...options, update: true });
  assert.strictEqual(readFileSync(path, "utf8"), `${source}gem "rack", ">= 1.0"\n`);
  assert.strictEqual(constructExpectedVersion("> 1.0", "0.9", "ruby"), ">= 0.9");
  assert.strictEqual(constructExpectedVersion("> 1.0", "1.1", "ruby"), "> 1.0");
});

test("patch updates accept Ruby versions with omitted zero segments", async () => {
  const project = join(root, "short-version");
  mkdirSync(project, { recursive: true });
  const path = join(project, "Gemfile");
  writeFileSync(path, `${source}gem "rack", "1"\n`);
  const diffs = await checkFiles({
    rootDir: project,
    language: "ruby",
    codependencies: [{ rack: "1.0.1" }],
    level: "patch",
    update: true,
    lockfile: false,
    silent: true,
    format: "json",
  });
  assert.strictEqual(diffs[0].willUpdate, true);
  assert.strictEqual(readFileSync(path, "utf8"), `${source}gem "rack", "1.0.1"\n`);
  assert.strictEqual(isWithinLevel("1", "1.1.0", "patch", "ruby"), false);
  assert.strictEqual(isWithinLevel("1", "2.0.0", "minor", "ruby"), false);
});

describe("Ruby requirement policies", () => {
  test("preserves pessimistic requirement precision", () => {
    assert.strictEqual(constructExpectedVersion("~> 1.4", "1.5.3", "ruby"), "~> 1.5");
    assert.strictEqual(constructExpectedVersion("~> 1.4.0", "1.5.3", "ruby"), "~> 1.5.3");
  });

  test("widens only blocking compound bounds using native Ruby requirements", () => {
    const actual = constructExpectedVersion(">= 1.0, < 1.4", "1.5.0", "ruby");
    assert.strictEqual(actual, ">= 1.0, < 1.6");
  });

  test("honors patch and minor policies for Ruby versions", () => {
    assert.strictEqual(isWithinLevel("~> 1.4.0", "1.4.9", "patch", "ruby"), true);
    assert.strictEqual(isWithinLevel("~> 1.4.0", "1.5.0", "patch", "ruby"), false);
    assert.strictEqual(isWithinLevel("1.4.0.1", "1.5.0", "minor", "ruby"), true);
    assert.strictEqual(isWithinLevel("1.4.0", "2.0.0", "minor", "ruby"), false);
  });

  test("unchanged twiddle requirements do not repeatedly report updates", () => {
    const manifest = { dependencies: { rack: "~> 1.5" }, versionStrategy: "ruby" as const };
    const diffs = buildVersionDiff({ rack: "1.5.3" }, manifest, ["rack"], { permissive: false });
    assert.strictEqual(diffs[0].willUpdate, false);
  });
});

test("Bundler resolves a configured gem source and regenerates its lockfile", async () => {
  const path = localProject("local-source");
  const broadRequirement = `source ${JSON.stringify(`file://${repository}`)}\ngem "cdp-ruby-fixture", ">= 1.0"\n`;
  writeFileSync(path, broadRequirement);
  const provider = new RubyProvider(path);
  assert.strictEqual(await provider.getLatestVersion("cdp-ruby-fixture", "1.0.0"), "2.0.0");
  const manifest = provider.readManifest(path);
  assert.strictEqual(manifest.dependencies["cdp-ruby-fixture"], "1.0.0");
  const result = await checkFiles({
    rootDir: join(root, "local-source"),
    language: "ruby",
    mode: "precise",
    update: true,
    lockfile: true,
    silent: true,
    format: "json",
  });
  assert.strictEqual(result[0].current, "1.0.0");
  assert.strictEqual(result[0].latest, "2.0.0");
  assert.match(readFileSync(`${path}.lock`, "utf8"), /cdp-ruby-fixture \(2\.0\.0\)/);
  assert.strictEqual(readFileSync(path, "utf8"), broadRequirement);
});

test("failed native resolution restores both Gemfile and lockfile", () => {
  const path = localProject("rollback");
  const original = readFileSync(path, "utf8");
  const lock = readFileSync(`${path}.lock`, "utf8");
  const provider = new RubyProvider(path);
  const manifest = provider.readManifest(path);
  manifest.dependencies["cdp-ruby-fixture"] = "99.0.0";
  assert.throws(() => provider.writeManifest(path, manifest), /Could not find gem.*99\.0\.0/s);
  assert.strictEqual(readFileSync(path, "utf8"), original);
  assert.strictEqual(readFileSync(`${path}.lock`, "utf8"), lock);
});

test("ambiguous Ruby declarations preserve inactive compatibility pins", () => {
  const path = localProject("conditional-pins");
  const declaration = 'gem "cdp-ruby-fixture", "1.0.0"';
  const branches =
    'if RUBY_VERSION < "3.3"\n  gem "cdp-ruby-fixture", "1.1.0"\n' +
    'else\n  gem "cdp-ruby-fixture", "1.0.0"\nend';
  const original = readFileSync(path, "utf8").replace(declaration, branches);
  writeFileSync(path, original);
  const lock = readFileSync(`${path}.lock`, "utf8");
  const provider = new RubyProvider(path);
  const manifest = provider.readManifest(path);
  manifest.dependencies["cdp-ruby-fixture"] = "2.0.0";
  assert.throws(() => provider.writeManifest(path, manifest), /ambiguous.*cdp-ruby-fixture/i);
  assert.strictEqual(readFileSync(path, "utf8"), original);
  assert.strictEqual(readFileSync(`${path}.lock`, "utf8"), lock);
});

test("unchanged Ruby manifests do not create a lockfile", () => {
  const path = localProject("unchanged");
  unlinkSync(`${path}.lock`);
  const original = readFileSync(path, "utf8");
  const provider = new RubyProvider(path);
  provider.writeManifest(path, provider.readManifest(path));
  assert.strictEqual(readFileSync(path, "utf8"), original);
  assert.strictEqual(existsSync(`${path}.lock`), false);
});

test("failed target verification removes a newly generated lockfile", () => {
  const path = localProject("rollback-new-lock");
  unlinkSync(`${path}.lock`);
  const original = readFileSync(path, "utf8").replace('"1.0.0"', '"~> 1.0"');
  writeFileSync(path, original);
  const provider = new RubyProvider(path);
  const manifest = provider.readManifest(path);
  manifest.dependencies["cdp-ruby-fixture"] = "1.0.0";
  assert.throws(
    () => provider.writeManifest(path, manifest),
    /Bundler resolved.*expected 1\.0\.0/s,
  );
  assert.strictEqual(readFileSync(path, "utf8"), original);
  assert.strictEqual(existsSync(`${path}.lock`), false);
});

test("gems.rb uses Bundler's gems.locked convention", () => {
  const path = localProject("alternate", "gems.rb");
  const provider = new RubyProvider(path);
  const manifest = provider.readManifest(path);
  manifest.dependencies["cdp-ruby-fixture"] = "2.0.0";
  provider.writeManifest(path, manifest);
  assert.match(
    readFileSync(join(root, "alternate", "gems.locked"), "utf8"),
    /cdp-ruby-fixture \(2\.0\.0\)/,
  );
});

test("Ruby requirement upgrades retain prerelease qualifiers", () => {
  const actual = constructExpectedVersion("~> 1.4.0", "2.0.0.beta", "ruby");
  assert.strictEqual(actual, "~> 2.0.0.beta");
});

test("compound pessimistic requirements retain nonblocking bounds and exclusions", () => {
  const current = "~> 1.4, < 1.5, != 1.6.0";
  assert.strictEqual(constructExpectedVersion(current, "1.4.9", "ruby"), current);
  const upgraded = constructExpectedVersion(current, "1.5.1", "ruby");
  assert.strictEqual(upgraded, "~> 1.5, < 1.6, != 1.6.0");
});

test("Gemfile rewrites preserve percent-string syntax and interleaved comments", () => {
  const path = join(root, "strings.Gemfile");
  const content = `${source}gem "rack", %q{~> 1.4}, # keep, including comma\n  "< 1.5"\n`;
  writeFileSync(path, content);
  const provider = new RubyProvider(path, { regenerateLockfile: false });
  const manifest = provider.readManifest(path);
  manifest.dependencies.rack = "~> 1.5, < 1.6";
  provider.writeManifest(path, manifest);
  const expected = content.replace("~> 1.4", "~> 1.5").replace("< 1.5", "< 1.6");
  assert.strictEqual(readFileSync(path, "utf8"), expected);
  assert.strictEqual(provider.readManifest(path).dependencies.rack, "~> 1.5, < 1.6");
});

test("static onboarding diagnoses dependencies that require Ruby evaluation", () => {
  assert.throws(
    () => parseManifest("Gemfile", 'name = "rack"; gem name, "3.0"'),
    /computed|dynamic/i,
  );
  assert.throws(() => parseManifest("Gemfile", 'eval_gemfile "extra.rb"'), /eval_gemfile/i);
  assert.throws(() => parseManifest("Gemfile", "gemspec"), /gemspec/i);
});

test("native Gemfile operations use the manifest directory", async () => {
  const path = localProject("working-directory");
  const version = execFileSync("ruby", ["-e", "print RUBY_VERSION"], { encoding: "utf8" });
  writeFileSync(join(dirname(path), "ruby-version"), version);
  const content = readFileSync(path, "utf8");
  writeFileSync(path, `ruby File.read("ruby-version").strip\n${content}`);
  const provider = new RubyProvider(path);
  const manifest = provider.readManifest(path);
  assert.strictEqual(await provider.getLatestVersion("cdp-ruby-fixture", "1.0.0"), "2.0.0");
  manifest.dependencies["cdp-ruby-fixture"] = "2.0.0";
  provider.writeManifest(path, manifest);
  assert.match(readFileSync(`${path}.lock`, "utf8"), /cdp-ruby-fixture \(2\.0\.0\)/);
});

test("Bundler requires the lockfile belonging to the selected manifest", async () => {
  const path = localProject("wrong-lock");
  renameSync(`${path}.lock`, join(dirname(path), "gems.locked"));
  await assert.rejects(
    checkFiles({
      rootDir: dirname(path),
      language: "ruby",
      files: ["Gemfile"],
      lockfile: true,
      silent: true,
      format: "json",
      codependencies: [{ "cdp-ruby-fixture": "2.0.0" }],
    }),
    /Gemfile\.lock/,
  );
});

test("Ruby cache follows the current prerelease selection context", async () => {
  const path = localProject("prerelease-context");
  const options = {
    rootDir: dirname(path),
    language: "ruby" as const,
    mode: "precise" as const,
    files: ["Gemfile"],
    lockfile: true,
    silent: true,
    format: "json" as const,
  };
  const stable = await checkFiles(options);
  assert.strictEqual(stable[0].latest, "2.0.0");
  writeFileSync(path, readFileSync(path, "utf8").replace("1.0.0", "3.0.0.beta"));
  execFileSync("bundle", ["lock", "--gemfile", path], { stdio: "pipe" });
  const prerelease = await checkFiles(options);
  assert.strictEqual(prerelease[0].latest, "3.0.0.beta");
  assert.strictEqual(prerelease[0].willUpdate, false);
});

test("multiple Gemfiles resolve development gems through their owning source", async () => {
  localProject("multi/a");
  const other = join(root, "other-repository");
  mkdirSync(other, { recursive: true });
  execFileSync("ruby", ["-e", gemRepositoryScript, other, "cdp-other-fixture"], { stdio: "pipe" });
  const project = join(root, "multi/b");
  mkdirSync(project, { recursive: true });
  writeFileSync(
    join(project, "Gemfile"),
    `source ${JSON.stringify(`file://${other}`)}\ngroup :test do\n  gem "cdp-other-fixture", "1.0.0"\nend\n`,
  );
  const diffs = await checkFiles({
    rootDir: join(root, "multi"),
    language: "ruby",
    files: ["*/Gemfile"],
    mode: "precise",
    lockfile: false,
    silent: true,
    format: "json",
  });
  assert.deepStrictEqual(diffs.map(({ package: name }) => name).sort(), [
    "cdp-other-fixture",
    "cdp-ruby-fixture",
  ]);
  assert.ok(diffs.every(({ latest }) => latest === "2.0.0"));
});

test("development gems retain per-manifest stable and prerelease resolutions", async () => {
  const stablePath = localProject("dev-versions/a");
  const prereleasePath = localProject("dev-versions/b");
  [stablePath, prereleasePath].forEach((path) => {
    const content = readFileSync(path, "utf8").replace("gem ", "group :development do\n  gem ");
    writeFileSync(path, `${content}end\n`);
  });
  const prerelease = readFileSync(prereleasePath, "utf8").replace("1.0.0", "3.0.0.beta");
  writeFileSync(prereleasePath, prerelease);
  execFileSync("bundle", ["lock", "--gemfile", prereleasePath], { stdio: "pipe" });
  const diffs = await checkFiles({
    rootDir: join(root, "dev-versions"),
    language: "ruby",
    files: ["*/Gemfile"],
    mode: "precise",
    lockfile: true,
    update: true,
    silent: true,
    format: "json",
  });
  const diffsByVersion = new Map(diffs.map((diff) => [diff.current, diff]));
  const stableDiff = diffsByVersion.get("1.0.0");
  const prereleaseDiff = diffsByVersion.get("3.0.0.beta");
  assert.strictEqual(stableDiff?.latest, "2.0.0");
  assert.strictEqual(prereleaseDiff?.latest, "3.0.0.beta");
  assert.strictEqual(prereleaseDiff?.willUpdate, false);
  assert.match(readFileSync(`${stablePath}.lock`, "utf8"), /cdp-ruby-fixture \(2\.0\.0\)/);
  assert.strictEqual(readFileSync(prereleasePath, "utf8"), prerelease);
});

test("conflicting sources for one Ruby version require separate targets", async () => {
  localProject("conflict/a");
  const other = join(root, "conflicting-repository");
  mkdirSync(other, { recursive: true });
  execFileSync(
    "ruby",
    ["-e", gemRepositoryScript, other, "cdp-ruby-fixture", '["1.0.0","4.0.0"]'],
    { stdio: "pipe" },
  );
  const project = join(root, "conflict/b");
  mkdirSync(project, { recursive: true });
  writeFileSync(
    join(project, "Gemfile"),
    `source ${JSON.stringify(`file://${other}`)}\ngem "cdp-ruby-fixture", "1.0.0"\n`,
  );
  await assert.rejects(
    checkFiles({
      rootDir: join(root, "conflict"),
      language: "ruby",
      files: ["*/Gemfile"],
      mode: "precise",
      lockfile: false,
      silent: true,
      format: "json",
    }),
    /separate targets/i,
  );
});
