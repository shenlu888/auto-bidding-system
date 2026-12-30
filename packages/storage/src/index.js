'use strict';
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
function safeKey(key) { const value = String(key || ''); if (!value || value.includes('\\') || value.split('/').some((part) => !part || part === '.' || part === '..')) throw new Error('非法存储键'); return value; }
class LocalObjectStorage {
  constructor(rootDir) { this.rootDir = path.resolve(rootDir); }
  resolve(key) { const target = path.resolve(this.rootDir, safeKey(key)); if (target !== this.rootDir && !target.startsWith(`${this.rootDir}${path.sep}`)) throw new Error('非法存储路径'); return target; }
  async put(key, data) { const target = this.resolve(key); await fsp.mkdir(path.dirname(target), { recursive: true }); const buffer = Buffer.isBuffer(data) ? data : Buffer.from(data); await fsp.writeFile(target, buffer, { flag: 'wx' }); return { key, size: buffer.length, sha256: crypto.createHash('sha256').update(buffer).digest('hex') }; }
  async get(key) { return fsp.readFile(this.resolve(key)); }
  getStream(key) { return fs.createReadStream(this.resolve(key)); }
  async exists(key) { try { await fsp.access(this.resolve(key)); return true; } catch { return false; } }
  async remove(key) { await fsp.rm(this.resolve(key), { force: true }); }
}
module.exports = { LocalObjectStorage, safeKey };
