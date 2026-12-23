# LedgerFlow — Idempotent Payment Ledger & Distributed Job-Queue Engine

[[https://github.com/Jharwal77/ledgerflow/actions/workflows/ci.yml/badge.svg]](https://github.com/Jharwal77/ledgerflow/actions)

**Live Demo:** [https://ledgerflow-gamma.vercel.app/](https://ledgerflow-gamma.vercel.app/) · **API Health:** [https://ledgerflow-api-o5fs.onrender.com/health](https://ledgerflow-api-o5fs.onrender.com/health)

> *Note: Backend runs on Render's free tier — the first request after inactivity may take ~45s to wake up.*

Production-grade double-entry payment ledger and asynchronous webhook delivery engine built with **Node.js, Express (JavaScript), MySQL 8 / TiDB Cloud, Redis, BullMQ, Prometheus, Grafana, k6, Jest, React (Vite), and Docker**.

---

## Architecture

```mermaid
flowchart LR
    C["Client / React UI / k6"] --> RL["Express API + Redis Token Bucket"]
    RL --> IDEM["Idempotency Guard (Redis + MySQL)"]
    IDEM -->|"Cached"| C
    IDEM -->|"New Key"| TX["MySQL ACID Transaction (FOR UPDATE + Ledger + Outbox)"]
    TX -->|"201 Created"| C
    TX --> POLL["Outbox Publisher"]
    POLL --> Q["Redis / BullMQ"]
    Q --> W["Webhook Worker (HMAC-SHA256)"]
    W -->|"Retries Exhausted"| DLQ["Dead-Letter Queue"]
    RL --> M["Prometheus /metrics + Grafana"]
```

- **Local (`docker compose`):** Runs separate containers for API, Worker, Mock Webhook Receiver, MySQL 8, Redis, React/Vite UI, Prometheus, and Grafana.
- **Cloud (`RUN_EMBEDDED_WORKER=true`):** Runs API, Outbox Publisher, BullMQ Worker, and Mock Webhook Receiver in one free **Render** Node service backed by **TiDB Cloud Serverless (MySQL)** and **Redis Cloud**, with the React/Vite UI on **Vercel**.

---

## Key Engineering Decisions

1. **Zero Double-Charges (Idempotency Guard):** Every `POST /api/v1/transfers` requires an `Idempotency-Key`. A SHA-256 payload hash rejects accidental key reuse with different amounts (`422`), concurrent mid-flight duplicates return `409 Conflict`, and completed responses are replayed from Redis/MySQL with `X-Idempotent-Replayed: true`.
2. **Deadlock-Safe Row Locking:** Account rows are locked in deterministic ascending order (`ORDER BY id ASC FOR UPDATE`), preventing InnoDB deadlocks when `A -> B` and `B -> A` execute simultaneously.
3. **Transactional Outbox Pattern:** Events are written to `outbox_events` inside the same MySQL ACID transaction as the ledger entries, eliminating MySQL-to-Redis dual-write inconsistencies.
4. **Integer Minor Units:** Balances are stored as `BIGINT` (`balance_paise`) with `CHECK (balance_paise >= 0)` to eliminate floating-point precision drift.
5. **Signed Webhooks + Exponential Backoff + DLQ:** BullMQ workers sign outbound payloads with `HMAC-SHA256` (`X-LedgerFlow-Signature`), retry failures with exponential backoff, and expose a Dead-Letter Queue (DLQ) replay API.
6. **Atomic Token-Bucket Rate Limiting:** Enforced via a Redis Lua script returning `429 Too Many Requests` with `Retry-After` and `X-RateLimit-*` headers.

---

## Quick Start (Docker Compose)

```bash
docker compose up --build
```

Services launched:
- **API:** `http://localhost:3000` (`/health`, `/metrics`)
- **Monitoring UI (React/Vite):** `http://localhost:5173`
- **Mock Webhook Receiver:** `http://localhost:4001/status`
- **Prometheus:** `http://localhost:9090`
- **Grafana:** `http://localhost:3001` (`admin` / `admin`)

---

## Cloud Deployment (Free Tier)

| Layer | Service | Configuration |
| :--- | :--- | :--- |
| **Frontend** | Vercel | `Root Directory: frontend`, Framework: `Vite`, env: `VITE_API_URL`, `VITE_RECEIVER_URL` |
| **API + Embedded Worker** | Render (Node, Singapore) | `Root Directory: api`, `RUN_EMBEDDED_WORKER=true`, `MYSQL_SSL=true`, `MYSQL_POOL_LIMIT=10`, `OUTBOX_POLL_INTERVAL_MS=2500`, `WEBHOOK_SECRET` |
| **Database** | TiDB Cloud Starter (MySQL, TLS) | `MYSQL_HOST`, `MYSQL_PORT=4000`, `MYSQL_USER`, `MYSQL_PASSWORD`, `MYSQL_DATABASE=ledgerflow` |
| **Queue & Rate Limiter** | Redis Cloud Free (30 MB) | `REDIS_URL` |

Schema setup: run `db/migrations/001_init.sql` in TiDB Cloud's SQL Editor to create all 5 tables and seed `acc_alice` (`₹50,000.00`) and `acc_bob` (`₹25,000.00`).

---

## Try an Idempotent Transfer

```bash
curl -X POST http://localhost:3000/api/v1/transfers \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: demo-tx-001" \
  -d '{"from_account_id":"acc_alice","to_account_id":"acc_bob","amount_paise":10000}'
```

Re-run the exact same command: you will receive the identical `transaction_id` with `X-Idempotent-Replayed: true` and zero additional balance deduction.

---

## Running Concurrency Tests & Load Benchmarks

### Jest Integration & Concurrency Suite
```bash
npm --prefix api install
npm --prefix tests install
MYSQL_HOST=127.0.0.1 REDIS_HOST=127.0.0.1 npm --prefix tests test
```

### k6 Load & Duplicate Storm Test (via Docker)
```bash
docker run --rm --network ledgerflow_default \
  -e BASE_URL=http://ledgerflow-api:3000 \
  -v "${PWD}/loadtest:/scripts" \
  grafana/k6 run /scripts/transfer_storm.js
```

---

## Local Benchmark & Verification Results

### k6 Load & Retry Storm Benchmarks
| Scenario | Concurrency | Requests | Checks Passed | Throughput | p95 Latency | Double-Charges / Deadlocks |
| --- | --- | --- | --- | --- | --- | --- |
| Combined Hot-Account Load + Retry Storm | 80 max VUs (60 normal + 20 storm) | 1,027 | 100% (1,027/1,027) | 18.6 req/s | 3.96s (2-row lock contention) | 0 / 0 |
| Duplicate Idempotency Storm | 20 VUs | 100 in 2.4s | 100% (100/100) | 41.7 req/s | — | 0 / 0 |

- **Money Conservation:** Verified exact `7,500,000` paise (`₹75,000.00`) total across `acc_alice` (`4,786,200`) and `acc_bob` (`2,713,800`) after 1,027 concurrent transfers.
- **Hot-Row Lock Contention Note:** All 60 VUs intentionally targeted the same 2 accounts in opposite directions to stress-test `ORDER BY id ASC FOR UPDATE` serialization; every transaction serialized cleanly with zero deadlocks.

### Jest Concurrency & CI Verification (3/3 Passed in 5.09s)
- `20 parallel identical requests with the same Idempotency-Key debit exactly once` (`342ms`)
- `Reusing an Idempotency-Key with a different payload returns 422` (`9ms`)
- `Simultaneous opposite transfers (A->B and B->A) complete with zero deadlocks and conserve money` (`1009ms`)
- **GitHub Actions CI (`LedgerFlow CI`):** `concurrency-tests` passing against MySQL 8.0 + Redis service containers (`44s`)
