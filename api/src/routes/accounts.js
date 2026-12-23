const express = require('express');
const crypto = require('crypto');
const { pool } = require('../config/db');

const router = express.Router();

router.post('/', async (req, res, next) => {
  try {
    const { id, owner_name, initial_balance_paise = 0, currency = 'INR' } = req.body;
    if (!owner_name || typeof owner_name !== 'string') {
      return res.status(400).json({ error: 'INVALID_OWNER', message: 'owner_name is required.' });
    }
    if (!Number.isInteger(initial_balance_paise) || initial_balance_paise < 0) {
      return res.status(400).json({
        error: 'INVALID_BALANCE',
        message: 'initial_balance_paise must be a non-negative integer.'
      });
    }

    const accountId = id || `acc_${crypto.randomUUID().replace(/-/g, '').slice(0, 10)}`;
    await pool.query(
      'INSERT INTO accounts (id, owner_name, balance_paise, currency) VALUES (?, ?, ?, ?)',
      [accountId, owner_name.trim(), initial_balance_paise, currency]
    );

    return res.status(201).json({
      id: accountId,
      owner_name: owner_name.trim(),
      balance_paise: initial_balance_paise,
      currency
    });
  } catch (err) {
    if (err.code === 'ER_DUP_ENTRY') {
      return res.status(409).json({ error: 'ACCOUNT_EXISTS', message: 'Account ID already exists.' });
    }
    return next(err);
  }
});

router.get('/', async (_req, res, next) => {
  try {
    const [rows] = await pool.query(
      'SELECT id, owner_name, balance_paise, currency, updated_at FROM accounts ORDER BY created_at ASC'
    );
    return res.json({ accounts: rows });
  } catch (err) {
    return next(err);
  }
});

router.get('/:id', async (req, res, next) => {
  try {
    const [rows] = await pool.query(
      'SELECT id, owner_name, balance_paise, currency, updated_at FROM accounts WHERE id = ?',
      [req.params.id]
    );
    if (!rows.length) {
      return res.status(404).json({ error: 'ACCOUNT_NOT_FOUND' });
    }
    return res.json(rows[0]);
  } catch (err) {
    return next(err);
  }
});

router.get('/:id/ledger', async (req, res, next) => {
  try {
    const [rows] = await pool.query(
      `SELECT id, transaction_id, account_id, entry_type, amount_paise, created_at
       FROM ledger_entries
       WHERE account_id = ?
       ORDER BY id DESC
       LIMIT 50`,
      [req.params.id]
    );
    return res.json({ entries: rows });
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
