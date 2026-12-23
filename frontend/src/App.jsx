import React, { useEffect, useState } from 'react';

const API = import.meta.env.VITE_API_URL || 'http://localhost:3000';
const RECEIVER = import.meta.env.VITE_RECEIVER_URL || 'http://localhost:4001';

export default function App() {
  const [accounts, setAccounts] = useState([]);
  const [transfers, setTransfers] = useState([]);
  const [queueStats, setQueueStats] = useState({});
  const [dlq, setDlq] = useState([]);
  const [receiverStatus, setReceiverStatus] = useState({ failMode: false, receivedCount: 0 });
  const [fromId, setFromId] = useState('acc_alice');
  const [toId, setToId] = useState('acc_bob');
  const [amountRupees, setAmountRupees] = useState('100');
  const [statusMsg, setStatusMsg] = useState('');

  async function refresh() {
    try {
      const [aRes, tRes, sRes, dRes, rRes] = await Promise.all([
        fetch(`${API}/api/v1/accounts`).then((r) => r.json()),
        fetch(`${API}/api/v1/transfers`).then((r) => r.json()),
        fetch(`${API}/api/v1/queue/stats`).then((r) => r.json()),
        fetch(`${API}/api/v1/queue/dlq`).then((r) => r.json()),
        fetch(`${RECEIVER}/status`).then((r) => r.json())
      ]);
      setAccounts(aRes.accounts || []);
      setTransfers(tRes.transactions || []);
      setQueueStats(sRes.counts || {});
      setDlq(dRes.dlq || []);
      setReceiverStatus(rRes || { failMode: false, receivedCount: 0 });
    } catch (err) {
      setStatusMsg(`Refresh error: ${err.message}`);
    }
  }

  useEffect(() => {
    refresh();
    const id = setInterval(refresh, 3000);
    return () => clearInterval(id);
  }, []);

  async function sendTransfer(stormCount = 1) {
    const key = `ui_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const amountPaise = Math.round(Number(amountRupees) * 100);
    const body = JSON.stringify({
      from_account_id: fromId,
      to_account_id: toId,
      amount_paise: amountPaise
    });

    const requests = Array.from({ length: stormCount }, () =>
      fetch(`${API}/api/v1/transfers`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key },
        body
      }).then(async (r) => ({ status: r.status, replayed: r.headers.get('X-Idempotent-Replayed') }))
    );

    const results = await Promise.all(requests);
    const summary = results.reduce((acc, r) => {
      const tag = r.replayed ? `${r.status}(replayed)` : String(r.status);
      acc[tag] = (acc[tag] || 0) + 1;
      return acc;
    }, {});
    setStatusMsg(`Key ${key}: ${JSON.stringify(summary)}`);
    refresh();
  }

  async function toggleReceiverFailure() {
    await fetch(`${RECEIVER}/toggle-fail`, { method: 'POST' });
    refresh();
  }

  async function retryJob(jobId) {
    await fetch(`${API}/api/v1/queue/dlq/${jobId}/retry`, { method: 'POST' });
    setStatusMsg(`Requeued DLQ job ${jobId}`);
    refresh();
  }

  return (
    <div className="container">
      <div className="header">
        <div>
          <h1>LedgerFlow Monitor</h1>
          <p style={{ color: '#94a3b8', fontSize: 13 }}>
            Idempotent Double-Entry Ledger · Transactional Outbox · BullMQ DLQ
          </p>
        </div>
        <button
          className={receiverStatus.failMode ? 'danger' : 'success'}
          onClick={toggleReceiverFailure}
        >
          Merchant Webhook: {receiverStatus.failMode ? 'FAILING (500)' : 'HEALTHY (200)'}
        </button>
      </div>

      <div className="grid-2">
        <div className="card">
          <h2>Accounts (INR)</h2>
          {accounts.map((a) => (
            <div className="row" key={a.id}>
              <span>{a.owner_name} ({a.id})</span>
              <strong>₹{(Number(a.balance_paise) / 100).toFixed(2)}</strong>
            </div>
          ))}
        </div>

        <div className="card">
          <h2>Send Transfer / Retry Storm</h2>
          <div className="form">
            <select value={fromId} onChange={(e) => setFromId(e.target.value)}>
              {accounts.map((a) => (
                <option key={a.id} value={a.id}>From: {a.owner_name} ({a.id})</option>
              ))}
            </select>
            <select value={toId} onChange={(e) => setToId(e.target.value)}>
              {accounts.map((a) => (
                <option key={a.id} value={a.id}>To: {a.owner_name} ({a.id})</option>
              ))}
            </select>
            <input
              type="number"
              min="1"
              value={amountRupees}
              onChange={(e) => setAmountRupees(e.target.value)}
              placeholder="Amount in INR"
            />
            <div className="btn-group">
              <button onClick={() => sendTransfer(1)}>Send 1x Transfer</button>
              <button className="secondary" onClick={() => sendTransfer(10)}>
                Simulate 10x Duplicate Storm
              </button>
            </div>
          </div>
          {statusMsg && <div className="log">{statusMsg}</div>}
        </div>
      </div>

      <div className="grid-2">
        <div className="card">
          <h2>Webhook Queue & DLQ</h2>
          <div className="row">
            <span>Waiting / Active / Delayed</span>
            <strong>{queueStats.waiting || 0} / {queueStats.active || 0} / {queueStats.delayed || 0}</strong>
          </div>
          <div className="row">
            <span>Completed / Failed (DLQ)</span>
            <strong>{queueStats.completed || 0} / {queueStats.failed || 0}</strong>
          </div>
          <div className="row">
            <span>Verified Webhooks Received</span>
            <strong>{receiverStatus.receivedCount || 0}</strong>
          </div>
          {dlq.length > 0 && (
            <div style={{ marginTop: 12 }}>
              {dlq.map((job) => (
                <div className="row" key={job.job_id}>
                  <span>{job.job_id} — {job.failed_reason}</span>
                  <button onClick={() => retryJob(job.job_id)}>Retry</button>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="card">
          <h2>Recent Transactions</h2>
          {transfers.slice(0, 8).map((tx) => (
            <div className="row" key={tx.id}>
              <span>{tx.from_account_id} → {tx.to_account_id}</span>
              <strong>₹{(Number(tx.amount_paise) / 100).toFixed(2)}</strong>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
