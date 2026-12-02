import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { Store } from './store.mjs';
import { b64u, sha256, randomToken, newId, canonicalChallenge, canonicalEnrollChallenge, redact } from './crypto-core.mjs';
import { buildRegisterOptions, buildAssertOptions, verifyRegistration, verifyAssertion } from './webauthn.mjs';
import { page, esc, consolePage } from './ui.mjs';

const MAX_BODY = 1024 * 1024;
const TICKET_TTL = 10 * 60 * 1000;

/* ------------------------------------------------------------ 限速 ---- */
function makeLimiter(limit = 20, windowMs = 60_000) {
  const hits = new Map();
  return key => {
    const now = Date.now();
    const rec = hits.get(key);
    if (!rec || now - rec.start > windowMs) {
      hits.set(key, { start: now, count: 1 });
      return true;
    }
    rec.count += 1;
    return rec.count <= limit;
  };
}

export function createMayflyServer(opts = {}) {
  const dir = opts.dir || path.join(os.homedir(), '.mayfly');
  const store = new Store(dir, opts.masterKey ? { masterKey: opts.masterKey } : {});
  const publicOrigin = opts.publicOrigin || process.env.MAYFLY_PUBLIC_ORIGIN || null;
  const upstreamScheme = opts.upstreamScheme || process.env.MAYFLY_UPSTREAM_SCHEME || 'https';
  const allow = makeLimiter(Number(process.env.MAYFLY_RATE_LIMIT || 30));
  const routes = [];

  const on = (method, pattern, handler) => routes.push({ method, pattern, handler });

  /* ---------------------------------------------------------- 工具 ---- */
  function json(res, code, obj) {
    const body = JSON.stringify(obj);
    res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    res.end(body);
  }
  function ok(res, data = {}) { json(res, 200, { ok: true, ...data }); }
  function fail(res, code, message, extra = {}) { json(res, code, { ok: false, error: { message, ...extra } }); }
  function html(res, text) {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    res.end(text);
  }
  function rpIdFrom(req) {
    const host = String(req.headers.host || '').split(':')[0];
    if (host === '127.0.0.1' || host === '::1' || host === '[::1]') return 'localhost';
    return host || 'localhost';
  }
  function originOf(req) {
    const proto = (req.headers['x-forwarded-proto'] || 'http').split(',')[0].trim();
    return proto + '://' + req.headers.host;
  }
  function clientIp(req) {
    return (req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.socket.remoteAddress || 'unknown';
  }
  function isLocal(req) {
    const a = req.socket.remoteAddress || '';
    return a === '127.0.0.1' || a === '::1' || a === '::ffff:127.0.0.1';
  }
  function base(req) {
    return publicOrigin || originOf(req);
  }

  async function readBody(req) {
    let size = 0;
    const chunks = [];
    for await (const c of req) {
      size += c.length;
      if (size > MAX_BODY) throw new Error('请求体过大');
      chunks.push(c);
    }
    if (!chunks.length) return {};
    try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
    catch { throw new Error('请求体不是合法 JSON'); }
  }

  async function readRaw(req) {
    let size = 0;
    const chunks = [];
    for await (const c of req) {
      size += c.length;
      if (size > MAX_BODY) throw new Error('请求体过大');
      chunks.push(c);
    }
    return Buffer.concat(chunks);
  }

  function requireDevice(req) {
    const raw = String(req.headers.authorization || '');
    const m = raw.match(/^Device\s+(.+)$/i);
    if (!m) return null;
    const [id, secret] = m[1].split('.');
    if (!id || !secret) return null;
    return store.verifyDevice(id, secret);
  }

  function cleanTickets() {
    const now = Date.now();
    store.state.tickets = store.state.tickets.filter(t => t.expiresAt > now && !t.consumedAt);
  }

  function createTicket(kind, data, ttl = TICKET_TTL) {
    const ticket = randomToken(18);
    const rec = { ticket, kind, data, createdAt: Date.now(), expiresAt: Date.now() + ttl, consumedAt: null, pollKey: randomToken(18) };
    store.state.tickets.push(rec);
    cleanTickets();
    store.save();
    return rec;
  }

  function getTicket(ticket) {
    const rec = store.state.tickets.find(t => t.ticket === ticket);
    if (!rec) return null;
    if (rec.consumedAt) return null;
    if (rec.expiresAt < Date.now()) return null;
    return rec;
  }

  function consume(ticket) { ticket.consumedAt = Date.now(); store.save(); }

  /* ---------------------------------------------------------- 路由 ---- */

  on('GET', '/', (req, res) => {
    const counts = {
      devices: store.state.devices.filter(d => !d.revokedAt).length,
      passkeys: store.state.passkeys.filter(p => !p.revokedAt).length,
      sessions: store.liveSessions().length,
      secrets: store.listSecrets().length
    };
    html(res, consolePage({ origin: base(req), counts, events: store.state.audit.slice(-40).reverse() }));
  });

  /* 生成注册 ticket —— 只有本机 CLI 调（监听在 127.0.0.1） */
  on('POST', '/api/passkey/ticket', async (req, res) => {
    if (!isLocal(req)) return fail(res, 403, '这个端点只接受本机调用');
    const b = await readBody(req);
    const challenge = sha256(Buffer.from('setup:' + randomToken(16), 'utf8'));
    const t = createTicket('passkey', {
      userName: b.userName || 'mayfly-owner',
      label: b.label || '本机认证器',
      challenge: b64u(challenge)
    }, 30 * 60 * 1000);
    ok(res, { ticket: t.ticket, approveUrl: base(req) + '/approve?type=passkey&ticket=' + t.ticket, expiresAt: t.expiresAt });
  });

  on('POST', '/api/passkey/begin', async (req, res) => {
    const b = await readBody(req);
    const t = getTicket(b.ticket);
    if (!t || t.kind !== 'passkey') return fail(res, 404, 'ticket 无效或已过期');
    if (!t.data.challenge) return fail(res, 409, 'ticket 缺少 challenge');
    const options = buildRegisterOptions({
      challenge: Buffer.from(t.data.challenge, 'base64url'),
      rpId: rpIdFrom(req),
      userName: t.data.userName
    });
    ok(res, { options });
  });

  on('POST', '/api/passkey/finish', async (req, res) => {
    const b = await readBody(req);
    const t = getTicket(b.ticket);
    if (!t || t.kind !== 'passkey') return fail(res, 404, 'ticket 无效或已过期');
    const challenge = Buffer.from(t.data.challenge, 'base64url');

    let result;
    try {
      result = verifyRegistration(b.credential, { challenge, rpId: rpIdFrom(req), expectedOrigin: publicOrigin });
    } catch (e) {
      store.audit('passkey.denied', e.message);
      return fail(res, 400, e.message);
    }

    store.state.passkeys.push({
      credId: result.credId,
      jwk: result.jwk,
      counter: result.counter,
      label: t.data.label,
      createdAt: Date.now(),
      userVerified: result.userVerified
    });
    store.state.rpId = rpIdFrom(req);
    consume(t);
    store.audit('passkey.registered', result.credId.slice(0, 12) + ' · ' + t.data.label);
    ok(res, { registered: true });
  });

  /* 设备登记：CLI 拿 ticket，人在浏览器用已有 passkey 批准 */
  on('POST', '/api/enroll/ticket', async (req, res) => {
    if (!allow('enroll:' + clientIp(req))) return fail(res, 429, '请求太频繁');
    const b = await readBody(req);
    const t = createTicket('enroll', {
      name: String(b.name || 'unnamed').slice(0, 48),
      roles: Array.isArray(b.roles) ? b.roles.slice(0, 12) : [],
      nonce: randomToken(12),
      challenge: null
    });
    t.data.challenge = b64u(canonicalEnrollChallenge({ ticket: t.ticket, name: t.data.name, roles: t.data.roles, nonce: t.data.nonce, expiresAt: t.expiresAt }));
    store.save();
    ok(res, {
      ticket: t.ticket,
      pollKey: t.pollKey,
      approveUrl: base(req) + '/approve?type=enroll&ticket=' + t.ticket,
      expiresAt: t.expiresAt
    });
  });

  on('POST', '/api/enroll/begin', async (req, res) => {
    const b = await readBody(req);
    const t = getTicket(b.ticket);
    if (!t || t.kind !== 'enroll') return fail(res, 404, 'ticket 无效或已过期');
    const passkeys = store.state.passkeys.filter(p => !p.revokedAt);
    if (!passkeys.length) return fail(res, 409, '这台 broker 还没有注册任何 passkey');
    const options = buildAssertOptions({
      challenge: Buffer.from(t.data.challenge, 'base64url'),
      rpId: rpIdFrom(req),
      credId: passkeys.map(p => p.credId)
    });
    ok(res, { options });
  });

  on('POST', '/api/enroll/finish', async (req, res) => {
    const b = await readBody(req);
    const t = getTicket(b.ticket);
    if (!t || t.kind !== 'enroll') return fail(res, 404, 'ticket 无效或已过期');
    if (t.data.device) return fail(res, 409, '这台设备已经登记过了');

    const pk = store.findPasskey(b.assertion && b.assertion.id);
    if (!pk) return fail(res, 404, '这个认证器没有登记过');

    try {
      const r = verifyAssertion(b.assertion, {
        challenge: Buffer.from(t.data.challenge, 'base64url'),
        rpId: rpIdFrom(req),
        jwk: pk.jwk,
        expectedOrigin: publicOrigin
      });
      pk.counter = r.counter;
    } catch (e) {
      store.audit('enroll.denied', e.message);
      return fail(res, 400, e.message);
    }

    const deviceId = newId('wl');
    const secret = randomToken(32);
    store.state.devices.push({
      deviceId,
      name: t.data.name,
      roles: t.data.roles,
      secretHash: b64u(sha256(Buffer.from(secret, 'utf8'))),
      createdAt: Date.now(),
      revokedAt: null
    });
    t.data.device = { deviceId, secret };
    store.audit('enroll.completed', deviceId + ' · ' + t.data.name);
    store.save();
    ok(res, { enrolled: true, deviceId, name: t.data.name });
  });

  /* CLI 带 pollKey 取回设备密钥，不上浏览器 */
  on('POST', '/api/enroll/status', async (req, res) => {
    const b = await readBody(req);
    const t = store.state.tickets.find(x => x.ticket === b.ticket);
    if (!t) return fail(res, 404, 'ticket 不存在');
    if (String(b.pollKey) !== t.pollKey) return fail(res, 403, 'pollKey 不对');
    if (!t.data.device) return ok(res, { status: 'pending' });
    const dev = t.data.device;
    t.data.device = null;
    store.save();
    ok(res, { status: 'enrolled', deviceId: dev.deviceId, secret: dev.secret });
  });

  /* 凭据批准 */
  on('POST', '/api/approve/begin', async (req, res) => {
    const b = await readBody(req);
    const r = store.findRequest(b.requestId);
    if (!r) return fail(res, 404, '请求不存在');
    if (r.status !== 'pending') return fail(res, 409, '请求状态是 ' + r.status);
    if (r.expiresAt < Date.now()) return fail(res, 410, '请求已过期');

    const passkeys = store.state.passkeys.filter(p => !p.revokedAt);
    if (!passkeys.length) return fail(res, 409, '还没有注册 passkey');
    const options = buildAssertOptions({
      challenge: canonicalChallenge(r),
      rpId: rpIdFrom(req),
      credId: passkeys.map(p => p.credId)
    });
    ok(res, { options });
  });

  on('POST', '/api/approve/finish', async (req, res) => {
    const b = await readBody(req);
    const r = store.findRequest(b.requestId);
    if (!r) return fail(res, 404, '请求不存在');
    if (r.status !== 'pending') return fail(res, 409, '请求状态是 ' + r.status);

    const pk = store.findPasskey(b.assertion && b.assertion.id);
    if (!pk) return fail(res, 404, '这个认证器没有登记过');

    try {
      const v = verifyAssertion(b.assertion, {
        challenge: canonicalChallenge(r),
        rpId: rpIdFrom(req),
        jwk: pk.jwk,
        expectedOrigin: publicOrigin,
        minCounter: pk.counter
      });
      pk.counter = v.counter || pk.counter;

      r.status = 'approved';
      r.approvedAt = Date.now();
      r.approver = pk.credId.slice(0, 12);
      r.redeemCode = randomToken(24);
      r.redeemExpiresAt = Date.now() + 60_000;
      store.audit('credential.approved', r.requestId + ' · ' + r.destination + ' · by ' + r.approver, {
        requestId: r.requestId, approver: r.approver
      });
      store.save();
      ok(res, { approved: true });
    } catch (e) {
      store.audit('credential.denied', r.requestId + ' · ' + e.message, { requestId: r.requestId });
      store.save();
      fail(res, 400, e.message);
    }
  });

  /* ------------------------------------------------------ 设备侧 API ---- */

  on('POST', '/v1/request', async (req, res) => {
    const dev = requireDevice(req);
    if (!dev) return fail(res, 401, '设备凭据无效');
    if (!allow('req:' + dev.deviceId)) return fail(res, 429, '请求太频繁');

    const b = await readBody(req);
    const secretRef = String(b.secretRef || '');
    const meta = store.secretMeta(secretRef);
    if (!meta) return fail(res, 404, 'secret_ref 不存在');

    if (!Array.isArray(b.scope) || !b.scope.length) return fail(res, 400, 'scope 必填');
    if (meta.allowedRoles && meta.allowedRoles.length) {
      const bad = b.scope.filter(s => !meta.allowedRoles.includes(s));
      if (bad.length) return fail(res, 403, 'scope 超出该引用允许的范围: ' + bad.join(','));
    }

    const destination = String(b.destination || meta.destination || '');
    if (!destination) return fail(res, 400, 'destination 必填');
    if (meta.destination && destination !== meta.destination) {
      return fail(res, 403, '与引用绑定的目的地不符');
    }

    const ttlSeconds = Math.min(Math.max(Number(b.ttlSeconds || 900), 60), 8 * 3600);
    const requestId = newId('req');
    const now = Date.now();
    const record = {
      requestId,
      deviceId: dev.deviceId,
      workloadId: dev.deviceId,
      secretRef,
      scope: b.scope,
      destination,
      ttlSeconds,
      reason: String(b.reason || '').slice(0, 200),
      nonce: randomToken(10),
      issuedAt: now,
      expiresAt: now + 600_000,
      status: 'pending',
      createdAt: now
    };

    store.state.requests.push(record);
    if (store.state.requests.length > 300) store.state.requests.splice(0, store.state.requests.length - 300);
    store.save();
    store.audit('credential.requested', requestId + ' · ' + destination + ' · ' + b.scope.join(',') + ' · ' + record.reason, { requestId });

    ok(res, {
      requestId,
      approveUrl: base(req) + '/approve?type=credential&rid=' + requestId,
      expiresAt: record.expiresAt
    });
  });

  on('GET', '/v1/request/:id', (req, res, ctx) => {
    const dev = requireDevice(req);
    if (!dev) return fail(res, 401, '设备凭据无效');
    const r = store.findRequest(ctx.params.id);
    if (!r || r.deviceId !== dev.deviceId) return fail(res, 404, '请求不存在');
    ok(res, { status: r.status, redeemCode: r.status === 'approved' ? r.redeemCode : null });
  });

  on('POST', '/v1/redeem', async (req, res) => {
    const dev = requireDevice(req);
    if (!dev) return fail(res, 401, '设备凭据无效');
    const b = await readBody(req);
    const r = store.findRequest(b.requestId);
    if (!r || r.deviceId !== dev.deviceId) return fail(res, 404, '请求不存在');
    if (r.status !== 'approved') return fail(res, 409, '请求尚未批准');
    if (!r.redeemExpiresAt || Date.now() > r.redeemExpiresAt) return fail(res, 410, 'redeem_code 已过期');
    if (String(b.redeemCode) !== r.redeemCode) return fail(res, 403, 'redeem_code 不对');

    const sessionId = newId('ses');
    const token = 'mf1_' + randomToken(24);
    const now = Date.now();
    store.state.sessions.push({
      sessionId,
      tokenHash: b64u(sha256(Buffer.from(token, 'utf8'))),
      deviceId: dev.deviceId,
      requestId: r.requestId,
      secretRef: r.secretRef,
      destination: r.destination,
      createdAt: now,
      expiresAt: now + r.ttlSeconds * 1000,
      revokedAt: null
    });
    r.status = 'redeemed';
    r.redeemCode = null;
    store.save();
    store.audit('credential.redeemed', sessionId + ' · TTL ' + r.ttlSeconds + 's', { sessionId });

    ok(res, { sessionId, token, expiresAt: now + r.ttlSeconds * 1000, destination: r.destination });
  });

  on('POST', '/v1/revoke', async (req, res) => {
    const dev = requireDevice(req);
    if (!dev) return fail(res, 401, '设备凭据无效');
    const b = await readBody(req);
    const target = b.sessionId
      ? store.state.sessions.find(s => s.sessionId === b.sessionId)
      : null;
    if (!target) return fail(res, 404, '没有找到这个句柄');
    if (target.deviceId !== dev.deviceId) return fail(res, 403, '不是你的句柄');
    target.revokedAt = Date.now();
    store.save();
    store.audit('credential.revoked', target.sessionId + ' · 人工吊销', { sessionId: target.sessionId });
    ok(res, { revoked: true });
  });

  on('GET', '/v1/me', (req, res) => {
    const dev = requireDevice(req);
    if (!dev) return fail(res, 401, '设备凭据无效');
    ok(res, {
      deviceId: dev.deviceId,
      name: dev.name,
      roles: dev.roles,
      sessions: store.liveSessions().filter(s => s.deviceId === dev.deviceId).length
    });
  });

  on('GET', '/v1/secrets', (req, res) => {
    const dev = requireDevice(req);
    if (!dev) return fail(res, 401, '设备凭据无效');
    ok(res, { secrets: store.listSecrets().map(s => ({ ref: s.ref, note: s.note, destination: s.destination, allowedRoles: s.allowedRoles })) });
  });

  /* -------------------------------------------------------- 短链 ---- */
  // 不带任何 query，永远跳到最新一条未消费的注册票据。
  // 本机演示时省得复制长链接，也避免浏览器把 &ticket= 截掉。
  on('GET', '/go/passkey', (req, res) => {
    if (!isLocal(req)) return fail(res, 403, '只接受本机访问');
    const now = Date.now();
    const t = store.state.tickets
      .filter(x => x.kind === 'passkey' && !x.consumedAt && x.expiresAt > now)
      .sort((a, b) => b.createdAt - a.createdAt)[0];
    if (!t) return html(res, page({
      title: '还没有待注册票据',
      headline: '先运行 mayfly init',
      sub: '终端里跑一次 mayfly init，再回到这个页面。',
      actionLabel: '刷新',
      script: 'document.getElementById("go").onclick=()=>location.reload();'
    }));
    res.writeHead(302, { location: '/approve?type=passkey&ticket=' + t.ticket, 'cache-control': 'no-store' });
    res.end();
  });

  on('GET', '/go/enroll', (req, res) => {
    if (!isLocal(req)) return fail(res, 403, '只接受本机访问');
    const now = Date.now();
    const list = store.state.tickets.filter(x => x.kind === 'enroll' && !x.consumedAt && x.expiresAt > now);
    const t = list[list.length - 1];
    if (!t) return html(res, page({
      title: '没有待登记的设备',
      headline: '先运行 mayfly enroll',
      sub: '终端里跑一次 mayfly enroll --name local-demo，再回到这个页面。',
      actionLabel: '刷新',
      script: 'document.getElementById("go").onclick=()=>location.reload();'
    }));
    res.writeHead(302, { location: '/approve?type=enroll&ticket=' + t.ticket, 'cache-control': 'no-store' });
    res.end();
  });

  on('GET', '/go/credential', (req, res) => {
    if (!isLocal(req)) return fail(res, 403, '只接受本机访问');
    const list = store.state.requests.filter(x => x.status === 'pending');
    const r = list[list.length - 1];
    if (!r) return html(res, page({
      title: '没有待批请求',
      headline: 'Agent 还没提请求',
      sub: '终端里跑一次 mayfly request，再回到这个页面。',
      actionLabel: '刷新',
      script: 'document.getElementById("go").onclick=()=>location.reload();'
    }));
    res.writeHead(302, { location: '/approve?type=credential&rid=' + r.requestId, 'cache-control': 'no-store' });
    res.end();
  });

  /* ------------------------------------------------------ 批准页 ---- */
  on('GET', '/approve', (req, res, ctx) => {
    const q = ctx.url.searchParams;
    const type = q.get('type');
    const ticket = q.get('ticket');
    const rid = q.get('rid');

    if (type === 'passkey') {
      const t = getTicket(ticket);
      if (!t || t.kind !== 'passkey') return html(res, page({
        title: '链接已失效', headline: '这个注册链接已失效',
        sub: '请回到终端，重新运行 mayfly init 生成新的链接。', actionLabel: '知道了',
        script: 'document.getElementById("go").onclick=()=>window.close();'
      }));
      return html(res, page({
        title: '注册 Passkey',
        headline: '给这台 broker 注册一枚 Passkey',
        sub: '之后所有授权动作都由这枚密钥签名。建议至少注册两枚（手机 + 笔记本）。',
        bodyHtml: `<div class="box"><div class="row"><span class="k">用途</span><span class="v">批准 Agent 的凭据请求</span></div>
          <div class="row"><span class="k">标签</span><span class="v">${esc(t.data.label)}</span></div></div>`,
        actionLabel: '用指纹 / 人脸注册',
        script: PB_SCRIPT
      }));
    }

    if (type === 'enroll') {
      const t = getTicket(ticket);
      if (!t || t.kind !== 'enroll') return html(res, page({
        title: '链接已失效', headline: '这个登记链接已失效',
        sub: '请让 CLI 重新执行 mayfly enroll。', actionLabel: '知道了',
        script: 'document.getElementById("go").onclick=()=>window.close();'
      }));
      return html(res, page({
        title: '登记设备',
        headline: '让 ' + esc(t.data.name) + ' 接入？',
        sub: '确认之后，这台机器才有资格提出凭据请求。它仍然拿不到任何长期密钥。',
        bodyHtml: `<div class="box">
          <div class="row"><span class="k">设备</span><span class="v mono">${esc(t.data.name)}</span></div>
          <div class="row"><span class="k">角色</span><span class="v">${esc(t.data.roles.join('、') || '默认')}</span></div>
          <div class="row"><span class="k">有效期</span><span class="v">长期，可随时吊销</span></div></div>`,
        actionLabel: '用指纹 / 人脸批准',
        script: ENROLL_SCRIPT
      }));
    }

    if (type === 'credential' && rid) {
      const r = store.findRequest(rid);
      if (!r) return html(res, page({ title: '请求不存在', headline: '找不到这条请求', sub: '它可能已经被处理或过期了。', actionLabel: '知道了', script: 'document.getElementById("go").onclick=()=>window.close();' }));
      return html(res, page({
        title: '授权请求',
        headline: '给 ' + esc(r.workloadId) + ' 发一份凭据？',
        sub: '这次签名会绑定下面全部内容。任何一项被改动，签名都会失效。',
        bodyHtml: `<div class="box">
          <div class="row"><span class="k">引用</span><span class="v mono">${esc(r.secretRef)}</span></div>
          <div class="row"><span class="k">访问</span><span class="v mono">${esc(r.destination)}</span></div>
          <div class="row"><span class="k">范围</span><span class="v">${esc(r.scope.join(', '))}</span></div>
          <div class="row"><span class="k">有效期</span><span class="v">${Math.round(r.ttlSeconds / 60)} 分钟</span></div>
          <div class="row"><span class="k">理由</span><span class="v">${esc(r.reason || '未填写')}</span></div>
          <div class="row"><span class="k">摘要</span><span class="v mono">${esc(b64u(canonicalChallenge(r)).slice(0, 16))}…</span></div></div>`,
        actionLabel: '用指纹 / 人脸批准',
        script: APPROVE_SCRIPT
      }));
    }

    return html(res, page({ title: 'Mayfly', headline: '这里没有需要处理的东西', sub: '打开的是批准页，但参数不完整。', actionLabel: '关闭', script: 'document.getElementById("go").onclick=()=>window.close();' }));
  });

  /* ------------------------------------------------- 代理 + 兜底 ---- */
  async function handleProxy(req, res, sessionId, rest) {
    const dev = requireDevice(req);
    if (!dev) return fail(res, 401, '设备凭据无效');
    const token = String(req.headers['x-mayfly-token'] || '').trim();
    if (!token) return fail(res, 401, '缺少 x-mayfly-token');

    const session = store.findSessionByToken(token);
    if (!session) return fail(res, 401, 'session token 无效');
    if (session.sessionId !== sessionId) return fail(res, 403, 'token 与 session 不匹配');
    if (session.deviceId !== dev.deviceId) return fail(res, 403, '不是你的句柄');
    if (session.revokedAt) return fail(res, 401, '句柄已吊销');
    if (session.expiresAt < Date.now()) return fail(res, 401, '句柄已过期');

    if (!rest.startsWith('/') || rest.includes('..')) {
      store.audit('proxy.blocked', '非法路径 ' + rest, { sessionId });
      return fail(res, 400, '非法路径');
    }

    const secret = store.getSecret(session.secretRef);
    if (!secret) return fail(res, 500, 'broker 里取不到这个引用的值');

    const target = upstreamScheme + '://' + session.destination + rest;
    const headers = {};
    for (const [k, v] of Object.entries(req.headers)) {
      if (['host', 'authorization', 'x-mayfly-token', 'connection', 'content-length', 'accept-encoding'].includes(k)) continue;
      headers[k] = v;
    }
    headers['authorization'] = 'Bearer ' + secret;

    let body;
    if (req.method !== 'GET' && req.method !== 'HEAD') body = await readRaw(req);

    let upstream;
    try {
      upstream = await fetch(target, {
        method: req.method,
        headers,
        body: body && body.length ? body : undefined,
        redirect: 'manual',
        signal: AbortSignal.timeout(20_000)
      });
    } catch (e) {
      store.audit('proxy.error', session.destination + ' · ' + e.message, { sessionId });
      return fail(res, 502, '上游不可达: ' + e.message);
    }

    const text = await upstream.text();
    const safe = redact(text);
    store.audit('proxy.injected', session.destination + ' · ' + req.method + ' ' + rest + ' · ' + upstream.status, { sessionId });

    res.writeHead(upstream.status, {
      'content-type': upstream.headers.get('content-type') || 'application/json; charset=utf-8',
      'x-mayfly-session': sessionId,
      'cache-control': 'no-store'
    });
    res.end(safe);
  }

  /* --------------------------------------------------------- 分发 ---- */
  async function handler(req, res) {
    const url = new URL(req.url, 'http://' + (req.headers.host || 'localhost'));
    const pathname = url.pathname;
    const ctx = { params: {}, url };

    try {
      if (pathname.startsWith('/v1/proxy/')) {
        const parts = pathname.split('/');
        const sid = parts[3];
        const rest = '/' + parts.slice(4).join('/');
        return await handleProxy(req, res, sid, rest);
      }

      for (const r of routes) {
        if (r.method !== req.method) continue;
        const m = matchPath(r.pattern, pathname);
        if (!m) continue;
        ctx.params = m;
        return await r.handler(req, res, ctx);
      }
      fail(res, 404, '没有这个路由: ' + pathname);
    } catch (e) {
      fail(res, 500, e.message || '服务器错误');
    }
  }

  const server = http.createServer(handler);

  return {
    server,
    store,
    dir,
    start(port = 7419, host = '127.0.0.1') {
      return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, host, () => {
          const addr = server.address();
          resolve({ port: addr.port, host });
        });
      });
    },
    stop() {
      return new Promise(resolve => server.close(resolve));
    }
  };
}

