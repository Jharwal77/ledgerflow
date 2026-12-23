# LedgerFlow — Idempotent Payment Ledger & Distributed Job-Queue Engine

Production-grade double-entry payment ledger and asynchronous webhook delivery engine built with **Node.js, Express (JavaScript), MySQL 8, Redis, BullMQ, Prometheus, Grafana, k6, and Docker**.

## Architecture

```mermaid
flowchart LR
    C["Client / k6"] --> RL["Express API + Redis Token Bucket"]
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

## Key Engineering Decisions

1. **Zero Double-Charges (Idempotency Guard):** Every `POST /api/v1/transfers` requires an `Idempotency-Key`. A SHA-256 payload hash prevents accidental key reuse with different amounts (`422`), concurrent duplicates return `409 Conflict`, and completed responses are replayed from Redis/MySQL.
2. **Deadlock-Safe Row Locking:** Account rows are locked in deterministic ascending order (`ORDER BY id ASC FOR UPDATE`), preventing deadlocks when `A -> B` and `B -> A` execute simultaneously.
3. **Transactional Outbox Pattern:** Events are written to `outbox_events` inside the same MySQL ACID transaction as the ledger entries, eliminating MySQL-to-Redis dual-write bugs.
4. **Integer Minor Units:** Balances are stored as `BIGINT` (`balance_paise`) with `CHECK (balance_paise >= 0)` to eliminate floating-point precision errors.
5. **Signed Webhooks + Exponential Backoff + DLQ:** Workers sign payloads with `HMAC-SHA256` (`X-LedgerFlow-Signature`), retry failures with exponential backoff, and expose a DLQ replay API.

## Quick Start (Docker Compose)

```bash
docker compose up --build
```

Services launched:
- **API:** `http://localhost:3000` (`/health`, `/metrics`)
- **Monitoring UI (React/Vite):** `http://localhost:5173`
- **Mock Webhook Receiver:** `http://localhost:4001/status`
- **Prometheus:** `http://localhost:9090`
- **Grafana:** `http://localhost:3001` (admin / admin)

## Try an Idempotent Transfer

```bash
curl -X POST http://localhost:3000/api/v1/transfers \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: demo-tx-001" \
  -d '{"from_account_id":"acc_alice","to_account_id":"acc_bob","amount_paise":10000}'
```

Re-run the exact same command: you will get the identical `transaction_id` with header `X-Idempotent-Replayed: true` and zero additional balance deduction.

## Running Concurrency Tests & Load Benchmarks

### Jest Integration & Concurrency Suite
```bash
npm --prefix api install
npm --prefix tests install
MYSQL_HOST=127.0.0.1 REDIS_HOST=127.0.0.1 npm --prefix tests test
```

### k6 Load & Duplicate Storm Test
```bash
k6 run loadtest/transfer_storm.js
```

## Local Benchmark Results (Replace with your k6 output)
| Scenario | Concurrency | Requests | Checks Passed | Throughput | p95 Latency | Double-Charges / Deadlocks |
| --- | --- | --- | --- | --- | --- | --- |
| Combined Hot-Account Load + Retry Storm | 80 max VUs (60 normal + 20 storm) | 1,027 | 100% (1,027/1,027) | 18.6 req/s | 3.96s (2-row lock contention) | 0 / 0 |
| Duplicate Idempotency Storm | 20 VUs | 100 in 2.4s | 100% (100/100) | 41.7 req/s | — | 0 / 0 |

