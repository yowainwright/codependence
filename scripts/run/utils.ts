import { spawnSync } from "node:child_process";
import { existsSync, globSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { registerHooks } from "node:module";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import {
  DEFAULT_TEST_FILES,
  NATIVE_RUBY_TEST_FILE,
  SKIP_NATIVE_RUBY_FLAG,
  TEST_COVERAGE_ARGS,
  TEST_COVERAGE_DIR,
  TEST_COVERAGE_EXCLUDES,
  TEST_COVERAGE_FLAG,
  TEST_COVERAGE_INCLUDES,
  TEST_COVERAGE_REPORT,
} from "./constants.ts";
import type { TestRunnerOptions } from "./types.ts";

const resolveTypeScriptSpecifier = (specifier: string, parentURL: string): string => {
  const sourcePath = fileURLToPath(new URL(specifier, parentURL));
  if (existsSync(`${sourcePath}.ts`)) return `${specifier}.ts`;
  if (existsSync(`${sourcePath}/index.ts`)) return `${specifier}/index.ts`;
  return specifier;
};

export const registerTypeScriptResolver = (): void => {
  registerHooks({
    resolve(specifier, context, nextResolve) {
      const isLocalImport = specifier.startsWith(".") && context.parentURL;
      if (!isLocalImport) return nextResolve(specifier, context);

      const resolvedSpecifier = resolveTypeScriptSpecifier(specifier, context.parentURL);
      return nextResolve(resolvedSpecifier, context);
    },
  });
};

const runnerFlags = new Set([TEST_COVERAGE_FLAG, SKIP_NATIVE_RUBY_FLAG]);
const nodeOptionsWithValues = [
  "experimental-test-isolation",
  "experimental-test-tag-filter",
  "import",
  "test-concurrency",
  "test-coverage-branches",
  "test-coverage-exclude",
  "test-coverage-functions",
  "test-coverage-include",
  "test-coverage-lines",
  "test-global-setup",
  "test-isolation",
  "test-name-pattern",
  "test-random-seed",
  "test-reporter",
  "test-reporter-destination",
  "test-rerun-failures",
  "test-shard",
  "test-skip-pattern",
  "test-timeout",
];
const valueOption = { type: "string" } as const;
const nodeTestOptions = Object.fromEntries(
  nodeOptionsWithValues.map((name) => [name, valueOption]),
);

const parseTestRunnerOptions = (args: string[]): TestRunnerOptions => {
  const requested = new Set(args);
  const coverageEnabled = requested.has(TEST_COVERAGE_FLAG);
  const skipNativeRuby = requested.has(SKIP_NATIVE_RUBY_FLAG);
  const testArgs = args.filter((arg) => !runnerFlags.has(arg));
  return { coverageEnabled, skipNativeRuby, testArgs };
};

const prepareCoverage = (coverageEnabled: boolean): void => {
  if (!coverageEnabled) return;
  mkdirSync(TEST_COVERAGE_DIR, { recursive: true });
  rmSync(TEST_COVERAGE_REPORT, { force: true });
};

const coverageGlob = (root: string, pattern: string): string =>
  resolve(root, pattern).replaceAll("\\", "/");

const createCoverageIncludeArgs = (root: string): string[] =>
  TEST_COVERAGE_INCLUDES.map((pattern) => `--test-coverage-include=${coverageGlob(root, pattern)}`);

const createCoverageExcludeArgs = (root: string): string[] =>
  TEST_COVERAGE_EXCLUDES.map((pattern) => `--test-coverage-exclude=${coverageGlob(root, pattern)}`);

const createCoverageArgs = (loaderUrl: string): string[] => {
  const root = fileURLToPath(new URL("../../", loaderUrl));
  const includes = createCoverageIncludeArgs(root);
  const excludes = createCoverageExcludeArgs(root);
  return TEST_COVERAGE_ARGS.concat(includes, excludes);
};

const defaultTestFiles = (skipNativeRuby: boolean): string[] => {
  if (!skipNativeRuby) return [DEFAULT_TEST_FILES];
  return globSync(DEFAULT_TEST_FILES, { exclude: [NATIVE_RUBY_TEST_FILE] });
};

const createNodeArgs = (options: TestRunnerOptions, loaderUrl: string): string[] => {
  const baseArgs = ["--import", loaderUrl];
  const coverageArgs = options.coverageEnabled ? createCoverageArgs(loaderUrl) : [];
  const { positionals } = parseArgs({
    args: options.testArgs,
    options: nodeTestOptions,
    strict: false,
    allowPositionals: true,
  });
  const defaultFiles = positionals.length ? [] : defaultTestFiles(options.skipNativeRuby);
  return baseArgs.concat(coverageArgs, "--test", options.testArgs, defaultFiles);
};

const createTestEnvironment = (): NodeJS.ProcessEnv => {
  const env = { ...process.env };
  env.NODE_DISABLE_COMPILE_CACHE = "1";
  delete env.NODE_OPTIONS;
  return env;
};

const assertCoverageReport = (coverageEnabled: boolean, status: number | null): void => {
  const successfulCoverage = coverageEnabled && status === 0;
  if (!successfulCoverage) return;
  const report = readFileSync(TEST_COVERAGE_REPORT, "utf8");
  if (!report.includes("SF:")) throw new Error("Coverage report contains no source files");
};

export const runTests = (args: string[], loaderUrl: string): void => {
  const options = parseTestRunnerOptions(args);
  prepareCoverage(options.coverageEnabled);

  const nodeArgs = createNodeArgs(options, loaderUrl);
  const env = createTestEnvironment();
  const result = spawnSync(process.execPath, nodeArgs, { env, stdio: "inherit" });

  if (result.error) throw result.error;
  assertCoverageReport(options.coverageEnabled, result.status);
  process.exitCode = result.status ?? 1;
};
