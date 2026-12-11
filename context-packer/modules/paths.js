const path = require('path');

const PACKER_ROOT = path.resolve(__dirname, '..');
const REPO_ROOT = path.resolve(PACKER_ROOT, '..');
const DATA_ROOT = process.env.NEON_BRIDGE_HOME
  ? path.resolve(process.env.NEON_BRIDGE_HOME)
  : path.join(REPO_ROOT, 'runtime_data');

module.exports = {
  PACKER_ROOT,
  REPO_ROOT,
  DATA_ROOT
};
