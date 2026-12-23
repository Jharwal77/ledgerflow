process.env.DISABLE_RATE_LIMIT = 'true';

const request = require('supertest');
const crypto = require('crypto');
const app = require('../api/src/app');
const { pool } = require('../api/src/config/db');
const { redis } = require('../api/src/config/redis');

describe('LedgerFlow Concurrency, Idempotency & Deadlock Prevention', () => {
  const runId = crypto.randomUUID().slice(0, 8);
  const accA = `acc_test_a_${runId}`;
  const accB = `acc_test_b_${runId}`;

  beforeAll(async () => {
    await request(app)
      .post('/api/v1/accounts')
      .send({ id: accA, owner_name: 'Test A', initial_balance_paise: 100000 })
      .expect(201);

    await request(app)
      .post('/api/v1/accounts')
      .send({ id: accB, owner_name: 'Test B', initial_balance_paise: 100000 })
      .expect(201);
  });

  afterAll(async () => {
    await pool.end();
    await redis.quit();
  });

  test('20 parallel identical requests with the same Idempotency-Key debit exactly once', async () => {
    const idemKey = `idem_storm_${runId}`;
    const payload = {
      from_account_id: accA,
      to_account_id: accB,
      amount_paise: 10000
    };

    const responses = await Promise.all(
      Array.from({ length: 20 }, () =>
        request(app)
          .post('/api/v1/transfers')
          .set('Idempotency-Key', idemKey)
          .send(payload)
      )
    );

    const created = responses.filter((r) => r.status === 201);
    const conflicts = responses.filter((r) => r.status === 409);

    expect(created.length).toBeGreaterThanOrEqual(1);
    expect(created.length + conflicts.length).toBe(20);

    // Every 201 response must carry the exact same transaction_id
    const txIds = new Set(created.map((r) => r.body.transaction_id));
    expect(txIds.size).toBe(1);

    // Verify exact balances: A lost 10,000 once, B gained 10,000 once
    const resA = await request(app).get(`/api/v1/accounts/${accA}`).expect(200);
    const resB = await request(app).get(`/api/v1/accounts/${accB}`).expect(200);
    expect(Number(resA.body.balance_paise)).toBe(90000);
    expect(Number(resB.body.balance_paise)).toBe(110000);
  });

  test('Reusing an Idempotency-Key with a different payload returns 422', async () => {
    const idemKey = `idem_storm_${runId}`;
    const res = await request(app)
      .post('/api/v1/transfers')
      .set('Idempotency-Key', idemKey)
      .send({
        from_account_id: accA,
        to_account_id: accB,
        amount_paise: 99999
      });

    expect(res.status).toBe(422);
    expect(res.body.error).toBe('IDEMPOTENCY_PAYLOAD_MISMATCH');
  });

  test('Simultaneous opposite transfers (A->B and B->A) complete with zero deadlocks and conserve money', async () => {
    const forward = Array.from({ length: 10 }, (_, i) =>
      request(app)
        .post('/api/v1/transfers')
        .set('Idempotency-Key', `fwd_${runId}_${i}`)
        .send({ from_account_id: accA, to_account_id: accB, amount_paise: 500 })
    );

    const reverse = Array.from({ length: 10 }, (_, i) =>
      request(app)
        .post('/api/v1/transfers')
        .set('Idempotency-Key', `rev_${runId}_${i}`)
        .send({ from_account_id: accB, to_account_id: accA, amount_paise: 500 })
    );

    const results = await Promise.all([...forward, ...reverse]);
    for (const r of results) {
      expect(r.status).toBe(201);
    }

    const resA = await request(app).get(`/api/v1/accounts/${accA}`).expect(200);
    const resB = await request(app).get(`/api/v1/accounts/${accB}`).expect(200);
    expect(Number(resA.body.balance_paise)).toBe(90000);
    expect(Number(resB.body.balance_paise)).toBe(110000);
    expect(Number(resA.body.balance_paise) + Number(resB.body.balance_paise)).toBe(200000);
  });
});
