'use strict';

const { ERROR_CODES, HTTP_STATUS } = require('./errors');

/** 统一成功响应，始终携带 request_id 便于追踪 */
function ok(data, requestId, extra = {}) {
  return {
    status: HTTP_STATUS[ERROR_CODES.OK],
    body: { code: ERROR_CODES.OK, message: 'ok', request_id: requestId, data, ...extra },
  };
}

/** 统一失败响应 */
function err(error, requestId) {
  const code = error.code || ERROR_CODES.INTERNAL;
  const status = HTTP_STATUS[code] || 500;
  return {
    status,
    body: {
      code,
      message: error.message || 'internal error',
      request_id: requestId,
      details: error.details || null,
    },
  };
}

module.exports = { ok, err };
