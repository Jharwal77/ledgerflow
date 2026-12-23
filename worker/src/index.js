require('dotenv').config();
const { startOutboxPublisher, pool } = require('./outboxPublisher');
const { startWebhookWorker } = require('./webhookWorker');

const timer = startOutboxPublisher();
const worker = startWebhookWorker();

async function shutdown() {
  console.log('[worker] shutting down...');
  clearInterval(timer);
  await worker.close();
  await pool.end();
  process.exit(0);
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
