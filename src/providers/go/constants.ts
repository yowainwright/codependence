export const GO_PATTERNS = {
  MODULE: /^module\s+(.+)$/m,
  GO_VERSION: /^\s*go\s+(\S+)\s*(?:\/\/.*)?$/m,
  REQUIRE_BLOCK: /require\s*\(([\s\S]*?)\)/,
  REQUIRE_BLOCKS: /require\s*\(([\s\S]*?)\)/g,
  REQUIRE_LINE: /^require\s+([^\s(]+)\s+([^\s]+)(?:\s+\/\/.*)?$/gm,
  DEPENDENCY_LINE: /^([^\s]+)\s+([^\s]+)/,
  PACKAGE_NAME: /^[a-z0-9.-]+\.[a-z]{2,}\/[\w/-]+$/i,
  VERSION_PREFIX: /^v/,
  IGNORED_BLOCK_START: /^\s*(?:exclude|replace)\s*\(/,
  REPLACE_LINE: /^\s*replace\b/,
  BLOCK_CLOSE: /^\s*\)/,
  DEP_UPDATE_LINE: /^(\s*(?:require\s+)?)([^\s(]+)(\s+)([^\s]+)(.*)/,
};
