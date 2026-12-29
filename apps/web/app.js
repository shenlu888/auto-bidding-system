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

// ---------- 清新工作台：按工作流阶段编排的功能索引 ----------
const NAV_LABELS = {
  home: '总览与待办', metrics: '管理驾驶舱', harvest: '每日商机简报', radar: '商机雷达', decision: '决策依据', projects: '项目管理',
  files: '文件中心', parse: '解析任务', elements: '招标要素', company: '公司资料库',
  knowledge: '企业知识库', estimate: '报价测算器', quotes: '报价中心', compile: '智能编制',
  approval: '人工审批', response: '参数响应与偏离', check: '导出前检查', assembly: '组装与导出',
  delivery: 'CA 递交与开标', audit: '审计日志',
};

// 索引按 6 个工作流阶段重编排；每行一个「索引项」，状态角标取自 dashboard。
const MODULES = [
  { nav: 'home', group: '今日', icon: '◈', label: '总览与待办', desc: '待办 · 指标 · 功能索引', stat: () => 0 },
  { nav: 'harvest', group: '今日', icon: '⛏', label: '每日商机简报', desc: '按日采集 · 定时简报', stat: (d) => d.today_new_opportunities, badge: 'teal', hot: true },
  { nav: 'metrics', group: '今日', icon: '▥', label: '管理驾驶舱', desc: '经营指标与风险报表', stat: (d) => d.overdue_tasks, badge: 'warn' },
  { nav: 'radar', group: '发现', icon: '◎', label: '商机雷达', desc: '采集评分与分级', stat: (d) => d.opportunities_s, badge: 'violet' },
  { nav: 'decision', group: '发现', icon: '◧', label: '决策依据', desc: '依据卡片与理由追溯', stat: () => 0 },
  { nav: 'projects', group: '准备', icon: '▤', label: '项目管理', desc: '项目台账与新建', stat: (d) => d.projects },
  { nav: 'files', group: '准备', icon: '▥', label: '文件中心', desc: '文件上传与分类', stat: (d) => d.files },
  { nav: 'parse', group: '准备', icon: '⟳', label: '解析任务', desc: '解析进度与失败重试', stat: (d) => (d.parse_tasks?.failed || 0) + (d.parse_tasks?.pending || 0), badge: 'warn' },
  { nav: 'elements', group: '准备', icon: '☑', label: '招标要素', desc: '要素提取与人工确认', stat: (d) => d.elements_pending, badge: 'warn' },
  { nav: 'company', group: '准备', icon: '▦', label: '公司资料库', desc: '7 张公司资料表', stat: () => 0 },
  { nav: 'knowledge', group: '准备', icon: '▣', label: '企业知识库', desc: '知识条目与引用', stat: () => 0 },
  { nav: 'estimate', group: '编制', icon: '∑', label: '报价测算器', desc: '成本毛利与校验', stat: () => 0, hot: true },
  { nav: 'quotes', group: '编制', icon: '¥', label: '报价中心', desc: '报价单与版本', stat: (d) => d.quotes },
  { nav: 'compile', group: '编制', icon: '✎', label: '智能编制', desc: '章节草稿与严格引用', stat: () => 0 },
  { nav: 'approval', group: '交付', icon: '✓', label: '人工审批', desc: '5 级审批流', stat: () => 0 },
  { nav: 'response', group: '交付', icon: '▤', label: '参数响应与偏离', desc: '偏离建议与人工确认', stat: (d) => d.param_blocking, badge: 'alert' },
  { nav: 'check', group: '交付', icon: '⛨', label: '导出前检查', desc: '12 维度检查门禁', stat: (d) => d.check_blocked, badge: 'alert' },
  { nav: 'assembly', group: '交付', icon: '⬡', label: '组装与导出', desc: '目录树与门禁导出', stat: (d) => Math.max(0, (d.export_packages || 0) - (d.export_done || 0)), badge: 'violet' },
  { nav: 'delivery', group: '交付', icon: '➤', label: 'CA 递交与开标', desc: '递交包 · 回执 · 唱标', stat: (d) => d.due_reminders, badge: 'warn' },
  { nav: 'audit', group: '系统', icon: '≡', label: '审计日志', desc: '全链路操作留痕', stat: () => 0 },
];
const MOD_BY_NAV = Object.fromEntries(MODULES.map((m) => [m.nav, m]));
const GROUPS = [...new Set(MODULES.map((m) => m.group))];
const FAV_KEY = 'abs.launcher.favs';
const RECENT_KEY = 'abs.launcher.recent';
const DEFAULT_FAVS = ['harvest', 'elements', 'estimate', 'check'];
let currentTab = 'home';
let lastDashboard = null;
let kbIdx = -1;
let activeGroup = '全部';

function getFavs() {
  try {
    const v = localStorage.getItem(FAV_KEY);
    return v === null ? DEFAULT_FAVS.slice() : JSON.parse(v);
  } catch (_) { return DEFAULT_FAVS.slice(); }
}
function setFavs(a) { try { localStorage.setItem(FAV_KEY, JSON.stringify(a)); } catch (_) {} }
function getRecent() { try { return JSON.parse(localStorage.getItem(RECENT_KEY) || '[]'); } catch (_) { return []; } }
function pushRecent(nav) {
  const a = getRecent().filter((x) => x !== nav); a.unshift(nav);
  try { localStorage.setItem(RECENT_KEY, JSON.stringify(a.slice(0, 6))); } catch (_) {}
}
function toggleFav(nav) {
  if (!MOD_BY_NAV[nav]) return;
  const a = getFavs(), i = a.indexOf(nav);
  if (i >= 0) a.splice(i, 1); else a.push(nav);
  setFavs(a); renderLauncher(lastDashboard);
  toast(i >= 0 ? '已取消收藏' : '已收藏到常用与最近');
}

// 分段索引：全部 + 6 个工作流阶段
function renderIndexTabs() {
  const box = document.getElementById('indexTabs');
  const tabs = [{ key: '全部', n: MODULES.length }]
    .concat(GROUPS.map((g) => ({ key: g, n: MODULES.filter((m) => m.group === g).length })));
  box.innerHTML = tabs.map((t) =>
    `<button class="itab${activeGroup === t.key ? ' on' : ''}" data-group="${esc(t.key)}" ` +
    `aria-pressed="${activeGroup === t.key}">${esc(t.key)}<span class="it-n">${t.n}</span></button>`).join('');
}
document.getElementById('indexTabs').addEventListener('click', (e) => {
  const btn = e.target.closest('.itab');
  if (!btn) return;
  activeGroup = btn.dataset.group;
  filterLauncher(document.getElementById('launcherSearch').value || '');
});

// 行式索引项：轻量、可读、带状态角标与收藏
function tileHtml(m, d) {
  const on = getFavs().includes(m.nav);
  const n = d ? Number(m.stat(d) || 0) : 0;
  return `<div class="tile${m.nav === currentTab ? ' current' : ''}" data-go="${m.nav}" data-nav="${m.nav}" role="button" tabindex="0" ` +
    `data-search="${esc((m.group + ' ' + m.label + ' ' + m.desc + ' ' + m.nav).toLowerCase())}" ` +
    `aria-label="${esc(m.label)}，${esc(m.desc)}${n ? '，' + n + ' 项待处理' : ''}">` +
    `<span class="tile-ico">${m.icon}</span>` +
    `<span class="tile-body"><b class="tile-label">${esc(m.label)}</b><small class="tile-desc">${esc(m.desc)}</small></span>` +
    (n > 0 ? `<span class="tile-badge ${m.badge || ''}">${n}</span>` : '') +
    `<button class="tile-fav${on ? ' on' : ''}" data-fav="${m.nav}" title="${on ? '取消收藏' : '收藏到常用'}">${on ? '★' : '☆'}</button>` +
    `<span class="tile-arrow" aria-hidden="true">›</span></div>`;
}

function filterLauncher(q) {
  const key = String(q || '').trim().toLowerCase();
  let shown = 0;
  document.querySelectorAll('#modGroups .lgroup').forEach((g) => {
    const groupOk = activeGroup === '全部' || g.dataset.group === activeGroup;
    let n = 0;
    g.querySelectorAll('.tile').forEach((t) => {
      const ok = groupOk && (!key || (t.dataset.search || '').includes(key));
      t.hidden = !ok; if (ok) n++;
    });
    g.hidden = n === 0; shown += n;
  });
  let favShown = 0;
  document.querySelectorAll('#favBox .tile').forEach((t) => {
    const ok = !key || (t.dataset.search || '').includes(key);
    t.hidden = !ok; if (ok) favShown++;
  });
  document.getElementById('favSection').hidden = !!(key && favShown === 0);
  document.getElementById('launchCount').textContent =
    (key || activeGroup !== '全部') ? `${shown} 个模块` : `${MODULES.length} 个模块`;
  kbIdx = -1;
  document.querySelectorAll('.tile.kb-sel').forEach((t) => t.classList.remove('kb-sel'));
  renderIndexTabs();
}

function renderLauncher(d) {
  const dd = d || lastDashboard || {};
  if (d) lastDashboard = d;
  const picks = [...new Set([...getFavs(), ...getRecent()])].filter((n) => MOD_BY_NAV[n]).slice(0, 8);
  document.getElementById('favBox').innerHTML = picks.length
    ? picks.map((n) => tileHtml(MOD_BY_NAV[n], dd)).join('')
    : '<div class="tile-empty">点任意索引项行尾 ☆ 收藏，或打开一次模块即自动进入「最近使用」</div>';
  document.getElementById('modGroups').innerHTML = GROUPS.map((g) => {
    const ms = MODULES.filter((m) => m.group === g);
    return `<div class="lgroup" data-group="${esc(g)}"><div class="igroup-hd"><span>${esc(g)}</span>` +
      `<span class="ig-line"></span><span class="ig-count">${ms.length}</span></div>` +
      `<div class="tile-grid">${ms.map((m) => tileHtml(m, dd)).join('')}</div></div>`;
  }).join('');
  renderIndexTabs();
  filterLauncher(document.getElementById('launcherSearch').value || '');
}

function renderModuleBar(tab) {
  const bar = document.getElementById('moduleBar');
  if (tab === 'home' || !MOD_BY_NAV[tab]) { bar.hidden = true; bar.innerHTML = ''; return; }
  const m = MOD_BY_NAV[tab];
  const sibs = MODULES.filter((x) => x.group === m.group);
  bar.innerHTML = '<button class="mb-back" data-go="home">⌂ 工作台</button><span class="mb-sep">/</span>' +
    `<span class="mb-cur">${esc(m.label)}</span><span class="mb-hint">同阶段</span>` +
    sibs.map((x) => `<button class="mb-chip${x.nav === tab ? ' on' : ''}" data-go="${x.nav}">${esc(x.label)}</button>`).join('');
  bar.hidden = false;
}

