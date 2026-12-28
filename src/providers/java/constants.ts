export const MAVEN_CENTRAL_URL = "https://repo1.maven.org/maven2";
export const MAVEN_DEFAULT_PLUGIN_GROUP = "org.apache.maven.plugins";
export const MAVEN_XML_TOKEN =
  /<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!\[CDATA\[[\s\S]*?\]\]>|<(\/?)([\w.:-]+)(?:\s+[\w.:-]+\s*=\s*(?:"[^"]*"|'[^']*'))*\s*(\/?)>/g;

export const JAVA_PATTERNS = {
  COORDINATE: /^[\w.-]+:[\w.-]+$/,
  NUMERIC_TOKEN: /^\d+$/,
  HAS_NUMBER: /\d/,
  LITERAL_VERSION: /^[0-9A-Za-z][0-9A-Za-z._+-]*$/,
  DYNAMIC_VERSION: /\+$|^latest\./i,
  PROPERTY_REFERENCE: /^\$\{([\w.-]+)\}$/,
  XML_COMMENT: /<!--[\s\S]*?-->/g,
  RELEASE_PREFIX: /^\d+(?:\.\d+)*/,
  PRERELEASE:
    /(?:^|[.\-_+]|(?<=\d))(?:alpha|beta|milestone|rc|cr|snapshot|preview|pre|ea|dev|m(?=\d))(?=\d|[.\-_+]|$)/i,
  PRERELEASE_QUALIFIER:
    /(?:^|[.\-_+]|(?<=\d))(?:alpha|beta|milestone|rc|cr|snapshot|preview|pre|ea|dev|m(?=\d))[.\-_]?\d*/gi,
  TOML_SECTION: /^\s*\[([\w."'\s-]+)\]\s*(?:#.*)?$/,
  TOML_PLUGIN_PATH: /^plugins(?:\.|$)/,
  TOML_LIBRARY_VERSION_PATH: /^libraries\..+\.version(?:\.ref)?$/,
  TOML_ALIAS_SEPARATOR: /[_.-]/g,
  TOML_KEY_QUOTES_AND_WHITESPACE: /["'\s]/g,
  TOML_COMMENT: /"[^"]*"|'[^']*'|(#.*$)/g,
  TOML_STRING: /^(["'])([^"'\n]*)\1/,
  TOML_REF: /[.{,]\s*["']?ref["']?\s*=\s*(["'])([^"'\n]*)\1/g,
  TOML_FIELD:
    /(?:^|[{,])\s*["']?(module|group|name|version|ref)(?:["']?\s*(?:\.|=\s*\{)\s*["']?(ref))?["']?\s*=\s*(["'])([^"'\n]*)\3/g,
  GRADLE_TOKEN:
    /\/\/[^\r\n]*|\/\*|"""[\s\S]*?(?:"""|(?![\s\S]))|'''[\s\S]*?(?:'''|(?![\s\S]))|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|(?:^|(?<=[;{}]))[ \t]*(\w+)(?:\s*(\()\s*|[ \t]+)(["'])([\w.-]+:[\w.-]+):([^"'$:@\s]+)((?::[\w.-]+)?(?:@\w+)?)\3/gm,
  GRADLE_CONFIGURATION:
    /^(?:\w*?(?:implementation|api|compileOnly|runtimeOnly|annotationProcessor|compile|runtime|kapt|ksp)|classpath)$/i,
  GRADLE_END: /^\s*\)/,
  GROOVY_END: /^[ \t]*(?:$|[\r\n;{}]|\/[/*])/,
};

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

export const GRADLE_QUALIFIER_RANKS: Record<string, number> = {
  dev: -1,
  rc: 1,
  snapshot: 2,
  final: 3,
  ga: 4,
  release: 5,
  sp: 6,
};
