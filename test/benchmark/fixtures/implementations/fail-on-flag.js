'use strict';

const fs = require('node:fs');

module.exports = {
  setup(context) {
    if (fs.existsSync(context.options.flagFile)) process.exit(1);
  },

  run() {
    return 1;
  },
};