function goTab(tab, focusId) {
  if (!MOD_BY_NAV[tab]) return;
  currentTab = tab;
  document.querySelectorAll('.panel').forEach((p) => p.classList.toggle('active', p.id === 'panel-' + tab));
  const m = MOD_BY_NAV[tab];
  document.getElementById('crumb').innerHTML = tab === 'home' ? '智能投标工作台'
    : `<span class="crumb-group">${esc(m.group)}</span>${esc(m.label)}`;
  document.getElementById('toggleSide').classList.toggle('active', tab === 'home');
  document.querySelectorAll('.tile').forEach((t) => t.classList.toggle('current', t.dataset.nav === tab));
  renderModuleBar(tab);
  if (tab !== 'home') { pushRecent(tab); renderLauncher(lastDashboard); }
  try { window.scrollTo({ top: 0, behavior: 'smooth' }); } catch (_) { window.scrollTo(0, 0); }
  if (focusId) setTimeout(() => { const el = document.getElementById(focusId); if (el) el.focus(); }, 80);
}

function visibleTiles() {
  return [...document.querySelectorAll('#modGroups .tile')].filter((t) => !t.hidden);
}
function kbMove(delta) {
  const ts = visibleTiles(); if (!ts.length) return;
  kbIdx = (kbIdx + delta + ts.length) % ts.length;
  ts.forEach((t, i) => t.classList.toggle('kb-sel', i === kbIdx));
  try { ts[kbIdx].scrollIntoView({ block: 'nearest' }); } catch (_) {}
}

function syncProjectSelects(pid) {
  if (!pid) return;
  ['globalProject', 'fileProject', 'respProject', 'checkProject', 'asmProject'].forEach((id) => {
    const el = document.getElementById(id);
    if (el && Array.from(el.options).some((o) => o.value === pid)) el.value = pid;
  });
  currentProject = pid;
}

function setCurrentProject(pid) {
  syncProjectSelects(pid);
  loadFiles().catch((e) => toast(`loadFiles: ${e.message}`, true));
}

function renderHome(d) {
  // 首页只保留决策所需的 6 个信号，细分数据仍在各业务页查看。
  const kpis = [
    ['项目总数', d.projects, 'projects'],
    ['待确认要素', d.elements_pending, 'elements', d.elements_pending ? 'warn' : ''],
    ['今日新商机', d.today_new_opportunities, 'harvest', d.today_new_opportunities ? 'teal' : ''],
    ['阻断与检查风险', Number(d.param_blocking || 0) + Number(d.check_blocked || 0), 'check',
      d.param_blocking || d.check_blocked ? 'alert' : ''],
  ];
  document.getElementById('kpis').innerHTML = kpis.map(([l, n, go, cls]) =>
    `<div class="kpi ${cls || ''}" data-go="${go}" role="button" tabindex="0" aria-label="${l} ${n}，进入${NAV_LABELS[go] || ''}"><div class="n">${n}</div><div class="l">${l}</div></div>`).join('');

  // 有待办才展示，先呈现会阻塞交付或需要人工确认的事项。
  const todos = [
    ['参数阻断级告警', d.param_blocking, 'response', 'red', '整改确认'],
    ['导出检查阻断', d.check_blocked, 'check', 'red', '关闭阻断'],
    ['解析失败任务', d.parse_tasks.failed, 'parse', 'red', '重试解析'],
    ['待确认招标要素', d.elements_pending, 'elements', 'amber', '人工确认'],
    ['导出前检查报告', d.check_reports, 'check', 'amber', '复核处理'],
    ['到期开标提醒', d.due_reminders, 'delivery', 'amber', '立即处理'],
    ['解析待办任务', d.parse_tasks.pending, 'parse', 'teal', '查看进度'],
    ['CA 递交包', d.submission_packets, 'delivery', 'teal', '递交归档'],
    ['待甄选参与可行性', d.feasibility_pending, 'harvest', 'violet', '条件甄选'],
    ['待导出组装包', d.export_packages - d.export_done, 'assembly', 'violet', '门禁导出'],
    ['S 级商机', d.opportunities_s, 'radar', '', '评估跟进'],
  ];
  const activeTodos = todos.filter(([, n]) => Number(n) > 0);
  document.getElementById('todoBox').innerHTML = activeTodos.length ? activeTodos.map(([t, n, go, dot, act]) =>
    `<div class="todo-item ${n ? '' : 'zero'}" data-go="${go}" role="button" tabindex="0" aria-label="${t} ${n}，${act}"><span class="dot ${dot}"></span>` +
    `<span class="t">${t}</span><span class="num">${n}</span><span class="note">${act}</span><span class="arrow" aria-hidden="true">›</span></div>`).join('') :
    '<div class="todo-empty"><span class="todo-empty-mark">✓</span><div><b>当前没有待处理事项</b><small>新的任务和风险会显示在这里</small></div></div>';

  const quicks = [
    ['＋', '新建项目', 'projects', 'newProjectName'],
    ['◎', '采集商机评分', 'radar', 'oppTitle'],
    ['∑', '商务报价测算', 'estimate', 'estName'],
    ['✎', '生成章节草稿', 'compile', 'chapterTitle'],
  ];
  document.getElementById('quickBox').innerHTML = quicks.map(([qi, label, go, focus, act]) =>
    `<button class="quick-btn" data-go="${go}" ${focus ? `data-focus="${focus}"` : ''} ${act ? `data-act="${act}"` : ''}><span class="qi">${qi}</span>${label}</button>`).join('');

  const pipe = [
    ['01', '商机评估', '发现机会并评估参与条件', 'radar'],
    ['02', '项目准备', '管理文件、解析和招标要求', 'projects'],
    ['03', '编制与报价', '组织响应内容并完成人工审批', 'compile'],
    ['04', '复核与交付', '检查、组装并跟进递交回执', 'check'],
  ];
  document.getElementById('pipelineBox').innerHTML = pipe.map(([idx, nm, ds, go]) =>
    `<div class="pipe-step" data-go="${go}" role="button" tabindex="0" aria-label="${nm}，${ds}"><div class="idx">阶段 ${idx}</div><div class="nm">${nm}</div><div class="ds">${ds}</div></div>`).join('');

  lastDashboard = d;
  renderLauncher(d);
  const h = new Date().getHours();
  document.getElementById('greetText').textContent = (h < 12 ? '上午好，' : h < 18 ? '下午好，' : '晚上好，') + '欢迎回来';
  document.getElementById('heroDate').textContent = new Date().toLocaleDateString('zh-CN',
    { year: 'numeric', month: 'long', day: 'numeric', weekday: 'long' }) + ' · 今日工作台已就绪';
}

async function loadDashboard() {
  const d = await api('GET', '/dashboard');
  renderHome(d);
}

