const mysql = require('mysql2/promise');

const useSsl = process.env.MYSQL_SSL === 'true';

const pool = mysql.createPool({
  host: process.env.MYSQL_HOST || 'localhost',
  port: Number(process.env.MYSQL_PORT || 3306),
  user: process.env.MYSQL_USER || 'ledger_user',
  password: process.env.MYSQL_PASSWORD || 'ledger_pass',
  database: process.env.MYSQL_DATABASE || 'ledgerflow',
  waitForConnections: true,
  connectionLimit: Number(process.env.MYSQL_POOL_LIMIT || 25),
  queueLimit: 0,
  namedPlaceholders: false,
  ...(useSsl ? { ssl: { minVersion: 'TLSv1.2', rejectUnauthorized: true } } : {})
});

async function checkDbHealth() {
  const [rows] = await pool.query('SELECT 1 AS ok');
  return rows[0] && rows[0].ok === 1;
}

module.exports = { pool, checkDbHealth };
