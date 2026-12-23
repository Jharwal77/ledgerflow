const { redis } = require('../config/redis');
const { rateLimitRejectionsTotal } = require('../metrics/prometheus');

// Atomic Redis Lua Token Bucket script
const TOKEN_BUCKET_LUA = `
local key = KEYS[1]
local capacity = tonumber(ARGV[1])
local refill_rate = tonumber(ARGV[2])
local now_ms = tonumber(ARGV[3])

local data = redis.call('HMGET', key, 'tokens', 'ts')
local tokens = tonumber(data[1])
local last_ts = tonumber(data[2])

if tokens == nil then
  tokens = capacity
  last_ts = now_ms
end

local elapsed_sec = math.max(0, (now_ms - last_ts) / 1000.0)
tokens = math.min(capacity, tokens + (elapsed_sec * refill_rate))

local allowed = 0
if tokens >= 1 then
  tokens = tokens - 1
  allowed = 1
end

redis.call('HMSET', key, 'tokens', tokens, 'ts', now_ms)
redis.call('PEXPIRE', key, math.ceil((capacity / refill_rate) * 1000) + 5000)

return { allowed, math.floor(tokens) }
`;

function rateLimiter(req, res, next) {
  if (process.env.DISABLE_RATE_LIMIT === 'true') {
    return next();
  }

  const capacity = Number(process.env.RATE_LIMIT_CAPACITY || 100);
  const refillRate = Number(process.env.RATE_LIMIT_REFILL_PER_SEC || 25);
  const clientKey = req.header('X-API-Key') || req.ip || 'anonymous';
  const redisKey = `ratelimit:${clientKey}`;

  redis
    .eval(TOKEN_BUCKET_LUA, 1, redisKey, capacity, refillRate, Date.now())
    .then(([allowed, remaining]) => {
      res.set('X-RateLimit-Limit', String(capacity));
      res.set('X-RateLimit-Remaining', String(remaining));

      if (allowed !== 1) {
        rateLimitRejectionsTotal.inc();
        res.set('Retry-After', '1');
        return res.status(429).json({
          error: 'RATE_LIMIT_EXCEEDED',
          message: 'Too many requests. Retry after 1 second.'
        });
      }
      return next();
    })
    .catch((err) => {
      console.error('[rateLimiter] Redis error, failing open:', err.message);
      return next();
    });
}

module.exports = { rateLimiter };