async function loadProjects() {
  const rows = await api('GET', '/projects');
  window.__projectsCache = rows;
  document.getElementById('projectsList').innerHTML = rows.length ? rows.map((p) => `
    <div class="row"><div class="main-info"><b>${esc(p.name)}</b> <span class="meta">${esc(p.code || p.id)}</span>
      <div class="meta">状态 ${badge(p.status)} · v${p.version} · 创建 ${esc(p.created_by)}</div></div>
      <div class="act">
        <button data-act="active" data-id="${p.id}">立项</button>
        <button data-act="compiling" data-id="${p.id}">编制中</button>
      </div></div>`).join('') : '<div class="empty">暂无项目，请在上方新建</div>';
  const sel = document.getElementById('fileProject');
  const gp = document.getElementById('globalProject');
  const prev = currentProject || sel.value || gp.value;
  const opts = rows.map((p) => `<option value="${p.id}">${esc(p.name)}</option>`).join('');
  sel.innerHTML = opts;
  gp.innerHTML = opts;
  if (prev && rows.some((p) => p.id === prev)) { sel.value = prev; gp.value = prev; }
  syncProjectSelects(gp.value || sel.value);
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

async function loadOpportunities() {
  const rows = await api('GET', '/opportunities');
  document.getElementById('opportunitiesList').innerHTML = rows.length ? rows.map((o) => `
    <div class="row"><div class="main-info"><span class="grade ${o.grade}">${o.grade}</span><b>${esc(o.title)}</b>
      <div class="meta">${esc(o.platform)} · ${esc(o.procurement_method)} / ${esc(o.eval_method)} · 预算 ¥${o.budget} · ${o.is_ad_production ? '广告制作类' : '非制作类(已过滤)'}</div>
      <div class="note">评分 ${o.score} · ${esc(o.score_note)} · 命中 ${esc((o.keyword_match.keywords || []).join('、') || '无')}</div></div>
      <div class="act"><button data-caeval="${o.id}">CA门禁评估</button></div></div>`).join('') : '<div class="empty">暂无商机，请在上方采集（示例：2026年度广告物料及条幅采购）</div>';
}

let companySchemaCache = null;
async function loadCompany() {
  if (!companySchemaCache) companySchemaCache = await api('GET', '/company/schema');
  const sel = document.getElementById('cmpTable');
  if (!sel.options.length) {
    sel.innerHTML = Object.entries(companySchemaCache).map(([k, v]) => `<option value="${k}">${esc(v.label)}</option>`).join('');
  }
  const ov = await api('GET', '/company/overview');
  document.getElementById('companyOverview').textContent =
    `近三年资料库(${ov.years}) · 有效 ${Object.values(ov.tables).reduce((s, t) => s + t.active, 0)} 条 · 过期 ${Object.values(ov.tables).reduce((s, t) => s + t.expired, 0)} 条 · 60天内将过期 ${ov.expiring_in_60_days} 条`;
  const table = sel.value || 'company_qualification';
  const rows = await api('GET', '/company/' + table);
  document.getElementById('companyList').innerHTML = rows.length ? rows.map((r) => `
    <div class="row"><div class="main-info"><b>${esc(r.name || r.project_name || r.company_name || r.item_name || r.material_name || r.title || r.id)}</b> ${badge(r.status)}
      <div class="meta">来源 ${esc(r.source_file || '未标注')}${r.source_page ? ' 第' + r.source_page + '页' : ''} · 有效期 ${esc(r.valid_until || '长期')} · v${r.version}</div></div></div>`).join('') : '<div class="empty">该表暂无有效资料，请在上方录入并标注来源</div>';
}

async function loadSections() {
  const pid = document.getElementById('fileProject').value;
  const rows = await api('GET', '/sections' + (pid ? '?project_id=' + encodeURIComponent(pid) : ''));
  document.getElementById('sectionsList').innerHTML = rows.length ? rows.map((s) => `
    <div class="row"><div class="main-info" style="flex:1;min-width:300px"><b>${esc(s.title)}</b> ${badge(s.status)} <span class="badge">${esc(s.mode)}</span>
      <div class="meta">引用证据 ${s.citations.length} 条 · 待确认 ${s.pending_items.length} 项 · 风险 ${s.risks.length} 项</div>
      <pre class="body">${esc(s.body)}</pre>
      ${s.risks.length ? '<div class="note">风险：' + esc(s.risks.join('；')) + '</div>' : ''}</div>
      <div class="act">${s.status !== 'confirmed' ? `<button data-secrev="${s.id}" data-decision="confirm">人工确认</button>` : ''}</div></div>`).join('') : '<div class="empty">暂无章节草稿</div>';
}

async function loadApprovals() {
  const rows = await api('GET', '/approvals');
  document.getElementById('approvalsList').innerHTML = rows.length ? rows.map((a) => `
    <div class="row"><div class="main-info" style="flex:1;min-width:320px"><b>项目 ${esc(a.project_id)}</b> ${badge(a.status)}
      ${a.terminated ? '<span class="badge err">已驳回终止</span>' : ''}
      <div class="steps">${a.steps.map((s) => `<span class="step ${s.status}${a.current_step === s.step ? ' current' : ''}">${s.step}. ${esc(s.label)} · ${s.status}</span>`).join('')}</div></div>
      <div class="act">${!a.terminated && a.current_step ? `<button data-appr="${a.project_id}" data-step="${a.current_step}" data-decision="approve">通过第${a.current_step}级</button><button data-appr="${a.project_id}" data-step="${a.current_step}" data-decision="reject" class="sub">驳回</button>` : ''}</div></div>`).join('') : '<div class="empty">暂无审批流，点击上方初始化</div>';
}

async function loadAudit() {
  const rows = await api('GET', '/audit-logs?limit=50');
  document.getElementById('auditList').innerHTML = rows.length ? rows.map((l) => `
    <div class="row"><div class="main-info"><b>${esc(l.action)}</b> <span class="meta">${esc(l.target_type)}:${esc(l.target_id)}</span>
      <div class="meta">操作人 ${esc(l.actor)} · ${esc(l.created_at)} · ${esc(l.request_id || '')}</div></div></div>`).join('') : '<div class="empty">暂无审计记录</div>';
}

// ---------- Phase 5：每日自动采集简报与参与可行性甄选 ----------
let harvestCfgCache = null;
function harvestToday() {
  return new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
}
function selectedBriefDate() {
  const el = document.getElementById('briefDate');
  if (el && el.value) return el.value;
  const d = harvestToday();
  if (el) el.value = d;
  return d;
}
function condTags(f) {
  return (f.conditions || []).map((c) =>
    `<span class="cond-item ${c.passed ? 'pass' : 'fail'} ${c.level === 'hard' ? 'hard' : ''}" title="要求：${esc(c.expected)}">${c.passed ? '✓' : '✕'} ${esc(c.label)}：${esc(c.actual)}</span>`).join('');
}
function briefItems(items) {
  return items && items.length ? items.map((x) =>
    `<div class="bi" title="${esc((x.reasons || []).join('；'))}">${esc(x.title)}</div>`).join('')
    : '<div class="empty">无</div>';
}
function renderHomeBrief(brief, pending, date) {
  const el = document.getElementById('homeBrief');
  if (!brief) {
    el.innerHTML = `<span class="hb-tag">DAILY BRIEF</span><b>${esc(date)}</b> 暂无简报，可在「每日商机简报」中立即采集 <span class="hb-link" data-go="harvest">查看简报 ›</span>`;
    return;
  }
  el.innerHTML = `<span class="hb-tag">DAILY BRIEF</span><b>${esc(date)} 每日商机简报</b>` +
    ` · 新采 <span class="hb-num">${brief.stats.new_count}</span>` +
    ` · 建议参与 <span class="hb-num">${brief.recommended.length}</span>` +
    ` · 待复核 <span class="hb-num">${brief.review.length}</span>` +
    ` · 待人工决议 <span class="hb-num">${pending}</span>` +
    `<span class="hb-link" data-go="harvest">查看简报 ›</span>`;
}

async function loadHarvest() {
  const date = selectedBriefDate();
  const v = document.getElementById('feaVerdict').value;
  const s = document.getElementById('feaStatus').value;
  const q = [v ? 'verdict=' + encodeURIComponent(v) : '', s ? 'status=' + encodeURIComponent(s) : '']
    .filter(Boolean).join('&');
  const [cfg, rules, brief, runs, briefs, checks, pendingChecks] = await Promise.all([
    api('GET', '/harvest/config'),
    api('GET', '/crawl-rules'),
    api('GET', '/daily-briefs/latest?date=' + date),
    api('GET', '/crawl-runs'),
    api('GET', '/daily-briefs'),
    api('GET', '/feasibility-checks' + (q ? '?' + q : '')),
    api('GET', '/feasibility-checks?status=pending'),
  ]);
  harvestCfgCache = cfg;
  const clock = document.getElementById('harvestClock');
  clock.innerHTML = `每日 ${esc(cfg.default_schedule_time)} (UTC+8) 自动采集 · 调度${cfg.scheduler_enabled ? '已启用' : '已关闭'}` +
    ` · <span class="harvest-live">● 每 60 秒自动刷新</span> · 刷新于 ${new Date().toLocaleTimeString('zh-CN')}`;
  document.getElementById('briefDateLabel').textContent = brief
    ? `${date} · 指纹 ${brief.brief_sha256.slice(0, 12)}` : `${date} · 暂无简报`;
  renderHomeBrief(brief, pendingChecks.length, date);

  document.getElementById('briefBox').innerHTML = brief ? `
    <div class="brief-head"><span class="bt">${esc(brief.rule_name)}</span><span class="bs">${esc(date)} · ${esc(brief.crawl_run_id)}</span></div>
    <div class="brief-stats">${[
      ['抓取公告', brief.stats.fetched], ['新入库', brief.stats.new_count],
      ['重复去重', brief.stats.duplicate_count], ['范围外过滤', brief.stats.filtered_out],
    ].map(([l, n]) => `<div class="brief-stat"><div class="n">${n}</div><div class="l">${l}</div></div>`).join('')}</div>
    <div class="brief-cols">
      <div class="brief-col rec"><h5>✓ 建议参与 ${brief.recommended.length}</h5>${briefItems(brief.recommended)}</div>
      <div class="brief-col rev"><h5>◐ 需人工复核 ${brief.review.length}</h5>${briefItems(brief.review)}</div>
      <div class="brief-col no"><h5>✕ 不建议参与 ${brief.not_recommended.length}</h5>${briefItems(brief.not_recommended)}</div>
    </div>` : '<div class="empty">该日期暂无简报，点击「立即采集」生成当日采集与甄选结果</div>';

  document.getElementById('crawlRuleBox').innerHTML = rules.length ? rules.map((r) => `
    <div class="row"><div class="main-info"><b>${esc(r.name)}</b> ${badge(r.status)}
      <div class="meta">每日 ${esc(r.schedule_time)} · 甄选条件：≥${r.conditions.min_score}分 / ≥¥${r.conditions.min_budget} / ≤第${r.conditions.max_tier}梯队 / 剩余≥${r.conditions.min_days_to_deadline}天</div>
      <div class="rule-tags">${(r.regions || []).map((x) => `<span class="rule-tag">区域 ${esc(x)}</span>`).join('')}
        ${(r.categories || []).map((x) => `<span class="rule-tag">同类 ${esc(cfg.category_labels[x] || x)}</span>`).join('')}
        ${(r.platforms || []).map((x) => `<span class="rule-tag">${esc(x)}</span>`).join('')}</div></div>
      <div class="act"><button data-ruletoggle="${r.id}" data-enabled="${r.status === 'active' ? 'false' : 'true'}" class="sub">${r.status === 'active' ? '停用' : '启用'}</button></div></div>`).join('')
    : '<div class="empty">暂无采集规则，请在上方新建</div>';

  document.getElementById('crawlRunBox').innerHTML = runs.length ? runs.slice(0, 12).map((r) => `
    <div class="row"><div class="main-info"><b>${esc(r.crawl_date)} · ${esc(r.rule_name)}</b> ${badge(r.status)}
      <div class="run-meta">触发 ${esc(r.trigger)} · 抓取 ${r.fetched} / 新入库 ${r.new_count} / 去重 ${r.duplicate_count} / 过滤 ${r.filtered_out} · ${esc(r.created_at)}</div></div></div>`).join('')
    : '<div class="empty">暂无采集批次</div>';

  document.getElementById('briefHistoryBox').innerHTML = briefs.length ? briefs.slice(0, 12).map((b) => `
    <div class="row"><div class="main-info"><b>${esc(b.date)}</b> <span class="meta">${esc(b.rule_name)}</span>
      <div class="meta">新采 ${b.stats.new_count} · 建议 ${b.recommended.length} · 复核 ${b.review.length} · 指纹 ${esc(b.brief_sha256.slice(0, 12))}</div></div></div>`).join('')
    : '<div class="empty">暂无历史简报</div>';

  document.getElementById('feasibilityBox').innerHTML = checks.length ? checks.map((f) => `
    <div class="row"><div class="main-info"><span class="fea-verdict ${f.verdict}">${esc(f.verdict_label)}</span> <b>${esc(f.title)}</b> ${badge(f.status)}
      <div class="meta">规则 ${esc(f.rule_id)} · 甄选于 ${esc(f.evaluated_at)} · ${f.decision ? '人工决议：' + esc(f.decision) + (f.decision_note ? '（' + esc(f.decision_note) + '）' : '') : '待人工决议'}</div>
      <div class="cond-list">${condTags(f)}</div>
      <div class="note">${esc((f.reasons || []).join('；') || '全部条件通过，系统建议参与（仍需人工确认）')}</div></div>
      <div class="act">${f.status === 'pending'
        ? `<button data-feadecision="participate" data-id="${f.id}">确认参与</button><button data-feadecision="drop" data-id="${f.id}" class="sub">放弃</button>`
        : ''}<button data-feaagain="${f.opportunity_id}" data-rule="${f.rule_id}" class="sub">重甄选</button></div></div>`).join('')
    : '<div class="empty">暂无甄选结果，可先「立即采集」或对商机重新甄选</div>';
}

async function refreshAll() {
  const tasks = [loadDashboard, loadProjects, loadFiles, loadParse, loadElements, loadQuotes,
    loadEstimates, loadKnowledge, loadOpportunities, loadCompany, loadSections, loadApprovals,
    loadDelivery, loadSubmissionPackets, loadParamResponses, loadCheckReports, loadAssembly,
    loadMetrics, loadAudit, loadHarvest];
  for (const fn of tasks) {
    try { await fn(); } catch (e) { toast(`${fn.name}: ${e.message}`, true); }
  }
}

document.getElementById('actor').addEventListener('change', (e) => {
  [actorId, actorRole] = e.target.value.split('|');
  refreshAll();
});

// 启动台：收藏按钮优先于模块直达；即时搜索与键盘选择
const launcherPanel = document.getElementById('panel-home');
launcherPanel.addEventListener('click', (e) => {
  const fav = e.target.closest('[data-fav]');
  if (fav) { e.stopPropagation(); e.preventDefault(); toggleFav(fav.dataset.fav); }
});
const launcherSearch = document.getElementById('launcherSearch');
launcherSearch.addEventListener('input', () => filterLauncher(launcherSearch.value));
launcherSearch.addEventListener('keydown', (e) => {
  if (e.key === 'ArrowDown') { e.preventDefault(); kbMove(1); }
  else if (e.key === 'ArrowUp') { e.preventDefault(); kbMove(-1); }
  else if (e.key === 'Enter') {
    e.preventDefault();
    const ts = visibleTiles();
    const hit = ts.find((t) => t.classList.contains('kb-sel')) || ts[0];
    if (hit) goTab(hit.dataset.nav);
  } else if (e.key === 'Escape') { launcherSearch.value = ''; filterLauncher(''); launcherSearch.blur(); }
});
// Esc 在模块内返回按键桌面（命令面板打开时不抢焦点）
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && currentTab !== 'home' && document.getElementById('cmdOverlay').hidden) goTab('home');
});


document.querySelector('main').addEventListener('click', (e) => {
  if (e.target.closest('[data-fav]')) return;
  const el = e.target.closest('[data-go]');
  if (!el) return;
  goTab(el.dataset.go, el.dataset.focus || undefined);
  if (el.dataset.act === 'checkReadiness') {
    setTimeout(() => document.getElementById('checkReadiness').click(), 80);
  }
});