function matchPath(pattern, pathname) {
  const p = pattern.split('/');
  const g = pathname.split('/');
  if (p.length !== g.length) return null;
  const params = {};
  for (let i = 0; i < p.length; i++) {
    if (p[i].startsWith(':')) params[p[i].slice(1)] = decodeURIComponent(g[i]);
    else if (p[i] !== g[i]) return null;
  }
  return params;
}

/* ---------------------------------------------------------- 页面脚本 ---- */
const COMMON_TARGET = 'const target = () => document.getElementById("go");';

const PB_SCRIPT = `
${COMMON_TARGET}
const ticket = new URLSearchParams(location.search).get("ticket");
target().onclick = async () => {
  target().disabled = true; setStatus("等待系统认证器…");
  try {
    const { options } = await post("/api/passkey/begin", { ticket });
    options.challenge = u8(options.challenge);
    if (options.user && options.user.id) options.user.id = u8(options.user.id);
    const cred = await navigator.credentials.create({ publicKey: options });
    const payload = {
      id: cred.id, rawId: b64u(cred.rawId), type: cred.type,
      response: {
        clientDataJSON: b64u(cred.response.clientDataJSON),
        attestationObject: b64u(cred.response.attestationObject)
      }
    };
    await post("/api/passkey/finish", { ticket, credential: payload });
    setStatus("注册成功。回到终端继续。", "ok");
    target().textContent = "完成";
    target().onclick = () => window.close();
  } catch (e) { fail(e); }
};`;

