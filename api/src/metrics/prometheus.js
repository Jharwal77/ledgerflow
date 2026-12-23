const client = require('prom-client');

const register = new client.Registry();
client.collectDefaultMetrics({ register });

const httpRequestDuration = new client.Histogram({
  name: 'ledgerflow_http_request_duration_ms',
  help: 'HTTP request latency in milliseconds',
  labelNames: ['method', 'route', 'status_code'],
  buckets: [5, 10, 25, 50, 100, 200, 500, 1000]
});

const transfersTotal = new client.Counter({
  name: 'ledgerflow_transfers_total',
  help: 'Total transfer requests by outcome',
  labelNames: ['status']
});

const idempotencyHitsTotal = new client.Counter({
  name: 'ledgerflow_idempotency_replays_total',
  help: 'Total replayed responses served from idempotency cache',
  labelNames: ['source']
});

const rateLimitRejectionsTotal = new client.Counter({
  name: 'ledgerflow_rate_limit_rejections_total',
  help: 'Total requests rejected with HTTP 429'
});

register.registerMetric(httpRequestDuration);
register.registerMetric(transfersTotal);
register.registerMetric(idempotencyHitsTotal);
register.registerMetric(rateLimitRejectionsTotal);

function metricsMiddleware(req, res, next) {
  const start = process.hrtime.bigint();
  res.on('finish', () => {
    const durationMs = Number(process.hrtime.bigint() - start) / 1e6;
    const route = req.route ? req.route.path : req.path;
    httpRequestDuration.observe(
      { method: req.method, route, status_code: String(res.statusCode) },
      durationMs
    );
  });
  next();
}

module.exports = {
  register,
  metricsMiddleware,
  transfersTotal,
  idempotencyHitsTotal,
  rateLimitRejectionsTotal
};
