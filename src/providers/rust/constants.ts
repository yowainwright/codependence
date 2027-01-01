import { TOML_QUOTED_STRING } from "../toml";
import type { CargoSectionTarget } from "../types";

const CARGO_KEY = `(?:${TOML_QUOTED_STRING.source}|[A-Za-z0-9_-]+)`;
const CARGO_KEY_PATH = `${CARGO_KEY}(?:\\s*\\.\\s*${CARGO_KEY})*`;

export const CARGO_PACKAGE_MANAGER = "cargo";

export const CARGO_PATTERNS = {
  HEADER: new RegExp(`^\\s*(\\[\\[?)\\s*(${CARGO_KEY_PATH})\\s*(\\]\\]?)\\s*(?:#[^\\r\\n]*)?\\r?$`),
  KEYS: new RegExp(CARGO_KEY, "g"),
} as const;

export const CARGO_SECTION_TARGETS: Record<string, CargoSectionTarget> = {
  dependencies: "dependencies",
  "dev-dependencies": "devDependencies",
  "build-dependencies": "devDependencies",
};

export const CARGO_SECTION_PREFIX_LENGTHS = new Map([
  ["workspace", 1],
  ["target", 2],
]);

export const CARGO_LOCAL_SOURCES = new Set(["path", "git"]);
