'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { LocalObjectStorage } = require('../packages/storage/src');
const { FILE_STATUSES, FILE_ALLOWED_TYPES, FILE_MAX_BYTES } = require('../packages/shared/src');
test('本地对象存储支持读写删除并阻断路径穿越', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'auto-bidding-storage-')); const storage = new LocalObjectStorage(dir);
  const saved = await storage.put('org_demo/project_1/file_1.bin', Buffer.from('hello')); assert.equal(saved.size, 5);
  assert.equal((await storage.get('org_demo/project_1/file_1.bin')).toString(), 'hello'); assert.equal(await storage.exists('org_demo/project_1/file_1.bin'), true);
  await assert.rejects(() => storage.put('../escape', Buffer.from('x')), /非法存储键/); await storage.remove('org_demo/project_1/file_1.bin');
  assert.equal(await storage.exists('org_demo/project_1/file_1.bin'), false); await fs.rm(dir, { recursive: true, force: true });
});
test('文件基础约束导出稳定', () => { assert.ok(FILE_STATUSES.includes('pending_scan')); assert.ok(FILE_ALLOWED_TYPES.includes('application/pdf')); assert.equal(FILE_MAX_BYTES, 100 * 1024 * 1024); });
