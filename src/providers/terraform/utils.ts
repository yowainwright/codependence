import type { DependencyManifest } from "../types";
import {
  appendDependencyVersion,
  emptyInfraManifest,
  hasTemplate,
  updateScalarRange,
  type ScalarRange,
} from "../infra/utils";
import { TERRAFORM_PATTERNS } from "./constants";

export const capabilities = {
  supportsLatestResolution: false,
  supportsPreciseMode: false,
  versionStrategy: "semver",
} as const;

interface Assignment extends ScalarRange {
  line: number;
}

interface TerraformBlock {
  depth: number;
  module: boolean;
  source?: Assignment;
  version?: Assignment;
}

const TERRAFORM_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:/-]*(?:\/[A-Za-z0-9][A-Za-z0-9._-]*)*$/;
const TERRAFORM_VERSION_PATTERN = new RegExp("^[~\\x3e\\x3c=!,.\\sA-Za-z0-9_-]+$");

export const isSafeTerraformName = (value: string | undefined): value is string => {
  if (!value) return false;
  if (hasTemplate(value)) return false;
  return TERRAFORM_NAME_PATTERN.test(value);
};

const isSafeTerraformVersion = (value: string | null | undefined): value is string => {
  if (!value) return false;
  if (hasTemplate(value)) return false;
  return TERRAFORM_VERSION_PATTERN.test(value);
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

const braceDelta = (line: string): number => {
  const withoutStrings = line.replace(/"[^"]*"|'[^']*'/g, "");
  const opens = (withoutStrings.match(/\{/g) || []).length;
  const closes = (withoutStrings.match(/\}/g) || []).length;
  return opens - closes;
};

const readAssignment = (block: TerraformBlock, line: string, index: number): void => {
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
    if (block) readAssignment(block, line, index);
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

export const parseManifest = (filePath: string, content: string): DependencyManifest => {
  const manifest = emptyInfraManifest(filePath);
  for (const { name, version } of terraformDependencies(content.split("\n"))) {
    appendDependencyVersion(manifest, name, version);
  }
  return manifest;
};

export const updateManifest = (content: string, manifest: DependencyManifest): string => {
  const lines = content.split("\n");
  for (const { name, field, url } of terraformDependencies(lines)) {
    const next = manifest.dependencies[name];
    if (!next) continue;
    if (url) url.searchParams.set("ref", next);
    const value = url ? `git::${url}` : next;
    lines[field.line] = updateScalarRange(lines[field.line], field, value);
  }
  return lines.join("\n");
};
