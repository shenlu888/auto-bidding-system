'use strict';

/**
 * 统一错误码。格式：ERR_<模块>_<序号>
 * 0 成功；1xxx 通用；2xxx 鉴权与权限；3xxx 项目/文件/解析；4xxx 幂等与冲突
 */
const ERROR_CODES = Object.freeze({
  OK: 'OK',
  INVALID_ARGUMENT: 'ERR_COMMON_1001',
  NOT_FOUND: 'ERR_COMMON_1002',
  INTERNAL: 'ERR_COMMON_1003',
  UNAUTHENTICATED: 'ERR_AUTH_2001',
  FORBIDDEN: 'ERR_AUTH_2002',
  ORG_ISOLATION: 'ERR_AUTH_2003',
  INVALID_STATE: 'ERR_DOMAIN_3001',
  VERSION_CONFLICT: 'ERR_DOMAIN_3002',
  TASK_RETRY_EXHAUSTED: 'ERR_PARSE_3003',
  IDEMPOTENCY_CONFLICT: 'ERR_IDEMPOTENCY_4001',
});

const HTTP_STATUS = Object.freeze({
  [ERROR_CODES.OK]: 200,
  [ERROR_CODES.INVALID_ARGUMENT]: 400,
  [ERROR_CODES.NOT_FOUND]: 404,
  [ERROR_CODES.INTERNAL]: 500,
  [ERROR_CODES.UNAUTHENTICATED]: 401,
  [ERROR_CODES.FORBIDDEN]: 403,
  [ERROR_CODES.ORG_ISOLATION]: 403,
  [ERROR_CODES.INVALID_STATE]: 409,
  [ERROR_CODES.VERSION_CONFLICT]: 409,
  [ERROR_CODES.TASK_RETRY_EXHAUSTED]: 409,
  [ERROR_CODES.IDEMPOTENCY_CONFLICT]: 409,
});

class AppError extends Error {
  constructor(code, message, details = null) {
    super(message || code);
    this.name = 'AppError';
    this.code = code;
    this.details = details;
    this.httpStatus = HTTP_STATUS[code] || 500;
  }
}

function fail(code, message, details) {
  return new AppError(code, message, details);
}

module.exports = { ERROR_CODES, HTTP_STATUS, AppError, fail };
