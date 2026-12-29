#!/usr/bin/env node
'use strict';

/**
 * 一键推送到 GitHub（shenlu888/auto-bidding-system）
 *
 * 用法：
 *   node scripts/push.js             # 推送 main（默认）
 *   node scripts/push.js develop     # 推送指定分支
 *   node scripts/push.js --check     # 仅核对本地与远端同步状态，不推送
 *   npm run push                     # 等同 node scripts/push.js
 *
 * 固化了本机验证可用的参数：
 *   - 使用 PortableGit 自带 git.exe 与 git-credential-manager.exe
 *   - 强制 http.sslBackend=openssl（schannel 在本机代理下会报
 *     "server closed abruptly (missing close_notify)"）
 *   - 自动修复失效的全局 credential.helper（指向不存在的 C:\Program Files\Git\...）
 *   - 推送后等待 GitHub API 传播并核对本地与远端 HEAD / 文件 SHA 是否一致
 *   - 推送失败时给出代理排查提示
 */

const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');
const https = require('https');

const REPO = path.resolve(__dirname, '..');
const HOME = os.homedir();
const PG_BASE = path.join(HOME, '.workbuddy', 'binaries', 'PortableGit', 'versions');
// PortableGit 会随客户端升级换版本目录（曾硬编码 1.2.0 导致失效），按 current 标记/实际目录探测
function detectPgRoot() {
  const marker = path.join(PG_BASE, 'current');
  if (fs.existsSync(marker) && fs.statSync(marker).isFile()) {
    const v = fs.readFileSync(marker, 'utf8').trim();
    if (v && fs.existsSync(path.join(PG_BASE, v, 'cmd', 'git.exe'))) return path.join(PG_BASE, v);
  }
  for (const name of fs.readdirSync(PG_BASE).sort().reverse()) {
    if (fs.existsSync(path.join(PG_BASE, name, 'cmd', 'git.exe'))) return path.join(PG_BASE, name);
  }
  return path.join(PG_BASE, '1.2.0');
}
const PG_ROOT = detectPgRoot();
const GIT = path.join(PG_ROOT, 'cmd', 'git.exe');
const GCM = path.join(PG_ROOT, 'mingw64', 'bin', 'git-credential-manager.exe');
const REMOTE_API = 'https://api.github.com/repos/shenlu888/auto-bidding-system';

const args = process.argv.slice(2);
const CHECK_ONLY = args.includes('--check');
const BRANCH = args.find((a) => !a.startsWith('--')) || 'main';

function die(msg) {
  console.error('[push] 失败：' + msg);
  process.exit(1);
}

if (!fs.existsSync(GIT)) die('未找到 git.exe：' + GIT);
if (!fs.existsSync(GCM)) die('未找到凭据管理器：' + GCM);

const ENV = Object.assign({}, process.env, {
  PATH: [path.join(PG_ROOT, 'cmd'), path.join(PG_ROOT, 'mingw64', 'bin'), process.env.PATH || ''].join(';'),
  GIT_TERMINAL_PROMPT: '0',
});

function git(gitArgs, extra = {}) {
  return spawnSync(GIT, ['-C', REPO].concat(gitArgs), Object.assign({
    env: ENV, encoding: 'utf8',
  }, extra));
}

function shortHead() {
  const r = git(['rev-parse', '--short', 'HEAD']);
  return r.status === 0 ? r.stdout.trim() : '(unknown)';
}

// 1) 修复失效的全局 credential.helper（原指向不存在的 C:\Program Files\Git\...）
function fixCredentialHelper() {
  const badLegacy = 'C:\\Program Files\\Git\\mingw64\\bin\\git-credential-manager.exe';
  const r = git(['config', '--global', '--get', 'credential.helper']);
  if (r.status === 0 && /Program\\? Files\/Git/i.test(r.stdout) && !fs.existsSync(badLegacy)) {
    const fix = git(['config', '--global', 'credential.helper', GCM.replace(/\\/g, '/')]);
    if (fix.status === 0) console.log('[push] 已修复失效的全局 credential.helper → PortableGit 自带路径');
  }
}

