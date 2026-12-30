'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  buildBudgetCheck,
  BUDGET_NEAR_RATIO,
} = require('../packages/domain/src/pricing');

test('报价预算预检：无预算、接近预算、超预算和预算内口径稳定', () => {
  const none = buildBudgetCheck(null, null, 100);
  assert.equal(none.level, 'none');
  assert.equal(none.budget_limit, null);

  const warning = buildBudgetCheck(1000, 'project_budget_limit', 1000 * BUDGET_NEAR_RATIO);
  assert.equal(warning.level, 'warning');
  assert.equal(warning.budget_source, 'project_budget_limit');
  assert.match(warning.message, /余量/);

  const blocking = buildBudgetCheck(1000, 'explicit', 1000.01);
  assert.equal(blocking.level, 'blocking');
  assert.match(blocking.message, /超过预算/);
  assert.ok(blocking.suggestions.length > 0);

  const ok = buildBudgetCheck(1000, 'opportunity_budget', 899.99);
  assert.equal(ok.level, 'ok');
  assert.equal(ok.difference, 100.01);
});
