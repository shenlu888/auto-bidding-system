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

// ---------- 侧栏导航与直达交互 ----------
const NAV_LABELS = {
  home: '总览与待办', radar: '商机雷达', decision: '决策依据', projects: '项目管理',
  files: '文件中心', parse: '解析任务', elements: '招标要素', company: '公司资料库',
  knowledge: '企业知识库', estimate: '报价测算器', quotes: '报价中心', compile: '智能编制',
  approval: '人工审批', response: '参数响应与偏离', check: '导出前检查',
  delivery: 'CA 递交与开标', audit: '审计日志',
};

function goTab(tab, focusId) {
  const btn = document.querySelector(`#sideNav button[data-nav="${tab}"]`);
  if (!btn) return;
  document.querySelectorAll('#sideNav button').forEach((x) => x.classList.toggle('active', x === btn));
  document.querySelectorAll('.panel').forEach((p) => p.classList.toggle('active', p.id === 'panel-' + tab));
  document.getElementById('crumb').textContent = NAV_LABELS[tab] || btn.textContent.trim();
  if (window.innerWidth <= 720) document.getElementById('app').classList.add('collapsed');
  if (focusId) setTimeout(() => {
    const el = document.getElementById(focusId);
    if (el) el.focus();
  }, 60);
}

function syncProjectSelects(pid) {
  if (!pid) return;
  ['globalProject', 'fileProject', 'respProject', 'checkProject'].forEach((id) => {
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
  const kpis = [
    ['项目', d.projects, 'projects'], ['文件', d.files, 'files'],
    ['待确认要素', d.elements_pending, 'elements', d.elements_pending ? 'warn' : ''],
    ['报价单', d.quotes, 'quotes'], ['商机', d.opportunities, 'radar'],
    ['递交包', d.submission_packets, 'delivery'],
    ['参数阻断', d.param_blocking, 'response', d.param_blocking ? 'alert' : ''],
    ['检查报告', d.check_reports, 'check'],
  ];
  document.getElementById('kpis').innerHTML = kpis.map(([l, n, go, cls]) =>
    `<div class="kpi ${cls || ''}" data-go="${go}" title="点击进入${NAV_LABELS[go] || ''}"><div class="n">${n}</div><div class="l">${l}</div></div>`).join('');

  const todos = [
    ['待确认招标要素', d.elements_pending, 'elements', 'amber', '人工确认'],
    ['解析失败任务', d.parse_tasks.failed, 'parse', 'red', '重试解析'],
    ['解析待办任务', d.parse_tasks.pending, 'parse', 'teal', '查看进度'],
    ['参数阻断级告警', d.param_blocking, 'response', 'red', '整改确认'],
    ['导出前检查报告', d.check_reports, 'check', 'amber', '复核处理'],
    ['CA 递交包', d.submission_packets, 'delivery', 'teal', '递交归档'],
    ['S 级商机', d.opportunities_s, 'radar', '', '评估跟进'],
  ];
  document.getElementById('todoBox').innerHTML = todos.map(([t, n, go, dot, act]) =>
    `<div class="todo-item ${n ? '' : 'zero'}" data-go="${go}"><span class="dot ${dot}"></span>` +
    `<span class="t">${t}</span><span class="num">${n} 项</span><span class="note">${act}</span><span class="arrow">›</span></div>`).join('');

  const quicks = [
    ['＋', '新建项目', 'projects', 'newProjectName'],
    ['◎', '采集商机评分', 'radar', 'oppTitle'],
    ['∑', '商务报价测算', 'estimate', 'estName'],
    ['✎', '生成章节草稿', 'compile', 'chapterTitle'],
    ['⛨', '执行导出前检查', 'check'],
    ['➤', '检查递交门禁', 'delivery', null, 'checkReadiness'],
    ['✓', '人工审批流', 'approval'],
    ['▤', '参数响应录入', 'response', 'respName'],
  ];
  document.getElementById('quickBox').innerHTML = quicks.map(([qi, label, go, focus, act]) =>
    `<button class="quick-btn" data-go="${go}" ${focus ? `data-focus="${focus}"` : ''} ${act ? `data-act="${act}"` : ''}><span class="qi">${qi}</span>${label}</button>`).join('');

  const pipe = [
    ['01', '商机准入', '雷达采集 · 评分分级', 'radar'],
    ['02', '项目资料', '文件 · 解析 · 招标要素', 'projects'],
    ['03', '报价决策', '测算 · 决策依据卡片', 'estimate'],
    ['04', '编制审批', '章节编制 · 5 级审批', 'compile'],
    ['05', '参数门禁', '偏离表 · 导出前检查', 'response'],
    ['06', '递交开标', 'CA 递交 · 唱标对照', 'delivery'],
  ];
  document.getElementById('pipelineBox').innerHTML = pipe.map(([idx, nm, ds, go]) =>
    `<div class="pipe-step" data-go="${go}"><div class="idx">STAGE ${idx}</div><div class="nm">${nm}</div><div class="ds">${ds}</div></div>`).join('');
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

async function refreshAll() {
  const tasks = [loadDashboard, loadProjects, loadFiles, loadParse, loadElements, loadQuotes,
    loadEstimates, loadKnowledge, loadOpportunities, loadCompany, loadSections, loadApprovals,
    loadDelivery, loadSubmissionPackets, loadParamResponses, loadCheckReports, loadAudit];
  for (const fn of tasks) {
    try { await fn(); } catch (e) { toast(`${fn.name}: ${e.message}`, true); }
  }
}

document.getElementById('actor').addEventListener('change', (e) => {
  [actorId, actorRole] = e.target.value.split('|');
  refreshAll();
});

document.getElementById('sideNav').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-nav]');
  if (b) goTab(b.dataset.nav);
});