// 2) 读取 GitHub API（走 api.github.com，通常比 git 通道稳）
function githubApi(pathname) {
  return new Promise((resolve) => {
    https.get(REMOTE_API + pathname, { headers: { 'User-Agent': 'WorkBuddy-Push' }, timeout: 12000 }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
      res.on('end', () => {
        try { resolve({ status: res.statusCode, data: JSON.parse(Buffer.concat(chunks).toString('utf8')) }); }
        catch (_) { resolve({ status: res.statusCode, data: null }); }
      });
    }).on('timeout', function () { this.destroy(); resolve(null); })
      .on('error', () => resolve(null));
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 3) 全量文件 SHA 核对（等待 GitHub API 传播，避免读到推送前快照）
async function verifySync(expectedHead) {
  const local = git(['-c', 'core.quotePath=false', 'ls-files', '-s']);
  const localMap = {};
  for (const line of local.stdout.split('\n')) {
    if (!line.includes('\t')) continue;
    const [meta, p] = line.split('\t');
    localMap[p] = meta.split(/\s+/)[1];
  }
  const eq = (a, b) => {
    const ka = Object.keys(a), kb = Object.keys(b);
    return ka.length === kb.length && ka.every((k) => a[k] === b[k]);
  };
  let commits = null, remoteMap = null;
  for (let i = 0; i < 6; i++) {
    commits = await githubApi('/commits?per_page=1');
    const tree = await githubApi('/git/trees/main?recursive=1');
    if (tree && tree.data && tree.data.tree) {
      remoteMap = {};
      for (const t of tree.data.tree) if (t.type === 'blob') remoteMap[t.path] = t.sha;
      const head = commits && commits.data && commits.data[0] ? commits.data[0].sha : '';
      if (eq(localMap, remoteMap) && (!expectedHead || head.startsWith(expectedHead))) break;
    }
    await sleep(1200);
  }
  if (!remoteMap) {
    console.log('[push] 远端文件树暂不可读，跳过 SHA 核对');
    return;
  }
  const onlyLocal = Object.keys(localMap).filter((k) => !(k in remoteMap));
  const onlyRemote = Object.keys(remoteMap).filter((k) => !(k in localMap));
  const diff = Object.keys(localMap).filter((k) => k in remoteMap && localMap[k] !== remoteMap[k]);
  const synced = !onlyLocal.length && !onlyRemote.length && !diff.length;
  console.log('[push] 文件核对：本地 ' + Object.keys(localMap).length + ' / 远端 ' + Object.keys(remoteMap).length +
    '，SHA 一致：' + (synced ? '是 ✓' : '否 ✗'));
  if (!synced) {
    if (onlyLocal.length) console.log('  仅本地：' + onlyLocal.join(', '));
    if (onlyRemote.length) console.log('  仅远端：' + onlyRemote.join(', '));
    if (diff.length) console.log('  内容不同：' + diff.join(', '));
  }
  if (commits && commits.data && commits.data[0]) {
    console.log('[push] 远端 HEAD：' + commits.data[0].sha.slice(0, 8) + ' ' +
      commits.data[0].commit.message.split('\n')[0]);
  } else {
    console.log('[push] 远端 HEAD 暂不可读（网络抖动）');
  }
}

async function main() {
  console.log('[push] 仓库：' + REPO);
  const localHead = shortHead();
  console.log('[push] 本地 HEAD：' + localHead + '   分支：' + BRANCH);
  const status = git(['status', '--short', '--branch']);
  if (status.status !== 0) die('无法读取工作区状态');
  const lines = status.stdout.trim().split('\n').filter(Boolean);
  if (lines.length > 1) console.log('[push] 注意：工作区有未提交改动\n' + lines.slice(1).join('\n'));

  fixCredentialHelper();

  if (CHECK_ONLY) {
    await verifySync(localHead);
    return;
  }

  // 核心推送命令：OpenSSL 后端 + PortableGit 凭据管理器，网络抖动自动重试（HTTP/1.1 兜底）
  const pushBase = ['-c', 'credential.helper=' + GCM.replace(/\\/g, '/'), '-c', 'http.sslBackend=openssl'];
  let r = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    const extra = attempt === 0 ? [] : ['-c', 'http.version=HTTP/1.1'];
    r = git(pushBase.concat(extra, ['push', 'origin', BRANCH]));
    if (r.status === 0) break;
    if (attempt < 2) {
      console.log('[push] 第 ' + (attempt + 1) + ' 次推送遇网络/TLS 抖动，稍后重试…');
      await sleep(1500);
    }
  }
  if (r.status !== 0) {
    console.error(r.stderr || r.stdout);
    die('推送失败。若报代理 502 / TLS 错误，请检查本机代理 ' +
      (process.env.HTTPS_PROXY || process.env.HTTP_PROXY || '(未设置)') + ' 后重试。');
  }
  console.log('[push] 推送成功 → origin/' + BRANCH);
  if (r.stderr && r.stderr.includes('->')) console.log('[push] ' + r.stderr.trim().split('\n').filter((l) => l.includes('->')).join('\n'));

  await verifySync(localHead);
}

main().catch((e) => die(e.message));
