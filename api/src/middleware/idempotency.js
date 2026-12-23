const crypto = require('crypto');
const { pool } = require('../config/db');
const { redis } = require('../config/redis');
const { idempotencyHitsTotal } = require('../metrics/prometheus');

function hashPayload(body) {
  const canonical = JSON.stringify(body || {}, Object.keys(body || {}).sort());
  return crypto.createHash('sha256').update(canonical).digest('hex');
}

async function idempotencyGuard(req, res, next) {
  const key = req.header('Idempotency-Key');
  if (!key || key.trim().length < 4 || key.trim().length > 128) {
    return res.status(400).json({
      error: 'MISSING_IDEMPOTENCY_KEY',
      message: 'Header Idempotency-Key (4-128 chars) is required.'
    });
  }

  const cleanKey = key.trim();
  const requestHash = hashPayload(req.body);
  const cacheKey = `idem:${cleanKey}`;

  // 1. Fast-path Redis cache check
  try {
    const cached = await redis.get(cacheKey);
    if (cached) {
      const parsed = JSON.parse(cached);
      if (parsed.request_hash !== requestHash) {
        return res.status(422).json({
          error: 'IDEMPOTENCY_PAYLOAD_MISMATCH',
          message: 'Idempotency-Key was already used with a different request payload.'
        });
      }
      idempotencyHitsTotal.inc({ source: 'redis' });
      res.set('X-Idempotent-Replayed', 'true');
      return res.status(parsed.response_code).json(parsed.response_body);
    }
  } catch (err) {
    console.error('[idempotency] Redis lookup failed, falling back to MySQL:', err.message);
  }

  // 2. Acquire authoritative lock in MySQL
  try {
    await pool.query(
      `INSERT INTO idempotency_keys (key_id, request_hash, status, expires_at)
       VALUES (?, ?, 'IN_PROGRESS', DATE_ADD(NOW(), INTERVAL 24 HOUR))`,
      [cleanKey, requestHash]
    );
    req.idempotency = { key: cleanKey, requestHash, cacheKey };
    return next();
  } catch (err) {
    if (err.code !== 'ER_DUP_ENTRY') {
      return next(err);
    }
  }

  // 3. Key already exists in MySQL — inspect state
  try {
    const [rows] = await pool.query(
      'SELECT request_hash, status, response_code, response_body FROM idempotency_keys WHERE key_id = ?',
      [cleanKey]
    );

    if (!rows.length) {
      return res.status(409).json({
        error: 'IDEMPOTENCY_CONFLICT',
        message: 'Concurrent request detected; please retry.'
      });
    }

    const record = rows[0];
    if (record.request_hash !== requestHash) {
      return res.status(422).json({
        error: 'IDEMPOTENCY_PAYLOAD_MISMATCH',
        message: 'Idempotency-Key was already used with a different request payload.'
      });
    }

    if (record.status === 'IN_PROGRESS') {
      return res.status(409).json({
        error: 'REQUEST_IN_PROGRESS',
        message: 'A request with this Idempotency-Key is currently processing.'
      });
    }

    const body =
      typeof record.response_body === 'string'
        ? JSON.parse(record.response_body)
        : record.response_body;

    // Backfill Redis cache
    redis
      .set(
        cacheKey,
        JSON.stringify({
          request_hash: record.request_hash,
          response_code: record.response_code,
          response_body: body
        }),
        'EX',
        86400
      )
      .catch(() => {});

    idempotencyHitsTotal.inc({ source: 'mysql' });
    res.set('X-Idempotent-Replayed', 'true');
    return res.status(record.response_code).json(body);
  } catch (err) {
    return next(err);
  }
}

module.exports = { idempotencyGuard };
