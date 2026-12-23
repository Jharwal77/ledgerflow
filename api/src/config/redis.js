const Redis = require('ioredis');

const redisConnectionConfig = {
  host: process.env.REDIS_HOST || 'localhost',
  port: Number(process.env.REDIS_PORT || 6379),
  maxRetriesPerRequest: null
};

const redis = new Redis(redisConnectionConfig);

redis.on('error', (err) => {
  console.error('[redis] connection error:', err.message);
});

module.exports = { redis, redisConnectionConfig };
