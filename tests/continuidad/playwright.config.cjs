const base = require('../../playwright.config');

module.exports = {
  ...base,
  testDir: __dirname,
  testMatch: 'continuidad.spec.cjs',
  use: { ...base.use, screenshot: 'off', trace: 'off', video: 'off' },
};
