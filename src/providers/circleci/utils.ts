import type { DependencyManifest } from "../types";
import {
  infraManifest,
  parseTaggedImage,
  readYamlFieldLine,
  readYamlScalarLine,
  targetVersionFor,
  updateScalarRange,
  type YamlFieldLine,
} from "../infra/utils";
import { CIRCLECI_PATTERNS } from "./constants";

export const capabilities = {
  supportsLatestResolution: false,
  supportsPreciseMode: false,
  versionStrategy: "exact",
} as const;

export const parseManifest = (filePath: string, content: string): DependencyManifest =>
  infraManifest(filePath, circleDependencies(content.split("\n")));

export const updateManifest = (content: string, manifest: DependencyManifest): string => {
  const lines = content.split("\n");
  const { dependencies, resolvedDependencyVersions } = manifest;
  for (const { name, version, index, field, separator, writable } of circleDependencies(lines)) {
    if (!writable) continue;
    const next = targetVersionFor(name, version, dependencies, resolvedDependencyVersions);
    const unchanged = !next || next === version;
    if (unchanged) continue;
    lines[index] = updateScalarRange(lines[index], field, `${name}${separator}${next}`);
  }
  return lines.join("\n");
};

function* circleDependencies(lines: string[]) {
  let inOrbs = false;
  for (const [index, line] of lines.entries()) {
    const mapping = readYamlFieldLine(line);
    if (/^[^\s#]/.test(line)) {
      inOrbs = mapping?.key === "orbs" && !mapping.listItem;
    }
    const field = readYamlScalarLine(line, mapping);
    if (!field) continue;
    const dependency = circleReference(field, inOrbs);
    if (dependency) yield { ...dependency, field, index };
  }
}

const circleReference = (field: YamlFieldLine & { value: string }, inOrbs: boolean) => {
  const image = field.key === "image" ? parseTaggedImage(field.value) : null;
  // CircleCI only writes image tags on list items.
  if (image) return { ...image, separator: ":", writable: field.listItem };
  if (!inOrbs) return;
  if (field.listItem) return;
  if (field.indent === 0) return;
  const orb = CIRCLECI_PATTERNS.ORB_REFERENCE.exec(field.value);
  if (!orb) return;
  return { name: orb[1], version: orb[2], separator: "@", writable: true };
};
