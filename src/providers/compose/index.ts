import { readFileSync, writeFileSync } from "node:fs";
import { LANGUAGES } from "../constants";
import type { DependencyManifest, DependencyProvider, PackageFileContent } from "../types";
import { isSafeImageName, manifestOnlyResolution } from "../infra";
import { capabilities, extractPackageFile, updateManifest } from "./utils";

export class ComposeProvider implements DependencyProvider {
  readonly language = LANGUAGES.COMPOSE;
  readonly capabilities = capabilities;

  getLatestVersion(): Promise<string> {
    return manifestOnlyResolution("Compose");
  }

  readPackageFile(filePath: string): PackageFileContent {
    const content = readFileSync(filePath, "utf8");
    return extractPackageFile(content, filePath);
  }

  readManifest(filePath: string): DependencyManifest {
    return this.readPackageFile(filePath).manifest;
  }

  writeManifest(filePath: string, manifest: DependencyManifest): void {
    const content = readFileSync(filePath, "utf8");
    const output = updateManifest(filePath, content, manifest);
    writeFileSync(filePath, output);
  }

  validatePackageName = isSafeImageName;
}
