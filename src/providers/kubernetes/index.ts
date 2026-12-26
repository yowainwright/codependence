import { readFileSync, writeFileSync } from "fs";
import { LANGUAGES } from "../constants";
import type { DependencyManifest, DependencyProvider, PackageFileContent } from "../types";
import { isSafeImageName, manifestOnlyResolution, updateYamlImageLine } from "../infra";

import { extractPackageFile, capabilities } from "./utils";

export class KubernetesProvider implements DependencyProvider {
  readonly language = LANGUAGES.KUBERNETES;
  readonly capabilities = capabilities;

  getLatestVersion(): Promise<string> {
    return manifestOnlyResolution("Kubernetes");
  }

  readPackageFile(filePath: string): PackageFileContent {
    const content = readFileSync(filePath, "utf8");
    return extractPackageFile(content, filePath);
  }

  readManifest(filePath: string): DependencyManifest {
    return this.readPackageFile(filePath).manifest;
  }

  writeManifest(filePath: string, manifest: DependencyManifest): void {
    const output = readFileSync(filePath, "utf8")
      .split("\n")
      .map((line) =>
        updateYamlImageLine(line, manifest.dependencies, manifest.resolvedDependencyVersions),
      )
      .join("\n");
    writeFileSync(filePath, output);
  }

  validatePackageName = isSafeImageName;
}
