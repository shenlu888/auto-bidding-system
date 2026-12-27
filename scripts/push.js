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
 *   - 推送前探测代理 CONNECT 隧道，失败给出明确提示
 *   - 推送后核对本地与远端 HEAD / 文件 SHA 是否一致
 */

const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');
const http = require('http');
const https = require('https');
const net = require('net');

const REPO = path.resolve(__dirname, '..');
const HOME = os.homedir();
const PG_ROOT = path.join(HOME, '.workbuddy', 'binaries', 'PortableGit', 'versions', '1.2.0');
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

// 2) 代理 CONNECT 隧道预检（只读，不阻塞）
function probeProxy() {
  const proxy = process.env.HTTPS_PROXY || process.env.https_proxy || process.env.HTTP_PROXY || process.env.http_proxy;
  if (!proxy) return;
  let host, port;
  try {
    const u = new URL(proxy);
    host = u.hostname;
    port = Number(u.port) || 80;
  } catch (_) { return; }
  const sock = net.createConnection({ host, port });
  const timer = setTimeout(() => { sock.destroy(); console.log('[push] 代理预检超时：' + host + ':' + port); }, 5000);
  sock.on('connect', () => {
    sock.write('CONNECT github.com:443 HTTP/1.1\r\nHost: github.com:443\r\n\r\n');
  });
  sock.on('data', (chunk) => {
    clearTimeout(timer);
    const line = chunk.toString('utf8').split('\r\n')[0];
    console.log('[push] 代理 CONNECT github.com:443 → ' + line.trim());
    sock.destroy();
  });
  sock.on('error', (e) => {
    clearTimeout(timer);
    console.log('[push] 代理预检异常：' + e.message);
  });
  sock.on('close', () => clearTimeout(timer));
}

// 3) 读取 GitHub API（走 api.github.com，通常比 git 通道稳）
function githubApi(pathname) {
  return new Promise((resolve) => {
    https.get(REMOTE_API + pathname, { headers: { 'User-Agent': 'WorkBuddy-Push' }, timeout: 12000 }, (res) => {
      let body = '';
      res.on('data', (c) => (body += c));
      res.on('end', () => {
        try { resolve({ status: res.statusCode, data: JSON.parse(body) }); }
        catch (_) { resolve({ status: res.statusCode, data: null }); }
      });
    }).on('timeout', function () { this.destroy(); resolve(null); })
      .on('error', () => resolve(null));
  });
}

// 4) 全量文件 SHA 核对
async function verifySync() {
  const local = git(['-c', 'core.quotePath=false', 'ls-files', '-s']);
  const localMap = {};
  for (const line of local.stdout.split('\n')) {
    if (!line.includes('\t')) continue;
    const [meta, p] = line.split('\t');
    localMap[p] = meta.split(/\s+/)[1];
  }
  const tree = await githubApi('/git/trees/main?recursive=1');
  if (!tree || !tree.data || !tree.data.tree) {
    console.log('[push] 远端文件树暂不可读，跳过 SHA 核对');
    return;
  }
  const remoteMap = {};
  for (const t of tree.data.tree) if (t.type === 'blob') remoteMap[t.path] = t.sha;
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
  const commits = await githubApi('/commits?per_page=1');
  if (commits && commits.data && commits.data[0]) {
    console.log('[push] 远端 HEAD：' + commits.data[0].sha.slice(0, 8) + ' ' +
      commits.data[0].commit.message.split('\n')[0]);
  }
}

async function main() {
  console.log('[push] 仓库：' + REPO);
  console.log('[push] 本地 HEAD：' + shortHead() + '   分支：' + BRANCH);
  const status = git(['status', '--short', '--branch']);
  if (status.status !== 0) die('无法读取工作区状态');
  const lines = status.stdout.trim().split('\n').filter(Boolean);
  if (lines.length > 1) console.log('[push] 注意：工作区有未提交改动\n' + lines.slice(1).join('\n'));

  fixCredentialHelper();

  if (CHECK_ONLY) {
    await verifySync();
    return;
  }

  probeProxy();

  // 核心推送命令：OpenSSL 后端 + PortableGit 凭据管理器 + HTTP/1.1 兜底
  const pushBase = ['-c', 'credential.helper=' + GCM.replace(/\\/g, '/'), '-c', 'http.sslBackend=openssl'];
  let r = git(pushBase.concat(['push', 'origin', BRANCH]));
  if (r.status !== 0 && /HTTP\/2|closed abruptly|502/i.test(r.stderr || '')) {
    console.log('[push] 首次推送遇 TLS/代理抖动，以 HTTP/1.1 重试…');
    r = git(pushBase.concat(['-c', 'http.version=HTTP/1.1', 'push', 'origin', BRANCH]));
  }
  if (r.status !== 0) {
    console.error(r.stderr || r.stdout);
    die('推送失败。若报代理 502 / TLS 错误，请检查本机代理 ' +
      (process.env.HTTPS_PROXY || process.env.HTTP_PROXY || '(未设置)') + ' 后重试。');
  }
  console.log('[push] 推送成功 → origin/' + BRANCH);
  if (r.stderr && r.stderr.includes('->')) console.log('[push] ' + r.stderr.trim().split('\n').filter((l) => l.includes('->')).join('\n'));

  await verifySync();
}

main().catch((e) => die(e.message));
