import type { DependencyManifest } from "../types";
import {
  hasTemplate,
  infraManifest,
  isSafeDigest,
  isSafeImageName,
  isSafeImageVersion,
  readYamlList,
  targetVersionFor,
  updateScalarRange,
  type YamlListItem,
} from "../infra/utils";

export const capabilities = {
  supportsLatestResolution: false,
  supportsPreciseMode: false,
  versionStrategy: "exact",
} as const;

export const parseManifest = (filePath: string, content: string): DependencyManifest =>
  infraManifest(filePath, kustomizeImages(content.split("\n")));

export const updateManifest = (content: string, manifest: DependencyManifest): string => {
  const lines = content.split("\n");
  const { dependencies, resolvedDependencyVersions } = manifest;
  for (const { name, version, field } of kustomizeImages(lines)) {
    const next = targetVersionFor(name, version, dependencies, resolvedDependencyVersions);
    const unchanged = !next || next === version;
    if (unchanged) continue;
    lines[field.line] = updateScalarRange(lines[field.line], field, next);
  }
  return lines.join("\n");
};

function* kustomizeImages(lines: string[]) {
  for (const fields of readYamlList(lines, "images", { skip: hasTemplate })) {
    const name = fields.get("newName")?.value ?? fields.get("name")?.value;
    if (!isSafeImageName(name)) continue;
    const field = imageVersion(fields);
    if (field) yield { name, version: field.value, field };
  }
}

const imageVersion = (fields: YamlListItem) => {
  const tag = fields.get("newTag");
  const digest = fields.get("digest");
  const conflicting = tag && digest;
  if (conflicting) return;
  if (isSafeImageVersion(tag?.value)) return tag;
  return isSafeDigest(digest?.value) ? digest : undefined;
};
