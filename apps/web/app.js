'use strict';

const API = '/api/v1';
let actorId = 'usr_admin';
let actorRole = 'admin';
let currentProject = null;

function headers() {
  return { 'Content-Type': 'application/json', 'X-Org-Id': 'org_demo', 'X-Actor-Id': actorId, 'X-Actor-Role': actorRole };
}

async function api(method, path, body) {
  const res = await fetch(API + path, { method, headers: headers(), body: body ? JSON.stringify(body) : undefined });
  const json = await res.json();
  if (json.code !== 'OK') throw new Error(`${json.code}: ${json.message}`);
  return json.data;
}

function toast(msg, isErr = false) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.className = 'toast show' + (isErr ? ' err' : '');
  clearTimeout(el._t);
  el._t = setTimeout(() => { el.className = 'toast'; }, 3200);
}

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function badge(status) {
  const ok = ['succeeded', 'classified', 'confirmed', 'active', 'frozen', 'approved'];
  const warn = ['pending', 'running', 'draft', 'uploaded', 'scanning', 'calculating', 'pending_review'];
  const err = ['failed', 'parse_failed', 'quarantined', 'expired', 'cancelled'];
  const cls = ok.includes(status) ? 'ok' : warn.includes(status) ? 'warn' : err.includes(status) ? 'err' : '';
  return `<span class="badge ${cls}">${esc(status)}</span>`;
}

async function loadDashboard() {
  const d = await api('GET', '/dashboard');
  document.getElementById('kpis').innerHTML = [
    ['项目', d.projects], ['文件', d.files], ['解析成功', d.parse_tasks.succeeded],
    ['解析待办', d.parse_tasks.pending], ['解析失败', d.parse_tasks.failed], ['待确认要素', d.elements_pending],
    ['报价单', d.quotes], ['知识条目', d.knowledge],
  ].map(([l, n]) => `<div class="kpi"><div class="n">${n}</div><div class="l">${l}</div></div>`).join('');
}

async function loadProjects() {
  const rows = await api('GET', '/projects');
  document.getElementById('projectsList').innerHTML = rows.length ? rows.map((p) => `
    <div class="row"><div class="main-info"><b>${esc(p.name)}</b> <span class="meta">${esc(p.code || p.id)}</span>
      <div class="meta">状态 ${badge(p.status)} · v${p.version} · 创建 ${esc(p.created_by)}</div></div>
      <div class="act">
        <button data-act="active" data-id="${p.id}">立项</button>
        <button data-act="compiling" data-id="${p.id}">编制中</button>
      </div></div>`).join('') : '<div class="empty">暂无项目，请在上方新建</div>';
  const sel = document.getElementById('fileProject');
  const prev = currentProject || sel.value;
  sel.innerHTML = rows.map((p) => `<option value="${p.id}">${esc(p.name)}</option>`).join('');
  if (prev && rows.some((p) => p.id === prev)) sel.value = prev;
  currentProject = sel.value;
}

async function loadFiles() {
  const pid = document.getElementById('fileProject').value;
  const rows = await api('GET', '/files?project_id=' + encodeURIComponent(pid));
  document.getElementById('filesList').innerHTML = rows.length ? rows.map((f) => `
    <div class="row"><div class="main-info"><b>${esc(f.name)}</b> <span class="badge">v${f.version}</span>
      <div class="meta">${esc(f.category)} · ${badge(f.status)} · sha256 ${esc(f.sha256.slice(0, 12))}…</div></div>
      <div class="act"><button data-classify="${f.id}">分类确认</button></div></div>`).join('') : '<div class="empty">该项目暂无文件</div>';
  const psel = document.getElementById('parseFile');
  psel.innerHTML = rows.map((f) => `<option value="${f.id}">${esc(f.name)} (v${f.version})</option>`).join('');
}

async function loadParse() {
  const rows = await api('GET', '/parse-tasks');
  document.getElementById('parseList').innerHTML = rows.length ? rows.map((t) => `
    <div class="row"><div class="main-info"><b>解析任务 ${esc(t.id)}</b>
      <div class="meta">${badge(t.status)} · 尝试 ${t.attempts}/${t.max_attempts}${t.error ? ' · ' + esc(t.error) : ''}
      ${t.result ? ' · 文档 ' + esc(t.result.document_id) : ''}</div></div>
      <div class="act">${t.status === 'failed' ? `<button data-retry="${t.id}">重试</button>` : ''}</div></div>`).join('') : '<div class="empty">暂无解析任务</div>';
}