document.querySelector('main').addEventListener('keydown', (e) => {
  if (e.key !== 'Enter' && e.key !== ' ') return;
  const el = e.target.closest('[data-go][role="button"]');
  if (!el) return;
  e.preventDefault();
  el.click();
});

document.getElementById('toggleSide').addEventListener('click', () => goTab('home'));
document.getElementById('quickRefresh').addEventListener('click', () => refreshAll());
document.getElementById('globalProject').addEventListener('change', (e) => setCurrentProject(e.target.value));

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

document.getElementById('fileProject').addEventListener('change', (e) => setCurrentProject(e.target.value));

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
    document.getElementById('quoteItem').value = '';
    toast('已按历史兼容路径 formula_v1 测算；正式报价请改用「报价测算器」pricing_v2'); await refreshAll();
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

// 商机雷达
document.getElementById('collectOpp').addEventListener('click', async () => {
  const title = document.getElementById('oppTitle').value.trim();
  if (!title) return toast('请输入招标标题', true);
  try {
    const o = await api('POST', '/opportunities', {
      title, platform: document.getElementById('oppPlatform').value,
      region: '安徽合肥', procurement_method: document.getElementById('oppMethod').value,
      eval_method: document.getElementById('oppEval').value, budget: Number(document.getElementById('oppBudget').value) || 0,
    });
    document.getElementById('oppTitle').value = '';
    toast(`商机分级 ${o.grade}（${o.score}分）`); await refreshAll();
  } catch (e) { toast(e.message, true); }
});
document.getElementById('opportunitiesList').addEventListener('click', async (e) => {
  const b = e.target.closest('button[data-caeval]');
  if (!b) return;
  try {
    const r = await api('POST', `/opportunities/${b.dataset.caeval}/ca-evaluate`, {});
    toast(r.should_apply ? 'CA门禁全通过，建议办理' : 'CA门禁：' + r.reason, !r.should_apply);
    await refreshAll();
  } catch (err) { toast(err.message, true); }
});

// 公司资料库
document.getElementById('cmpTable').addEventListener('change', loadCompany);
document.getElementById('addCompanyRecord').addEventListener('click', async () => {
  const table = document.getElementById('cmpTable').value;
  const name = document.getElementById('cmpName').value.trim();
  const source = document.getElementById('cmpSource').value.trim();
  if (!name || !source) return toast('资料名称与来源文件必填', true);
  const data = { valid_until: document.getElementById('cmpValid').value || null };
  if (table === 'company_qualification') { data.name = name; data.cert_no = document.getElementById('cmpAttr').value.trim(); }
  else if (table === 'company_performance') { data.project_name = name; data.amount = Number(document.getElementById('cmpAttr').value) || 0; }
  else if (table === 'company_price_history') { data.item_name = name; data.unit_price = Number(document.getElementById('cmpAttr').value) || 0; }
  else if (table === 'company_material_cost') { data.material_name = name; data.unit_cost = Number(document.getElementById('cmpAttr').value) || 0; }
  else if (table === 'company_equipment') { data.name = name; data.model = document.getElementById('cmpAttr').value.trim(); }
  else if (table === 'company_case_assets') { data.title = name; data.craft = document.getElementById('cmpAttr').value.trim(); }
  else { data.company_name = name; data.credit_code = document.getElementById('cmpAttr').value.trim(); }
  try {
    await api('POST', `/company/${table}`, { data, sourceFile: source, sourcePage: 1 });
    document.getElementById('cmpName').value = ''; document.getElementById('cmpAttr').value = '';
    toast('资料已入库并标注来源'); await refreshAll();
  } catch (e) { toast(e.message, true); }
});

// 智能编制
document.getElementById('evidencePicker').addEventListener('change', () => {
  const n = document.querySelectorAll('#evidencePicker .ev-chk:checked').length;
  const c = document.getElementById('evidenceCount');
  if (c) c.textContent = `有效证据 ${compileEvidenceCache.length} 条 · 已选 ${n} 条`;
});
document.getElementById('genSection').addEventListener('click', async () => {
  const chapter = document.getElementById('chapterTitle').value.trim();
  const project_id = document.getElementById('fileProject').value;
  if (!chapter || !project_id) return toast('请选择项目并填写章节名', true);
  const mode = document.getElementById('compileMode').value;
  const checked = [...document.querySelectorAll('#evidencePicker .ev-chk:checked')];
  const evidence_ids = checked.filter((c) => c.dataset.kind === 'company').map((c) => c.value);
  const knowledge_ids = checked.filter((c) => c.dataset.kind === 'knowledge').map((c) => c.value);
  if (mode === 'strict' && evidence_ids.length + knowledge_ids.length === 0) {
    return toast('严格引用模式须先勾选至少一项有效证据（公司资料表或知识库），禁止无依据编造', true);
  }
  try {
    const s = await api('POST', '/sections/generate', { project_id, chapter, mode, evidence_ids, knowledge_ids });
    document.getElementById('chapterTitle').value = '';
    toast(`章节已生成：${s.generation_status}（引用 ${s.citations.length} 条）`);
    await refreshAll();
  } catch (e) { toast(e.message, true); }
});
document.getElementById('sectionsList').addEventListener('click', async (e) => {
  const b = e.target.closest('button[data-secrev]');
  if (!b) return;
  try { await api('POST', `/sections/${b.dataset.secrev}/review`, { decision: b.dataset.decision }); toast('章节已人工确认并留痕'); await refreshAll(); }
  catch (err) { toast(err.message, true); }
});

// 人工审批
document.getElementById('initApproval').addEventListener('click', async () => {
  const project_id = document.getElementById('fileProject').value;
  if (!project_id) return toast('请先选择项目', true);
  try { await api('POST', '/approvals/init', { project_id }); toast('5 级审批流已初始化'); await refreshAll(); }
  catch (e) { toast(e.message, true); }
});
document.getElementById('approvalsList').addEventListener('click', async (e) => {
  const b = e.target.closest('button[data-appr]');
  if (!b) return;
  try {
    await api('POST', `/approvals/${b.dataset.appr}/decide`, { step: Number(b.dataset.step), decision: b.dataset.decision });
    toast(b.dataset.decision === 'reject' ? '已驳回，审批流终止' : `第 ${b.dataset.step} 级审批通过`); await refreshAll();
  } catch (err) { toast(err.message, true); }
});

// ---------- Phase 2 补齐：商务报价测算器（第 5 节） ----------
function updateEstBudgetHint() {
  const el = document.getElementById('estBudgetHint');
  if (!el) return;
  const p = (window.__projectsCache || []).find((x) => x.id === (currentProject || document.getElementById('fileProject').value));
  const b = p && (p.budget_limit || p.budget);
  el.textContent = b ? `当前项目预算 ¥${b}（自动带入预算上限，超出将触发阻断级校验）` : '未关联预算：可在「总预算」填写上限';
}

async function loadEstimates() {
  updateEstBudgetHint();
  const rows = (await api('GET', '/quotes')).filter((q) => q.formula_version === 'pricing_v2');
  document.getElementById('estimateList').innerHTML = rows.length ? rows.map((q) => {
    const warnings = (q.warnings || []).map((w) =>
      `<div class="note" style="color:${w.level === 'blocking' ? 'var(--red)' : 'var(--amber)'}">${w.level === 'blocking' ? '阻断' : '预警'} · ${esc(w.code)}：${esc(w.message)}</div>`).join('');
    const lines = (q.lines || []).map((l) =>
      `<div class="meta">${esc(l.item_name)} ${esc(l.spec_craft)} · 数量 ${l.qty}${esc(l.unit)} · 成本 ¥${l.unit_cost} · 建议单价 ¥${l.suggested_unit_price} · 区间 ¥${l.price_range.join('~')} · 下浮建议 ${(l.discount_suggestion * 100).toFixed(1)}% · 来源 ${l.basis_sources.length} 条</div>`).join('');
    const canFinalize = q.status === 'calculating' && !(q.flags && q.flags.has_blocking);
    return `<div class="row"><div class="main-info" style="flex:1;min-width:320px"><b>测算单 ${esc(q.id)}</b> ${badge(q.status)} <span class="badge">${esc(q.mode)}</span>
      <div class="meta">不含税 ¥${q.subtotal} · 税额 ¥${q.tax} · 含税合计 ¥${q.total} · 公式 ${esc(q.formula_version)} · ${esc(q.formula_version === 'pricing_v2' ? '来源可追溯' : '')}</div>
      ${lines}${(q.extra_fee_items || []).length ? `<div class="meta">附加费：${q.extra_fee_items.map((f) => esc(f.label) + ' ¥' + f.amount).join('、')}</div>` : ''}
      ${warnings}</div>
      <div class="act">${canFinalize ? `<button data-finalize="${q.id}">人工定稿</button>` : ''}</div></div>`;
  }).join('') : '<div class="empty">暂无测算单，请在上方按成本/历史单价规则测算</div>';
}

document.getElementById('runEstimate').addEventListener('click', async () => {
  const project_id = document.getElementById('fileProject').value;
  const name = document.getElementById('estName').value.trim();
  if (!project_id || !name) return toast('请选择项目并填写物料名称', true);
  const num = (id) => { const v = document.getElementById(id).value; return v === '' ? undefined : Number(v); };
  const mode = document.getElementById('estMode').value;
  const items = [{
    name, spec_craft: document.getElementById('estSpec').value.trim(),
    qty: Number(document.getElementById('estQty').value) || 0,
    unit: document.getElementById('estUnit').value.trim(),
    unit_cost: Number(document.getElementById('estCost').value) || 0,
  }];
  const extra_fees = [];
  if (num('estInstallRate') !== undefined) extra_fees.push({ type: 'installation', label: '安装费', rate: num('estInstallRate') });
  if (num('estDeliveryRate') !== undefined) extra_fees.push({ type: 'delivery', label: '配送费', rate: num('estDeliveryRate') });
  if (num('estSamplingFee') !== undefined) extra_fees.push({ type: 'sampling', label: '打样费', amount: num('estSamplingFee') });
  const body = { project_id, mode, items, extra_fees, tax_rate: 0.13 };
  if (num('estMargin') !== undefined) body.target_margin = num('estMargin');
  if (num('estDiscount') !== undefined) body.framework_discount = num('estDiscount');
  if (num('estUnitLimit') !== undefined) body.unit_limit = num('estUnitLimit');
  if (num('estBudget') !== undefined) body.budget_limit = num('estBudget');
  try {
    const q = await api('POST', '/quotes/estimate', body);
    document.getElementById('estName').value = '';
    toast(q.flags.has_blocking ? `测算完成，存在 ${q.warnings.filter((w) => w.level === 'blocking').length} 项阻断校验，请修正后定稿` : `测算完成：建议单价 ¥${q.lines[0].suggested_unit_price}，含税 ¥${q.total}`, q.flags.has_blocking);
    await refreshAll();
  } catch (e) { toast(e.message, true); }
});

