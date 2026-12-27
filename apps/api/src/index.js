'use strict';

const path = require('node:path');
const { createServer } = require('./server');

const PORT = Number(process.env.PORT || 3001);
const DATA_DIR = process.env.DATA_DIR || path.resolve(__dirname, '../../../data');

const { server } = createServer({ dataDir: DATA_DIR });
server.listen(PORT, () => {
  console.log(`[auto-bidding/api] listening on http://localhost:${PORT} (data=${DATA_DIR})`);
});
