# SyncPulse Resilient Microservices Dashboard

An enterprise-grade, event-driven microservices architecture built on **.NET 10 (C#)**, **RabbitMQ**, **Redis**, and a premium **React (Vite)** dashboard with Role-Based Access Control (RBAC) and high-resilience architecture patterns.

---

## 🏗️ Architecture Design

```mermaid
graph TD
    subgraph "ASP.NET Web API Services"
        A["OrderService.Api<br/>(Port 5000)"] -->|Publish with Polly| D[RabbitMQ]
        B["InventoryService.Worker<br/>(Resilient Background Worker)"] -->|Idempotent Subscribe & Publish| D
        C["AnalyticsService.Worker<br/>(Idempotent Background Worker)"] -->|Idempotent Subscribe| D
    end

    A -->|Polly Retries| E[Redis]
    B -->|Polly Retries| E
    C -->|Polly Retries| E

    F["React Dashboard<br/>(Vite, Port 5173)"] -->|HTTP / SSE / Health Checks| A
    
    D -->|order.created| B
    D -->|order.processed / order.failed| C
    D -->|order.* (via SSE)| A
    
    D -.->|Failed Events| DLQ["Dead Letter Exchange (DLX)<br/>& Dead Letter Queues (DLQ)"]
```

---

## ⚡ Key Enterprise Features

### 🛡️ 1. Infrastructure Resilience (Polly)
- **Exponential Backoff with Jitter**: All connection establishments and operational interactions with **Redis** and **RabbitMQ** are wrapped in Polly v8 resilience pipelines, preventing cascade failures and handle transient connection drops gracefully.
- **Auto-Recovery**: RabbitMQ connection configurations include automatic recovery and socket reconnection parameters.

### 📥 2. Dead Letter Queueing (DLX/DLQ)
- Every worker queue (`inventory_queue` & `analytics_queue`) is configured with a Direct Dead Letter Exchange (`microservices_orders.dlx`).
- Poison messages, unhandled processing errors, or corrupted payloads automatically route to their matching `.dlq` queues (`inventory_queue.dlq` / `analytics_queue.dlq`) instead of blocking the main queues or looping infinitely.

### 🔑 3. Idempotent Event Consumers
- **Inventory Worker**: Tracks processed orders inside Redis to guarantee stock is deducted exactly once, protecting the database against duplicate deliveries (at-least-once message delivery).
- **Analytics Worker**: Tracks processed messages in Redis (`processed:analytics:{orderId}`) to ensure sales metrics and leaderboards are updated accurately.

### 🩺 4. Health & Diagnostics Monitoring
- **Heartbeat Checks**: An active `/health` endpoint periodically checks connection health to RabbitMQ and Redis.
- **Global Error Middleware**: Returns standardized RFC 7807 `ProblemDetails` formatted JSON responses for internal errors.
- **DTO validation**: Automatic data validation returning `400 Bad Request` with structured validations error arrays.

---

## 🛠️ Getting Started

### Prerequisites
- **Docker & Docker Compose**
- **.NET SDK 10.0**
- **Node.js (v18+) & npm**

### Step 1: Start Infrastructure (Redis & RabbitMQ)
Launch the required database and message broker containers in the background:
```bash
docker-compose up -d
```
* **Redis**: Runs on `localhost:6379`
* **RabbitMQ UI**: Access broker manager at `http://localhost:15672` (Credentials: `guest` / `guest`)

### Step 2: Build & Start C# Backend Services
You can build and start all projects via the solution file:
```bash
# Build the entire solution
dotnet build Microservices.slnx

# Run the Order API
dotnet run --project src/OrderService.Api

# Run the Inventory Worker
dotnet run --project src/InventoryService.Worker

# Run the Analytics Worker
dotnet run --project src/AnalyticsService.Worker
```

### Step 3: Run the React Dashboard
Install dependencies and spin up the Vite development server:
```bash
cd dashboard-react
npm install
npm run start
```
Open your browser to `http://localhost:5173`.

---

## 👥 Switching Roles (RBAC Validation)
The React dashboard sidebar allows you to simulate requests using three different roles:
1. **Admin (Alice)**: Can place orders, edit stock/prices, view raw system logs, and trigger reset commands.
2. **Manager (Bob)**: Can place orders, edit stock/prices, and view logs (with data payloads masked).
3. **Staff (Charlie)**: Can only place orders and view the dashboard (restricted from logs and inventory modifications).
