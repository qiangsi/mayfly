import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { b64u, unb64u, sha256 } from './crypto-core.mjs';

const CIPHER = 'aes-256-gcm';
const MAX_AUDIT = 5000;

function defaultState() {
  return {
    version: 1,
    createdAt: Date.now(),
    rpId: null,
    passkeys: [],
    devices: [],
    tickets: [],
    requests: [],
    sessions: [],
    grants: [],
    audit: []
  };
}

function loadOrCreateKey(p) {
  if (fs.existsSync(p)) {
    return unb64u(fs.readFileSync(p, 'utf8').trim());
  }
  const k = crypto.randomBytes(32);
  fs.writeFileSync(p, b64u(k), { mode: 0o600 });
  return k;
}

function atomicWrite(file, text) {
  const tmp = file + '.tmp-' + process.pid;
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, file);
}

/**
 * 所有状态落在一个目录里：
 *   state.json    元数据（不含任何凭据值）
 *   secrets.enc   真相源引用对应的值，AES-256-GCM
 *   audit.jsonl   只追加的审计副本
 *   master.key    首次运行生成，0600
 */
export class Store {
  constructor(dir, opts = {}) {
    this.dir = dir;
    fs.mkdirSync(dir, { recursive: true });
    this.statePath = path.join(dir, 'state.json');
    this.secretsPath = path.join(dir, 'secrets.enc');
    this.auditPath = path.join(dir, 'audit.jsonl');
    this.keyPath = path.join(dir, 'master.key');
    if (opts.masterKey) {
      const k = Buffer.isBuffer(opts.masterKey) ? opts.masterKey : unb64u(String(opts.masterKey));
      // 注入了主密钥也要落盘，否则重启后解不开自己的密钥库
      if (!fs.existsSync(this.keyPath)) fs.writeFileSync(this.keyPath, b64u(k), { mode: 0o600 });
      this.master = k;
    } else {
      this.master = loadOrCreateKey(this.keyPath);
    }
    this.state = this.#loadState();
    this.secrets = this.#loadSecrets();
  }

  /* ------------------------------------------------------------ 状态 ---- */
  #loadState() {
    if (!fs.existsSync(this.statePath)) return defaultState();
    const raw = fs.readFileSync(this.statePath, 'utf8');
    if (!raw.trim()) return defaultState();
    const parsed = JSON.parse(raw);
    return Object.assign(defaultState(), parsed);
  }

  save() {
    atomicWrite(this.statePath, JSON.stringify(this.state, null, 2));
  }

  audit(event, detail = '', extra = {}) {
    const entry = { ts: Date.now(), event, detail, ...extra };
    this.state.audit.push(entry);
    if (this.state.audit.length > MAX_AUDIT) {
      this.state.audit.splice(0, this.state.audit.length - MAX_AUDIT);
    }
    fs.appendFileSync(this.auditPath, JSON.stringify(entry) + '\n');
    this.save();
    return entry;
  }

  /* ---------------------------------------------------------- 凭据存储 ---- */
  #loadSecrets() {
    if (!fs.existsSync(this.secretsPath)) return {};
    const text = fs.readFileSync(this.secretsPath, 'utf8').trim();
    if (!text) return {};
    const [ver, ivB, ctB, tagB] = text.split('.');
    if (ver !== 'v1') throw new Error('secrets 文件版本不认识: ' + ver);
    const d = crypto.createDecipheriv(CIPHER, this.master, unb64u(ivB));
    d.setAuthTag(unb64u(tagB));
    const plain = Buffer.concat([d.update(unb64u(ctB)), d.final()]);
    return JSON.parse(plain.toString('utf8'));
  }

  saveSecrets() {
    const iv = crypto.randomBytes(12);
    const c = crypto.createCipheriv(CIPHER, this.master, iv);
    const ct = Buffer.concat([c.update(JSON.stringify(this.secrets), 'utf8'), c.final()]);
    atomicWrite(this.secretsPath, ['v1', b64u(iv), b64u(ct), b64u(c.getAuthTag())].join('.'));
  }

  setSecret(ref, value, meta = {}) {
    this.secrets[ref] = {
      value,
      provider: meta.provider || 'local',
      note: meta.note || '',
      destination: meta.destination || '',
      allowedRoles: meta.allowedRoles || [],
      createdAt: Date.now()
    };
    this.saveSecrets();
  }

  getSecret(ref) {
    const rec = this.secrets[ref];
    return rec ? rec.value : null;
  }

  secretMeta(ref) {
    const rec = this.secrets[ref];
    if (!rec) return null;
    const { value, ...rest } = rec;
    return rest;
  }

  listSecrets() {
    return Object.entries(this.secrets).map(([ref, rec]) => {
      const { value, ...rest } = rec;
      return { ref, ...rest, fingerprint: sha256(value).toString('hex').slice(0, 8) };
    });
  }

  /* ------------------------------------------------------------ 便捷查 ---- */
  findPasskey(credId) {
    return this.state.passkeys.find(p => p.credId === credId && !p.revokedAt) || null;
  }

  findDevice(deviceId) {
    return this.state.devices.find(d => d.deviceId === deviceId && !d.revokedAt) || null;
  }

  verifyDevice(deviceId, secret) {
    const dev = this.findDevice(deviceId);
    if (!dev) return null;
    const h = b64u(sha256(Buffer.from(String(secret), 'utf8')));
    return timingEqual(h, dev.secretHash) ? dev : null;
  }

  findRequest(requestId) {
    return this.state.requests.find(r => r.requestId === requestId) || null;
  }

  findSessionByToken(token) {
    const h = b64u(sha256(Buffer.from(String(token), 'utf8')));
    return this.state.sessions.find(s => timingEqual(h, s.tokenHash)) || null;
  }

  liveSessions() {
    const now = Date.now();
    return this.state.sessions.filter(s => !s.revokedAt && s.expiresAt > now);
  }
}

function timingEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
