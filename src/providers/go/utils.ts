import { GO_PATTERNS } from "./constants";
import type { DependencyManifest, GoDependencyLineResult, GoUpdateResult } from "../types";

export const capabilities = {
  supportsLatestResolution: true,
  supportsPreciseMode: true,
  versionStrategy: "semver",
} as const;

export const preserveFinalNewline = (content: string): string =>
  content.endsWith("\n") ? content : content + "\n";

export const updateRequireLine = (
  line: string,
  dependencies: Record<string, string>,
): GoDependencyLineResult => {
  if (GO_PATTERNS.REPLACE_LINE.test(line)) return { line, updated: false, found: false };

  const match = line.match(GO_PATTERNS.DEP_UPDATE_LINE);
  if (!match) return { line, updated: false, found: false };

  const [, prefix, pkgName, space, currentVersion, rest] = match;
  const newVersion = dependencies[pkgName];
  if (!newVersion) return { line, updated: false, found: false };

  const isSameVersion = newVersion === currentVersion;
  if (isSameVersion) return { line, updated: false, found: true };

  return { line: `${prefix}${pkgName}${space}${newVersion}${rest}`, updated: true, found: true };
};

export const updateExistingRequireLines = (
  content: string,
  dependencies: Record<string, string>,
): GoUpdateResult => {
  let skipping = false;
  let updatedCount = 0;
  let foundCount = 0;
  const lines = content.split("\n");
  for (const [index, line] of lines.entries()) {
    if (skipping) {
      skipping = !GO_PATTERNS.BLOCK_CLOSE.test(line);
      continue;
    }
    skipping = GO_PATTERNS.IGNORED_BLOCK_START.test(line);
    if (skipping) continue;
    const result = updateRequireLine(line, dependencies);
    if (result.updated) updatedCount++;
    if (result.found) foundCount++;
    lines[index] = result.line;
  }
  const updated = lines.join("\n");
  return { content: updated, updatedCount, foundCount };
};

const parseDependencyLine = (line: string): [string, string] | null => {
  const match = line.trim().match(GO_PATTERNS.DEPENDENCY_LINE);
  return match ? [match[1], match[2]] : null;
};

const parseRequireBlockEntries = (block: string): Array<[string, string]> =>
  block
    .split("\n")
    .map(parseDependencyLine)
    .filter((entry): entry is [string, string] => entry !== null);

export const parseRequireBlock = (content: string): Record<string, string> => {
  const requireBlocks = content.matchAll(GO_PATTERNS.REQUIRE_BLOCKS);
  const entries = Array.from(requireBlocks).flatMap((match) => parseRequireBlockEntries(match[1]));

  return Object.fromEntries(entries);
};

export const parseSingleRequires = (content: string): Record<string, string> => {
  const dependencies: Record<string, string> = {};
  const singleRequireMatches = content.matchAll(GO_PATTERNS.REQUIRE_LINE);

  for (const match of singleRequireMatches) {
    dependencies[match[1]] = match[2];
  }

  return dependencies;
};

export const buildRequireBlock = (dependencies: Record<string, string>): string => {
  const requireEntries = Object.entries(dependencies)
    .map(([name, version]) => `\t${name} ${version}`)
    .join("\n");

  return `require (\n${requireEntries}\n)`;
};

export const parseManifest = (filePath: string, content: string): DependencyManifest => {
  const moduleMatch = content.match(GO_PATTERNS.MODULE);
  const moduleName = moduleMatch ? moduleMatch[1].trim() : undefined;

  const goVersionMatch = content.match(GO_PATTERNS.GO_VERSION);
  const goVersion = goVersionMatch ? goVersionMatch[1].trim() : undefined;

  const blockDeps = parseRequireBlock(content);
  const singleDeps = parseSingleRequires(content);
  const dependencies = Object.assign({}, blockDeps, singleDeps);

  return {
    filePath,
    name: moduleName,
    version: goVersion,
    dependencies,
  };
};
