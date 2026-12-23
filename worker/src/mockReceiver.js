const express = require('express');
const cors = require('cors');
const crypto = require('crypto');

const app = express();
app.use(cors());
app.use(express.json({
  verify: (req, _res, buf) => {
    req.rawBody = buf.toString('utf8');
  }
}));

const SECRET = process.env.WEBHOOK_SECRET || 'super_secret_hmac_key_change_in_prod';
let failMode = false;
const receivedLog = [];

app.post('/webhook', (req, res) => {
  if (failMode) {
    return res.status(500).json({ error: 'SIMULATED_MERCHANT_DOWNTIME' });
  }

  const sig = req.header('X-LedgerFlow-Signature') || '';
  const expected = crypto.createHmac('sha256', SECRET).update(req.rawBody || '').digest('hex');

  if (sig !== expected) {
    return res.status(401).json({ error: 'INVALID_HMAC_SIGNATURE' });
  }

  receivedLog.unshift({
    received_at: new Date().toISOString(),
    job_id: req.header('X-LedgerFlow-Job-Id'),
    event_type: req.body.event_type,
    aggregate_id: req.body.aggregate_id
  });
  if (receivedLog.length > 50) receivedLog.pop();

  return res.status(200).json({ ok: true });
});

app.get('/status', (_req, res) => {
  res.json({ failMode, receivedCount: receivedLog.length, recent: receivedLog.slice(0, 10) });
});

app.post('/toggle-fail', (_req, res) => {
  failMode = !failMode;
  console.log(`[mockReceiver] failMode=${failMode}`);
  res.json({ failMode });
});

const PORT = Number(process.env.RECEIVER_PORT || 4001);
app.listen(PORT, () => {
  console.log(`[mockReceiver] listening on http://0.0.0.0:${PORT}`);
});
