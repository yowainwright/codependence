import type { DependencyManifest } from "../types";
import {
  hasTemplate,
  infraManifest,
  targetVersionFor,
  updateScalarRange,
  type ScalarRange,
} from "../infra/utils";
import { TERRAFORM_PATTERNS } from "./constants";

interface Assignment extends ScalarRange {
  line: number;
}

interface TerraformBlock {
  depth: number;
  module: boolean;
  source?: Assignment;
  version?: Assignment;
}

export const capabilities = {
  supportsLatestResolution: false,
  supportsPreciseMode: false,
  versionStrategy: "semver",
} as const;

export const parseManifest = (filePath: string, content: string): DependencyManifest =>
  infraManifest(filePath, terraformDependencies(content.split("\n")));

export const assertTerraformConstraints = (
  { dependencyVersions, filePath }: DependencyManifest,
  targets: Record<string, string>,
): void => {
  const check = ([name, versions]: [string, readonly string[]]) => {
    if (!Object.hasOwn(targets, name)) return;
    const target = targets[name];
    const compoundTarget = target.includes(",");
    const unsafe = versions.some(
      (current) => current !== target && (compoundTarget || current.includes(",")),
    );
    if (!unsafe) return;
    throw new Error(`Cannot update compound Terraform constraint for "${name}" in ${filePath}.`);
  };
  Object.entries(dependencyVersions ?? {}).forEach(check);
};

export const updateManifest = (content: string, manifest: DependencyManifest): string => {
  const lines = content.split("\n");
  const { dependencies, resolvedDependencyVersions } = manifest;
  for (const { name, version, field, url } of terraformDependencies(lines)) {
    const next = targetVersionFor(name, version, dependencies, resolvedDependencyVersions);
    const unchanged = !next || next === version;
    if (unchanged) continue;
    if (url) url.searchParams.set("ref", next);
    const value = url ? `git::${url}` : next;
    lines[field.line] = updateScalarRange(lines[field.line], field, value);
  }
  return lines.join("\n");
};

export const isSafeTerraformName = (value: string | undefined): value is string => {
  if (!value) return false;
  if (hasTemplate(value)) return false;
  return TERRAFORM_PATTERNS.PACKAGE_NAME.test(value);
};

function* terraformDependencies(lines: string[]) {
  let depth = 0;
  let providersDepth: number | undefined;
  let block: TerraformBlock | undefined;
  const openBlock = (line: string) => {
    const kind = TERRAFORM_PATTERNS.BLOCK_START.exec(line)?.[1];
    if (kind === "required_providers") providersDepth = depth;
    if (kind === "module") return { depth, module: true };
    const provider = providersDepth !== undefined && TERRAFORM_PATTERNS.OBJECT_START.test(line);
    return provider ? { depth, module: false } : undefined;
  };

  for (const [index, line] of lines.entries()) {
    if (block) readAssignment(block, line, index, depth);
    else block = openBlock(line);
    depth += braceDelta(line);
    const exited = providersDepth !== undefined && depth <= providersDepth;
    if (exited) providersDepth = undefined;
    if (!block) continue;
    if (depth > block.depth) continue;
    const dependency = terraformDependency(block);
    if (dependency) yield dependency;
    block = undefined;
  }
}

const terraformDependency = ({ module, source, version }: TerraformBlock) => {
  if (!source) return null;
  const name = source.value;
  if (module) {
    const git = gitDependency(source, version);
    if (git) return git;
    if (name.includes("://")) return null;
  }
  if (!isSafeTerraformName(name)) return null;
  if (!version) return null;
  if (!isSafeTerraformVersion(version.value)) return null;
  return { name, version: version.value, field: version };
};

const gitDependency = (source: Assignment, version?: Assignment) => {
  if (!source.value.includes("?")) return null;
  try {
    const url = new URL(source.value.replace(/^git::/, ""));
    const ref = url.searchParams.get("ref");
    if (!isSafeTerraformVersion(ref)) return null;
    const path = url.pathname.replace(/\.git$/, "").replace(/^\/+/, "");
    const name = `${url.hostname}/${path}`;
    if (!isSafeTerraformName(name)) return null;
    if (!version?.value) return { name, version: ref, field: source, url };
    const current = isSafeTerraformVersion(version.value) ? version.value : ref;
    return { name, version: current, field: version };
  } catch {
    return null;
  }
};

const isSafeTerraformVersion = (value: string | null | undefined): value is string => {
  if (!value) return false;
  if (hasTemplate(value)) return false;
  return TERRAFORM_PATTERNS.VERSION.test(value);
};

const braceDelta = (line: string): number => {
  const withoutStrings = line.replace(/"[^"]*"|'[^']*'/g, "");
  const opens = (withoutStrings.match(/\{/g) || []).length;
  const closes = (withoutStrings.match(/\}/g) || []).length;
  return opens - closes;
};

const readAssignment = (
  block: TerraformBlock,
  line: string,
  index: number,
  depth: number,
): void => {
  const direct = depth === block.depth + 1;
  if (!direct) return;
  const match = TERRAFORM_PATTERNS.STRING_ASSIGNMENT.exec(line);
  if (!match) return;
  const key = match[1].split("=")[0].trim();
  const tracked = key === "source" || key === "version";
  if (!tracked) return;

  const value = match[3];
  const start = match[1].length + 1;
  const end = start + value.length;
  block[key] = { value, line: index, start, end };
};