async function loadElements() {
  const rows = await api('GET', '/elements');
  document.getElementById('elementsList').innerHTML = rows.length ? rows.map((e) => `
    <div class="row"><div class="main-info"><b>${esc(e.title)}</b> <span class="badge">${esc(e.kind)}</span>
      <div class="meta">${badge(e.status)}${e.source_locator ? ' · 来源 ' + esc(JSON.stringify(e.source_locator)) : ''}</div></div>
      <div class="act">${e.status !== 'confirmed' ? `<button data-confirm="${e.id}">人工确认</button>` : ''}</div></div>`).join('') : '<div class="empty">暂无招标要素</div>';
}

async function loadQuotes() {
  const rows = await api('GET', '/quotes');
  const actions = {
    calculating: [['submit-review', '提交复核']],
    pending_review: [['confirm', '人工确认']],
    confirmed: [['freeze', '冻结报价']],
  };
  document.getElementById('quotesList').innerHTML = rows.length ? rows.map((q) => `
    <div class="row"><div class="main-info"><b>报价单 ${esc(q.id)}</b> ${badge(q.status)}
      <div class="meta">项目 ${esc(q.project_id)} · 不含税 ¥${q.subtotal} · 税额 ¥${q.tax} · 含税合计 ¥${q.total}</div>
      <div class="meta">公式 ${esc(q.formula_version)} · 税率 ${q.tax_rate} · 来源 ${esc(q.source)}${q.confirmed_by ? ' · 确认人 ' + esc(q.confirmed_by) : ''}</div></div>
      <div class="act">${(actions[q.status] || []).map(([a, label]) => `<button data-quote="${q.id}" data-step="${a}">${label}</button>`).join('')}</div></div>`).join('') : '<div class="empty">暂无报价单，请在上方按规则测算</div>';
}

async function loadKnowledge() {
  const rows = await api('GET', '/knowledge');
  document.getElementById('knowledgeList').innerHTML = rows.length ? rows.map((k) => `
    <div class="row"><div class="main-info"><b>${esc(k.title)}</b> <span class="badge">${esc(k.category)}</span> ${badge(k.status)}
      <div class="meta">有效期至 ${esc(k.valid_until || '长期')}${k.source_file ? ' · 来源 ' + esc(k.source_file) : ''}</div></div></div>`).join('') : '<div class="empty">暂无知识条目</div>';
}

async function loadAudit() {
  const rows = await api('GET', '/audit-logs?limit=50');
  document.getElementById('auditList').innerHTML = rows.length ? rows.map((l) => `
    <div class="row"><div class="main-info"><b>${esc(l.action)}</b> <span class="meta">${esc(l.target_type)}:${esc(l.target_id)}</span>
      <div class="meta">操作人 ${esc(l.actor)} · ${esc(l.created_at)} · ${esc(l.request_id || '')}</div></div></div>`).join('') : '<div class="empty">暂无审计记录</div>';
}

async function refreshAll() {
  try {
    await loadDashboard(); await loadProjects(); await loadFiles();
    await loadParse(); await loadElements(); await loadQuotes();
    await loadKnowledge(); await loadAudit();
  } catch (e) { toast(e.message, true); }
}

document.getElementById('actor').addEventListener('change', (e) => {
  [actorId, actorRole] = e.target.value.split('|');
  refreshAll();
});

document.getElementById('tabs').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-tab]');
  if (!b) return;
  document.querySelectorAll('#tabs button').forEach((x) => x.classList.toggle('active', x === b));
  document.querySelectorAll('.panel').forEach((p) => p.classList.toggle('active', p.id === 'panel-' + b.dataset.tab));
});

document.getElementById('addProject').addEventListener('click', async () => {
  const name = document.getElementById('newProjectName').value.trim();
  if (!name) return toast('请输入项目名称', true);
  try { await api('POST', '/projects', { name, code: 'PRJ-' + Date.now().toString().slice(-6) }); document.getElementById('newProjectName').value = ''; toast('项目已创建'); await refreshAll(); }
  catch (e) { toast(e.message, true); }
});

document.getElementById('projectsList').addEventListener('click', async (e) => {
  const b = e.target.closest('button[data-act]');
  if (!b) return;
  try { await api('POST', `/projects/${b.dataset.id}/transition`, { status: b.dataset.act }); toast('状态已流转'); await refreshAll(); }
  catch (err) { toast(err.message, true); }
});

