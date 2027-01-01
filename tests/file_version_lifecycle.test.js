'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createServer } = require('../apps/api/src/server');
function req(port, method, url, body) { return new Promise((resolve, reject) => { const raw = body ? JSON.stringify(body) : ''; const r = http.request({ port, method, path: url, headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(raw), 'X-Actor-Role': 'admin' } }, (res) => { let s = ''; res.on('data', (c) => { s += c; }); res.on('end', () => resolve({ status: res.statusCode, json: s ? JSON.parse(s) : null })); }); r.on('error', reject); if (raw) r.write(raw); r.end(); }); }
test('文件版本替换、逻辑删除与恢复', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'auto-bidding-version-')); const { server } = createServer({ dataDir: dir }); await new Promise((r) => server.listen(0, r)); const port = server.address().port;
  try {
    const p = await req(port, 'POST', '/api/v1/projects', { name: '版本项目' }); const pid = p.json.data.id;
    const upload = async (text) => req(port, 'POST', '/api/v1/files/upload', { project_id: pid, name: '同名文件.txt', content_base64: Buffer.from(text).toString('base64') });
    const a = await upload('v1'); const b = await upload('v2'); assert.equal(a.json.data.version, 1); assert.equal(b.json.data.version, 2); assert.notEqual(a.json.data.storage_key, b.json.data.storage_key);
    const del = await req(port, 'DELETE', `/api/v1/files/${a.json.data.id}`); assert.equal(del.status, 200);
    const stale = await req(port, 'POST', `/api/v1/files/${a.json.data.id}/restore`, { expected_version: 1 }); assert.equal(stale.status, 409);
    const restore = await req(port, 'POST', `/api/v1/files/${a.json.data.id}/restore`, { expected_version: 2 }); assert.equal(restore.status, 200); assert.equal(restore.json.data.deleted, false);
  } finally { await new Promise((r) => server.close(r)); await fs.rm(dir, { recursive: true, force: true }); }
});
