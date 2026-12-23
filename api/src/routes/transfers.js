const express = require('express');
const { pool } = require('../config/db');
const { rateLimiter } = require('../middleware/rateLimiter');
const { idempotencyGuard } = require('../middleware/idempotency');
const { executeTransfer } = require('../services/ledgerService');

const router = express.Router();

router.post('/', rateLimiter, idempotencyGuard, async (req, res, next) => {
  try {
    const { from_account_id, to_account_id, amount_paise } = req.body;
    const result = await executeTransfer({
      fromAccountId: from_account_id,
      toAccountId: to_account_id,
      amountPaise: amount_paise,
      idempotency: req.idempotency
    });

    if (result.releaseLock) {
      await pool
        .query('DELETE FROM idempotency_keys WHERE key_id = ? AND status = "IN_PROGRESS"', [
          req.idempotency.key
        ])
        .catch(() => {});
    }

    return res.status(result.statusCode).json(result.body);
  } catch (err) {
    return next(err);
  }
});

router.get('/', async (_req, res, next) => {
  try {
    const [rows] = await pool.query(
      `SELECT id, idempotency_key, from_account_id, to_account_id, amount_paise, status, created_at
       FROM transactions
       ORDER BY created_at DESC
       LIMIT 50`
    );
    return res.json({ transactions: rows });
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
