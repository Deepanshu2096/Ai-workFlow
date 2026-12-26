import { useEffect, useMemo, useState } from 'react'
import { supabase } from '../lib/supabaseClient'
import { EvalRunPanel } from './EvalRunPanel'

function formatMoney(v) {
  if (v === null || v === undefined) return '—'
  const n = Number(v)
  if (Number.isNaN(n)) return '—'
  return `$${n.toFixed(4)}`
}

function formatNumber(v) {
  if (v === null || v === undefined) return '—'
  const n = Number(v)
  if (Number.isNaN(n)) return '—'
  return n.toLocaleString()
}

function fmtTs(v) {
  if (!v) return '—'
  const d = new Date(v)
  if (Number.isNaN(d.getTime())) return String(v)
  return d.toLocaleString()
}

export function EvalPage() {
  const [runs, setRuns] = useState([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')

  const [kind, setKind] = useState('all') // all | workflow | agent | batch_record
  const [status, setStatus] = useState('all') // all | running | succeeded | failed | waiting
  const [query, setQuery] = useState('')

  const [selectedRunId, setSelectedRunId] = useState(null)
  const selectedRun = useMemo(
    () => runs.find((r) => r.run_id === selectedRunId) || null,
    [runs, selectedRunId],
  )

  async function fetchRuns() {
    setLoading(true)
    setError('')
    try {
      let q = supabase
        .from('eval_runs')
        .select(
          'run_id,kind,created_at,finished_at,status,workflow_id,workflow_uuid,agent_id,duration_ms,total_tokens,cost_usd,error,request_id',
        )
        .order('created_at', { ascending: false })
        .limit(200)

      if (kind !== 'all') q = q.eq('kind', kind)
      if (status !== 'all') q = q.eq('status', status)
      if (query.trim()) q = q.ilike('run_id', `%${query.trim()}%`)

      const { data, error: e } = await q
      if (e) throw e
      setRuns(Array.isArray(data) ? data : [])
    } catch (e) {
      setError(e?.message || String(e))
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    fetchRuns()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kind, status])

  return (
    <div className="h-full min-h-0 overflow-hidden">
      <div className="h-full flex flex-col">
        <div className="px-5 py-4 border-b border-border/70 bg-surface">
          <div className="flex items-start justify-between gap-4">
            <div>
              <div className="text-xl font-semibold tracking-tight">Eval</div>
              <div className="text-sm text-slate-600 mt-1">
                Runs, invocations, token usage, and cost.
              </div>
            </div>
            <button
              type="button"
              onClick={fetchRuns}
              className={[
                'px-3 py-2 rounded-lg border text-sm',
                'bg-panel border-border hover:bg-surface',
              ].join(' ')}
              disabled={loading}
            >
              {loading ? 'Refreshing…' : 'Refresh'}
            </button>
          </div>

          <div className="mt-4 flex flex-wrap items-center gap-2">
            <select
              value={kind}
              onChange={(e) => setKind(e.target.value)}
              className="px-3 py-2 rounded-lg border border-border bg-panel text-sm"
            >
              <option value="all">All kinds</option>
              <option value="workflow">Workflow</option>
              <option value="agent">Agent</option>
              <option value="batch_record">Batch record</option>
              <option value="voice_call">Voice call</option>
            </select>

            <select
              value={status}
              onChange={(e) => setStatus(e.target.value)}
              className="px-3 py-2 rounded-lg border border-border bg-panel text-sm"
            >
              <option value="all">All statuses</option>
              <option value="running">Running</option>
              <option value="waiting">Waiting</option>
              <option value="succeeded">Succeeded</option>
              <option value="failed">Failed</option>
            </select>

            <div className="flex-1 min-w-[220px]">
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') fetchRuns()
                }}
                placeholder="Search by run_id…"
                className="w-full px-3 py-2 rounded-lg border border-border bg-panel text-sm"
              />
            </div>

            <button
              type="button"
              onClick={fetchRuns}
              className="px-3 py-2 rounded-lg border border-border bg-panel text-sm hover:bg-surface"
              disabled={loading}
            >
              Apply
            </button>
          </div>

          {error && (
            <div className="mt-3 text-sm text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2">
              {error}
            </div>
          )}
        </div>

        <div className="flex-1 min-h-0 overflow-hidden flex">
          <div className="flex-1 min-w-0 overflow-auto">
            <table className="w-full text-sm">
              <thead className="sticky top-0 bg-surface border-b border-border/70">
                <tr className="text-left text-slate-600">
                  <th className="px-5 py-3 font-medium">Run</th>
                  <th className="px-3 py-3 font-medium">Kind</th>
                  <th className="px-3 py-3 font-medium">Status</th>
                  <th className="px-3 py-3 font-medium">Started</th>
                  <th className="px-3 py-3 font-medium">Duration</th>
                  <th className="px-3 py-3 font-medium">Tokens</th>
                  <th className="px-3 py-3 font-medium">Cost</th>
                  <th className="px-3 py-3 font-medium">Workflow</th>
                  <th className="px-3 py-3 font-medium">Error</th>
                </tr>
              </thead>
              <tbody>
                {runs.length === 0 && !loading && (
                  <tr>
                    <td className="px-5 py-6 text-slate-600" colSpan={9}>
                      No runs found.
                    </td>
                  </tr>
                )}
                {runs.map((r) => {
                  const isSelected = r.run_id === selectedRunId
                  return (
                    <tr
                      key={r.run_id}
                      className={[
                        'border-b border-border/60 hover:bg-panel/70 cursor-pointer',
                        isSelected ? 'bg-accent/10' : '',
                      ].join(' ')}
                      onClick={() => setSelectedRunId(r.run_id)}
                      title="Open run details"
                    >
                      <td className="px-5 py-3 font-mono text-[12px] text-slate-800">
                        {r.run_id}
                      </td>
                      <td className="px-3 py-3">{r.kind}</td>
                      <td className="px-3 py-3">
                        <span
                          className={[
                            'inline-flex items-center px-2 py-0.5 rounded-full text-[12px] border',
                            r.status === 'succeeded'
                              ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                              : r.status === 'failed'
                                ? 'bg-red-50 border-red-200 text-red-800'
                                : r.status === 'waiting'
                                  ? 'bg-amber-50 border-amber-200 text-amber-800'
                                  : 'bg-slate-50 border-slate-200 text-slate-700',
                          ].join(' ')}
                        >
                          {r.status}
                        </span>
                      </td>
                      <td className="px-3 py-3 text-slate-700">
                        {fmtTs(r.created_at)}
                      </td>
                      <td className="px-3 py-3 text-slate-700">
                        {r.duration_ms ? `${formatNumber(r.duration_ms)} ms` : '—'}
                      </td>
                      <td className="px-3 py-3 text-slate-700">
                        {formatNumber(r.total_tokens)}
                      </td>
                      <td className="px-3 py-3 text-slate-700">
                        {formatMoney(r.cost_usd)}
                      </td>
                      <td className="px-3 py-3 text-slate-700">
                        {r.workflow_id || (r.workflow_uuid ? String(r.workflow_uuid) : '—')}
                      </td>
                      <td className="px-3 py-3 text-slate-600 line-clamp-2 max-w-[360px]">
                        {r.error || '—'}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>

          <EvalRunPanel
            open={!!selectedRunId}
            run={selectedRun}
            runId={selectedRunId}
            onClose={() => setSelectedRunId(null)}
          />
        </div>
      </div>
    </div>
  )
}

