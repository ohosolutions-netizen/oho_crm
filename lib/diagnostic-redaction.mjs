// Shared by the server and browser. Never send credentials to logs or email.
const secretKey = /password|passwd|passphrase|secret|token|authorization|cookie|api.?key|private.?key|credential|session|(^|[_-])otp($|[_-])|^(hash|salt|code|confirmation)$/i;
const hidden = '[REDACTED]';
export function redactText(value) {
  return String(value)
    .replace(/\b(cookie|set-cookie|authorization)\s*:\s*[^\r\n]+/gi, '$1: [REDACTED]')
    .replace(/-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?-----END [^-]*PRIVATE KEY-----/g, hidden)
    .replace(/\b(?:Bearer|Zoho-oauthtoken|Basic)\s+[^\s"'<>]+/gi, hidden)
    .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, hidden)
    .replace(/(https?:\/\/)[^\s/@]+:[^\s/@]+@/gi, '$1[REDACTED]@')
    .replace(/((?:password|passwd|passphrase|secret|[\w-]*token|authorization|cookie|api[_-]?key|private[_-]?key|credential|session|otp|hash|salt|confirmation)[\w-]*["']?\s*(?:=|:)\s*)(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^\s&,;}]+)/gi, '$1[REDACTED]');
}
export function sanitize(value, depth = 0, seen = new WeakSet()) {
  if (depth > 30) return '[depth limit]';
  if (value === null || value === undefined || typeof value === 'boolean' || typeof value === 'number') return value;
  if (typeof value === 'bigint') return String(value);
  if (typeof value === 'string') {
    try { const parsed = JSON.parse(value); if (parsed && typeof parsed === 'object') return sanitize(parsed, depth + 1, seen); } catch {}
    // Parse query strings independently, including percent-encoded/nested JSON values.
    const cleaned = value.replace(/https?:\/\/[^\s<>"']+/gi, raw => {
      try { const url = new URL(raw); url.username = ''; url.password = '';
        for (const [key, item] of [...url.searchParams]) url.searchParams.set(key, secretKey.test(key) ? hidden : String(typeof sanitize(item, depth + 1) === 'object' ? JSON.stringify(sanitize(item, depth + 1)) : sanitize(item, depth + 1)));
        url.hash = ''; return url.href;
      } catch { return '[invalid URL]'; }
    });
    return redactText(cleaned);
  }
  if (typeof value !== 'object') return `[${typeof value}]`;
  if (seen.has(value)) return '[circular]';
  seen.add(value);
  let result;
  if (value instanceof Error) result = {name:value.name, message:sanitize(value.message,depth+1,seen), stack:sanitize(value.stack,depth+1,seen), errorCode:sanitize(value.code,depth+1,seen), status:value.status, cause:sanitize(value.cause,depth+1,seen)};
  else if (ArrayBuffer.isView(value) || value instanceof ArrayBuffer) result = {binary:true,bytes:value.byteLength};
  else if (value instanceof Date) result = value.toISOString();
  else if (Array.isArray(value)) result = value.map(item=>sanitize(item,depth+1,seen));
  else result = Object.fromEntries(Object.entries(value).map(([key,item])=>[key,secretKey.test(key)?hidden:sanitize(item,depth+1,seen)]));
  seen.delete(value);return result;
}

export function diagnosticPayload(body, contentType = '') {
  if (body === undefined || body === null) return null;
  if (/multipart|octet-stream|application\/(pdf|msword)|image\//i.test(contentType) || typeof body !== 'string' && typeof body !== 'object') return {omitted:'binary or unsupported request body'};
  if (typeof body === 'string') {
    try { return sanitize(JSON.parse(body)); } catch { return {omitted:'unparseable request body',characters:body.length}; }
  }
  return sanitize(body);
}
