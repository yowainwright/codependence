import { readFileSync, writeFileSync } from "fs";
import { LANGUAGES } from "../constants";
import type { DependencyManifest, DependencyProvider } from "../types";
import { isSafeImageName, manifestOnlyResolution } from "../infra";
import { updateManifest, parseManifest, capabilities } from "./utils";

export class KustomizeProvider implements DependencyProvider {
  readonly language = LANGUAGES.KUSTOMIZE;
  readonly capabilities = capabilities;

  getLatestVersion(): Promise<string> {
    return manifestOnlyResolution("Kustomize");
  }

  readManifest(filePath: string): DependencyManifest {
    const content = readFileSync(filePath, "utf8");
    return parseManifest(filePath, content);
  }

  writeManifest(filePath: string, manifest: DependencyManifest): void {
    const content = readFileSync(filePath, "utf8");
    writeFileSync(filePath, updateManifest(content, manifest));
  }

  validatePackageName = isSafeImageName;
}
