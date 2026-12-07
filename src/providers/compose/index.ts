import { readFileSync, writeFileSync } from "node:fs";
import { LANGUAGES } from "../constants";
import type { DependencyManifest, DependencyProvider } from "../types";
import { isSafeImageName, manifestOnlyResolution } from "../infra";
import { capabilities, parseManifest, updateManifest } from "./utils";

export class ComposeProvider implements DependencyProvider {
  readonly language = LANGUAGES.COMPOSE;
  readonly capabilities = capabilities;

  getLatestVersion(): Promise<string> {
    return manifestOnlyResolution("Compose");
  }

  readManifest(filePath: string): DependencyManifest {
    const content = readFileSync(filePath, "utf8");
    return parseManifest(filePath, content);
  }

  writeManifest(filePath: string, manifest: DependencyManifest): void {
    const content = readFileSync(filePath, "utf8");
    const output = updateManifest(filePath, content, manifest);
    writeFileSync(filePath, output);
  }

  validatePackageName = isSafeImageName;
}
