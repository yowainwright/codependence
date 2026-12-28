const CODE_TOKEN = /"|'(?:\\.|[^'\\\r\n])*'|(\{)|\}|(#.*|\/\/.*|\/\*[\s\S]*?\*\/)/;
const HEREDOC_START = /<<-?(?<marker>[^\s-]\S*)\r?\n/;

export const TERRAFORM_PATTERNS = {
  PACKAGE_NAME: /^[A-Za-z0-9][A-Za-z0-9._:/-]*(?:\/[A-Za-z0-9][A-Za-z0-9._-]*)*$/,
  VERSION: new RegExp("^[~\\x3e\\x3c=!,.\\sA-Za-z0-9_-]+$"),
  QUOTED_STRING: /"(?:\\.|[^"\\\r\n])*"|'(?:\\.|[^'\\\r\n])*'/g,
  CODE_TOKEN: new RegExp(`${CODE_TOKEN.source}|${HEREDOC_START.source}`, "gm"),
  STRING_TOKEN: /\\.|"|\n|\$\$\{|%%\{|([$%]\{)/g,
  HEREDOC_TOKEN: /\$\$\{|%%\{|([$%]\{)|^[ \t]*[^\s$%]+[ \t]*\r?$/gm,
  MASK_TEXT: /[^\r\n]/g,
  BLOCK_START: /^\s*([A-Za-z0-9_-]+)(?:\s+"[^"]+")?\s*\{\s*$/,
  OBJECT_START: /^\s*([A-Za-z0-9_-]+)\s*=\s*\{\s*$/,
  STRING_ASSIGNMENT: /^(\s*[A-Za-z0-9_-]+\s*=\s*)(["'])(.*?)\2\s*$/,
} as const;
