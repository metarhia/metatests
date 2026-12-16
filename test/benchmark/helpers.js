'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { after } = require('node:test');

const fixturesDir = path.join(__dirname, 'fixtures');

const createTempDir = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'metatests-bench-'));
  after(() => {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  });
  return dir;
};

module.exports = { fixturesDir, createTempDir };
