import type { DependencyManifest } from "../types";
import {
  appendDependencyVersion,
  emptyInfraManifest,
  hasTemplate,
  isSafeDigest,
  isSafeImageName,
  isSafeImageVersion,
  readYamlList,
  updateScalarRange,
  type YamlListItem,
} from "../infra/utils";

export const capabilities = {
  supportsLatestResolution: false,
  supportsPreciseMode: false,
  versionStrategy: "exact",
} as const;

const imageVersion = (fields: YamlListItem) => {
  const tag = fields.get("newTag");
  const digest = fields.get("digest");
  const conflicting = tag && digest;
  if (conflicting) return;
  if (isSafeImageVersion(tag?.value)) return tag;
  return isSafeDigest(digest?.value) ? digest : undefined;
};

function* kustomizeImages(lines: string[]) {
  for (const fields of readYamlList(lines, "images", { skip: hasTemplate })) {
    const name = fields.get("newName")?.value ?? fields.get("name")?.value;
    if (!isSafeImageName(name)) continue;
    const field = imageVersion(fields);
    if (field) yield { name, field };
  }
}

export const parseManifest = (filePath: string, content: string): DependencyManifest => {
  const manifest = emptyInfraManifest(filePath);
  for (const { name, field } of kustomizeImages(content.split("\n"))) {
    appendDependencyVersion(manifest, name, field.value);
  }
  return manifest;
};

export const updateManifest = (content: string, manifest: DependencyManifest): string => {
  const lines = content.split("\n");
  for (const { name, field } of kustomizeImages(lines)) {
    const version = manifest.dependencies[name];
    if (!version) continue;
    lines[field.line] = updateScalarRange(lines[field.line], field, version);
  }
  return lines.join("\n");
};
