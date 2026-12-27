'use strict';

const crypto = require('node:crypto');

/** 生成带前缀的唯一 ID（时间有序 + 随机熵） */
function newId(prefix = 'id') {
  const ts = Date.now().toString(36).padStart(9, '0');
  const rand = crypto.randomBytes(5).toString('hex');
  return `${prefix}_${ts}_${rand}`;
}

/** 生成请求追踪 ID */
function newRequestId() {
  return `req_${crypto.randomUUID()}`;
}

/** 计算内容 SHA-256，用于文件哈希与幂等键 */
function sha256(input) {
  return crypto.createHash('sha256').update(typeof input === 'string' ? input : Buffer.from(input)).digest('hex');
}

/** 稳定的幂等键：org + 方法 + 路径 + 请求体哈希 + 幂等令牌 */
function makeIdempotencyKey({ orgId, method, path, body, token }) {
  return sha256([orgId, method, path, token || '', sha256(JSON.stringify(body || {}))].join('|'));
}

function now() {
  return new Date().toISOString();
}

module.exports = { newId, newRequestId, sha256, makeIdempotencyKey, now };