document.getElementById('estimateList').addEventListener('click', async (e) => {
  const b = e.target.closest('button[data-finalize]');
  if (!b) return;
  const price = prompt('请输入授权人最终定稿的报价单价（留空则采用建议单价）：');
  if (price === null) return;
  try {
    const body = {};
    if (price.trim() !== '') body.lines = [{ quoted_unit_price: Number(price) }];
    await api('POST', `/quotes/${b.dataset.finalize}/finalize`, body);
    toast('报价已人工定稿并提交审批流第 2 步'); await refreshAll();
  } catch (err) { toast(err.message, true); }
});

// ---------- Phase 2 补齐：决策依据卡片（6.2 节） ----------
async function loadDecisionCard() {
  const pid = document.getElementById('fileProject').value;
  if (!pid) { document.getElementById('decisionCard').innerHTML = '<div class="empty">暂无项目</div>'; return; }
  const c = await api('GET', '/decision-card?project_id=' + encodeURIComponent(pid));
  const hd = c.human_decision;
  document.getElementById('decisionCard').innerHTML = `
    <div class="row"><div class="main-info" style="flex:1;min-width:320px">
      <b>决策依据卡片 · ${esc(c.title || pid)}</b> <span class="grade ${c.priority_grade}">${c.priority_grade}</span> <span class="badge">${c.priority_score} 分</span>
      <div class="meta">采购方式 ${esc(c.procurement_method || '—')} · 评标办法 ${esc(c.eval_method || '—')} · 预算 ¥${c.budget_and_margin.budget} · 匹配业绩 ${c.matched_performance_count} 项 · 中标概率预估 ${c.win_probability_estimate === null ? '—' : (c.win_probability_estimate * 100).toFixed(0) + '%'}</div>
      <div class="meta">毛利预估：${c.budget_and_margin.estimated_gross_profit === null ? '待报价测算' : '毛利 ¥' + c.budget_and_margin.estimated_gross_profit + ' / 毛利率 ' + (c.budget_and_margin.estimated_gross_margin * 100).toFixed(1) + '%'} · CA 准入：${esc(c.ca_status)}</div>
      <div class="meta">系统建议：<b>${esc(c.system_recommendation)}</b>（${esc(c.recommendation_note)}）</div>
      ${c.risk_warnings.length ? '<div class="note" style="color:var(--red)">风险提示：' + esc(c.risk_warnings.join('；')) + '</div>' : ''}
      ${hd ? `<div class="note">人工决议（第 3 级）：${esc(hd.status)}${hd.reason ? ' · ' + esc(hd.reason) : ''} · 决策人 ${esc(hd.decided_by || '—')}</div>` : '<div class="note">尚未进行人工决策</div>'}
    </div></div>`;
}
document.getElementById('loadDecision').addEventListener('click', async () => {
  try { await loadDecisionCard(); } catch (e) { toast(e.message, true); }
});

// ---------- Phase 3：CA 台账 / 二次确认 / 报名保证金回执 / 开标与唱标 ----------
async function loadDelivery() {
  const [ledger, subs, regs, openings, reminders] = await Promise.all([
    api('GET', '/ca-ledger'), api('GET', '/ca-submissions'),
    api('GET', '/registrations'), api('GET', '/bid-openings'), api('GET', '/bid-openings/reminders'),
  ]);
  const dueIds = new Set(reminders.map((r) => r.id));
  document.getElementById('caLedgerList').innerHTML = ledger.length ? ledger.map((c) => `
    <div class="row"><div class="main-info"><b>${esc(c.platform)}</b> <span class="badge">${esc(c.region || '不限区域')}</span> ${badge(c.status)}
      <div class="meta">费用 ¥${c.cost} · 办理周期 ${c.lead_days ?? '—'} 天 · 有效期 ${esc(c.valid_until || '长期')} · 适用范围 ${esc(c.scope || '—')} · 联系人 ${esc(c.contact || '—')} · v${c.version}</div></div></div>`).join('') : '<div class="empty">暂无 CA 台账</div>';
  document.getElementById('caSubmissionsList').innerHTML = subs.length ? subs.map((s) => `
    <div class="row"><div class="main-info"><b>CA 授权递交确认 · ${esc(s.project_name || s.project_id)}</b> ${badge(s.status)}
      <div class="meta">确认凭据 ${esc(s.confirm_code)} · 确认人 ${esc(s.confirmed_by)} · ${esc(s.confirmed_at)} · 关联审批第 ${s.approval_step} 级</div>
      <div class="note">${esc(s.compliance_note)}</div></div></div>`).join('') : '<div class="empty">暂无逐项目递交确认（须先通过 5 级审批）</div>';
  const regActions = { pending: [['registered', '登记报名']], registered: [['deposit_paid', '保证金已缴']], deposit_paid: [['deposit_returned', '保证金已退']] };
  document.getElementById('registrationsList').innerHTML = regs.length ? regs.map((r) => `
    <div class="row"><div class="main-info"><b>报名台账 ${esc(r.project_id)}</b> ${badge(r.status)}
      <div class="meta">保证金 ¥${r.deposit_amount}（${esc(r.deposit_status)} / 退还 ${esc(r.deposit_return_status)}）· 回执 ${esc(r.receipt_no || '—')} · 经办 ${esc(r.handler)}</div></div>
      <div class="act">${(regActions[r.status] || []).map(([st, label]) => `<button data-reg="${r.id}" data-status="${st}">${label}</button>`).join('')}</div></div>`).join('') : '<div class="empty">暂无报名/保证金/回执台账</div>';
  document.getElementById('bidOpeningsList').innerHTML = openings.length ? openings.map((o) => {
    const cmpHtml = o.comparison ? `<div class="meta">我方报价 ¥${o.comparison.our_price} · 价格排序第 ${o.comparison.price_rank} · 最低价 ¥${o.comparison.lowest_price} · 唱标对手 ${o.comparison.competitors.length} 家</div><div class="note">${esc(o.comparison.system_note)}</div>` : '';
    return `<div class="row"><div class="main-info" style="flex:1;min-width:320px"><b>开标 ${esc(o.project_id)}</b> ${badge(o.status)} ${dueIds.has(o.id) ? '<span class="badge warn">提醒到期</span>' : ''}
      <div class="meta">开标时间 ${esc(o.opening_at)} · 提前 ${o.remind_days_before} 天提醒（${esc(o.remind_at)}）</div>${cmpHtml}</div>
      <div class="act">${o.status !== 'completed' && o.status !== 'cancelled' ? `<button data-compare="${o.id}">录入唱标对照</button>` : ''}</div></div>`;
  }).join('') : '<div class="empty">暂无开标提醒</div>';
}

document.getElementById('saveCaLedger').addEventListener('click', async () => {
  const platform = document.getElementById('caPlatform').value.trim();
  if (!platform) return toast('请填写平台名称', true);
  try {
    await api('POST', '/ca-ledger', {
      platform, region: document.getElementById('caRegion').value.trim(),
      cost: Number(document.getElementById('caCost').value) || 0,
      valid_until: document.getElementById('caValid').value || null,
      scope: document.getElementById('caScope').value.trim(),
      contact: document.getElementById('caContact').value.trim(),
    });
    toast('CA 台账已保存'); await refreshAll();
  } catch (e) { toast(e.message, true); }
});

document.getElementById('confirmCaSubmit').addEventListener('click', async () => {
  const code = document.getElementById('caConfirmCode').value.trim();
  if (!code) return toast('请填写二次确认凭据', true);
  try {
    await api('POST', '/ca-submissions/confirm', { project_id: document.getElementById('fileProject').value, confirm_code: code });
    document.getElementById('caConfirmCode').value = '';
    toast('CA 授权递交二次确认已留痕'); await refreshAll();
  } catch (e) { toast(e.message, true); }
});

document.getElementById('addReg').addEventListener('click', async () => {
  try {
    await api('POST', '/registrations', {
      project_id: document.getElementById('fileProject').value,
      deposit_amount: Number(document.getElementById('regDeposit').value) || 0,
      receipt_no: document.getElementById('regReceipt').value.trim(),
    });
    document.getElementById('regDeposit').value = ''; document.getElementById('regReceipt').value = '';
    toast('报名台账已创建'); await refreshAll();
  } catch (e) { toast(e.message, true); }
});

document.getElementById('registrationsList').addEventListener('click', async (e) => {
  const b = e.target.closest('button[data-reg]');
  if (!b) return;
  try { await api('POST', `/registrations/${b.dataset.reg}/transition`, { status: b.dataset.status }); toast('台账状态已流转并留痕'); await refreshAll(); }
  catch (err) { toast(err.message, true); }
});

document.getElementById('scheduleOpening').addEventListener('click', async () => {
  const val = document.getElementById('openAt').value;
  if (!val) return toast('请选择开标时间', true);
  try {
    await api('POST', '/bid-openings', {
      project_id: document.getElementById('fileProject').value,
      opening_at: new Date(val).toISOString(),
      remind_days_before: Number(document.getElementById('remindDays').value) || 1,
    });
    toast('开标提醒已排期'); await refreshAll();
  } catch (e) { toast(e.message, true); }
});

document.getElementById('bidOpeningsList').addEventListener('click', async (e) => {
  const b = e.target.closest('button[data-compare]');
  if (!b) return;
  const raw = prompt('录入唱标对手报价，格式：公司A:200, 公司B:600（对照基于已冻结的我方报价单）');
  if (raw === null) return;
  const competitors = raw.split(/[,，]/).map((s) => s.trim()).filter(Boolean).map((s) => {
    const [bidder, price] = s.split(/[:：]/).map((x) => x.trim());
    return { bidder, price: Number(price) || 0 };
  }).filter((c) => c.bidder);
  try {
    const r = await api('POST', `/bid-openings/${b.dataset.compare}/compare`, { competitors });
    toast(`唱标辅助对照完成：我方价格排序第 ${r.comparison.price_rank}`); await refreshAll();
  } catch (err) { toast(err.message, true); }
});

// ---------- Phase 3 · P2：CA 授权递交对接 ----------
async function loadSubmissionPackets() {
  const rows = await api('GET', '/submission-packets');
  document.getElementById('submissionPacketsList').innerHTML = rows.length ? rows.map((p) => {
    const checks = (p.readiness && p.readiness.checks) || [];
    const failed = checks.filter((c) => !c.pass);
    const items = p.items || [];
    const actions = [];
    if (p.status === 'ready') actions.push(`<button data-pkt-confirm="${p.id}">二次确认</button>`);
    if (p.status === 'confirmed') actions.push(`<button data-pkt-receipt="${p.id}">登记回执</button>`);
    return `<div class="row"><div class="main-info" style="flex:1;min-width:340px"><b>递交包 ${esc(p.id)}</b> ${badge(p.status)} <span class="badge">${esc(p.platform)}</span>
      <div class="meta">项目 ${esc(p.project_name || p.project_id)} · 清单 ${items.length} 项 · 指纹 ${esc(String(p.manifest_sha256 || '').slice(0, 16))}… · 门禁 ${checks.length - failed.length}/${checks.length} 通过</div>
      <div class="meta">确认凭据 ${esc(p.confirm_code || '—')}${p.confirmed_by ? ' · 确认人 ' + esc(p.confirmed_by) : ''}${p.receipt_id ? ' · 回执 ' + esc(p.receipt_id) : ''}</div>
      <div class="note">${esc(p.compliance_note || '')}</div>
      <details><summary class="meta" style="cursor:pointer;color:var(--brand)">查看清单与本地操作步骤 (${items.length + (p.checklist || []).length} 项)</summary>
        <div class="meta">清单：${items.map((i) => esc(i.name) + ' [' + esc(String(i.sha256).slice(0, 10)) + '…]').join(' · ') || '—'}</div>
        <div class="meta">操作指引：${(p.checklist || []).map((c, idx) => (idx + 1) + '. ' + esc(c)).join(' ｜ ')}</div>
      </details></div>
      <div class="act">${actions.join('')}</div></div>`;
  }).join('') : '<div class="empty">暂无递交包：检查门禁全绿后点击「生成递交包」</div>';
  const receipts = rows.flatMap((p) => p.receipts || []);
  document.getElementById('submissionReceiptsList').innerHTML = receipts.length ? receipts.map((r) => `
    <div class="row"><div class="main-info"><b>回执 ${esc(r.platform_receipt_no)}</b> ${badge(r.status)}
      <div class="meta">递交包 ${esc(r.packet_id)} · 回执单 ${esc(r.receipt_file)} · 指纹核对 ${esc(String(r.packet_manifest_sha256 || '').slice(0, 12))}… · 操作人 ${esc(r.operator_id)}</div>
      <div class="note">${esc(r.compliance_attestation)}</div></div>
      <div class="act">${r.status === 'registered' ? `<button data-rcpt-verify="${r.id}">复核归档</button>` : ''}</div></div>`).join('') : '<div class="empty">暂无递交回执</div>';
}

