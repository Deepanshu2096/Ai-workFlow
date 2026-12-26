import { useEffect, useMemo, useState } from "react";
import { supabase } from "../lib/supabaseClient";

function formatMoney(v) {
  if (v === null || v === undefined) return "—";
  const n = Number(v);
  if (Number.isNaN(n)) return "—";
  return `$${n.toFixed(4)}`;
}

function formatNumber(v) {
  if (v === null || v === undefined) return "—";
  const n = Number(v);
  if (Number.isNaN(n)) return "—";
  return n.toLocaleString();
}

function fmtTs(v) {
  if (!v) return "—";
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return String(v);
  return d.toLocaleString();
}

export function EvalRunPanel({ open, runId, run, onClose }) {
  const [tab, setTab] = useState("overview"); // overview | invocations | usage | logs
  const [invocations, setInvocations] = useState([]);
  const [usageRows, setUsageRows] = useState([]);
  const [logRows, setLogRows] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  const usageTotals = useMemo(() => {
    let pt = 0;
    let ct = 0;
    let tt = 0;
    let cost = 0;
    let anyCost = false;
    for (const row of usageRows) {
      pt += Number(row.prompt_tokens || 0);
      ct += Number(row.completion_tokens || 0);
      tt += Number(row.total_tokens || 0);
      if (row.cost_usd !== null && row.cost_usd !== undefined) {
        anyCost = true;
        cost += Number(row.cost_usd || 0);
      }
    }
    return { pt, ct, tt, cost: anyCost ? cost : null };
  }, [usageRows]);

  useEffect(() => {
    if (!open) return;
    setTab("overview");
  }, [open, runId]);

  useEffect(() => {
    if (!open || !runId) return;
    if (tab === "invocations") {
      (async () => {
        setLoading(true);
        setError("");
        try {
          const { data, error: e } = await supabase
            .from("eval_events")
            .select(
              "id,created_at,event_type,node_id,node_type,ok,error,duration_ms,payload",
            )
            .eq("run_id", runId)
            .in("event_type", ["node_start", "node_end"])
            .order("created_at", { ascending: true });
          if (e) throw e;
          const rows = Array.isArray(data) ? data : [];
          const merged = [];
          for (const row of rows) {
            const label = row?.payload?.label;
            merged.push({
              id: row.id,
              created_at: row.created_at,
              invocation_type:
                row.event_type === "node_start" ? "node" : "node",
              node_id: row.node_id,
              node_type: row.node_type,
              label: typeof label === "string" ? label : null,
              duration_ms: row.duration_ms,
              ok: row.ok,
              error: row.error,
            });
          }
          setInvocations(merged);
        } catch (e) {
          setError(e?.message || String(e));
        } finally {
          setLoading(false);
        }
      })();
    }
    if (tab === "usage") {
      (async () => {
        setLoading(true);
        setError("");
        try {
          const { data, error: e } = await supabase
            .from("eval_events")
            .select(
              "id,created_at,provider,model,prompt_tokens,completion_tokens,total_tokens,cached_tokens,cost_usd",
            )
            .eq("run_id", runId)
            .eq("event_type", "llm_usage")
            .order("created_at", { ascending: true });
          if (e) throw e;
          setUsageRows(Array.isArray(data) ? data : []);
        } catch (e) {
          setError(e?.message || String(e));
        } finally {
          setLoading(false);
        }
      })();
    }
    if (tab === "logs") {
      (async () => {
        setLoading(true);
        setError("");
        try {
          const { data, error: e } = await supabase
            .from("eval_events")
            .select("id,created_at,message,node_id,node_type,payload")
            .eq("run_id", runId)
            .eq("event_type", "log")
            .order("created_at", { ascending: true })
            .limit(500);
          if (e) throw e;
          const rows = Array.isArray(data) ? data : [];
          setLogRows(
            rows.map((r) => ({
              ...r,
              level:
                r?.payload?.level ||
                (String(r?.message || "").includes("[error]")
                  ? "error"
                  : "info"),
            })),
          );
        } catch (e) {
          setError(e?.message || String(e));
        } finally {
          setLoading(false);
        }
      })();
    }
  }, [open, runId, tab]);

  if (!open) return null;

  return (
    <aside className="hidden sm:flex w-[480px] flex-shrink-0 h-full border-l border-border bg-surface">
      <div className="w-full h-full flex flex-col">
        <div className="px-4 py-3 border-b border-border/70 bg-panel">
          <div className="flex items-center justify-between gap-2">
            <div>
              <div className="text-sm font-semibold">Run details</div>
              <div className="font-mono text-[11px] text-slate-600 mt-0.5">
                {runId}
              </div>
            </div>
            <button
              type="button"
              onClick={onClose}
              className="h-8 w-8 rounded-md border border-border bg-surface hover:bg-panel text-slate-700"
              aria-label="Close"
              title="Close"
            >
              ×
            </button>
          </div>

          <div className="mt-3 flex gap-1">
            {[
              { id: "overview", label: "Overview" },
              { id: "invocations", label: "Invocations" },
              { id: "usage", label: "Usage" },
              { id: "logs", label: "Live logs" },
            ].map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setTab(t.id)}
                className={[
                  "px-3 py-1.5 rounded-md border text-xs transition-colors",
                  tab === t.id
                    ? "bg-accent/15 border-accent text-slate-900"
                    : "bg-surface border-border hover:bg-panel",
                ].join(" ")}
              >
                {t.label}
              </button>
            ))}
          </div>
        </div>

        {error && (
          <div className="mx-4 mt-3 text-sm text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2">
            {error}
          </div>
        )}

        <div className="flex-1 min-h-0 overflow-auto p-4">
          {tab === "overview" && (
            <div className="space-y-3">
              <div className="grid grid-cols-2 gap-3">
                <div className="rounded-lg border border-border bg-panel p-3">
                  <div className="text-[11px] text-slate-600 uppercase tracking-widest">
                    Status
                  </div>
                  <div className="mt-1 text-sm font-medium">
                    {run?.status || "—"}
                  </div>
                </div>
                <div className="rounded-lg border border-border bg-panel p-3">
                  <div className="text-[11px] text-slate-600 uppercase tracking-widest">
                    Duration
                  </div>
                  <div className="mt-1 text-sm font-medium">
                    {run?.duration_ms
                      ? `${formatNumber(run.duration_ms)} ms`
                      : "—"}
                  </div>
                </div>
                <div className="rounded-lg border border-border bg-panel p-3">
                  <div className="text-[11px] text-slate-600 uppercase tracking-widest">
                    Tokens
                  </div>
                  <div className="mt-1 text-sm font-medium">
                    {formatNumber(run?.total_tokens)}
                  </div>
                </div>
                <div className="rounded-lg border border-border bg-panel p-3">
                  <div className="text-[11px] text-slate-600 uppercase tracking-widest">
                    Cost
                  </div>
                  <div className="mt-1 text-sm font-medium">
                    {formatMoney(run?.cost_usd)}
                  </div>
                </div>
              </div>

              <div className="rounded-lg border border-border bg-surface p-3">
                <div className="text-[11px] text-slate-600 uppercase tracking-widest">
                  Started
                </div>
                <div className="mt-1 text-sm">{fmtTs(run?.created_at)}</div>
                <div className="mt-3 text-[11px] text-slate-600 uppercase tracking-widest">
                  Finished
                </div>
                <div className="mt-1 text-sm">{fmtTs(run?.finished_at)}</div>
              </div>

              <div className="rounded-lg border border-border bg-surface p-3">
                <div className="text-[11px] text-slate-600 uppercase tracking-widest">
                  Error
                </div>
                <div className="mt-1 text-sm text-slate-700 whitespace-pre-wrap">
                  {run?.error || "—"}
                </div>
              </div>
            </div>
          )}

          {tab === "invocations" && (
            <div className="space-y-2">
              {loading && (
                <div className="text-sm text-slate-600">Loading…</div>
              )}
              {!loading && invocations.length === 0 && (
                <div className="text-sm text-slate-600">No invocations.</div>
              )}
              {invocations.map((inv) => (
                <div
                  key={inv.id}
                  className="rounded-lg border border-border bg-panel p-3"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <div className="text-sm font-medium">
                        {inv.invocation_type}{" "}
                        {inv.node_type ? `· ${inv.node_type}` : ""}
                      </div>
                      <div className="mt-0.5 font-mono text-[11px] text-slate-600">
                        {inv.node_id || inv.label || inv.id}
                      </div>
                    </div>
                    <div className="text-right">
                      <div className="text-[12px] text-slate-700">
                        {inv.duration_ms
                          ? `${formatNumber(inv.duration_ms)} ms`
                          : "—"}
                      </div>
                      <div className="text-[11px] text-slate-500 mt-0.5">
                        {inv.ok === true
                          ? "ok"
                          : inv.ok === false
                            ? "error"
                            : "—"}
                      </div>
                    </div>
                  </div>
                  {inv.error && (
                    <div className="mt-2 text-[12px] text-red-800 whitespace-pre-wrap">
                      {inv.error}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}

          {tab === "usage" && (
            <div className="space-y-3">
              <div className="rounded-lg border border-border bg-panel p-3">
                <div className="text-[11px] text-slate-600 uppercase tracking-widest">
                  Totals
                </div>
                <div className="mt-2 grid grid-cols-2 gap-2 text-sm">
                  <div>Prompt tokens: {formatNumber(usageTotals.pt)}</div>
                  <div>Completion tokens: {formatNumber(usageTotals.ct)}</div>
                  <div>Total tokens: {formatNumber(usageTotals.tt)}</div>
                  <div>Cost: {formatMoney(usageTotals.cost)}</div>
                </div>
              </div>

              {loading && (
                <div className="text-sm text-slate-600">Loading…</div>
              )}
              {!loading && usageRows.length === 0 && (
                <div className="text-sm text-slate-600">No usage rows.</div>
              )}
              {usageRows.map((row) => (
                <div
                  key={row.id}
                  className="rounded-lg border border-border bg-surface p-3"
                >
                  <div className="text-sm font-medium">{row.model}</div>
                  <div className="mt-1 text-[12px] text-slate-600">
                    {fmtTs(row.created_at)} · {row.provider}
                  </div>
                  <div className="mt-2 grid grid-cols-2 gap-2 text-sm text-slate-700">
                    <div>Prompt: {formatNumber(row.prompt_tokens)}</div>
                    <div>Completion: {formatNumber(row.completion_tokens)}</div>
                    <div>Total: {formatNumber(row.total_tokens)}</div>
                    <div>Cost: {formatMoney(row.cost_usd)}</div>
                  </div>
                </div>
              ))}
            </div>
          )}

          {tab === "logs" && (
            <div className="space-y-2">
              {loading && (
                <div className="text-sm text-slate-600">Loading…</div>
              )}
              {!loading && logRows.length === 0 && (
                <div className="text-sm text-slate-600">No logs found.</div>
              )}
              {logRows.map((row) => (
                <div
                  key={row.id}
                  className="rounded-lg border border-border bg-panel p-3"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="text-[12px] text-slate-600">
                      {fmtTs(row.created_at)}
                      {row.node_type ? ` · ${row.node_type}` : ""}
                      {row.node_id ? ` · ${row.node_id}` : ""}
                    </div>
                    <div
                      className={[
                        "text-[11px] uppercase tracking-widest",
                        row.level === "error"
                          ? "text-red-700"
                          : "text-slate-500",
                      ].join(" ")}
                    >
                      {row.level}
                    </div>
                  </div>
                  <div className="mt-2 text-sm text-slate-800 font-mono whitespace-pre-wrap break-words">
                    {row.message}
                  </div>
                  {(row?.payload?.kind === "llm_prompt" ||
                    row?.payload?.prompt_template ||
                    row?.payload?.user_prompt) && (
                    <details className="mt-3 rounded-md border border-border bg-surface p-2">
                      <summary className="cursor-pointer text-[12px] text-slate-700">
                        Prompt
                        {row?.payload?.mode ? ` · ${row.payload.mode}` : ""}
                        {row?.payload?.model ? ` · ${row.payload.model}` : ""}
                      </summary>
                      {row?.payload?.prompt_template && (
                        <div className="mt-2">
                          <div className="text-[11px] text-slate-600 uppercase tracking-widest">
                            Prompt template
                          </div>
                          <pre className="mt-1 text-[12px] text-slate-800 font-mono whitespace-pre-wrap break-words">
                            {row.payload.prompt_template}
                          </pre>
                        </div>
                      )}
                      {row?.payload?.user_prompt && (
                        <div className="mt-3">
                          <div className="text-[11px] text-slate-600 uppercase tracking-widest">
                            Rendered user prompt
                          </div>
                          <pre className="mt-1 text-[12px] text-slate-800 font-mono whitespace-pre-wrap break-words">
                            {row.payload.user_prompt}
                          </pre>
                        </div>
                      )}
                      {row?.payload?.system_prompt && (
                        <div className="mt-3">
                          <div className="text-[11px] text-slate-600 uppercase tracking-widest">
                            System prompt
                          </div>
                          <pre className="mt-1 text-[12px] text-slate-800 font-mono whitespace-pre-wrap break-words">
                            {row.payload.system_prompt}
                          </pre>
                        </div>
                      )}
                    </details>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </aside>
  );
}
