import { existsSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import type { DependencyManifest, DependencyProvider, ProviderOptions } from "../types";
import { LANGUAGES } from "../constants";
import { capabilities, latestRubyVersion, rubyLockfilePath, runRuby } from "./utils";

type ManifestChange = { path: string; content: string; names: string[] };
type OriginalFile = { path: string; content: Buffer };

const restoreFiles = (files: OriginalFile[], lockPath: string, lock?: Buffer): void => {
  files.forEach(({ path, content }) => writeFileSync(path, content));
  if (lock) writeFileSync(lockPath, lock);
  const shouldRemoveLock = !lock && existsSync(lockPath);
  if (shouldRemoveLock) unlinkSync(lockPath);
};

export class RubyProvider implements DependencyProvider {
  readonly language = LANGUAGES.RUBY;
  readonly capabilities = capabilities;
  private readonly manifestPath: string;
  private readonly options: ProviderOptions;

  constructor(manifestPath: string, options: ProviderOptions = {}) {
    this.manifestPath = resolve(manifestPath);
    this.options = options;
  }

  getLatestVersion(name: string, current?: string): Promise<string> {
    if (!this.validatePackageName(name)) throw new Error(`Invalid Ruby gem name: ${name}`);
    return latestRubyVersion(this.manifestPath, name, current);
  }

  readManifest(filePath: string): DependencyManifest {
    const manifest = runRuby<DependencyManifest>("read", resolve(filePath), {});
    return { ...manifest, filePath };
  }

  writeManifest(filePath: string, manifest: DependencyManifest): void {
    const targets = { ...manifest.dependencies, ...manifest.devDependencies };
    const changes = runRuby<ManifestChange[]>("rewrite", resolve(filePath), targets);
    if (changes.length === 0) return;
    const originals = changes.map(({ path }) => ({ path, content: readFileSync(path) }));
    const lockPath = rubyLockfilePath(filePath);
    const lock = existsSync(lockPath) ? readFileSync(lockPath) : undefined;
    try {
      this.applyChanges(filePath, changes, targets);
    } catch (error) {
      restoreFiles(originals, lockPath, lock);
      throw error;
    }
  }

  private applyChanges(
    filePath: string,
    changes: ManifestChange[],
    targets: Record<string, string>,
  ): void {
    changes.forEach(({ path, content }) => writeFileSync(path, content));
    const lockPolicy = this.options.regenerateLockfile ?? true;
    const shouldLock = !this.options.isTesting && Boolean(lockPolicy);
    if (!shouldLock) return;
    const names = changes.flatMap((change) => change.names);
    const selected = names.map((name) => [name, targets[name]]);
    const lockedTargets = Object.fromEntries(selected);
    runRuby("lock", resolve(filePath), { names, targets: lockedTargets });
  }

  validatePackageName(name: string): boolean {
    const match = /^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.exec(name);
    return match !== null;
  }
}