document.getElementById('checkReadiness').addEventListener('click', async () => {
  const pid = document.getElementById('fileProject').value;
  if (!pid) return toast('请先选择项目', true);
  try {
    const r = await api('GET', `/projects/${pid}/submission-readiness`);
    const stateHtml = r.submitted
      ? `<span class="badge ok">已递交${r.packet_status === 'archived' ? '并归档' : '（待回执/归档）'}</span>`
      : r.ready ? '<span class="badge ok">全绿 · 可递交</span>' : '<span class="badge err">未通过 · 禁止生成包</span>';
    document.getElementById('readinessBox').innerHTML = `<div class="row"><div class="main-info" style="flex:1;min-width:340px">
      <b>递交门禁检查 · ${esc(pid)}</b> ${stateHtml}
      <div class="meta">${r.checks.map((c) => `<span class="badge ${c.pass || (r.submitted && c.key === 'no_duplicate') ? 'ok' : 'err'}">${c.pass ? '✓' : (r.submitted && c.key === 'no_duplicate' ? '✓' : '✗')} ${esc(c.key)}</span>`).join(' ')}</div>
      ${r.submitted
    ? '<div class="note" style="color:var(--brand-3)">该项目已完成递交确认，门禁转为正向归档状态；无需重复生成递交包</div>'
    : r.checks.filter((c) => !c.pass).map((c) => `<div class="note" style="color:var(--red)">${esc(c.label)}：${esc(c.reason)}</div>`).join('')}
    </div></div>`;
    toast(r.submitted ? '该项目已递交/归档，无需重复递交' : r.ready ? '9 项门禁全绿，可生成递交包' : `门禁未全绿：${r.checks.filter((c) => !c.pass).length} 项待处理`, !r.ready && !r.submitted);
  } catch (e) { toast(e.message, true); }
});

document.getElementById('createPacket').addEventListener('click', async () => {
  const pid = document.getElementById('fileProject').value;
  if (!pid) return toast('请先选择项目', true);
  try {
    const p = await api('POST', '/submission-packets', { project_id: pid });
    toast(`递交包 ${p.id} 已生成：清单 ${p.items.length} 项，指纹 ${p.manifest_sha256.slice(0, 10)}…`);
    await refreshAll();
  } catch (e) { toast(e.message, true); }
});

document.getElementById('confirmPacket').addEventListener('click', async () => {
  const code = document.getElementById('packetConfirmCode').value.trim();
  if (!code) return toast('请填写逐项目二次确认凭据', true);
  const rows = await api('GET', '/submission-packets');
  const pid = document.getElementById('fileProject').value;
  const pkt = rows.find((p) => p.project_id === pid && p.status === 'ready');
  if (!pkt) return toast('当前项目无 ready 状态的递交包，请先检查门禁并生成包', true);
  try {
    await api('POST', `/submission-packets/${pkt.id}/confirm`, { confirm_code: code });
    document.getElementById('packetConfirmCode').value = '';
    toast('二次确认已留痕；请在本地插 KEY 完成签章递交后登记回执'); await refreshAll();
  } catch (e) { toast(e.message, true); }
});

document.getElementById('submissionPacketsList').addEventListener('click', async (e) => {
  const btnConfirm = e.target.closest('button[data-pkt-confirm]');
  if (btnConfirm) {
    const code = prompt('请输入逐项目二次确认凭据（须审批第 5 级通过，CA 介质不云端托管）：');
    if (code === null) return;
    try { await api('POST', `/submission-packets/${btnConfirm.dataset.pktConfirm}/confirm`, { confirm_code: code.trim() }); toast('二次确认已留痕'); await refreshAll(); }
    catch (err) { toast(err.message, true); }
    return;
  }
  const btnReceipt = e.target.closest('button[data-pkt-receipt]');
  if (btnReceipt) {
    const no = prompt('请输入合肥优质采平台递交回执编号：');
    if (no === null) return;
    const file = prompt('请输入回执单路径/文件名：');
    if (file === null) return;
    const manifest = prompt('可选：核对递交包清单指纹（留空自动匹配包内指纹）：');
    if (manifest === null) return;
    try {
      const body = { platform_receipt_no: no.trim(), receipt_file: file.trim() };
      if (manifest.trim()) body.packet_manifest_sha256 = manifest.trim();
      await api('POST', `/submission-packets/${btnReceipt.dataset.pktReceipt}/receipt`, body);
      toast('回执已登记并通过清单指纹校验'); await refreshAll();
    } catch (err) { toast(err.message, true); }
  }
});

document.getElementById('submissionReceiptsList').addEventListener('click', async (e) => {
  const b = e.target.closest('button[data-rcpt-verify]');
  if (!b) return;
  try {
    await api('POST', `/submission-receipts/${b.dataset.rcptVerify}/verify`, { decision: 'approve' });
    toast('回执复核通过并归档'); await refreshAll();
  } catch (err) { toast(err.message, true); }
});

// ---------- Phase 4 · 6.9 参数响应与偏离表 ----------
function fillProjectSelect(id) {
  const el = document.getElementById(id);
  if (!el) return;
  const rows = (window.__projectsCache || []);
  const prev = el.value;
  el.innerHTML = rows.map((p) => `<option value="${p.id}">${esc(p.name)}</option>`).join('');
  if (prev && rows.some((p) => p.id === prev)) el.value = prev;
  if (currentProject && rows.some((p) => p.id === currentProject)) el.value = currentProject;
}

async function loadParamResponses() {
  fillProjectSelect('respProject');
  const dt = document.getElementById('respFilterDev').value;
  const q = dt ? `?deviation_type=${encodeURIComponent(dt)}` : '';
  const [rows, matrix] = await Promise.all([
    api('GET', '/param-responses' + q), api('GET', '/response-matrix'),
  ]);
  const bd = matrix.by_deviation || {};
  document.getElementById('responseMatrixBox').innerHTML = `
    <div class="row"><div class="main-info"><b>参数响应与偏离汇总</b>
      <div class="meta">共 ${matrix.total} 项 · 已人工确认 ${matrix.confirmed} 项 ·
        完全响应 ${bd['完全响应'] || 0} / 正偏离 ${bd['正偏离'] || 0} / 负偏离 ${bd['负偏离'] || 0} /
        无偏离 ${bd['无偏离'] || 0} / 待确认 ${bd['待确认'] || 0}</div>
      <div class="note">告警 ${(matrix.warnings || []).length} 项（阻断 ${(matrix.blocking_warnings || []).length} 项）·
        导出许可：${matrix.can_export ? '允许' : '阻断'} · ${esc(matrix.note || '')}</div></div></div>`;
  document.getElementById('paramResponsesList').innerHTML = rows.length ? rows.map((r) => {
    const ws = (r.warnings || []).map((w) => `${w.level_label}:${w.message}`).join('；');
    return `<div class="row"><div class="main-info">
      <b>${esc(r.param_name || r.param_code || '未命名参数')}</b> ${badge(r.status)}
      <span class="badge">${esc(r.deviation_type || r.suggested_deviation || '待确认')}</span>
      <div class="meta">要求 ${esc(r.requirement || '-')} · 响应 ${esc(r.response_value ?? '-')}${esc(r.response_unit || '')} ·
        建议 ${esc(r.suggested_deviation || '-')} · 产品 ${esc(r.product || '-')} / 章节 ${esc(r.section || '-')} /
        评分项 ${esc(r.scoring_item || '-')} · 依据 ${esc((r.evidence_ref && r.evidence_ref.name) || '-')}</div>
      ${ws ? `<div class="note">告警：${esc(ws)}</div>` : ''}
      </div><div class="act">${r.status !== 'confirmed' ? `<button data-resp-confirm="${r.id}">人工确认</button>` : ''}</div></div>`;
  }).join('') : '<div class="empty">暂无参数响应：填写招标要求与响应值后新增</div>';
}

document.getElementById('addParamResponse').addEventListener('click', async () => {
  const body = {
    project_id: document.getElementById('respProject').value,
    param_code: document.getElementById('respCode').value.trim(),
    param_name: document.getElementById('respName').value.trim(),
    requirement: document.getElementById('respReq').value.trim(),
    response_value: document.getElementById('respValue').value.trim(),
    response_unit: document.getElementById('respUnit').value.trim(),
    product: document.getElementById('respProduct').value.trim(),
    section: document.getElementById('respSection').value.trim(),
    scoring_item: document.getElementById('respScoring').value.trim(),
    evidence_id: document.getElementById('respEvidence').value.trim() || undefined,
  };
  if (!body.project_id || !body.param_name) return toast('请选择项目并填写参数名称', true);
  try {
    const r = await api('POST', '/param-responses', body);
    toast(`已保存，系统建议偏离：${r.suggested_deviation}${r.has_blocking ? '（含阻断级告警）' : ''}`);
    ['respCode', 'respName', 'respReq', 'respValue', 'respUnit'].forEach((id) => document.getElementById(id).value = '');
    await refreshAll();
  } catch (e) { toast(e.message, true); }
});
document.getElementById('respFilterDev').addEventListener('change', loadParamResponses);
document.getElementById('paramResponsesList').addEventListener('click', async (e) => {
  const b = e.target.closest('button[data-resp-confirm]');
  if (!b) return;
  try {
    await api('POST', `/param-responses/${b.dataset.respConfirm}/confirm`, {});
    toast('偏离类型已人工确认'); await refreshAll();
  } catch (err) { toast(err.message, true); }
});

