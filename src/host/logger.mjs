const SENSITIVE_KEY_RE = /^(api[_-]?key|authorization|token|secret|password|cookie|oauth[_-]?token|confirmation[_-]?token)$/i;
const SENSITIVE_VAL_RE = /\b(sk-[a-zA-Z0-9_-]{8,}|Bearer\s+[a-zA-Z0-9._-]+|ghp_[a-zA-Z0-9]{10,})\b/g;

export function redactSensitive(value) {
  if (typeof value === "string") {
    return value.replace(SENSITIVE_VAL_RE, "[REDACTED]");
  }
  if (Array.isArray(value)) {
    return value.map(redactSensitive);
  }
  if (value && typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = SENSITIVE_KEY_RE.test(k) ? "[REDACTED]" : redactSensitive(v);
    }
    return out;
  }
  return value;
}

export function createAuditLogger() {
  const entries = [];
  return {
    log(event) {
      const safe = redactSensitive({
        ts: new Date().toISOString(),
        ...event,
      });
      entries.push(safe);
      return safe;
    },
    getEntries() {
      return [...entries];
    },
    toJsonLines() {
      return entries.map((e) => JSON.stringify(e)).join("\n");
    },
  };
}
