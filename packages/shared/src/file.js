'use strict';
const FILE_STATUSES = Object.freeze(['pending_scan', 'clean', 'blocked', 'scan_error', 'deleted']);
const FILE_ALLOWED_TYPES = Object.freeze(['application/pdf', 'application/msword', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'application/vnd.ms-excel', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'image/png', 'image/jpeg', 'text/plain']);
const FILE_MAX_BYTES = 100 * 1024 * 1024;
function assertFileStatus(status) { if (!FILE_STATUSES.includes(status)) throw new Error(`非法文件状态：${status}`); return status; }
module.exports = { FILE_STATUSES, FILE_ALLOWED_TYPES, FILE_MAX_BYTES, assertFileStatus };