// ---------- Phase 4 · 6.12 导出前检查门禁与复核 ----------
async function loadCheckReports() {
  fillProjectSelect('checkProject');
  const [rows, gate] = await Promise.all([api('GET', '/check-reports'), api('GET', '/export-gate')]);
  document.getElementById('exportGateBox').innerHTML = `
    <div class="row"><div class="main-info"><b>导出门禁</b> ${gate.can_export ? '<span class="badge ok">允许导出</span>' : '<span class="badge err">禁止导出</span>'}
      <div class="note">${esc(gate.reason || '已通过检查并人工复核，可进入文件组装与导出')}</div></div></div>`;
  document.getElementById('checkReportsList').innerHTML = rows.length ? rows.map((r) => {
    const c = r.counts || {};
    const findings = (r.findings || []).slice(0, 8)
      .map((f) => `[${f.level_label}][${f.dimension}] ${f.message}`).join('；');
    return `<div class="row"><div class="main-info"><b>${esc(r.project_name || r.project_id)}</b> ${badge(r.status)}
      <div class="meta">阻断 ${c.blocking || 0} / 严重 ${c.major || 0} / 一般 ${c.minor || 0} / 提示 ${c.info || 0} ·
        指纹 ${esc(String(r.report_sha256 || '').slice(0, 12))}… ·
        ${r.review ? `复核 ${esc(r.review.decision)} by ${esc(r.review.reviewed_by)}` : '未复核'}</div>
      ${findings ? `<div class="note">${esc(findings)}${(r.findings || []).length > 8 ? ' …' : ''}</div>` : '<div class="note">未发现问题</div>'}
      </div><div class="act">${r.status !== 'rectifying' ? `<button data-chk-review="${r.id}" data-chk-decision="${r.can_export ? 'approve' : 'reject'}">${r.can_export ? '复核通过' : '驳回整改'}</button>` : ''}</div></div>`;
  }).join('') : '<div class="empty">暂无检查报告：选择项目后点击「执行导出前检查」</div>';
}

document.getElementById('runCheck').addEventListener('click', async () => {
  try {
    const r = await api('POST', '/check-reports', { project_id: document.getElementById('checkProject').value });
    toast(r.can_export ? '检查通过（待人工复核）' : `检查阻断：${r.counts.blocking} 项阻断级问题`, !r.can_export);
    await refreshAll();
  } catch (e) { toast(e.message, true); }
});
document.getElementById('checkReportsList').addEventListener('click', async (e) => {
  const b = e.target.closest('button[data-chk-review]');
  if (!b) return;
  try {
    await api('POST', `/check-reports/${b.dataset.chkReview}/review`, { decision: b.dataset.chkDecision });
    toast('复核结论已留痕'); await refreshAll();
  } catch (err) { toast(err.message, true); }
});

// ---------- Phase 4 · 6.11 文件组装与导出 ----------
async function loadAssembly() {
  fillProjectSelect('asmProject');
  const rows = await api('GET', '/export-packages');
  document.getElementById('exportPackagesList').innerHTML = rows.length ? rows.map((p) => {
    const gate = p.gate || {};
    const diff = p.diff_report || {};
    const st = p.stats || {};
    const ix = p.indexes || {};
    const actions = [];
    if (p.status === 'previewed') actions.push(`<button data-exp-export="${p.id}" data-can="${gate.can_export ? 1 : 0}">正式导出</button>`);
    if (p.status === 'exported') actions.push(`<button data-exp-archive="${p.id}">归档</button>`);
    if (p.status === 'exported' || p.status === 'archived') actions.push(`<button data-exp-manifest="${p.id}" class="sub">下载清单 JSON</button>`);
    const tree = (p.directory_tree || []).map((v) =>
      `<div class="meta">${esc(v.name)}：${(v.children || []).map((c) => esc(c.name)).join('、') || '—'}</div>`).join('');
    const diffs = (diff.warnings || []).slice(0, 6).map((w) =>
      `<div class="note" style="color:${w.level === 'blocking' ? 'var(--red)' : 'var(--amber)'}">[${esc(w.code)}] ${esc(w.message)}</div>`).join('');
    return `<div class="row"><div class="main-info" style="flex:1;min-width:340px">
      <b>组装包 ${esc(p.id)}</b> ${badge(p.status)}
      <span class="badge ${gate.can_export ? 'ok' : 'err'}">${gate.can_export ? '门禁放行' : '门禁阻断'}</span>
      <div class="meta">项目 ${esc(p.project_name || p.project_id)} · 节点 ${st.nodes ?? 0} · 章节 ${st.sections ?? 0} · 证据 ${st.evidence ?? 0} · 响应 ${st.responses ?? 0} · 指纹 ${esc(String(p.manifest_sha256 || '').slice(0, 14))}…</div>
      <div class="meta">${esc(gate.reason || (p.export_sha256 ? '导出摘要 ' + String(p.export_sha256).slice(0, 12) + '… · 确认凭据 ' + (p.confirm_code || '') : '预览快照，未正式导出'))}</div>
      <details><summary class="meta" style="cursor:pointer;color:var(--brand)">查看目录树、四类索引与差异报告</summary>
        ${tree}
        <div class="meta">目录 ${(ix.table_of_contents || []).length} · 附件 ${(ix.attachment_index || []).length} · 证据 ${(ix.evidence_index || []).length} · 响应清单 ${(ix.response_list || []).length} · 差异告警 ${diff.warning_count || 0}</div>
        ${diffs || '<div class="note">无差异告警</div>'}
      </details></div><div class="act">${actions.join('')}</div></div>`;
  }).join('') : '<div class="empty">暂无组装包：选择项目后点击「实时组装预览」或「生成组装包快照」</div>';
}

document.getElementById('previewAssembly').addEventListener('click', async () => {
  const pid = document.getElementById('asmProject').value;
  if (!pid) return toast('请先选择项目', true);
  try {
    const a = await api('GET', '/export-packages/preview?project_id=' + encodeURIComponent(pid));
    const tree = (a.directory_tree || []).map((v) =>
      `<div class="meta">${esc(v.name)}：${(v.children || []).map((c) => esc(c.name)).join('、') || '—'}</div>`).join('');
    const warns = (a.diff_report.warnings || []).map((w) =>
      `<div class="note" style="color:${w.level === 'blocking' ? 'var(--red)' : 'var(--amber)'}">[${esc(w.level_label || w.level)}][${esc(w.code)}] ${esc(w.message)}</div>`).join('');
    document.getElementById('assemblyPreviewBox').innerHTML = `
      <div class="row"><div class="main-info" style="flex:1;min-width:340px">
        <b>实时组装预览 · ${esc(a.project_name || pid)}</b>
        <span class="badge ${a.gate.can_export ? 'ok' : 'err'}">${a.gate.can_export ? '导出门禁已放行' : '导出门禁阻断'}</span>
        <div class="meta">节点 ${a.stats.nodes} · 章节 ${a.stats.sections} · 附件 ${a.stats.files} · 证据 ${a.stats.evidence} · 参数响应 ${a.stats.responses} · 冻结报价 ${a.stats.has_frozen_quote ? '有' : '无'}</div>
        <div class="meta">清单指纹 ${esc(a.manifest_sha256)}</div>
        ${tree}
        ${warns || '<div class="note">无差异告警</div>'}
        <div class="note">${esc(a.gate.reason || a.compliance_note)}</div>
      </div></div>`;
    toast(a.gate.can_export ? '组装预览完成，门禁已放行，可正式导出' : `组装预览完成，门禁阻断：${a.gate.reason}`, !a.gate.can_export);
  } catch (e) { toast(e.message, true); }
});

document.getElementById('buildAssembly').addEventListener('click', async () => {
  const pid = document.getElementById('asmProject').value;
  if (!pid) return toast('请先选择项目', true);
  try {
    const p = await api('POST', '/export-packages', { project_id: pid });
    toast(`组装包 ${p.id} 已生成（${p.stats.nodes} 节点，指纹 ${p.manifest_sha256.slice(0, 10)}…）`);
    await refreshAll();
  } catch (e) { toast(e.message, true); }
});

document.getElementById('exportPackagesList').addEventListener('click', async (e) => {
  const bExp = e.target.closest('button[data-exp-export]');
  if (bExp) {
    if (bExp.dataset.can !== '1') {
      toast('6.12 导出门禁未放行，禁止导出；请先整改阻断级问题并完成人工复核', true);
      return goTab('check');
    }
    const code = prompt('请输入授权人导出二次确认凭据（导出将写入不可篡改摘要与审计留痕）：');
    if (code === null || !code.trim()) return;
    try {
      const r = await api('POST', `/export-packages/${bExp.dataset.expExport}/export`, { confirm_code: code.trim() });
      toast(`正式导出完成：${r.export_sha256.slice(0, 12)}…（结构化清单，不含 CA 介质）`);
      await refreshAll();
    } catch (err) { toast(err.message, true); }
    return;
  }
  const bArch = e.target.closest('button[data-exp-archive]');
  if (bArch) {
    try { await api('POST', `/export-packages/${bArch.dataset.expArchive}/archive`, {}); toast('组装包已归档'); await refreshAll(); }
    catch (err) { toast(err.message, true); }
  }
});

