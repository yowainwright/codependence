import type { DependencyManifest, PackageFileContent } from "../types";
import { imageDependency, packageFileContent, readYamlImageLine } from "../infra";

export const capabilities = {
  supportsLatestResolution: false,
  supportsPreciseMode: false,
  versionStrategy: "exact",
} as const;

export const extractPackageFile = (content: string, filePath: string): PackageFileContent => {
  const deps = content.split("\n").flatMap((line, index) => {
    const image = readYamlImageLine(line);
    return image ? [imageDependency(image, index)] : [];
  });
  return packageFileContent(filePath, deps);
};

export const parseManifest = (filePath: string, content: string): DependencyManifest =>
  extractPackageFile(content, filePath).manifest;
