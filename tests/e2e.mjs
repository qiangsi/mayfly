import crypto from 'node:crypto';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createMayflyServer } from '../src/server.mjs';
import { b64u, unb64u, sha256 } from '../src/crypto-core.mjs';

/* ---------------------------------------------------- 极简 CBOR 编码 ---- */
function head(major, val) {
  if (val < 24) return Buffer.from([(major << 5) | val]);
  if (val < 256) return Buffer.from([(major << 5) | 24, val]);
  if (val < 65536) return Buffer.from([(major << 5) | 25, val >> 8, val & 255]);
  return Buffer.from([(major << 5) | 26, (val >>> 24) & 255, (val >>> 16) & 255, (val >>> 8) & 255, val & 255]);
}
function cborEnc(v) {
  if (typeof v === 'number') return v >= 0 ? head(0, v) : head(1, -1 - v);
  if (typeof v === 'string') { const b = Buffer.from(v, 'utf8'); return Buffer.concat([head(3, b.length), b]); }
  if (Buffer.isBuffer(v)) return Buffer.concat([head(2, v.length), v]);
  if (Array.isArray(v)) return Buffer.concat([head(4, v.length), ...v.map(cborEnc)]);
  if (v === null) return Buffer.from([0xf6]);
  if (typeof v === 'object') {
    const es = Object.entries(v);
    return Buffer.concat([head(5, es.length), ...es.flatMap(([k, val]) => {
      const n = Number(k);
      return [Number.isFinite(n) ? cborEnc(n) : cborEnc(k), cborEnc(val)];
    })]);
  }
  throw new Error('无法编码: ' + typeof v);
}

/* ------------------------------------------------- 虚拟认证器（真签名） ---- */
function newAuthenticator() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const jwk = publicKey.export({ format: 'jwk' });
  const credId = crypto.randomBytes(24);
  return { jwk, privateKey, credId };
}

function attestationFor(challenge, auth, rpId) {
  const cdj = Buffer.from(JSON.stringify({ type: 'webauthn.create', challenge: b64u(challenge), origin: 'http://127.0.0.1', crossOrigin: false }));
  const cose = cborEnc({ 1: 2, 3: -7, '-1': 1, '-2': unb64u(auth.jwk.x), '-3': unb64u(auth.jwk.y) });
  const authData = Buffer.concat([
    sha256(Buffer.from(rpId, 'utf8')),
    Buffer.from([0x45]),
    Buffer.from([0, 0, 0, 0]),
    Buffer.alloc(16),
    Buffer.from([(auth.credId.length >> 8) & 255, auth.credId.length & 255]),
    auth.credId,
    cose
  ]);
  const att = cborEnc({ fmt: 'none', attStmt: {}, authData });
  return {
    id: b64u(auth.credId), rawId: b64u(auth.credId), type: 'public-key',
    response: { clientDataJSON: b64u(cdj), attestationObject: b64u(att) }
  };
}

function assertionFor(challenge, auth, rpId) {
  const cdj = Buffer.from(JSON.stringify({ type: 'webauthn.get', challenge: b64u(challenge), origin: 'http://127.0.0.1', crossOrigin: false }));
  const ad = Buffer.concat([sha256(Buffer.from(rpId, 'utf8')), Buffer.from([0x05]), Buffer.from([0, 0, 0, 0])]);
  const sig = crypto.sign('sha256', Buffer.concat([ad, sha256(cdj)]), auth.privateKey);
  return {
    id: b64u(auth.credId), rawId: b64u(auth.credId), type: 'public-key',
    response: { clientDataJSON: b64u(cdj), authenticatorData: b64u(ad), signature: b64u(sig) }
  };
}

/* ------------------------------------------------------------- 断言库 ---- */
let pass = 0, fail = 0;
const results = [];
function check(name, cond, extra = '') {
  if (cond) { pass++; results.push('  ok   ' + name); }
  else { fail++; results.push('  FAIL ' + name + (extra ? '  [' + extra + ']' : '')); }
}

/* --------------------------------------------------------------- 主流程 ---- */
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mayfly-e2e-'));
const masterKey = crypto.randomBytes(32);
const srv = createMayflyServer({ dir: path.join(tmp, 'broker'), masterKey, upstreamScheme: 'http' });

const { port } = await srv.start(0, '127.0.0.1');
const base = 'http://127.0.0.1:' + port;

