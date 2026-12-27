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
    ['报价单', d.quotes], ['商机', d.opportunities], ['S级商机', d.opportunities_s], ['公司资料', d.company_active],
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
  try {
    await loadDashboard(); await loadProjects(); await loadFiles();
    await loadParse(); await loadElements(); await loadQuotes();
    await loadKnowledge(); await loadOpportunities(); await loadCompany();
    await loadSections(); await loadApprovals(); await loadAudit();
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

document.getElementById('refreshAudit').addEventListener('click', loadAudit);
refreshAll();
