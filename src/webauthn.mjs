import crypto from 'node:crypto';
import { b64u, unb64u, sha256, cborDecode } from './crypto-core.mjs';

const FLAG_UP = 0x01;   // user present
const FLAG_UV = 0x04;   // user verified（指纹/人脸/PIN）
const FLAG_AT = 0x40;   // attested credential data

export function buildRegisterOptions({ challenge, rpId, rpName = 'Mayfly', userName = 'mayfly-owner' }) {
  return {
    challenge: b64u(challenge),
    rp: { id: rpId, name: rpName },
    user: {
      id: b64u(sha256(Buffer.from('mayfly-user:' + userName, 'utf8'))).slice(0, 32),
      name: userName,
      displayName: userName
    },
    pubKeyCredParams: [
      { type: 'public-key', alg: -7 },
      { type: 'public-key', alg: -257 }
    ],
    timeout: 120000,
    attestation: 'none',
    authenticatorSelection: {
      residentKey: 'preferred',
      userVerification: 'required'
    }
  };
}

export function buildAssertOptions({ challenge, rpId, credId }) {
  const ids = Array.isArray(credId) ? credId : (credId ? [credId] : []);
  return {
    challenge: b64u(challenge),
    rpId,
    allowCredentials: ids.map(id => ({ type: 'public-key', id })),
    userVerification: 'required',
    timeout: 120000
  };
}

/**
 * 验注册。前端传回来的都是 base64url 字符串。
 * 返回用于后续断言校验的公钥。
 */
export function verifyRegistration(credential, { challenge, rpId, expectedOrigin }) {
  if (!credential || !credential.response) throw new Error('缺少 credential');
  const cdj = unb64u(credential.response.clientDataJSON);
  const cd = JSON.parse(cdj.toString('utf8'));

  if (cd.type !== 'webauthn.create') throw new Error('clientData 类型不是 webauthn.create');
  if (!constantEqual(cd.challenge, b64u(challenge))) throw new Error('challenge 不匹配');
  if (expectedOrigin && cd.origin !== expectedOrigin) throw new Error('origin 不匹配: ' + cd.origin);

  const att = cborDecode(unb64u(credential.response.attestationObject))[0];
  const authData = att.authData;
  if (!authData || authData.length < 37) throw new Error('authData 太短');

  if (!authData.subarray(0, 32).equals(sha256(Buffer.from(rpId, 'utf8')))) {
    throw new Error('rpIdHash 不匹配');
  }

  const flags = authData[32];
  if (!(flags & FLAG_UP)) throw new Error('缺少用户在场标记');

  const counter = authData.readUInt32BE(33);
  if (!(flags & FLAG_AT)) throw new Error('attestation 里没有公钥');

  const credIdLen = authData.readUInt16BE(53);
  const credId = authData.subarray(55, 55 + credIdLen);
  const coseBuf = authData.subarray(55 + credIdLen);
  const cose = cborDecode(coseBuf)[0];

  if (cose[1] !== 2) throw new Error('只支持 EC2 公钥');
  if (cose[3] !== -7) throw new Error('只支持 ES256');
  if (cose[-1] !== 1) throw new Error('只支持 P-256');

  const jwk = {
    kty: 'EC',
    crv: 'P-256',
    x: b64u(cose[-2]),
    y: b64u(cose[-3])
  };

  // 立刻导一次，避免等到批准时才炸
  crypto.createPublicKey({ key: jwk, format: 'jwk' });

  return {
    credId: b64u(credId),
    jwk,
    counter,
    userVerified: !!(flags & FLAG_UV)
  };
}

/**
 * 验断言。签名覆盖 authData || SHA256(clientDataJSON)，WebAuthn 规定用 DER 编码。
 */
export function verifyAssertion(assertion, { challenge, rpId, jwk, expectedOrigin, minCounter = 0 }) {
  if (!assertion || !assertion.response) throw new Error('缺少 assertion');
  const cdj = unb64u(assertion.response.clientDataJSON);
  const cd = JSON.parse(cdj.toString('utf8'));

  if (cd.type !== 'webauthn.get') throw new Error('clientData 类型不是 webauthn.get');
  if (!constantEqual(cd.challenge, b64u(challenge))) throw new Error('challenge 不匹配——请求内容可能被改过');
  if (expectedOrigin && cd.origin !== expectedOrigin) throw new Error('origin 不匹配: ' + cd.origin);

  const authData = unb64u(assertion.response.authenticatorData);
  const signature = unb64u(assertion.response.signature);

  if (authData.length < 37) throw new Error('authData 太短');
  if (!authData.subarray(0, 32).equals(sha256(Buffer.from(rpId, 'utf8')))) {
    throw new Error('rpIdHash 不匹配');
  }

  const flags = authData[32];
  if (!(flags & FLAG_UP)) throw new Error('缺少用户在场标记');

  const counter = authData.readUInt32BE(33);
  // Windows Hello 通常恒为 0，不做强制递增，只记录异常
  const counterSuspect = counter !== 0 && counter <= minCounter;

  const signed = Buffer.concat([authData, sha256(cdj)]);
  const key = crypto.createPublicKey({ key: jwk, format: 'jwk' });
  const ok = crypto.verify('sha256', signed, key, signature);
  if (!ok) throw new Error('签名校验失败');

  return {
    counter,
    counterSuspect,
    userVerified: !!(flags & FLAG_UV)
  };
}

function constantEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