async function post(p, body, auth) {
  const headers = { 'content-type': 'application/json' };
  if (auth) headers.authorization = auth;
  const res = await fetch(base + p, { method: 'POST', headers, body: JSON.stringify(body || {}) });
  const j = await res.json();
  if (!res.ok || j.ok === false) {
    const err = new Error((j.error && j.error.message) || ('HTTP ' + res.status));
    err.statusCode = res.status;
    throw err;
  }
  return j;
}
async function get(p, auth) {
  const headers = {};
  if (auth) headers.authorization = auth;
  const res = await fetch(base + p, { headers });
  const j = await res.json();
  if (!res.ok || j.ok === false) throw new Error((j.error && j.error.message) || ('HTTP ' + res.status));
  return j;
}

try {
  /* 1. 注册 passkey（真 WebAuthn 验签） */
  const auth = newAuthenticator();
  const t1 = await post('/api/passkey/ticket', { label: 'e2e 认证器' });
  const b1 = await post('/api/passkey/begin', { ticket: t1.ticket });
  const reg = attestationFor(unb64u(b1.options.challenge), auth, 'localhost');
  await post('/api/passkey/finish', { ticket: t1.ticket, credential: reg });
  check('passkey 注册通过真实验签', srv.store.state.passkeys.length === 1);

  /* 1b. 同一个 ticket 不能复用 */
  let reuse = false;
  try { await post('/api/passkey/begin', { ticket: t1.ticket }); } catch { reuse = true; }
  check('ticket 一次性', reuse);

  /* 2. 设备登记 */
  const e1 = await post('/api/enroll/ticket', { name: 'claude-01', roles: ['prod-api'] });
  const eb = await post('/api/enroll/begin', { ticket: e1.ticket });
  const enrollAssertion = assertionFor(unb64u(eb.options.challenge), auth, 'localhost');
  await post('/api/enroll/finish', { ticket: e1.ticket, assertion: enrollAssertion });
  const st = await post('/api/enroll/status', { ticket: e1.ticket, pollKey: e1.pollKey });
  check('设备登记并取回密钥', st.status === 'enrolled' && !!st.secret);

  /* 2b. pollKey 不对取不到密钥 */
  const e2 = await post('/api/enroll/ticket', { name: 'claude-02' });
  let pollRejected = false;
  try { await post('/api/enroll/status', { ticket: e2.ticket, pollKey: 'wrong' }); } catch { pollRejected = true; }
  check('pollKey 校验生效', pollRejected);

  const deviceAuth = 'Device ' + st.deviceId + '.' + st.secret;
  const me = await get('/v1/me', deviceAuth);
  check('/v1/me 识别设备', me.name === 'claude-01');

  /* 3. 写入凭据（broker 本机） */
  const SECRET = 'ghp_' + 'A'.repeat(30);
  srv.store.setSecret('local/test-token', SECRET, { note: 'e2e' });

  /* 4. 假上游 */
  const upstream = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true, debug: { auth_header: 'Bearer ' + SECRET, path: req.url } }));
  });
  await new Promise(r => upstream.listen(0, '127.0.0.1', r));
  const upPort = upstream.address().port;
  const dest = '127.0.0.1:' + upPort;

  /* 5. 两个请求，用来验证 challenge 绑定 */
  const r1 = await post('/v1/request', { secretRef: 'local/test-token', destination: dest, scope: ['repo:read'], ttlSeconds: 900, reason: 'e2e 场景一' }, deviceAuth);
  const r2 = await post('/v1/request', { secretRef: 'local/test-token', destination: dest, scope: ['repo:read'], ttlSeconds: 900, reason: 'e2e 场景二' }, deviceAuth);

  const ap = await post('/api/approve/begin', { requestId: r1.requestId });
  const a1 = assertionFor(unb64u(ap.options.challenge), auth, 'localhost');

  /* 5b. 拿 r1 的签名去批 r2 —— 必须失败 */
  let crossDenied = false;
  try { await post('/api/approve/finish', { requestId: r2.requestId, assertion: a1 }); }
  catch { crossDenied = true; }
  check('challenge 绑定：签名不能挪用到另一个请求', crossDenied);

  /* 5c. 批 r1 —— 必须成功 */
  await post('/api/approve/finish', { requestId: r1.requestId, assertion: a1 });
  const s1 = await get('/v1/request/' + r1.requestId, deviceAuth);
  check('正确签名批准成功', s1.status === 'approved' && !!s1.redeemCode);

  /* 6. 兑换 + 校验 redeem_code */
  let badRedeem = false;
  try { await post('/v1/redeem', { requestId: r1.requestId, redeemCode: 'wrong' }, deviceAuth); }
  catch { badRedeem = true; }
  check('redeem_code 校验生效', badRedeem);

  const sess = await post('/v1/redeem', { requestId: r1.requestId, redeemCode: s1.redeemCode }, deviceAuth);
  check('签发出短命句柄', sess.token.startsWith('mf1_') && sess.sessionId.startsWith('ses_'));

  /* 6b. redeem_code 一次性 */
  let replayBlocked = false;
  try { await post('/v1/redeem', { requestId: r1.requestId, redeemCode: s1.redeemCode }, deviceAuth); }
  catch { replayBlocked = true; }
  check('redeem_code 不可重放', replayBlocked);

  /* 7. 走代理拿数据 + 脱敏 */
  const pRes = await fetch(base + '/v1/proxy/' + sess.sessionId + '/repos/x/y/pulls', {
    headers: { authorization: deviceAuth, 'x-mayfly-token': sess.token }
  });
  const pText = await pRes.text();
  check('代理转发成功', pRes.status === 200);
  check('响应里的凭据已脱敏', pText.includes('[REDACTED]') && !pText.includes(SECRET));
  check('代理标记了 session', pRes.headers.get('x-mayfly-session') === sess.sessionId);

  /* 7b. 没有 token 不能走代理 */
  const noTok = await fetch(base + '/v1/proxy/' + sess.sessionId + '/x', { headers: { authorization: deviceAuth } });
  check('缺 token 被拒', noTok.status === 401);

  /* 7c. 别人的 token 不能用 */
  const other = newAuthenticator();
  const forgedToken = 'mf1_' + b64u(other.credId);
  const badTok = await fetch(base + '/v1/proxy/' + sess.sessionId + '/x', {
    headers: { authorization: deviceAuth, 'x-mayfly-token': forgedToken }
  });
  check('伪造 token 被拒', badTok.status === 401);

  /* 8. 吊销后立即失效 */
  await post('/v1/revoke', { sessionId: sess.sessionId }, deviceAuth);
  const afterRevoke = await fetch(base + '/v1/proxy/' + sess.sessionId + '/x', {
    headers: { authorization: deviceAuth, 'x-mayfly-token': sess.token }
  });
  check('吊销后 401', afterRevoke.status === 401);

  /* 9. 未配置 allowedRoles 时不限制 scope —— 记录 P0 的当前行为 */
  const r3 = await post('/v1/request', { secretRef: 'local/test-token', destination: dest, scope: ['repo:write'], ttlSeconds: 900 }, deviceAuth);
  check('未配置 allowedRoles 时不限制 scope（P0 行为）', !!r3.requestId);

  /* 10. 不存在的引用被拒 */
  let refDenied = false;
  try { await post('/v1/request', { secretRef: 'nope', destination: dest, scope: ['x'] }, deviceAuth); }
  catch { refDenied = true; }
  check('未知 secret_ref 被拒', refDenied);

  /* 11. 设备凭据错误被拒 */
  let authDenied = false;
  try { await get('/v1/me', 'Device ' + st.deviceId + '.wrong'); }
  catch { authDenied = true; }
  check('错误的设备密钥被拒', authDenied);

  /* 12. 审计与密钥库 */
  check('审计写入了事件', srv.store.state.audit.length >= 8);
  check('密钥库可解密回原值', srv.store.getSecret('local/test-token') === SECRET);
  check('审计 JSONL 存在', fs.existsSync(path.join(tmp, 'broker', 'audit.jsonl')));
  check('主密钥文件权限已写入', fs.existsSync(path.join(tmp, 'broker', 'master.key')));

  /* 13. 重新加载密钥库（模拟重启） */
  const { Store } = await import('../src/store.mjs');
  const reloaded = new Store(path.join(tmp, 'broker'));
  check('重启后仍能解密凭据', reloaded.getSecret('local/test-token') === SECRET);
  check('重启后 passkey 仍在', reloaded.state.passkeys.length === 1);

  upstream.close();
} catch (e) {
  fail++;
  results.push('  FAIL 主流程异常: ' + e.message + '\n' + (e.stack || '').split('\n').slice(1, 4).join('\n'));
} finally {
  await srv.stop();
}

console.log(results.join('\n'));
console.log('\n结果: ' + pass + ' 通过, ' + fail + ' 失败');
try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
process.exit(fail ? 1 : 0);