document.querySelector('main').addEventListener('click', (e) => {
  const el = e.target.closest('[data-go]');
  if (!el) return;
  goTab(el.dataset.go, el.dataset.focus || undefined);
  if (el.dataset.act === 'checkReadiness') {
    setTimeout(() => document.getElementById('checkReadiness').click(), 80);
  }
});

document.getElementById('toggleSide').addEventListener('click', () => {
  document.getElementById('app').classList.toggle('collapsed');
});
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
document.getElementById('genSection').addEventListener('click', async () => {
  const chapter = document.getElementById('chapterTitle').value.trim();
  const project_id = document.getElementById('fileProject').value;
  if (!chapter || !project_id) return toast('请选择项目并填写章节名', true);
  try {
    const s = await api('POST', '/sections/generate', { project_id, chapter, mode: document.getElementById('compileMode').value });
    document.getElementById('chapterTitle').value = '';
    toast(`章节已生成：${s.generation_status}（引用 ${s.citations.length} 条）`); await refreshAll();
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
async function loadEstimates() {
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
    document.getElementById('readinessBox').innerHTML = `<div class="row"><div class="main-info" style="flex:1;min-width:340px">
      <b>递交门禁检查 · ${esc(pid)}</b> <span class="badge ${r.ready ? 'ok' : 'err'}">${r.ready ? '全绿 · 可递交' : '未通过 · 禁止生成包'}</span>
      <div class="meta">${r.checks.map((c) => `<span class="badge ${c.pass ? 'ok' : 'err'}">${c.pass ? '✓' : '✗'} ${esc(c.key)}</span>`).join(' ')}</div>
      ${r.checks.filter((c) => !c.pass).map((c) => `<div class="note" style="color:var(--red)">${esc(c.label)}：${esc(c.reason)}</div>`).join('')}
    </div></div>`;
    toast(r.ready ? '7 项门禁全绿，可生成递交包' : `门禁未全绿：${r.checks.filter((c) => !c.pass).length} 项待处理`, !r.ready);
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

document.getElementById('refreshAudit').addEventListener('click', loadAudit);
refreshAll();
