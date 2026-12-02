export const HELM_TEMPLATE_PATTERN = /{{|}}/;

export const HELM_PATTERNS = {
  PACKAGE_NAME: /^[A-Za-z0-9][A-Za-z0-9._-]*(?:\/[A-Za-z0-9][A-Za-z0-9._-]*)*$/,
  PLAIN_VERSION_LINE: /^(\s*(?:-\s+)?version\s*:\s*)([^#]*?)(\s*(?:#.*)?\r?)$/,
  QUOTED_VERSION_LINE: /^(\s*(?:-\s+)?version\s*:\s*)(["'])(.*?)\2(.*\r?)$/,
} as const;