document.getElementById('fileProject').addEventListener('change', loadFiles);

document.getElementById('uploadFile').addEventListener('click', async () => {
  const name = document.getElementById('newFileName').value.trim();
  const project_id = document.getElementById('fileProject').value;
  if (!name || !project_id) return toast('请选择项目并填写文件名', true);
  try {
    await api('POST', '/files', { project_id, name, category: document.getElementById('fileCategory').value, content: name + '|' + Date.now() });
    document.getElementById('newFileName').value = ''; toast('文件已上传'); await refreshAll();
  } catch (e) { toast(e.message, true); }
});

document.getElementById('filesList').addEventListener('click', async (e) => {
  const b = e.target.closest('button[data-classify]');
  if (!b) return;
  try { await api('POST', `/files/${b.dataset.classify}/classify`, { category: 'tender_doc' }); toast('已分类确认'); await refreshAll(); }
  catch (err) { toast(err.message, true); }
});

async function startParse(simulate) {
  const file_id = document.getElementById('parseFile').value;
  if (!file_id) return toast('请先上传文件', true);
  try { await api('POST', '/parse-tasks', { project_id: document.getElementById('fileProject').value, file_id, simulate_failure: simulate }); toast('解析任务已创建'); await refreshAll(); }
  catch (e) { toast(e.message, true); }
}
document.getElementById('startParse').addEventListener('click', () => startParse(false));
document.getElementById('startParseFail').addEventListener('click', () => startParse(true));

document.getElementById('parseList').addEventListener('click', async (e) => {
  const b = e.target.closest('button[data-retry]');
  if (!b) return;
  try { await api('POST', `/parse-tasks/${b.dataset.retry}/retry`, {}); toast('已重试解析'); setTimeout(refreshAll, 150); }
  catch (err) { toast(err.message, true); }
});

document.getElementById('addElement').addEventListener('click', async () => {
  const title = document.getElementById('elemTitle').value.trim();
  const project_id = document.getElementById('fileProject').value;
  if (!title || !project_id) return toast('请选择项目并填写要素', true);
  try {
    await api('POST', '/elements', { project_id, kind: document.getElementById('elemKind').value, title,
      source_locator: { page: 1, block: 0 } });
    document.getElementById('elemTitle').value = ''; toast('要素已添加'); await refreshAll();
  } catch (e) { toast(e.message, true); }
});

document.getElementById('elementsList').addEventListener('click', async (e) => {
  const b = e.target.closest('button[data-confirm]');
  if (!b) return;
  try { await api('POST', `/elements/${b.dataset.confirm}/confirm`, { decision: 'confirm' }); toast('要素已人工确认并留痕'); await refreshAll(); }
  catch (err) { toast(err.message, true); }
});

document.getElementById('calcQuote').addEventListener('click', async () => {
  const name = document.getElementById('quoteItem').value.trim();
  const project_id = document.getElementById('fileProject').value;
  if (!name || !project_id) return toast('请选择项目并填写品名', true);
  try {
    await api('POST', '/quotes/calculate', {
      project_id, tax_rate: 0.13,
      items: [{ name, qty: Number(document.getElementById('quoteQty').value) || 0,
        unit_cost: Number(document.getElementById('quoteCost').value) || 0,
        unit_price: Number(document.getElementById('quotePrice').value) || 0 }],
    });
    document.getElementById('quoteItem').value = ''; toast('报价已按规则测算'); await refreshAll();
  } catch (e) { toast(e.message, true); }
});

document.getElementById('quotesList').addEventListener('click', async (e) => {
  const b = e.target.closest('button[data-quote]');
  if (!b) return;
  try { await api('POST', `/quotes/${b.dataset.quote}/${b.dataset.step}`, {}); toast('报价状态已流转并留痕'); await refreshAll(); }
  catch (err) { toast(err.message, true); }
});

document.getElementById('addKnowledge').addEventListener('click', async () => {
  const title = document.getElementById('knwTitle').value.trim();
  if (!title) return toast('请填写知识标题', true);
  try {
    await api('POST', '/knowledge', { title, category: document.getElementById('knwCategory').value,
      body: title, valid_until: document.getElementById('knwValid').value || null });
    document.getElementById('knwTitle').value = ''; toast('知识条目已入库'); await refreshAll();
  } catch (e) { toast(e.message, true); }
});

document.getElementById('refreshAudit').addEventListener('click', loadAudit);
refreshAll();
