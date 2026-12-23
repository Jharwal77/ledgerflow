const crypto = require('crypto');
const { pool } = require('../config/db');
const { redis } = require('../config/redis');
const { transfersTotal } = require('../metrics/prometheus');

async function executeTransfer({ fromAccountId, toAccountId, amountPaise, idempotency }) {
  if (!fromAccountId || !toAccountId) {
    return {
      statusCode: 400,
      body: { error: 'INVALID_ACCOUNTS', message: 'from_account_id and to_account_id are required.' },
      releaseLock: true
    };
  }

  if (fromAccountId === toAccountId) {
    return {
      statusCode: 400,
      body: { error: 'SAME_ACCOUNT', message: 'Sender and receiver accounts must differ.' },
      releaseLock: true
    };
  }

  if (!Number.isInteger(amountPaise) || amountPaise <= 0) {
    return {
      statusCode: 400,
      body: { error: 'INVALID_AMOUNT', message: 'amount_paise must be a positive integer.' },
      releaseLock: true
    };
  }

  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();

    // Deterministic lock ordering prevents A->B vs B->A deadlocks
    const [firstId, secondId] = [fromAccountId, toAccountId].sort();
    const [accounts] = await conn.query(
      'SELECT id, balance_paise, currency FROM accounts WHERE id IN (?, ?) ORDER BY id ASC FOR UPDATE',
      [firstId, secondId]
    );

    const accountMap = new Map(accounts.map((a) => [a.id, a]));
    const sender = accountMap.get(fromAccountId);
    const receiver = accountMap.get(toAccountId);

    if (!sender || !receiver) {
      await conn.rollback();
      await pool.query('DELETE FROM idempotency_keys WHERE key_id = ? AND status = "IN_PROGRESS"', [
        idempotency.key
      ]);
      transfersTotal.inc({ status: 'not_found' });
      return {
        statusCode: 404,
        body: { error: 'ACCOUNT_NOT_FOUND', message: 'One or both accounts do not exist.' }
      };
    }

    if (BigInt(sender.balance_paise) < BigInt(amountPaise)) {
      const failBody = {
        error: 'INSUFFICIENT_FUNDS',
        message: 'Sender account has insufficient balance.',
        available_paise: Number(sender.balance_paise)
      };
      await conn.query(
        `UPDATE idempotency_keys
         SET status = 'COMPLETED', response_code = 400, response_body = ?
         WHERE key_id = ?`,
        [JSON.stringify(failBody), idempotency.key]
      );
      await conn.commit();
      transfersTotal.inc({ status: 'insufficient_funds' });

      await redis.set(
        idempotency.cacheKey,
        JSON.stringify({
          request_hash: idempotency.requestHash,
          response_code: 400,
          response_body: failBody
        }),
        'EX',
        86400
      );

      return { statusCode: 400, body: failBody };
    }

    const txId = `tx_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;

    // 1. Update account balances
    await conn.query(
      'UPDATE accounts SET balance_paise = balance_paise - ? WHERE id = ?',
      [amountPaise, fromAccountId]
    );
    await conn.query(
      'UPDATE accounts SET balance_paise = balance_paise + ? WHERE id = ?',
      [amountPaise, toAccountId]
    );

    // 2. Insert transaction record
    await conn.query(
      `INSERT INTO transactions (id, idempotency_key, from_account_id, to_account_id, amount_paise, status)
       VALUES (?, ?, ?, ?, ?, 'COMPLETED')`,
      [txId, idempotency.key, fromAccountId, toAccountId, amountPaise]
    );

    // 3. Double-entry immutable ledger rows
    await conn.query(
      `INSERT INTO ledger_entries (transaction_id, account_id, entry_type, amount_paise)
       VALUES (?, ?, 'DEBIT', ?), (?, ?, 'CREDIT', ?)`,
      [txId, fromAccountId, amountPaise, txId, toAccountId, amountPaise]
    );

    const responseBody = {
      transaction_id: txId,
      idempotency_key: idempotency.key,
      from_account_id: fromAccountId,
      to_account_id: toAccountId,
      amount_paise: amountPaise,
      status: 'COMPLETED',
      created_at: new Date().toISOString()
    };

    // 4. Transactional Outbox event (eliminates MySQL-Redis dual-write bug)
    await conn.query(
      `INSERT INTO outbox_events (aggregate_id, event_type, payload, published)
       VALUES (?, 'TRANSFER_COMPLETED', ?, 0)`,
      [txId, JSON.stringify(responseBody)]
    );

    // 5. Commit idempotency response atomically
    await conn.query(
      `UPDATE idempotency_keys
       SET status = 'COMPLETED', response_code = 201, response_body = ?
       WHERE key_id = ?`,
      [JSON.stringify(responseBody), idempotency.key]
    );

    await conn.commit();
    transfersTotal.inc({ status: 'completed' });

    // Best-effort cache write in Redis
    redis
      .set(
        idempotency.cacheKey,
        JSON.stringify({
          request_hash: idempotency.requestHash,
          response_code: 201,
          response_body: responseBody
        }),
        'EX',
        86400
      )
      .catch(() => {});

    return { statusCode: 201, body: responseBody };
  } catch (err) {
    await conn.rollback();
    await pool
      .query('DELETE FROM idempotency_keys WHERE key_id = ? AND status = "IN_PROGRESS"', [
        idempotency.key
      ])
      .catch(() => {});
    transfersTotal.inc({ status: 'error' });
    throw err;
  } finally {
    conn.release();
  }
}

module.exports = { executeTransfer };
