'use strict';

/**
 * 上传文件文本抽取（迭代 7 起步）：
 * - 纯文本 / Markdown / CSV / JSON / HTML：直接 utf8
 * - .docx：零依赖 OOXML 抽取
 * - .pdf / .doc：明确返回不支持及原因（不静默当作空文本），PDF 中文解析安排迭代 8
 */
const path = require('node:path');
const { docxToText } = require('./docx');

function extractTextFromBuffer(buffer, fileName) {
  const ext = path.extname(String(fileName || '')).toLowerCase();
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer || '');
  if (['.txt', '.md', '.csv', '.json', '.xml', '.html', '.htm', '.tsv'].includes(ext)) {
    return { ok: true, format: ext.slice(1), text: buf.toString('utf8') };
  }
  if (ext === '.docx') {
    try {
      const text = docxToText(buf);
      if (!text.trim()) return { ok: false, format: 'docx', error: 'DOCX 未抽取到正文文本' };
      return { ok: true, format: 'docx', text };
    } catch (e) {
      return { ok: false, format: 'docx', error: `DOCX 解析失败：${e.message}` };
    }
  }
  if (ext === '.doc') {
    return { ok: false, format: 'doc', error: '旧版 .doc 二进制格式不支持，请另存为 .docx 后上传' };
  }
  if (ext === '.pdf') {
    return { ok: false, format: 'pdf', error: 'PDF 正文/表格解析尚未接入（计划迭代 8），请先上传文本版或等待解析能力上线' };
  }
  return { ok: false, format: ext ? ext.slice(1) : 'unknown', error: '暂不支持该文件类型的文本抽取' };
}

module.exports = { extractTextFromBuffer };
