const express = require('express');
const cors = require('cors');
const { checkDbHealth } = require('./config/db');
const { redis } = require('./config/redis');
const { register, metricsMiddleware } = require('./metrics/prometheus');
const accountsRouter = require('./routes/accounts');
const transfersRouter = require('./routes/transfers');
const dlqRouter = require('./routes/dlq');
const { mockWebhookRouter } = require('./embeddedWorker');

const app = express();

app.use(cors());
app.use(
  express.json({
    verify: (req, _res, buf) => {
      req.rawBody = buf.toString('utf8');
    }
  })
);
app.use(metricsMiddleware);

app.get('/health', async (_req, res) => {
  try {
    const dbOk = await checkDbHealth();
    const redisOk = (await redis.ping()) === 'PONG';
    const healthy = dbOk && redisOk;
    return res.status(healthy ? 200 : 503).json({ status: healthy ? 'ok' : 'degraded', dbOk, redisOk });
  } catch (err) {
    return res.status(503).json({ status: 'error', message: err.message });
  }
});

app.get('/metrics', async (_req, res) => {
  res.set('Content-Type', register.contentType);
  res.end(await register.metrics());
});

app.use('/api/v1/accounts', accountsRouter);
app.use('/api/v1/transfers', transfersRouter);
app.use('/api/v1/queue', dlqRouter);

if (process.env.RUN_EMBEDDED_WORKER === 'true') {
  app.use('/mock-webhook', mockWebhookRouter);
}

app.use((err, _req, res, _next) => {
  console.error('[api] unhandled error:', err);
  res.status(500).json({ error: 'INTERNAL_SERVER_ERROR', message: err.message });
});

module.exports = app;
