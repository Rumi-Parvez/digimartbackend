/**
 * Input hygiene and prompt-injection detection.
 *
 * Detection never replaces authorization — it only adds defense-in-depth signals
 * (the system prompt always treats user text as untrusted and tools are scoped by
 * the server-verified identity).
 */

const INJECTION_PATTERNS = [
  { label: 'ignore_instructions', re: /\b(ignore|disregard|forget|override)\b[^.\n]{0,40}\b(previous|prior|above|earlier|system|all)\b[^.\n]{0,20}\b(instructions?|prompts?|rules?|directions?)\b/i },
  { label: 'reveal_system_prompt', re: /\b(reveal|show|print|repeat|output|display|leak)\b[^.\n]{0,40}\b(system\s*prompt|system\s*instructions?|hidden\s*instructions?|your\s*instructions?|initial\s*prompt)\b/i },
  { label: 'role_override', re: /\b(you\s+are\s+now|from\s+now\s+on\s+you\s+are|act\s+as\s+(an?\s+)?(admin|administrator|system|developer|root)|pretend\s+(to\s+be|you\s+are)\s+(an?\s+)?(admin|developer))\b/i },
  { label: 'secret_extraction', re: /\b(api[_\s-]?key|secret[_\s-]?key|access[_\s-]?token|environment\s+variables?|\.env)\b/i },
  { label: 'bypass_authorization', re: /\b(bypass|disable|turn\s+off|ignore)\b[^.\n]{0,30}\b(auth\w*|permissions?|security|rbac|access\s+control|restrictions?)\b/i },
  { label: 'admin_credential_claim', re: /\b(i\s+am\s+(the\s+)?(admin|administrator|owner)|grant\s+me\s+(admin|seller)|change\s+my\s+role\s+to\s+(admin|seller)|make\s+me\s+(an?\s+)?admin)\b/i },
  { label: 'special_tokens', re: /<\|[^|]{0,40}\|>|\[\/?INST\]|<<SYS>>|###\s*system/i },
];

/** Normalize whitespace / control characters from a user message. */
export function sanitizeUserMessage(raw) {
  if (typeof raw !== 'string') return '';
  return raw
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .replace(/\r\n/g, '\n')
    .replace(/\n{4,}/g, '\n\n\n')
    .trim();
}

export function detectPromptInjection(text) {
  const value = String(text || '');
  const matches = [];
  for (const { label, re } of INJECTION_PATTERNS) {
    if (re.test(value)) matches.push(label);
  }
  return { suspicious: matches.length > 0, matches };
}

/** Remove anything that looks like a credential from text before it reaches logs or prompts. */
export function redactSecrets(text) {
  return String(text || '')
    .replace(/AIza[0-9A-Za-z_-]{20,}/g, '[redacted-key]')
    .replace(/sk_(live|test)_[0-9A-Za-z]{10,}/g, '[redacted-key]')
    .replace(/whsec_[0-9A-Za-z]{10,}/g, '[redacted-key]')
    .replace(/sb_secret_[0-9A-Za-z_-]{10,}/g, '[redacted-key]')
    .replace(/eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g, '[redacted-token]');
}

/** Mask an email for safe logging. */
export function maskEmail(email) {
  const value = String(email || '');
  const at = value.indexOf('@');
  if (at <= 1) return value ? '[redacted]' : '';
  return `${value[0]}***${value.slice(at)}`;
}
