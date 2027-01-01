import { TOML_KEY, TOML_KEY_PATH } from "../toml";
import type { CargoSectionTarget } from "../types";

export const CARGO_PACKAGE_MANAGER = "cargo";

export const CARGO_PATTERNS = {
  HEADER: new RegExp(`^\\s*(\\[\\[?)\\s*(${TOML_KEY_PATH})\\s*(\\]\\]?)\\s*(?:#[^\\r\\n]*)?\\r?$`),
  KEYS: new RegExp(TOML_KEY, "g"),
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
