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

/** 把 HTML 片段转成按块切分的纯文本行，便于字段抽取 */
function htmlToLines(html) {
  const text = String(html || '')
    .replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<(p|div|br|h[1-6]|li|tr|td|th)\b[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ');
  return decodeEntities(text).split('\n').map((x) => x.replace(/\s+/g, ' ').trim()).filter(Boolean);
}

/** 从若干行里按「键：值」取值（只取第一个命中） */
function lineField(lines, keys, { maxLen = 120 } = {}) {
  for (const ln of lines) {
    for (const k of keys) {
      const re = new RegExp(`(?:^|[\\d.、\\s])${k}\\s*[：:]\\s*(.+)$`);
      const m = re.exec(ln);
      if (m) {
        const v = m[1].trim().slice(0, maxLen);
        if (v) return v;
      }
    }
  }
  return null;
}

/** 取「小节标题下一行的 名称：xxx」形式（如 1.采购人信息 / 名称：xxx） */
function sectionNameField(lines, headerRe) {
  for (let i = 0; i < lines.length; i++) {
    if (!headerRe.test(lines[i])) continue;
    for (let j = i + 1; j < Math.min(lines.length, i + 4); j++) {
      const m = /^名称\s*[：:]\s*(.+)$/.exec(lines[j]);
      if (m) return m[1].trim();
      if (/^\d+[.、]/.test(lines[j])) break;
    }
  }
  return null;
}

/** 金额文本（99.04万元 / 1,200,000元）转为元 */
function moneyOf(text) {
  if (!text) return null;
  const m = /([\d,]+(?:\.\d+)?)\s*(万元|万|元)/.exec(String(text).replace(/\s+/g, ''));
  if (!m) return null;
  const n = Number(m[1].replace(/,/g, ''));
  if (!Number.isFinite(n)) return null;
  return /万/.test(m[2]) ? Math.round(n * 10000 * 100) / 100 : n;
}

/** 优先取「项目联系人 / 项目联系方式」小节里的电话，避免误取采购人总机 */
function contactPhoneField(lines) {
  for (let i = 0; i < lines.length; i++) {
    if (/^(?:项目)?联系人\s*[：:]/.test(lines[i]) || /项目联系方式/.test(lines[i])) {
      for (let j = i; j < Math.min(lines.length, i + 3); j++) {
        const m = /(?:电话|联系电话|联系方式|手机)\s*[：:]\s*(.+)$/.exec(lines[j]);
        if (m) return m[1].trim().slice(0, 60);
      }
    }
  }
  return lineField(lines, ['联系电话', '联系方式', '电话'], { maxLen: 60 });
}

/** 在含截止/开标语义的行及其后 3 行内找 YYYY-MM-DD */
function findDeadline(lines) {
  const pick = (s) => {
    // Word 导出的公告常把数字拆到多个 span，去标签后会出现「202 7 年 01 月」，这里先压掉数字间空白
    const flat = String(s).replace(/(\d)\s+(?=\d)/g, '$1');
    const m = /(\d{4})\s*[年/\-.]\s*(\d{1,2})\s*[月/\-.]\s*(\d{1,2})/.exec(flat);
    if (!m) return null;
    return `${m[1]}-${String(m[2]).padStart(2, '0')}-${String(m[3]).padStart(2, '0')}`;
  };
  const rank = [
    /(?:投标|响应|申请|递交|提交)[^，。；]{0,12}截止时间/,
    /截止时间|截止日期/,
    /开标时间|开启时间/,
  ];
  for (const re of rank) {
    for (let i = 0; i < lines.length; i++) {
      if (!re.test(lines[i])) continue;
      // 排除「获取/领取/下载时间」这类起始日，避免把开始时间当截止时间
      if (/获取时间|领取|下载时间|报名时间/.test(lines[i]) && !/开标/.test(lines[i])) continue;
      const kw = /截止时间|截止日期|开标时间|开启时间/.exec(lines[i]);
      if (kw) {
        const after = pick(lines[i].slice(kw.index));
        if (after) return after;
      }
      for (let j = i + 1; j < Math.min(lines.length, i + 4); j++) {
        const d = pick(lines[j]);
        if (d) return d;
        if (/^[一二三四五六七八九十]+、|^附|^第/.test(lines[j])) break;
      }
    }
  }
  return null;
}

/**
 * 解析安徽省公共资源交易平台列表页（服务端渲染，region=340100 为合肥市）。
 * 返回列表级条目；详情字段由详情片段接口补全。
 */
function parseAhList(html, { url = '' } = {}) {
  const text = String(html || '');
  const out = [];
  const itemRe = /<li\b[^>]*class\s*=\s*["'][^"']*list-item[^"']*["'][^>]*>([\s\S]*?)<\/li>/gi;
  let m;
  while ((m = itemRe.exec(text))) {
    const block = m[1];
    const hrefMatch = /<a\b[^>]*href\s*=\s*["']([^"']+)["']/i.exec(block);
    if (!hrefMatch) continue;
    const href = decodeEntities(hrefMatch[1]);
    const areaRaw = stripTags((/class\s*=\s*["'][^"']*\barea\b[^"']*["'][^>]*>([\s\S]*?)<\/span>/i.exec(block) || [])[1] || '');
    const titleAttr = /class\s*=\s*["'][^"']*\btitle\b[^"']*["'][^>]*\btitle\s*=\s*["']([^"']+)["']/i.exec(block);
    const titleSpan = stripTags((/class\s*=\s*["'][^"']*\btitle\b[^"']*["'][^>]*>([\s\S]*?)<\/span>/i.exec(block) || [])[1] || '');
    const title = decodeEntities(titleAttr ? titleAttr[1] : titleSpan).trim();
    if (!title) continue;
    const dateRaw = stripTags((/class\s*=\s*["'][^"']*\bdate\b[^"']*["'][^>]*>([\s\S]*?)<\/span>/i.exec(block) || [])[1] || '');
    const publishDate = /\d{4}-\d{2}-\d{2}/.test(dateRaw) ? dateRaw.match(/\d{4}-\d{2}-\d{2}/)[0] : null;
    const label = (/【([^】]+)】/.exec(areaRaw) || [])[1] || '';
    const seg = label.split(/[-－—]/).map((s) => s.trim()).filter(Boolean);
    const city = seg[0] || '';
    const district = seg[1] || '';
    const noticeLabel = seg[2] || '';
    const isHefei = /合肥/.test(city) || /合肥/.test(district);
    let abs = href;
    try { abs = new URL(href, url || 'https://ggzy.ah.gov.cn/').toString(); } catch (_) { /* 保留原始 href */ }
    const channel = /\/zfcg\//i.test(abs) ? 'zfcg' : /\/jsgc\//i.test(abs) ? 'jsgc' : 'other';
    out.push({
      title,
      area_label: label || null,
      city: city || null,
      district: district || null,
      notice_label: noticeLabel || null,
      region: isHefei ? '安徽合肥' : ('安徽' + city),
      platform: isHefei ? '安徽合肥公共资源交易中心' : '安徽省公共资源交易中心',
      procurement_method: '',
      publish_date: publishDate,
      notice_no: null,
      source_url: abs,
      notice_type: /中标|成交|结果/.test(noticeLabel + title) ? 'result'
        : /补疑|更正|澄清/.test(title) ? 'addendum' : 'tender',
      channel,
      list_channel: channel,
      parse_confidence: 0.4,
    });
  }
  return out;
}

/** 解析安徽省公共资源交易平台详情片段（官方页面自身调用的 *DetailSub 返回的 HTML） */
function parseAhDetailFragment(html, { url = '' } = {}) {
  const text = String(html || '');
  if (!text.trim()) return [];
  const lines = htmlToLines(text);
  if (!lines.length) return [];

  const title = stripTags(
    (/class\s*=\s*["'][^"']*article-title[^"']*["'][^>]*>([\s\S]*?)<\/(?:p|h[1-6]|div)>/i.exec(text) || [])[1]
    || (/<[^>]*\bid\s*=\s*["']title["'][^>]*>([\s\S]*?)<\//i.exec(text) || [])[1]
    || '',
  ) || lines[0].slice(0, 120);

  const publishRaw = (/公告时间\s*[：:]\s*(\d{8})/.exec(lines.join(' ')) || [])[1];
  const publishDate = publishRaw ? `${publishRaw.slice(0, 4)}-${publishRaw.slice(4, 6)}-${publishRaw.slice(6, 8)}` : null;
  const original = (/<a\b[^>]*href\s*=\s*["']([^"']+)["'][^>]*>\s*原文链接/i.exec(text) || [])[1];

  const projectNoRaw = lineField(lines, ['项目编号', '招标项目编号', '采购项目编号', '项目代码', '招标编号'], { maxLen: 60 });
  const projectNo = projectNoRaw ? projectNoRaw.replace(/\s+/g, '') : null;
  const projectName = lineField(lines, ['项目名称', '招标项目名称', '采购项目名称'], { maxLen: 160 })
    || title.replace(/招标公告|采购公告|竞争性磋商公告|公开招标公告|单一来源公告|询价公告|公告$/g, '').trim();
  const budgetText = lineField(lines, ['预算金额', '项目预算', '最高限价', '合同估算价', '控制价'], { maxLen: 60 });
  const budget = moneyOf(budgetText);
  const methodMatch = /(公开招标|竞争性磋商|竞争性谈判|单一来源|邀请招标|询价|竞价)/.exec(title);
  const purchaser = lineField(lines, ['采购人', '招标人', '采购单位'], { maxLen: 80 })
    || sectionNameField(lines, /^\d+[.、]?\s*(?:采购人|招标人)(?:信息)?\s*$/)
    || sectionNameField(lines, /(?:采购人|招标人)(?:信息)/);
  const agency = lineField(lines, ['采购代理机构', '代理机构', '招标代理机构'], { maxLen: 80 })
    || sectionNameField(lines, /(?:采购代理|招标代理)(?:机构)?(?:信息)?\s*$/);
  const contactName = lineField(lines, ['项目联系人', '联系人'], { maxLen: 40 });
  const contactPhone = contactPhoneField(lines);

  return [{
    title,
    project_name: projectName,
    notice_no: projectNo,
    platform: null,
    region: null,
    procurement_method: methodMatch ? methodMatch[1] : '',
    eval_method: '',
    budget,
    deadline: findDeadline(lines),
    publish_date: publishDate,
    source_url: url || null,
    original_url: original ? decodeEntities(original) : null,
    notice_type: /补疑|更正|澄清/.test(title) ? 'addendum' : 'tender',
    tenderer: purchaser,
    agency,
    contact: { name: contactName, phone: contactPhone },
    parse_confidence: title && projectNo ? 0.9 : 0.6,
    site_adapter: 'ah-ggzy',
  }];
}

/**
 * 安徽省公共资源交易平台详情片段请求推导：
 * 官方详情页自身通过 POST /{channel}/newDetailSub（type=bulletin|tender，无鉴权、无会话）加载正文。
 */
function ahDetailRequest(item, { url = '' } = {}) {
  const raw = (item && (item.detail_url || item.source_url)) || url;
  let u;
  try { u = new URL(String(raw || '')); } catch (_) { return null; }
  const guid = u.searchParams.get('guid');
  if (!guid) return null;
  const chan = /\/zfcg\//.test(u.pathname) ? 'zfcg' : /\/jsgc\//.test(u.pathname) ? 'jsgc' : null;
  if (!chan) return null;
  const type = u.searchParams.get('type') || (chan === 'zfcg' ? 'bulletin' : 'tender');
  return {
    method: 'POST',
    url: `${u.origin}/${chan}/newDetailSub`,
    form: { type, bulletinNature: u.searchParams.get('bulletinNature') || '1', guid, statusGuid: '' },
  };
}

const SITE_ADAPTERS = Object.freeze([{
  id: 'hefei-ggzy',
  name: '合肥公共资源交易网（全国公共资源交易平台 安徽省·合肥市）',
  hosts: ['ggzy.hefei.gov.cn'],
  supports_list: false,
  list_note: '目录列表页对非浏览器请求返回 403；按合规红线不绕过，仅支持公开详情页（announcement detail URL）与后续官方数据接口',
  parse(html, opts) { return parseHefeiDetail(html, opts); },
}, {
  id: 'ah-ggzy',
  name: '安徽省公共资源交易平台（合肥市数据聚合，官方公开列表与详情片段）',
  hosts: ['ggzy.ah.gov.cn'],
  supports_list: true,
  list_note: '官方服务端渲染列表（region=340100 为合肥市），详情正文由页面自身公开片段接口返回；不携带登录态、不绕过任何拒绝响应',
  list: parseAhList,
  detailRequest: ahDetailRequest,
  parse(html, opts) { return parseAhDetailFragment(html, opts); },
  list_urls: {
    '政府采购-合肥市': 'https://ggzy.ah.gov.cn/zfcg/list?region=340100',
    '工程建设-合肥市': 'https://ggzy.ah.gov.cn/jsgc/list?region=340100',
  },
}]);

function selectSiteAdapter(url, explicitId) {
  if (explicitId) return SITE_ADAPTERS.find((a) => a.id === explicitId) || null;
  let host = '';
  try { host = new URL(String(url || '')).hostname.toLowerCase(); } catch (_) { return null; }
  if (!host) return null;
  return SITE_ADAPTERS.find((a) => (a.hosts || []).some((h) => host === h || host.endsWith('.' + h))) || null;
}

module.exports = {
  SITE_ADAPTERS, selectSiteAdapter, parseHefeiDetail, stripTags,
  parseAhList, parseAhDetailFragment, ahDetailRequest,
};