const ENROLL_SCRIPT = `
${COMMON_TARGET}
const ticket = new URLSearchParams(location.search).get("ticket");
target().onclick = async () => {
  target().disabled = true; setStatus("等待系统认证器…");
  try {
    const { options } = await post("/api/enroll/begin", { ticket });
    options.challenge = u8(options.challenge);
    options.allowCredentials = (options.allowCredentials || []).map(c => ({ type: c.type, id: u8(c.id) }));
    const a = await navigator.credentials.get({ publicKey: options });
    await post("/api/enroll/finish", {
      ticket,
      assertion: { id: a.id, rawId: b64u(a.rawId), type: a.type, response: {
        clientDataJSON: b64u(a.response.clientDataJSON),
        authenticatorData: b64u(a.response.authenticatorData),
        signature: b64u(a.response.signature)
      }}
    });
    setStatus("这台设备已接入。", "ok");
    target().textContent = "完成";
    target().onclick = () => window.close();
  } catch (e) { fail(e); }
};`;

const APPROVE_SCRIPT = `
${COMMON_TARGET}
const rid = new URLSearchParams(location.search).get("rid");
target().onclick = async () => {
  target().disabled = true; setStatus("等待系统认证器…");
  try {
    const { options } = await post("/api/approve/begin", { requestId: rid });
    options.challenge = u8(options.challenge);
    options.allowCredentials = (options.allowCredentials || []).map(c => ({ type: c.type, id: u8(c.id) }));
    const a = await navigator.credentials.get({ publicKey: options });
    await post("/api/approve/finish", {
      requestId: rid,
      assertion: { id: a.id, rawId: b64u(a.rawId), type: a.type, response: {
        clientDataJSON: b64u(a.response.clientDataJSON),
        authenticatorData: b64u(a.response.authenticatorData),
        signature: b64u(a.response.signature)
      }}
    });
    setStatus("已批准。回到终端。", "ok");
    target().textContent = "完成";
    target().onclick = () => window.close();
  } catch (e) { fail(e); }
};`;
