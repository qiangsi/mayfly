import crypto from 'node:crypto';

export function b64u(input) {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(input);
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function unb64u(str) {
  const s = String(str).replace(/-/g, '+').replace(/_/g, '/');
  const pad = s.length % 4 ? '='.repeat(4 - (s.length % 4)) : '';
  return Buffer.from(s + pad, 'base64');
}

export function sha256(data) {
  return crypto.createHash('sha256').update(data).digest();
}

export function randomToken(bytes = 32) {
  return b64u(crypto.randomBytes(bytes));
}

export function nowMs() {
  return Date.now();
}

export function newId(prefix) {
  return prefix + '_' + b64u(crypto.randomBytes(6)).replace(/[-_]/g, '').slice(0, 8);
}

/**
 * 授权请求的规范化摘要。
 * 字段顺序必须固定——broker 与 CLI 只有这一处强耦合，
 * 任何一边改了顺序，challenge 就永远对不上。
 */
export function canonicalRequest(req) {
  return JSON.stringify({
    v: 1,
    type: 'credential.issue',
    workload_id: req.workloadId,
    secret_ref: req.secretRef,
    scope: req.scope,
    destination: req.destination,
    ttl_seconds: req.ttlSeconds,
    request_id: req.requestId,
    nonce: req.nonce,
    issued_at: Math.floor(req.issuedAt / 1000),
    expires_at: Math.floor(req.expiresAt / 1000)
  });
}

export function canonicalChallenge(req) {
  return sha256(Buffer.from(canonicalRequest(req), 'utf8'));
}

/** 设备登记也一样要绑定，否则批准可以被挪用到另一台机器 */
export function canonicalEnroll(input) {
  return JSON.stringify({
    v: 1,
    type: 'device.enroll',
    ticket: input.ticket,
    workload_name: input.name,
    roles: input.roles,
    nonce: input.nonce,
    expires_at: Math.floor(input.expiresAt / 1000)
  });
}

export function canonicalEnrollChallenge(input) {
  return sha256(Buffer.from(canonicalEnroll(input), 'utf8'));
}

/* ---------------------------------------------------------------- CBOR ---- */
/** 只支持 definite length。WebAuthn 的 attestationObject 与 COSE key 都属于这一类。 */
export function cborDecode(buf, off = 0) {
  const b = buf[off];
  const major = b >> 5;
  const info = b & 0x1f;
  let i = off + 1;
  let len = info;

  if (info === 24) { len = buf[i]; i += 1; }
  else if (info === 25) { len = (buf[i] << 8) + buf[i + 1]; i += 2; }
  else if (info === 26) { len = buf[i] * 0x1000000 + (buf[i + 1] << 16) + (buf[i + 2] << 8) + buf[i + 3]; i += 4; }
  else if (info === 27) { len = Number(buf[i]) * 2 ** 24 + (buf[i + 1] << 16) + (buf[i + 2] << 8) + buf[i + 3]; i += 4; }
  else if (info > 27) { throw new Error('不支持的不定长 CBOR'); }

  switch (major) {
    case 0: return [len, i];
    case 1: return [-1 - len, i];
    case 2: return [buf.subarray(i, i + len), i + len];
    case 3: return [buf.subarray(i, i + len).toString('utf8'), i + len];
    case 4: {
      const arr = [];
      let p = i;
      for (let k = 0; k < len; k++) { const [v, np] = cborDecode(buf, p); arr.push(v); p = np; }
      return [arr, p];
    }
    case 5: {
      const map = {};
      let p = i;
      for (let k = 0; k < len; k++) {
        const [mk, np1] = cborDecode(buf, p);
        const [mv, np2] = cborDecode(buf, np1);
        map[mk] = mv;
        p = np2;
      }
      return [map, p];
    }
    case 6: return cborDecode(buf, i);
    case 7: return [null, i];
    default: throw new Error('CBOR major 未知: ' + major);
  }
}

/* ------------------------------------------------------------- 脱敏规则 ---- */
const DEFAULT_PATTERNS = [
  /gh[pousr]_[A-Za-z0-9]{20,}/g,
  /sk_(live|test)_[A-Za-z0-9]{16,}/g,
  /AKIA[0-9A-Z]{16}/g,
  /mf1_[A-Za-z0-9_-]{16,}/g,
  /xox[baprs]-[A-Za-z0-9-]{10,}/g
];

export function redact(text, extraPatterns = []) {
  let out = String(text);
  // 兜底：认不出格式的 token，只要挂在 Bearer 后面就一律抹掉
  out = out.replace(/(Bearer\s+)[A-Za-z0-9._~+\/=\-]{16,}/gi, '$1[REDACTED]');
  for (const p of [...DEFAULT_PATTERNS, ...extraPatterns]) {
    out = out.replace(p, '[REDACTED]');
  }
  return out;
}