// ---------- Phase 4 · 6.13 统计与管理驾驶舱 ----------
const STAGE_ZH = {
  draft: '草稿', pending_eval: '待评估', evaluating: '评估中', approved: '已立项',
  active: '已立项', preparing: '编制中', compiling: '编制中', pending_review: '待复核', rectifying: '整改中', pending_final: '待最终确认',
  frozen: '已冻结', exported: '已导出', submitted: '已递交', archived: '已归档', cancelled: '已取消',
};
async function loadMetrics() {
  const m = await api('GET', '/management-dashboard');
  const k = m.kpis;
  const stage = Object.entries(k.stage_distribution || {}).map(([s, n]) => `${STAGE_ZH[s] || s} ${n}`).join(' · ') || '无项目';
  const cards = [
    ['项目总数', k.project_count, stage, ''],
    ['逾期任务', k.overdue_tasks, `共 ${k.task_total} 项`, k.overdue_tasks ? 'alert' : ''],
    ['风险总数', k.risk_count, `高/阻断 ${k.high_risk_count} 项`, k.high_risk_count ? 'warn' : ''],
    ['解析成功率', k.parse_success_rate + '%', `共 ${k.parse_total} 个任务`, ''],
    ['要素确认率', k.element_confirm_rate + '%', `共 ${k.element_total} 项`, ''],
    ['知识引用率', k.citation_rate + '%', `引用章节 / ${k.section_total}`, ''],
    ['报价版本数', k.quote_version_count, `${k.quote_project_count} 个项目`, ''],
    ['导出成功率', k.export_success_rate + '%', `共 ${k.export_total} 包`, k.export_success_rate < 100 ? 'warn' : 'teal'],
    ['复盘问题数', k.retro_issue_count, '解析失败/高风险/阻断检查/争议响应/逾期', k.retro_issue_count ? 'warn' : ''],
    ['S 级商机', k.opportunity_s_count, `有效知识 ${k.knowledge_active}`, ''],
  ];
  document.getElementById('metricsKpis').innerHTML = cards.map(([l, v, s, cls]) =>
    `<div class="metric-card ${cls}"><div class="mv">${v}</div><div class="ml">${l}</div><div class="ms">${esc(s)}</div></div>`).join('');

  const R = m.reports;
  const progress = (R.project_progress || []).map((p) =>
    `<div class="row"><div class="main-info" style="flex:1;min-width:280px"><b>${esc(p.name)}</b> ${badge(p.status)}
      <div class="meta">文件 ${p.files} · 要素 ${p.confirmed_elements}/${p.elements} · 报价 ${p.quotes} · 章节 ${p.sections} · 审批 ${p.approval_steps}/5 · 检查 ${p.checks} · 导出 ${p.exports}</div>
      <div class="mini-bar"><i style="width:${p.readiness_percent}%"></i></div></div>
      <div class="badge ok">就绪度 ${p.readiness_percent}%</div></div>`).join('') || '<div class="empty">暂无项目</div>';
  const risks = (R.risk_ranking || []).slice(0, 12).map((r) =>
    `<div class="row"><div class="main-info"><span class="badge ${r.level === 'high' || r.level === 'blocking' ? 'err' : 'warn'}">#${r.rank} ${esc(r.level)}</span>
      <b>${esc(r.title)}</b><div class="meta">项目 ${esc(r.project_id)} · 状态 ${esc(r.status)}</div></div></div>`).join('') || '<div class="empty">暂无风险记录</div>';
  const expiry = (R.evidence_expiry || []).slice(0, 12).map((e) =>
    `<div class="row"><div class="main-info"><b>${esc(e.name)}</b>
      <span class="badge ${e.state === 'expired' ? 'err' : 'warn'}">${e.state === 'expired' ? '已过期' : '60天内到期'}</span>
      <div class="meta">${esc(e.table)} · 有效期 ${esc(e.valid_until)} · ${e.days_left < 0 ? '已逾期 ' + Math.abs(e.days_left) : '剩余 ' + e.days_left} 天 · 来源 ${esc(e.source_file || '—')}</div></div></div>`).join('') || '<div class="empty">无过期或临期证据</div>';
  const trend = (R.quote_trend || []).map((t) =>
    `<div class="row"><div class="main-info"><b>项目 ${esc(t.project_id)}</b> <span class="badge">${t.versions} 版</span>
      <div class="meta">首次 ¥${t.first_total} → 末次 ¥${t.last_total} · 变动 ${t.change_rate}% · 区间 ¥${t.min_total}~¥${t.max_total} · 冻结价 ${t.frozen_total == null ? '未冻结' : '¥' + t.frozen_total} · 公式 ${esc((t.formula_versions || []).join('、'))}</div></div></div>`).join('') || '<div class="empty">暂无报价版本</div>';
  const audit = (R.audit_activity || []).map((a) =>
    `<span class="badge">${esc(a.action)} × ${a.count}</span>`).join(' ');
  document.getElementById('metricsReports').innerHTML = `
    <div class="report-hd"><b>项目进度表</b><span class="hd-sub">READINESS</span></div>${progress}
    <div class="report-hd"><b>风险排行</b><span class="hd-sub">RISK RANKING</span></div>${risks}
    <div class="report-hd"><b>证据过期表</b><span class="hd-sub">EVIDENCE EXPIRY</span></div>${expiry}
    <div class="report-hd"><b>报价变动分析</b><span class="hd-sub">QUOTE TREND</span></div>${trend}
    <div class="report-hd"><b>审计活跃度</b><span class="hd-sub">AUDIT ACTIVITY</span></div>
    <div class="row"><div class="main-info">${audit || '<span class="note">暂无审计记录</span>'}</div></div>`;
}
document.getElementById('refreshMetrics').addEventListener('click', () =>
  loadMetrics().catch((e) => toast(e.message, true)));

// ---------- 科技化便捷交互：待办首屏默认展开 / 命令面板 / 主题 / 分组折叠 ----------
(function initTechUI() {
  // 常用待办：默认首屏展开，可折叠并记住选择
  const todoWrap = document.getElementById('todoWrap');
  const todoToggle = document.getElementById('todoToggle');
  const applyTodo = (expanded) => {
    todoWrap.classList.toggle('expanded', expanded);
    todoToggle.textContent = expanded ? '▾ 收起待办' : '▸ 展开待办';
    todoToggle.dataset.expanded = expanded ? '1' : '0';
  };
  applyTodo(localStorage.getItem('abs.todo.expanded') !== '0');
  todoToggle.addEventListener('click', () => {
    const next = todoToggle.dataset.expanded !== '1';
    applyTodo(next);
    localStorage.setItem('abs.todo.expanded', next ? '1' : '0');
  });
  document.getElementById('homeRefresh').addEventListener('click', () =>
    loadDashboard().then(() => toast('待办与指标已刷新')).catch((e) => toast(e.message, true)));

  // 主题切换：默认清新浅色，深色为备选
  const themeBtn = document.getElementById('themeBtn');
  const normTheme = (t) => (t === 'tech' ? 'dark' : t === 'dark' ? 'dark' : 'light');
  const applyTheme = (t) => {
    document.documentElement.dataset.theme = t;
    themeBtn.textContent = t === 'dark' ? '◐ 浅色' : '◐ 深色';
  };
  applyTheme(normTheme(localStorage.getItem('abs.theme')));
  themeBtn.addEventListener('click', () => {
    const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    applyTheme(next);
    localStorage.setItem('abs.theme', next);
  });

  // 全局命令面板（Ctrl+K / 点击直达按钮）
  const overlay = document.getElementById('cmdOverlay');
  const input = document.getElementById('cmdInput');
  const list = document.getElementById('cmdList');
  // 面板命令即功能索引项，直接标注所属阶段
  const CMDS = [
    ...MODULES.map((m) => ({ label: m.label, group: m.group, icon: m.icon, nav: m.nav })),
    { label: '返回工作台', group: '动作', icon: '⌂', action: () => goTab('home') },
    { label: '收藏 / 取消收藏当前模块', group: '动作', icon: '★', action: () => toggleFav(currentTab === 'home' ? 'metrics' : currentTab) },
    { label: '刷新全部数据', group: '动作', icon: '↻', action: () => refreshAll() },
    { label: '切换深色 / 浅色模式', group: '动作', icon: '◐', action: () => themeBtn.click() },
    { label: '展开 / 收起常用待办', group: '动作', icon: '▾', action: () => todoToggle.click() },
  ];
  let filtered = CMDS, sel = 0;
  const renderCmd = () => {
    list.innerHTML = filtered.length ? filtered.map((c, i) =>
      `<div class="cmd-item ${i === sel ? 'sel' : ''}" data-i="${i}"><span class="ci">${c.icon}</span>` +
      `${esc(c.label)}<span class="cg">${esc(c.group)}</span></div>`).join('')
      : '<div class="empty">无匹配功能</div>';
  };
  const openCmd = () => {
    overlay.hidden = false; input.value = ''; filtered = CMDS; sel = 0; renderCmd();
    setTimeout(() => input.focus(), 20);
  };
  const closeCmd = () => { overlay.hidden = true; };
  const exec = (c) => {
    closeCmd();
    if (c.nav) goTab(c.nav);
    else if (c.action) c.action();
  };
  input.addEventListener('input', () => {
    const q = input.value.trim().toLowerCase();
    filtered = q ? CMDS.filter((c) => (c.label + ' ' + c.group + ' ' + (c.nav || '')).toLowerCase().includes(q)) : CMDS;
    sel = 0; renderCmd();
  });
  list.addEventListener('click', (e) => {
    const it = e.target.closest('.cmd-item');
    if (it) exec(filtered[Number(it.dataset.i)]);
  });
  overlay.addEventListener('click', (e) => { if (e.target === overlay) closeCmd(); });
  document.getElementById('cmdBtn').addEventListener('click', openCmd);
  const sideSearch = document.getElementById('sideSearchBtn');
  if (sideSearch) sideSearch.addEventListener('click', openCmd);
  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); overlay.hidden ? openCmd() : closeCmd(); return; }
    if (overlay.hidden) return;
    if (e.key === 'Escape') { closeCmd(); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); sel = Math.min(sel + 1, filtered.length - 1); renderCmd(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); sel = Math.max(sel - 1, 0); renderCmd(); }
    else if (e.key === 'Enter' && filtered[sel]) { e.preventDefault(); exec(filtered[sel]); }
  });
})();

document.getElementById('refreshAudit').addEventListener('click', loadAudit);

// ---------- Phase 5 交互：立即采集 / 简报刷新 / 规则 / 甄选决议 / 定时展示 ----------
document.getElementById('triggerHarvest').addEventListener('click', async () => {
  try {
    const r = await api('POST', '/crawl-runs/trigger', { date: selectedBriefDate() });
    const total = r.runs.reduce((s, x) => s + (x.new_count || 0), 0);
    toast(`采集完成：${r.date} · ${r.runs.length} 条规则 · 新入库 ${total} 条`);
    await refreshAll();
  } catch (e) { toast(e.message, true); }
});
document.getElementById('refreshHarvest').addEventListener('click', () =>
  loadHarvest().catch((e) => toast(e.message, true)));
document.getElementById('briefDate').addEventListener('change', () =>
  loadHarvest().catch((e) => toast(e.message, true)));
document.getElementById('refreshFea').addEventListener('click', () =>
  loadHarvest().catch((e) => toast(e.message, true)));

document.getElementById('addCrawlRule').addEventListener('click', async () => {
  const list = (id) => document.getElementById(id).value.split(/[,，]/).map((x) => x.trim()).filter(Boolean);
  const name = document.getElementById('ruleName').value.trim();
  if (!name) return toast('请输入规则名称', true);
  const body = {
    name, regions: list('ruleRegions'), categories: list('ruleCategories'),
    platforms: list('rulePlatforms'), schedule_time: document.getElementById('ruleTime').value.trim() || '08:30',
    conditions: {
      min_score: Number(document.getElementById('ruleMinScore').value) || 65,
      min_budget: Number(document.getElementById('ruleMinBudget').value) || 0,
      min_days_to_deadline: Number(document.getElementById('ruleMinDays').value) || 3,
      max_tier: 2,
    },
  };
  try {
    await api('POST', '/crawl-rules', body);
    document.getElementById('ruleName').value = '';
    toast('采集规则已创建');
    await loadHarvest();
  } catch (e) { toast(e.message, true); }
});

document.getElementById('crawlRuleBox').addEventListener('click', async (e) => {
  const b = e.target.closest('button[data-ruletoggle]');
  if (!b) return;
  try {
    await api('POST', `/crawl-rules/${b.dataset.ruletoggle}/toggle`, { enabled: b.dataset.enabled === 'true' });
    toast(b.dataset.enabled === 'true' ? '规则已启用' : '规则已停用');
    await loadHarvest();
  } catch (err) { toast(err.message, true); }
});

document.getElementById('feasibilityBox').addEventListener('click', async (e) => {
  const dec = e.target.closest('button[data-feadecision]');
  const again = e.target.closest('button[data-feaagain]');
  try {
    if (dec) {
      await api('POST', `/feasibility-checks/${dec.dataset.id}/confirm`, { decision: dec.dataset.feadecision });
      toast(dec.dataset.feadecision === 'participate' ? '已记录人工决议：参与' : '已记录人工决议：放弃');
      await loadHarvest();
    } else if (again) {
      await api('POST', '/feasibility-checks', { opportunity_id: again.dataset.feaagain, rule_id: again.dataset.rule });
      toast('已按当前条件重新甄选');
      await loadHarvest();
    }
  } catch (err) { toast(err.message, true); }
});

// 定时展示：每 60 秒自动刷新首屏简报摘要与简报面板（不打扰其它面板）
setInterval(() => { loadHarvest().catch(() => {}); }, 60000);

renderIndexTabs();
renderLauncher(null);
refreshAll();
