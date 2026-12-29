import { execFileSync } from "node:child_process";
import { basename, dirname, join, resolve } from "node:path";
import { RUBY_RUNTIME } from "./constants";
import { readBinaryExecFileSync } from "../../cli/utils";
import { exec } from "../../utils/process";
import type { Level } from "../../types";
import type { DependencyManifest } from "../types";

export const capabilities = {
  supportsLatestResolution: true,
  supportsPreciseMode: true,
  versionStrategy: "ruby",
} as const;

const versionResults = new Map<string, unknown>();
const versionOperations = new Set(["compare", "expected", "version", "level"]);

interface RubyVersionComparison {
  actual: string;
  from: string;
  exact: string;
  expected: string;
  changed: boolean;
  allowed: boolean;
}

export const rubyLockfilePath = (path: string): string => {
  const absolutePath = resolve(path);
  if (basename(path) === "gems.rb") return join(dirname(absolutePath), "gems.locked");
  return `${absolutePath}.lock`;
};

const rubyFailure = (error: unknown): Error => {
  const failure = error as { stderr?: string | Buffer; code?: string; message?: string };
  if (failure.code === "ENOENT")
    return new Error("The Bundler provider requires Ruby 3.3+ and Bundler on PATH");
  const detail = failure.stderr?.toString().trim() || failure.message || "Ruby command failed";
  return new Error(`Ruby/Bundler: ${detail}`);
};

const executeRuby = (operation: string, path: string, input: string): unknown => {
  const isManifestOperation = path.length > 0 && operation !== "parse";
  const cwd = isManifestOperation ? dirname(path) : process.cwd();
  const args = ["-e", RUBY_RUNTIME, operation, path, input];
  const host = readBinaryExecFileSync("ruby", args, cwd);
  const output =
    host?.stdout ??
    execFileSync("ruby", args, {
      cwd,
      encoding: "utf8",
      timeout: 120_000,
      stdio: ["ignore", "pipe", "pipe"],
    });
  return JSON.parse(output);
};

export const runRuby = <T>(operation: string, path: string, payload: unknown): T => {
  const input = JSON.stringify(payload);
  const key = `${operation}:${input}`;
  const cached = versionResults.get(key);
  const hasCachedVersion = versionOperations.has(operation) && cached !== undefined;
  if (hasCachedVersion) return cached as T;
  try {
    const result = executeRuby(operation, path, input) as T;
    if (versionOperations.has(operation)) versionResults.set(key, result);
    if (versionResults.size > 256) versionResults.delete(versionResults.keys().next().value!);
    return result;
  } catch (error) {
    throw rubyFailure(error);
  }
};

export const latestRubyVersion = async (
  path: string,
  name: string,
  current?: string,
): Promise<string> => {
  const input = JSON.stringify({ name, current });
  const args = ["-e", RUBY_RUNTIME, "latest", path, input];
  try {
    const result = await exec("ruby", args, { cwd: dirname(path) });
    return JSON.parse(result.stdout) as string;
  } catch (error) {
    throw rubyFailure(error);
  }
};

export const parseManifest = (filePath: string, content: string): DependencyManifest =>
  runRuby("parse", filePath, { content });

export const rubyCompareVersions = (
  current: string,
  target: string,
  level: Level,
): RubyVersionComparison => runRuby("compare", "", { current, target, level });

export const rubyExpectedVersion = (current: string, target: string): string =>
  runRuby("expected", "", { current, target });

export const rubyVersionTypes = (value: string): Record<string, string> =>
  runRuby("version", "", { value });

export const rubyWithinLevel = (current: string, target: string, level: string): boolean =>
  runRuby("level", "", { current, target, level });
