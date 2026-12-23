const crypto = require('crypto');
const express = require('express');
const { Queue, Worker } = require('bullmq');
const { pool } = require('./config/db');
const { redisConnectionConfig } = require('./config/redis');

const SECRET = process.env.WEBHOOK_SECRET || 'super_secret_hmac_key_change_in_prod';
let failMode = false;
const receivedLog = [];

const mockWebhookRouter = express.Router();

mockWebhookRouter.post('/webhook', (req, res) => {
  if (failMode) {
    return res.status(500).json({ error: 'SIMULATED_MERCHANT_DOWNTIME' });
  }

  const sig = req.header('X-LedgerFlow-Signature') || '';
  const expected = crypto.createHmac('sha256', SECRET).update(req.rawBody || '').digest('hex');

  if (sig !== expected) {
    return res.status(401).json({ error: 'INVALID_HMAC_SIGNATURE' });
  }

  receivedLog.unshift({
    received_at: new Date().toISOString(),
    job_id: req.header('X-LedgerFlow-Job-Id'),
    event_type: req.body.event_type,
    aggregate_id: req.body.aggregate_id
  });
  if (receivedLog.length > 50) receivedLog.pop();

  return res.status(200).json({ ok: true });
});

mockWebhookRouter.get('/status', (_req, res) => {
  res.json({ failMode, receivedCount: receivedLog.length, recent: receivedLog.slice(0, 10) });
});

mockWebhookRouter.post('/toggle-fail', (_req, res) => {
  failMode = !failMode;
  console.log(`[embedded-mockReceiver] failMode=${failMode}`);
  res.json({ failMode });
});

function startEmbeddedWorker(port) {
  const webhookQueue = new Queue('webhook-deliveries', { connection: redisConnectionConfig });
  const targetUrl = process.env.WEBHOOK_TARGET_URL || `http://127.0.0.1:${port}/mock-webhook/webhook`;
  const intervalMs = Number(process.env.OUTBOX_POLL_INTERVAL_MS || 2500);
  let isPolling = false;

  async function pollOutboxOnce() {
    if (isPolling) return;
    isPolling = true;
    const conn = await pool.getConnection();
    try {
      await conn.beginTransaction();
      const [events] = await conn.query(
        `SELECT id, aggregate_id, event_type, payload
         FROM outbox_events
         WHERE published = 0
         ORDER BY id ASC
         LIMIT 50
         FOR UPDATE`
      );

      if (!events.length) {
        await conn.commit();
        return;
      }

      for (const ev of events) {
        const payload = typeof ev.payload === 'string' ? JSON.parse(ev.payload) : ev.payload;
        await webhookQueue.add(
          ev.event_type,
          { outbox_id: ev.id, event_type: ev.event_type, aggregate_id: ev.aggregate_id, payload },
          {
            jobId: `outbox_${ev.id}`,
            attempts: 4,
            backoff: { type: 'exponential', delay: 1000 },
            removeOnComplete: 500,
            removeOnFail: false
          }
        );
      }

      const ids = events.map((e) => e.id);
      await conn.query('UPDATE outbox_events SET published = 1 WHERE id IN (?)', [ids]);
      await conn.commit();
    } catch (err) {
      await conn.rollback();
      console.error('[embedded-outbox] poll error:', err.message);
    } finally {
      conn.release();
      isPolling = false;
    }
  }

  const pollTimer = setInterval(() => {
    pollOutboxOnce().catch((err) => console.error('[embedded-outbox] fatal:', err.message));
  }, intervalMs);

  const worker = new Worker(
    'webhook-deliveries',
    async (job) => {
      const rawBody = JSON.stringify(job.data);
      const signature = crypto.createHmac('sha256', SECRET).update(rawBody).digest('hex');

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
    { connection: redisConnectionConfig, concurrency: 5 }
  );

  worker.on('completed', (job) => console.log(`[embedded-worker] delivered job=${job.id}`));
  worker.on('failed', (job, err) =>
    console.warn(`[embedded-worker] failed job=${job ? job.id : 'unknown'}: ${err.message}`)
  );

  console.log(`[embedded-worker] active (poll=${intervalMs}ms, target=${targetUrl})`);
  return { pollTimer, worker };
}

module.exports = { mockWebhookRouter, startEmbeddedWorker };
