'use strict';

/**
 * 站点适配器注册表（Iteration 7 · P0-A1）。
 *
 * 只解析公开页面上的结构化字段，不绕过 401/403/验证码、不携带登录态。
 * 每个适配器声明：id / hosts / supports_list / parse(html, { url }) → notices[]。
 * 未命中适配器时回落到通用解析（crawler.parsePublicNotices）。
 */

function decodeEntities(s) {
  return String(s == null ? '' : s)
    .replace(/&nbsp;/gi, ' ').replace(/&ldquo;/gi, '“').replace(/&rdquo;/gi, '”')
    .replace(/&amp;/gi, '&').replace(/&lt;/gi, '<').replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"').replace(/&#39;/g, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)));
}

function stripTags(s) {
  return decodeEntities(String(s).replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
}

function toNumber(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (v == null) return null;
  let s = String(v).replace(/[¥￥,\s元]/g, '');
  const wan = /万$/.test(s);
  if (wan) s = s.replace(/万$/, '');
  const n = Number(s);
  if (!Number.isFinite(n)) return null;
  return wan ? n * 10000 : n;
}

function attrOf(tag, name) {
  const m = new RegExp(`\\b${name}\\s*=\\s*["']([^"']*)["']`, 'i').exec(tag);
  return m ? decodeEntities(m[1]).trim() : null;
}

function hiddenInput(html, id) {
  const re = new RegExp(`<input\\b[^>]*\\bid\\s*=\\s*["']${id}["'][^>]*>`, 'i');
  const m = re.exec(html);
  if (m) return attrOf(m[0], 'value');
  const loose = new RegExp(`<input\\b[^>]*\\bvalue\\s*=\\s*["']([^"']*)["'][^>]*\\bid\\s*=\\s*["']${id}["'][^>]*>`, 'i').exec(html);
  return loose ? decodeEntities(loose[1]).trim() : null;
}

/** 解析合肥公共资源交易网（EpointWebBuilder）公告详情页 */
function parseHefeiDetail(html, { url = '' } = {}) {
  const text = String(html || '');
  if (!text || !/ewb-info-main|进场交易中心|项目编号/.test(text)) return [];

  // 1) 标题：隐藏域 title 优先，其次 <h1> / <title>
  let title = hiddenInput(text, 'title');
  if (!title) {
    const h1 = /<h1[^>]*>([\s\S]*?)<\/h1>/i.exec(text);
    if (h1) title = stripTags(h1[1]);
  }
  if (!title) {
    const t = /<title>([\s\S]*?)<\/title>/i.exec(text);
    if (t) title = stripTags(t[1]).split('_全国公共资源交易平台')[0];
  }
  if (!title) return [];

  // 2) 字段表（项目名称/项目编号/交易方式/预算/开标时间/交易中心/提疑截止…）
  const fields = {};
  const start = text.search(/ewb-info-main/i);
  if (start >= 0) {
    const tableMatch = /<table[\s\S]*?<\/table>/i.exec(text.slice(start));
    if (tableMatch) {
      const trRe = /<tr\b[\s\S]*?<\/tr>/gi;
      let tr;
      while ((tr = trRe.exec(tableMatch[0]))) {
        const cells = [];
        const tdRe = /<t[dh]\b[^>]*>([\s\S]*?)<\/t[dh]>/gi;
        let td;
        while ((td = tdRe.exec(tr[0]))) cells.push(stripTags(td[1]));
        if (cells.length >= 2) {
          for (let i = 0; i + 1 < cells.length; i += 2) {
            const k = cells[i].replace(/[（(].*?[)）]/g, '').trim();
            if (k) fields[k] = cells[i + 1];
          }
        } else if (cells.length === 1 && /：|:/.test(cells[0])) {
          const [k, ...rest] = cells[0].split(/[：:]/);
          if (k.trim()) fields[k.trim()] = rest.join(':').trim();
        }
      }
    }
  }
  const pickField = (...names) => {
    for (const n of names) {
      for (const [k, v] of Object.entries(fields)) {
        if (k === n || k.includes(n)) return v;
      }
    }
    return null;
  };

  // 3) 附件（官方下载链接）
  const attachments = [];
  const aRe = /<a\b[^>]*class\s*=\s*["'][^"']*ewb-enclosure[^"']*["'][^>]*>([\s\S]*?)<\/a>/gi;
  let am;
  while ((am = aRe.exec(text))) {
    const tag = am[0].slice(0, am[0].indexOf('>') + 1);
    const href = attrOf(tag, 'href');
    if (!href) continue;
    let abs = href;
    try { abs = new URL(href, url || 'https://ggzy.hefei.gov.cn/').toString(); } catch (_) { /* 保留原始 href */ }
    const name = attrOf(tag, 'title') || stripTags(am[1]) || href;
    if (!attachments.some((a) => a.url === abs)) attachments.push({ name, url: abs, type: /\.pdf($|\?)/i.test(name) ? 'pdf' : null });
  }

  // 4) 补疑/澄清页签：按 澄清文件 日期隐藏域定位
  const addenda = [];
  const addRe = /<input\b[^>]*class\s*=\s*["'][^"']*infodate[^"']*["'][^>]*>/gi;
  let add;
  while ((add = addRe.exec(text))) {
    const publishedAt = attrOf(add[0], 'value');
    if (!publishedAt) continue;
    const chunk = text.slice(addRe.lastIndex, addRe.lastIndex + 12000);
    const bodyStart = chunk.search(/ewb-info-main/i);
    if (bodyStart < 0) continue;
    const rawBody = chunk.slice(bodyStart).replace(/^[^>]*>/, '');
    const endIdx = rawBody.search(/<\!--endprint-->|<\/div>\s*<\/div>\s*<(?:input|div)[^>]*class\s*=\s*["'][^"']*infodate/i);
    const bodyHtml = endIdx > 0 ? rawBody.slice(0, endIdx) : rawBody.slice(0, 6000);
    const plain = stripTags(bodyHtml);
    if (!/补疑|澄清|变更|更正|答疑/.test(plain)) continue;
    const kind = /补疑|答疑/.test(plain) ? 'addendum' : 'clarification';
    const noMatch = /(补疑|更正|变更|澄清)\s*(\d+)/.exec(plain);
    addenda.push({
      type: kind,
      seq: noMatch ? Number(noMatch[2]) : addenda.length + 1,
      title: noMatch ? `${noMatch[1]}${noMatch[2]}` : (kind === 'addendum' ? '补疑' : '澄清'),
      published_at: publishedAt,
      excerpt: plain.slice(0, 600),
    });
  }

  const center = pickField('进场交易中心', '交易中心') || '';
  const region = /合肥/.test(center) ? '安徽合肥' : (center || '安徽合肥');
  const publishRaw = hiddenInput(text, 'infodate');
  const openingRaw = pickField('开标时间', '开标日期');
  const deadline = openingRaw && /\d{4}-\d{2}-\d{2}/.test(openingRaw)
    ? openingRaw.match(/\d{4}-\d{2}-\d{2}/)[0] : null;
  const projectName = pickField('项目名称') || title.replace(/竞争性磋商公告|招标公告|公开招标公告|采购公告|公告$/g, '').trim();

  return [{
    title,
    project_name: projectName,
    notice_no: pickField('项目编号', '招标编号', '采购编号') || hiddenInput(text, 'infoguid') || null,
    platform: center || '安徽合肥公共资源交易中心',
    region,
    procurement_method: pickField('交易方式', '采购方式') || '',
    eval_method: pickField('评审办法', '评标办法') || '',
    budget: toNumber(pickField('项目预算', '预算金额', '控制价', '最高限价')),
    deadline,
    publish_date: publishRaw ? String(publishRaw).slice(0, 10) : null,
    source_url: url || null,
    notice_type: /补疑|更正|澄清/.test(title) ? 'addendum' : 'tender',
    project_category: [pickField('项目分类'), pickField('项目类别')].filter(Boolean).join(' / ') || null,
    tenderer: pickField('申请人', '采购人', '招标人') || null,
    agency: pickField('招标代理', '代理机构') || null,
    contact: {
      name: pickField('代理联系人', '联系人') || null,
      phone: pickField('代理联系电话', '联系电话') || null,
    },
    qualification_method: pickField('资格审查方式') || null,
    joint_bid_allowed: pickField('是否允许联合体') || null,
    question_deadline: pickField('提疑截止时间', '质疑截止时间') || null,
    opening_time: openingRaw || null,
    opening_place: pickField('开标地点') || null,
    supervisor: pickField('监管部门') || null,
    attachments,
    addenda,
    timeline: [
      ...(publishRaw ? [{ type: 'publish', at: publishRaw }] : []),
      ...(openingRaw ? [{ type: 'opening', at: openingRaw }] : []),
      ...addenda.map((a) => ({ type: a.type, at: a.published_at, title: a.title })),
    ],
    raw_fields: fields,
    site_adapter: 'hefei-ggzy',
    parse_confidence: title && pickField('项目编号') && fields['项目名称'] ? 0.95 : 0.6,
  }];
}

const SITE_ADAPTERS = Object.freeze([{
  id: 'hefei-ggzy',
  name: '合肥公共资源交易网（全国公共资源交易平台 安徽省·合肥市）',
  hosts: ['ggzy.hefei.gov.cn'],
  supports_list: false,
  list_note: '目录列表页对非浏览器请求返回 403；按合规红线不绕过，仅支持公开详情页（announcement detail URL）与后续官方数据接口',
  parse(html, opts) { return parseHefeiDetail(html, opts); },
}]);

function selectSiteAdapter(url, explicitId) {
  if (explicitId) return SITE_ADAPTERS.find((a) => a.id === explicitId) || null;
  let host = '';
  try { host = new URL(String(url || '')).hostname.toLowerCase(); } catch (_) { return null; }
  if (!host) return null;
  return SITE_ADAPTERS.find((a) => (a.hosts || []).some((h) => host === h || host.endsWith('.' + h))) || null;
}

module.exports = { SITE_ADAPTERS, selectSiteAdapter, parseHefeiDetail, stripTags };
