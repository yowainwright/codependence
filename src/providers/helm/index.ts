import { readFileSync, writeFileSync } from "fs";

import { manifestOnlyResolution } from "../infra";
import { LANGUAGES } from "../constants";
import type { DependencyManifest, DependencyProvider, PackageFileContent } from "../types";
import { HELM_PATTERNS } from "./constants";

import { updateHelmManifest, extractPackageFile, parseManifest, capabilities } from "./utils";

export class HelmProvider implements DependencyProvider {
  readonly language = LANGUAGES.HELM;
  readonly capabilities = capabilities;

  getLatestVersion(): Promise<string> {
    return manifestOnlyResolution("Helm");
  }

  readPackageFile(filePath: string): PackageFileContent {
    const content = readFileSync(filePath, "utf8");
    return extractPackageFile(content, filePath);
  }

  readManifest(filePath: string): DependencyManifest {
    const content = readFileSync(filePath, "utf8");
    return parseManifest(filePath, content);
  }

  writeManifest(filePath: string, manifest: DependencyManifest): void {
    const content = readFileSync(filePath, "utf8");
    const { dependencies, resolvedDependencyVersions } = manifest;
    const updated = updateHelmManifest(content, dependencies, resolvedDependencyVersions, filePath);
    writeFileSync(filePath, updated);
  }

  validatePackageName(packageName: string): boolean {
    const trimmed = packageName.trim();
    if (trimmed !== packageName) return false;

    return HELM_PATTERNS.PACKAGE_NAME.test(trimmed);
  }
}
