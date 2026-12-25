import { readFileSync, writeFileSync } from "fs";
import { LANGUAGES } from "../constants";
import type { DependencyManifest, DependencyProvider } from "../types";
import { manifestOnlyResolution } from "../infra";

import { isSafeTerraformName, updateManifest, parseManifest, capabilities } from "./utils";

export class TerraformProvider implements DependencyProvider {
  readonly language = LANGUAGES.TERRAFORM;
  readonly capabilities = capabilities;

  getLatestVersion(): Promise<string> {
    return manifestOnlyResolution("Terraform");
  }

  readManifest(filePath: string): DependencyManifest {
    const content = readFileSync(filePath, "utf8");
    return parseManifest(filePath, content);
  }

  writeManifest(filePath: string, manifest: DependencyManifest): void {
    const content = readFileSync(filePath, "utf8");
    writeFileSync(filePath, updateManifest(content, manifest));
  }

  validatePackageName(packageName: string): boolean {
    const trimmed = packageName.trim();
    if (trimmed !== packageName) return false;
    return isSafeTerraformName(trimmed);
  }
}
