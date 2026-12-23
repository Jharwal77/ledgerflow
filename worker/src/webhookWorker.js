const crypto = require('crypto');
const { Worker } = require('bullmq');
const { redisConnection } = require('./outboxPublisher');

function signPayload(rawBody, secret) {
  return crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
}

function startWebhookWorker() {
  const targetUrl = process.env.WEBHOOK_TARGET_URL || 'http://localhost:4001/webhook';
  const secret = process.env.WEBHOOK_SECRET || 'super_secret_hmac_key_change_in_prod';

  const worker = new Worker(
    'webhook-deliveries',
    async (job) => {
      const rawBody = JSON.stringify(job.data);
      const signature = signPayload(rawBody, secret);

      const res = await fetch(targetUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-LedgerFlow-Signature': signature,
          'X-LedgerFlow-Job-Id': String(job.id)
        },
        body: rawBody
      });

      if (!res.ok) {
        const text = await res.text().catch(() => '');
        throw new Error(`Webhook HTTP ${res.status}: ${text || 'delivery failed'}`);
      }

      return { delivered: true, status: res.status };
    },
    { connection: redisConnection, concurrency: 10 }
  );

  worker.on('completed', (job) => {
    console.log(`[webhookWorker] delivered job=${job.id}`);
  });

  worker.on('failed', (job, err) => {
    console.warn(
      `[webhookWorker] failed job=${job ? job.id : 'unknown'} attempt=${job ? job.attemptsMade : 0}: ${err.message}`
    );
  });

  return worker;
}

module.exports = { startWebhookWorker, signPayload };
