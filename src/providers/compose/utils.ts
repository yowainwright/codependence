import type { DependencyManifest, PackageDependency, PackageFileContent } from "../types";
import {
  imageDependency,
  isSafeImageVersion,
  packageFileContent,
  parseTaggedImage,
  readScalarRange,
  readYamlFieldLine,
  updateScalarLine,
  type YamlFieldLine,
} from "../infra/utils";

interface ComposeCollection {
  readonly filePath: string;
  readonly deps: PackageDependency[];
  readonly seen: Set<string>;
  parents: YamlFieldLine[];
  rootIndent: number | null;
  scalarIndent: number | null;
  flowEnds: string[];
  flowValue: "empty" | "plain" | "node";
}

const FLOW_ENDS: Readonly<Record<string, string>> = { "[": "]", "{": "}" };

export const capabilities = {
  supportsLatestResolution: false,
  supportsPreciseMode: false,
  versionStrategy: "exact",
} as const;

export const parseManifest = (filePath: string, content: string): DependencyManifest =>
  extractPackageFile(content, filePath).manifest;

export const updateManifest = (
  filePath: string,
  content: string,
  manifest: DependencyManifest,
): string => {
  const { deps, manifest: original } = extractPackageFile(content, filePath);
  const lines = content.split("\n");
  deps.forEach((image) => {
    const index = image.lineNumber - 1;
    lines[index] = updateImageLine(lines[index], image, original, manifest);
  });
  return lines.join("\n");
};

export const extractPackageFile = (content: string, filePath: string): PackageFileContent => {
  const collection: ComposeCollection = {
    filePath,
    deps: [],
    seen: new Set(),
    parents: [],
    rootIndent: null,
    scalarIndent: null,
    flowEnds: [],
    flowValue: "empty",
  };
  const document = content.replace(/^\uFEFF/, "");
  const lines = document.split("\n");
  lines.forEach((line, index) => readComposeLine(collection, line, index));
  const hasUnclosedFlow = collection.flowEnds.length > 0;
  if (hasUnclosedFlow) unsupported(collection, lines.length - 1, "unterminated flow collection");
  return packageFileContent(filePath, collection.deps);
};

