# Current project flow

How Crest runs today: the browser designs a graph, Supabase stores it, and one FastAPI process executes it.

```mermaid
flowchart TD
  U["User"] --> FE["Vite browser :5173"]
  FE --> G["Build step graph"]
  G --> S["Save to Supabase"]
  S --> API["POST /workflows/run"]
  API --> BE["FastAPI :8000"]
  BE --> RUN["graph.invoke — request blocks"]
  RUN --> LLM["LLM"]
  LLM --> OUT["Answer back"]
  BE --> BATCH["Batch jobs in memory _JOBS"]
  BE --> GAP["No queue · no workers · no rate limit"]
```
