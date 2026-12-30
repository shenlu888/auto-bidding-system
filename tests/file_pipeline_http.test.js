'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createServer } = require('../apps/api/src/server');
function request(port, method, url, body, headers = {}) { return new Promise((resolve, reject) => { const raw = body ? JSON.stringify(body) : ''; const req = http.request({ port, method, path: url, headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(raw), 'X-Actor-Role': 'admin', ...headers } }, (res) => { let data = ''; res.on('data', (c) => { data += c; }); res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(data) })); }); req.on('error', reject); if (raw) req.write(raw); req.end(); }); }
test('文件接入全流程：创建项目→登记文件→扫描→解析任务→下载元数据', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'auto-bidding-http-')); const { server } = createServer({ dataDir: dir }); await new Promise((r) => server.listen(0, r)); const port = server.address().port;
  try {
    const p = await request(port, 'POST', '/api/v1/projects', { name: '文件链路验收项目' }); assert.equal(p.status, 200);
    const f = await request(port, 'POST', '/api/v1/files', { project_id: p.json.data.id, name: '招标文件.txt', size: 128 }); assert.equal(f.status, 200); assert.equal(f.json.data.scan_status, 'pending');
    const blocked = await request(port, 'POST', '/api/v1/parse-tasks', { project_id: p.json.data.id, file_id: f.json.data.id }); assert.equal(blocked.status, 409);
    const scan = await request(port, 'POST', `/api/v1/files/${f.json.data.id}/scan`, { decision: 'clean' }); assert.equal(scan.status, 200); assert.equal(scan.json.data.scan_status, 'clean');
    const task = await request(port, 'POST', '/api/v1/parse-tasks', { project_id: p.json.data.id, file_id: f.json.data.id }); assert.equal(task.status, 200); assert.equal(task.json.data.file_sha256, f.json.data.sha256);
    const get = await request(port, 'GET', `/api/v1/files/${f.json.data.id}`); assert.equal(get.status, 200); assert.equal(get.json.data.storage_key.includes('/projects/'), true);
  } finally { await new Promise((r) => server.close(r)); await fs.rm(dir, { recursive: true, force: true }); }
});
