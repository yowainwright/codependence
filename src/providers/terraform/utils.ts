import { readFileSync } from "fs";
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

interface TemplateTokens {
  code: RegExp;
  quoted: RegExp;
  heredoc: RegExp;
}

export const capabilities = {
  supportsLatestResolution: false,
  supportsPreciseMode: false,
  versionStrategy: "semver",
} as const;

export const parseManifest = (filePath: string, content: string): DependencyManifest =>
  infraManifest(filePath, terraformDependencies(content));

const changesCompoundConstraint = (version: string, target: string): boolean => {
  const compound = version.includes(",") || target.includes(",");
  const changed = version !== target && compound;
  return changed;
};

const hasCompoundConstraintChange = (
  recorded: Record<string, readonly string[]>,
  name: string,
  target: string,
): boolean => {
  if (!Object.hasOwn(recorded, name)) return false;
  const changed = recorded[name].some((version) => changesCompoundConstraint(version, target));
  return changed;
};

export const assertTerraformConstraints = (
  { dependencyVersions, filePath }: DependencyManifest,
  targets: Record<string, string>,
): void => {
  const recorded = dependencyVersions ?? {};
  const needsCheck = Object.entries(targets).some(([name, target]) =>
    hasCompoundConstraintChange(recorded, name, target),
  );
  if (!needsCheck) return;
  const content = readFileSync(filePath, "utf8");
  for (const { name, version, url } of terraformDependencies(content)) {
    if (url) continue;
    if (!Object.hasOwn(targets, name)) continue;
    if (!changesCompoundConstraint(version, targets[name])) continue;
    throw new Error(`Cannot update compound Terraform constraint for "${name}" in ${filePath}.`);
  }
};

export const updateManifest = (content: string, manifest: DependencyManifest): string => {
  const lines = content.split("\n");
  const { dependencies, resolvedDependencyVersions } = manifest;
  for (const { name, version, field, url } of terraformDependencies(content)) {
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

const nextTemplateToken = (
  content: string,
  end: string,
  tokens: TemplateTokens,
  offset: number,
) => {
  const { code, quoted, heredoc } = tokens;
  if (end === "}") {
    code.lastIndex = offset;
    return code.exec(content);
  }
  if (end === '"') {
    quoted.lastIndex = offset;
    return quoted.exec(content);
  }
  heredoc.lastIndex = offset;
  return heredoc.exec(content);
};

const templateBoundary = (match: RegExpExecArray, end: string): string | null => {
  const [token, opening, , marker] = match;
  if (marker) return marker;
  if (opening) return "}";
  const opensQuote = end === "}" && token === '"';
  if (opensQuote) return token;
  const endsQuote = end === '"' && token === "\n";
  const closing = endsQuote || token.trim() === end;
  if (closing) return "";
  return null;
};

const templateEnd = (content: string, tokens: TemplateTokens, marker: string) => {
  const ends = [marker || '"'];
  let offset = tokens.code.lastIndex;
  let template = Boolean(marker);
  while (ends.length) {
    const end = ends[ends.length - 1];
    const match = nextTemplateToken(content, end, tokens, offset);
    if (!match) return { offset: content.length, template: true };
    offset = match.index + match[0].length;
    const boundary = templateBoundary(match, end);
    if (boundary === null) continue;
    if (boundary) ends[ends.length] = boundary;
    else ends.length--;
    template ||= Boolean(boundary);
  }
  return { offset, template };
};

const maskCommentsAndTemplates = (content: string): string => {
  const code = new RegExp(TERRAFORM_PATTERNS.CODE_TOKEN);
  const quoted = new RegExp(TERRAFORM_PATTERNS.STRING_TOKEN);
  const heredoc = new RegExp(TERRAFORM_PATTERNS.HEREDOC_TOKEN);
  const tokens = { code, quoted, heredoc };
  let result = "";
  let start = 0;
  for (let match = code.exec(content); match; match = code.exec(content)) {
    const [token, , comment, heredocStart] = match;
    const marker = heredocStart || "";
    let mask = Boolean(comment);
    const startsTemplate = token === '"' || Boolean(marker);
    if (startsTemplate) {
      const { offset, template } = templateEnd(content, tokens, marker);
      code.lastIndex = offset;
      mask = template;
    }
    if (!mask) continue;
    const text = content.slice(match.index, code.lastIndex);
    result += content.slice(start, match.index) + text.replace(TERRAFORM_PATTERNS.MASK_TEXT, " ");
    start = code.lastIndex;
  }
  return result + content.slice(start);
};

function* terraformDependencies(content: string) {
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

  const code = maskCommentsAndTemplates(content);
  for (const [index, line] of code.split("\n").entries()) {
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
  const withoutStrings = line.replace(TERRAFORM_PATTERNS.QUOTED_STRING, "");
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
