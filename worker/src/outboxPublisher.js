const mysql = require('mysql2/promise');
const { Queue } = require('bullmq');

const pool = mysql.createPool({
  host: process.env.MYSQL_HOST || 'localhost',
  port: Number(process.env.MYSQL_PORT || 3306),
  user: process.env.MYSQL_USER || 'ledger_user',
  password: process.env.MYSQL_PASSWORD || 'ledger_pass',
  database: process.env.MYSQL_DATABASE || 'ledgerflow',
  waitForConnections: true,
  connectionLimit: 10
});

const redisConnection = {
  host: process.env.REDIS_HOST || 'localhost',
  port: Number(process.env.REDIS_PORT || 6379),
  maxRetriesPerRequest: null
};

const webhookQueue = new Queue('webhook-deliveries', { connection: redisConnection });

async function pollOutboxOnce() {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const [events] = await conn.query(
      `SELECT id, aggregate_id, event_type, payload
       FROM outbox_events
       WHERE published = 0
       ORDER BY id ASC
       LIMIT 50
       FOR UPDATE SKIP LOCKED`
    );

    if (!events.length) {
      await conn.commit();
      return 0;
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
    return events.length;
  } catch (err) {
    await conn.rollback();
    console.error('[outboxPublisher] poll error:', err.message);
    return 0;
  } finally {
    conn.release();
  }
}

function startOutboxPublisher() {
  const intervalMs = Number(process.env.OUTBOX_POLL_INTERVAL_MS || 1000);
  console.log(`[outboxPublisher] polling every ${intervalMs}ms`);
  return setInterval(() => {
    pollOutboxOnce().catch((err) => console.error('[outboxPublisher] fatal:', err.message));
  }, intervalMs);
}

module.exports = { startOutboxPublisher, pollOutboxOnce, pool, redisConnection };
