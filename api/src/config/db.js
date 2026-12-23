const mysql = require('mysql2/promise');

const pool = mysql.createPool({
  host: process.env.MYSQL_HOST || 'localhost',
  port: Number(process.env.MYSQL_PORT || 3306),
  user: process.env.MYSQL_USER || 'ledger_user',
  password: process.env.MYSQL_PASSWORD || 'ledger_pass',
  database: process.env.MYSQL_DATABASE || 'ledgerflow',
  waitForConnections: true,
  connectionLimit: 25,
  queueLimit: 0,
  namedPlaceholders: false
});

async function checkDbHealth() {
  const [rows] = await pool.query('SELECT 1 AS ok');
  return rows[0] && rows[0].ok === 1;
}

module.exports = { pool, checkDbHealth };
