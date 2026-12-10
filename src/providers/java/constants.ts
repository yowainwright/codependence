export const MAVEN_CENTRAL_URL = "https://repo1.maven.org/maven2";
export const MAVEN_DEFAULT_PLUGIN_GROUP = "org.apache.maven.plugins";

export const JAVA_PATTERNS = {
  COORDINATE: /^[\w.-]+:[\w.-]+$/,
  COORDINATE_PART: /^[\w.-]+$/,
  NUMERIC_TOKEN: /^\d+$/,
  HAS_NUMBER: /\d/,
  LITERAL_VERSION: /^[0-9A-Za-z][0-9A-Za-z._+-]*$/,
  DYNAMIC_VERSION: /[+[\]()]|^latest\./i,
  PROPERTY_REFERENCE: /^\$\{([\w.-]+)\}$/,
  XML_COMMENT: /<!--[\s\S]*?-->/g,
  XML_PROPERTIES: /<properties>([\s\S]*?)<\/properties>/g,
  XML_PROPERTY: /<([\w.-]+)>([^<]*)<\/\1>/g,
  METADATA_VERSION: /<version>\s*([^<\s]+)\s*<\/version>/g,
  RELEASE_PREFIX: /^\d+(?:\.\d+)*/,
  PRERELEASE:
    /(?:^|[.\-_+]|(?<=\d))(?:alpha|beta|milestone|rc|cr|snapshot|preview|pre|ea|dev|m(?=\d))(?=\d|[.\-_+]|$)/i,
  PRERELEASE_QUALIFIER:
    /(?:^|[.\-_+]|(?<=\d))(?:alpha|beta|milestone|rc|cr|snapshot|preview|pre|ea|dev|m(?=\d))[.\-_]?\d*/gi,
  VERSION_TOKEN_SEPARATOR: /[.\-_+]|(?<=\d)(?=[a-z])|(?<=[a-z])(?=\d)/,
  TOML_SECTION: /^\s*\[([\w.-]+)\]\s*(?:#.*)?$/,
  TOML_ENTRY: /^\s*([\w.-]+)\s*=\s*(.*)$/,
  TOML_STRING: /^(["'])([^"'\n]*)\1/,
  TOML_FIELD: /\b(module|group|name|version\.ref|version)\s*=\s*(["'])([^"'\n]*)\2/g,
  GRADLE_COORDINATE: /(["'])([\w.-]+):([\w.-]+):([^"'$:@\s]+)((?::[\w.-]+)?(?:@\w+)?)\1/g,
  GRADLE_CONFIGURATION: /^\s*(\w+)/,
  GRADLE_COMMENT: /^\s*(?:\/\/|\/\*|\*)/,
};

export const MAVEN_ELEMENTS = [
  { name: "parent", group: "", masked: [], section: "dependencies" },
  { name: "dependency", group: "", masked: ["exclusions"], section: "dependencies" },
  {
    name: "plugin",
    group: MAVEN_DEFAULT_PLUGIN_GROUP,
    masked: ["dependencies", "configuration", "executions"],
    section: "devDependencies",
  },
  { name: "extension", group: "", masked: [], section: "devDependencies" },
] as const;

export const MAVEN_PLUGIN_DEPENDENCY = {
  name: "dependency",
  group: "",
  masked: ["exclusions"],
  section: "devDependencies",
} as const;

export const MAVEN_DEV_SCOPES = new Set(["test", "provided"]);

export const VERSION_QUALIFIER_RANKS: Record<string, number> = {
  alpha: 1,
  a: 1,
  beta: 2,
  b: 2,
  milestone: 3,
  m: 3,
  rc: 4,
  cr: 4,
  preview: 4,
  snapshot: 5,
  "": 6,
  ga: 6,
  final: 6,
  release: 6,
  sp: 7,
};
