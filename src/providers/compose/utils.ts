import type { DependencyManifest } from "../types";
import {
  appendDependencyVersion,
  emptyInfraManifest,
  isSafeImageVersion,
  parseTaggedImage,
  readScalarRange,
  readYamlFieldLine,
  updateYamlImageLine,
  type ImageReference,
  type YamlFieldLine,
} from "../infra/utils";

interface ComposeCollection {
  readonly manifest: DependencyManifest;
  readonly images: Map<number, ImageReference>;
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
  collectImages(filePath, content).manifest;

export const updateManifest = (
  filePath: string,
  content: string,
  manifest: DependencyManifest,
): string => {
  const collection = collectImages(filePath, content);
  return content
    .split("\n")
    .map((line, index) => {
      const image = collection.images.get(index);
      if (!image) return line;
      return updateImageLine(line, image, collection.manifest, manifest);
    })
    .join("\n");
};

const collectImages = (filePath: string, content: string): ComposeCollection => {
  const manifest = emptyInfraManifest(filePath);
  const collection: ComposeCollection = {
    manifest,
    images: new Map(),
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
  return collection;
};

const readComposeLine = (collection: ComposeCollection, line: string, index: number): void => {
  const trimmed = line.trim();
  const isIgnored = !trimmed || trimmed.startsWith("#");
  if (isIgnored) return;
  const inFlow = collection.flowEnds.length > 0;
  if (inFlow) {
    readFlowLine(collection, line, index);
    return;
  }
  const indent = line.search(/\S/);
  const inScalar = collection.scalarIndent !== null && indent > collection.scalarIndent;
  if (inScalar) return;
  collection.scalarIndent = null;
  const hasTabs = line.slice(0, indent).includes("\t");
  if (hasTabs) unsupported(collection, index, "tab indentation is unsupported");
  const isDocumentMarker = trimmed === "---" || trimmed === "...";
  if (isDocumentMarker) return;
  collection.rootIndent ??= indent;
  collection.parents = collection.parents.filter((parent) => parent.indent < indent);
  const field = readYamlFieldLine(line);
  const value = field?.raw ?? trimmed.replace(/^-\s+/, "");
  const raw = value.trimStart().replace(/^(?:(?:!\S*|&\S+)\s+)*/, "");
  assertSingleLineScalar(collection, raw, index);
  const opensFlow = raw.startsWith("[") || raw.startsWith("{");
  if (opensFlow) readFlowLine(collection, raw, index);
  const isBlockScalar = /^[|>]/.test(raw);
  const isSequenceScalar = !field && /^-(?:\s|$)/.test(trimmed);
  const opensScalar = !opensFlow && (isBlockScalar || isSequenceScalar);
  if (opensScalar) collection.scalarIndent = indent;
  if (!field) {
    assertMappingLine(collection, trimmed, index);
    return;
  }
  inspectField(collection, field, index);
  collection.parents = collection.parents.concat(field);
};

const readFlowLine = (collection: ComposeCollection, raw: string, index: number): void => {
  let offset = 0;
  while (offset < raw.length) {
    const character = raw[offset];
    const separated = offset === 0 || /[\s,[{]/.test(raw[offset - 1]);
    const isComment = character === "#" && separated;
    if (isComment) return;
    const startsValue = collection.flowValue === "empty";
    const opensProperty = startsValue && /^[!&]$/.test(character);
    if (opensProperty) {
      const property = raw.slice(offset).match(/^!<[^>]*>|^[!&][^\s,[\]{}]+/)?.[0] ?? character;
      offset += property.length;
      continue;
    }
    const isQuote = character === '"' || character === "'";
    const opensQuote = isQuote && startsValue;
    if (opensQuote) {
      const range = readScalarRange(raw.slice(offset));
      if (!range) return unsupported(collection, index, "multiline quoted scalars are unsupported");
      collection.flowValue = "node";
      offset += range.end + 1;
      continue;
    }
    readFlowDelimiter(collection, raw, index, offset);
    offset += 1;
  }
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
  const next = raw[offset + 1];
  const hasBoundary = !next || /[\s,[\]{}]/.test(next);
  const colonBoundary = collection.flowValue === "node" || hasBoundary;
  const isColon = character === ":" && colonBoundary;
  const isKey = character === "?" && hasBoundary && collection.flowValue === "empty";
  const isSeparator = character === "," || isColon || isKey;
  if (isSeparator) {
    collection.flowValue = "empty";
    return;
  }
  const startsPlain = collection.flowValue === "empty" && /\S/.test(character);
  if (startsPlain) collection.flowValue = "plain";
};

const inspectField = (collection: ComposeCollection, field: YamlFieldLine, index: number): void => {
  const opensServices = field.indent === collection.rootIndent && field.key === "services";
  const outsideServices = !opensServices && !inServices(collection);
  if (outsideServices) return;
  const isService = collection.parents.length === 1;
  const isImage = collection.parents.length === 2 && field.key === "image";
  const isServiceImage = isImage && !field.listItem;
  const isManagedField = opensServices || isService || isServiceImage;
  if (!isManagedField) return;
  const keys = collection.parents.map(({ key }) => key).concat(field.key);
  const identity = JSON.stringify(keys);
  if (collection.seen.has(identity)) unsupported(collection, index, "duplicate mapping key");
  collection.seen.add(identity);
  const isMappingField = opensServices || isService;
  if (isMappingField) assertBlockMapping(collection, field, index);
  if (isServiceImage) collectImage(collection, field, index);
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
  appendDependencyVersion(collection.manifest, image.name, image.version);
  collection.images.set(index, image);
};

const updateImageLine = (
  line: string,
  image: ImageReference,
  original: DependencyManifest,
  manifest: DependencyManifest,
): string => {
  const resolved = manifest.resolvedDependencyVersions?.[image.name]?.[image.version];
  const specified = manifest.dependencies[image.name];
  const unchanged = specified === original.dependencies[image.name];
  const isUnchanged = !resolved && unchanged;
  if (isUnchanged) return line;
  const target = resolved || specified;
  if (!target) return line;
  if (!isSafeImageVersion(target)) throw new Error(`Unsupported Compose image tag: ${target}`);
  return updateYamlImageLine(line, manifest.dependencies, manifest.resolvedDependencyVersions);
};

const unsupported = (collection: ComposeCollection, index: number, reason: string): never => {
  const location = `${collection.manifest.filePath}:${index + 1}`;
  throw new Error(`Unsupported Compose syntax at ${location}: ${reason}`);
};
