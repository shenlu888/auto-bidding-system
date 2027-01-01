'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createServer } = require('../apps/api/src/server');
function req(port, method, url, body, extraHeaders = {}) { return new Promise((resolve, reject) => { const raw = body ? JSON.stringify(body) : ''; const r = http.request({ port, method, path: url, headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(raw), 'X-Actor-Role': 'admin', ...extraHeaders } }, (res) => { const chunks = []; res.on('data', (c) => chunks.push(c)); res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks), headers: res.headers })); }); r.on('error', reject); if (raw) r.write(raw); r.end(); }); }
test('真实文件上传→扫描→受控下载', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'auto-bidding-upload-')); const { server } = createServer({ dataDir: dir }); await new Promise((r) => server.listen(0, r)); const port = server.address().port;
  try {
    const p = await req(port, 'POST', '/api/v1/projects', { name: '真实文件项目' }); const pid = JSON.parse(p.body).data.id;
    const payload = Buffer.from('实用文件内容'); const up = await req(port, 'POST', '/api/v1/files/upload', { project_id: pid, name: '报价.txt', content_base64: payload.toString('base64') });
    assert.equal(up.status, 200); const file = JSON.parse(up.body).data; assert.equal(file.size, payload.length);
    const denied = await req(port, 'GET', `/api/v1/files/${file.id}/download`); assert.equal(denied.status, 409);
    const scan = await req(port, 'POST', `/api/v1/files/${file.id}/scan`, { decision: 'clean' }); assert.equal(scan.status, 200);
    const down = await req(port, 'GET', `/api/v1/files/${file.id}/download`); assert.equal(down.status, 200); assert.deepEqual(down.body, payload);
    const part = await req(port, 'GET', `/api/v1/files/${file.id}/download`, undefined, { Range: 'bytes=0-2' }); assert.equal(part.status, 206); assert.equal(part.body.toString(), payload.subarray(0, 3).toString());
  } finally { await new Promise((r) => server.close(r)); await fs.rm(dir, { recursive: true, force: true }); }
});
