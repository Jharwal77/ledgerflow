import http from 'k6/http';
import { check, sleep } from 'k6';
import { uuidv4 } from 'https://jslib.k6.io/k6-utils/1.4.0/index.js';

export const options = {
  scenarios: {
    normal_transfers: {
      executor: 'ramping-vus',
      startVUs: 5,
      stages: [
        { duration: '15s', target: 30 },
        { duration: '30s', target: 60 },
        { duration: '10s', target: 0 }
      ],
      exec: 'normalTransfer'
    },
    duplicate_retry_storm: {
      executor: 'shared-iterations',
      vus: 20,
      iterations: 100,
      exec: 'duplicateStorm'
    }
  },
  thresholds: {
    http_req_duration: ['p(95)<200'],
    http_req_failed: ['rate<0.05']
  }
};

const BASE_URL = __ENV.BASE_URL || 'http://localhost:3000';
const SHARED_STORM_KEY = `k6-storm-${Date.now()}`;

export function normalTransfer() {
  const direction = __VU % 2 === 0;
  const payload = JSON.stringify({
    from_account_id: direction ? 'acc_alice' : 'acc_bob',
    to_account_id: direction ? 'acc_bob' : 'acc_alice',
    amount_paise: 100
  });

  const res = http.post(`${BASE_URL}/api/v1/transfers`, payload, {
    headers: {
      'Content-Type': 'application/json',
      'Idempotency-Key': `k6-${uuidv4()}`,
      'X-API-Key': `vu-${__VU}`
    }
  });

  check(res, {
    'status is 201 or 429': (r) => r.status === 201 || r.status === 429
  });
  sleep(0.05);
}

export function duplicateStorm() {
  const payload = JSON.stringify({
    from_account_id: 'acc_alice',
    to_account_id: 'acc_bob',
    amount_paise: 500
  });

  const res = http.post(`${BASE_URL}/api/v1/transfers`, payload, {
    headers: {
      'Content-Type': 'application/json',
      'Idempotency-Key': SHARED_STORM_KEY,
      'X-API-Key': 'storm-client'
    }
  });

  check(res, {
    'storm handled safely (201/409/429)': (r) =>
      r.status === 201 || r.status === 409 || r.status === 429
  });
}
