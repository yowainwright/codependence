export const TERRAFORM_PATTERNS = {
  PACKAGE_NAME: /^[A-Za-z0-9][A-Za-z0-9._:/-]*(?:\/[A-Za-z0-9][A-Za-z0-9._-]*)*$/,
  VERSION: new RegExp("^[~\\x3e\\x3c=!,.\\sA-Za-z0-9_-]+$"),
  BLOCK_START: /^\s*([A-Za-z0-9_-]+)(?:\s+"[^"]+")?\s*\{\s*(?:#.*)?$/,
  OBJECT_START: /^\s*([A-Za-z0-9_-]+)\s*=\s*\{\s*(?:#.*)?$/,
  STRING_ASSIGNMENT: /^(\s*[A-Za-z0-9_-]+\s*=\s*)(["'])(.*?)\2(\s*(?:#.*)?)$/,
} as const;
