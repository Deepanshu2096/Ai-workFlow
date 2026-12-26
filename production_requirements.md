# Production requirements

What to add so many users can use a company chatbot at the same time.

```mermaid
flowchart TD
  U["Many users"] --> LB["Load balancer"]
  LB --> AUTH["Login / auth"]
  AUTH --> RL["Rate limit"]
  RL --> CACHE{"Cache hit?"}
  CACHE -->|yes| FAST["Instant answer"]
  CACHE -->|no| Q["Message queue"]
  Q --> W["Many workers"]
  W --> VDB["Vector DB — Qdrant / pgvector"]
  VDB --> MODEL["Light model"]
  MODEL --> STREAM["Streaming answer"]
  W --> DB["Durable job storage — database"]
```