const readComposeLine = (collection: ComposeCollection, line: string, index: number): void => {
  if (/^\s*(?:#|$)/.test(line)) return;
  if (collection.flowEnds.length) return readFlowLine(collection, line, index);
  const indent = line.search(/\S/);
  const inScalar = collection.scalarIndent !== null && indent > collection.scalarIndent;
  if (inScalar) return;
  collection.scalarIndent = null;
  readBlockLine(collection, line, index, indent);
};

const readBlockLine = (
  collection: ComposeCollection,
  line: string,
  index: number,
  indent: number,
) => {
  if (line.slice(0, indent).includes("\t"))
    unsupported(collection, index, "tab indentation is unsupported");
  const trimmed = line.trim();
  if (/^(?:---|\.\.\.)$/.test(trimmed)) return;

  collection.rootIndent ??= indent;
  collection.parents = collection.parents.filter((parent) => parent.indent < indent);
  const field = readYamlFieldLine(line);
  readBlockValue(collection, { field, trimmed, indent }, index);
  if (!field) return assertMappingLine(collection, trimmed, index);
  inspectField(collection, field, index);
  collection.parents = collection.parents.concat(field);
};

const readBlockValue = (
  collection: ComposeCollection,
  { field, trimmed, indent }: { field: YamlFieldLine | null; trimmed: string; indent: number },
  index: number,
) => {
  const value = field?.raw ?? trimmed.replace(/^-\s+/, "");
  const raw = value.trimStart().replace(/^(?:(?:!\S*|&\S+)\s+)*/, "");
  assertSingleLineScalar(collection, raw, index);
  const sequence = !field && /^-(?:\s|$)/.test(trimmed);
  const block = sequence || /^[|>]/.test(raw);
  if (/^[[{]/.test(raw)) return readFlowLine(collection, raw, index);
  if (block) collection.scalarIndent = indent;
};

const readFlowLine = (collection: ComposeCollection, raw: string, index: number): void => {
  let offset = 0;
  while (offset < raw.length) {
    const comment = raw[offset] === "#" && (offset === 0 || /[\s,[{]/.test(raw[offset - 1]));
    if (comment) return;
    const length = readFlowToken(collection, raw, index, offset);
    offset += length;
  }
};

const readFlowToken = (
  collection: ComposeCollection,
  raw: string,
  index: number,
  offset: number,
): number => {
  const startsValue = collection.flowValue === "empty";
  const property = startsValue && /^[!&]$/.test(raw[offset]);
  if (property) {
    const match = raw.slice(offset).match(/^!<[^>]*>|^[!&][^\s,[\]{}]+/);
    return match?.[0].length ?? 1;
  }
  const quoted = startsValue && /^['"]$/.test(raw[offset]);
  if (quoted) {
    const range = readScalarRange(raw.slice(offset));
    if (!range) return unsupported(collection, index, "multiline quoted scalars are unsupported");
    collection.flowValue = "node";
    return range.end + 1;
  }
  readFlowDelimiter(collection, raw, index, offset);
  return 1;
};

const readFlowDelimiter = (
  collection: ComposeCollection,
  raw: string,
  index: number,
  offset: number,
): void => {
  const character = raw[offset];
  const closing = FLOW_ENDS[character];
  if (closing) {
    collection.flowEnds = collection.flowEnds.concat(closing);
    collection.flowValue = "empty";
    return;
  }
  const isClosing = character === "]" || character === "}";
  if (!isClosing) return readFlowValue(collection, raw, offset);
  const expected = collection.flowEnds.at(-1);
  const matches = character === expected;
  if (!matches) unsupported(collection, index, "mismatched flow delimiter");
  collection.flowEnds = collection.flowEnds.slice(0, -1);
  collection.flowValue = "node";
};

const readFlowValue = (collection: ComposeCollection, raw: string, offset: number): void => {
  const character = raw[offset];
  if (isFlowSeparator(character, raw[offset + 1], collection.flowValue)) {
    collection.flowValue = "empty";
    return;
  }
  const plain = collection.flowValue === "empty" && /\S/.test(character);
  if (plain) collection.flowValue = "plain";
};

const isFlowSeparator = (
  character: string,
  next: string,
  state: ComposeCollection["flowValue"],
) => {
  if (character === ",") return true;
  const boundary = !next || /[\s,[\]{}]/.test(next);
  const pair = state === "node" || boundary;
  if (character === ":") return pair;
  const key = character === "?" && boundary && state === "empty";
  return key;
};

const managedField = (collection: ComposeCollection, field: YamlFieldLine) => {
  const services = field.indent === collection.rootIndent && field.key === "services";
  if (services) return "mapping";
  if (!inServices(collection)) return;
  if (collection.parents.length === 1) return "mapping";
  if (collection.parents.length !== 2) return;
  if (field.listItem) return;
  if (field.key !== "image") return;
  return "image";
};

const inspectField = (collection: ComposeCollection, field: YamlFieldLine, index: number) => {
  const kind = managedField(collection, field);
  if (!kind) return;
  const keys = collection.parents.map(({ key }) => key).concat(field.key);
  const identity = JSON.stringify(keys);
  if (collection.seen.has(identity)) unsupported(collection, index, "duplicate mapping key");
  collection.seen.add(identity);
  if (kind === "mapping") return assertBlockMapping(collection, field, index);
  collectImage(collection, field, index);
};

const assertMappingLine = (collection: ComposeCollection, line: string, index: number): void => {
  const isService = inServices(collection) && collection.parents.length === 1;
  const isSequence = /^-(?:\s|$)/.test(line);
  const isUnmanagedSequence = isSequence && !isService;
  if (isUnmanagedSequence) return;
  const isManagedMapping = inServices(collection) && collection.parents.length <= 2;
  const isUnsupportedMapping = isManagedMapping || collection.parents.length === 0;
  if (!isUnsupportedMapping) return;
  unsupported(collection, index, "unsupported mapping; use unquoted keys");
};

const inServices = (collection: ComposeCollection): boolean => {
  const root = collection.parents[0];
  const isServiceRoot = root?.key === "services" && root.indent === collection.rootIndent;
  return isServiceRoot;
};

const assertSingleLineScalar = (
  collection: ComposeCollection,
  raw: string,
  index: number,
): void => {
  const isQuoted = raw.startsWith('"') || raw.startsWith("'");
  const isComplete = !isQuoted || readScalarRange(raw);
  if (isComplete) return;
  unsupported(collection, index, "multiline quoted scalars are unsupported");
};

const assertBlockMapping = (
  collection: ComposeCollection,
  field: YamlFieldLine,
  index: number,
): void => {
  const raw = field.raw.trim();
  const isMapping = !field.listItem && (!raw || raw.startsWith("#"));
  if (isMapping) return;
  unsupported(collection, index, "services require block mappings without anchors or aliases");
};

const collectImage = (collection: ComposeCollection, field: YamlFieldLine, index: number): void => {
  const range = readScalarRange(field.raw);
  const image = parseTaggedImage(range?.value ?? null);
  const isUnsupportedImage = !range || !image;
  if (isUnsupportedImage)
    return unsupported(
      collection,
      index,
      "image requires an explicit name:tag; interpolation, aliases and digests are unsupported",
    );
  const first = field.raw.trimStart()[0];
  const isQuoted = first === '"' || first === "'";
  const end = range.end + Number(isQuoted);
  const suffix = field.raw.slice(end).trim();
  const hasInvalidSuffix = suffix && !suffix.startsWith("#");
  if (hasInvalidSuffix) unsupported(collection, index, "invalid image scalar");
  collection.deps[collection.deps.length] = imageDependency(image, index);
};

const updateImageLine = (
  line: string,
  { depName, currentValue }: PackageDependency,
  original: DependencyManifest,
  manifest: DependencyManifest,
): string => {
  if (!currentValue) return line;
  const resolved = manifest.resolvedDependencyVersions?.[depName]?.[currentValue];
  const specified = manifest.dependencies[depName];
  const unchanged = specified === original.dependencies[depName];
  const target = resolved || (unchanged ? undefined : specified);
  if (!target) return line;
  if (!isSafeImageVersion(target)) throw new Error(`Unsupported Compose image tag: ${target}`);
  return updateScalarLine(line, `${depName}:${target}`);
};

const unsupported = (collection: ComposeCollection, index: number, reason: string): never => {
  const location = `${collection.filePath}:${index + 1}`;
  throw new Error(`Unsupported Compose syntax at ${location}: ${reason}`);
};
