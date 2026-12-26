// Shared redaction for prompt-derived task text and integration diagnostics.
// This module is dependency-free because hooks and the MCP server are installed
// into separate runtime directories.

export function redactSensitiveText(value) {
  return (typeof value === 'string' ? value : '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/https?:\/\/\S+/gi, ' ')
    // Aurovia production and test keys can arrive as bare bearer values.
    .replace(/\bauro_(?:live|test)_[A-Za-z0-9_-]*(?=$|[^A-Za-z0-9_-])/gi, '[redacted]')
    .replace(/\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g, '[redacted]')
    .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, '[redacted]')
    .replace(/(?:bearer\s+|["']?(?:api[_-]?key|token|password|secret|authorization|access[_-]?key|client[_-]?secret)["']?\s*[:=]\s*)(?:"[^"]*"|'[^']*'|`[^`]*`|\S+)/gi, '[redacted]')
    .replace(/(?:sk_live_|sk_test_|AIzaSy|ghp_|github_pat_)[a-z0-9_-]+/gi, '[redacted]');
}

export function sanitizeText(value, maxLength = 220) {
  return redactSensitiveText(typeof value === 'string' ? value : '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLength)
    .trim();
}
