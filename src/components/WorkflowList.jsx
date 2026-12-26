import { useState, useEffect, useCallback } from 'react'
import { useWorkflowStore } from '../store/workflowStore'
import { supabase } from '../lib/supabaseClient'

function formatDate(iso) {
  if (!iso) return ''
  const d = new Date(iso)
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
}

export function WorkflowList() {
  const loadWorkflow = useWorkflowStore(s => s.loadWorkflow)
  const resetWorkflow = useWorkflowStore(s => s.resetWorkflow)
  const savedWorkflowId = useWorkflowStore(s => s.savedWorkflowId)

  const [workflows, setWorkflows] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)

  const fetchList = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const { data, error } = await supabase
        .from('workflows')
        .select('id, name, created_at, updated_at')
        .order('updated_at', { ascending: false })
      if (error) throw error
      setWorkflows(Array.isArray(data) ? data : [])
    } catch (err) {
      setError(err?.message ?? String(err))
      setWorkflows([])
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    fetchList()
  }, [fetchList])

  async function handleLoad(id) {
    try {
      const { data, error } = await supabase
        .from('workflows')
        .select('id, name, definition, view_state')
        .eq('id', id)
        .single()
      if (error) throw error
      loadWorkflow(data.definition, data.view_state ?? null, data.name, data.id)
    } catch (err) {
      setError(err?.message ?? String(err))
    }
  }

  async function handleDelete(id, e) {
    e.stopPropagation()
    if (!confirm('Delete this workflow?')) return
    try {
      const { error } = await supabase
        .from('workflows')
        .delete()
        .eq('id', id)
      if (error) throw error
      if (savedWorkflowId === id) resetWorkflow()
      await fetchList()
    } catch (err) {
      setError(err?.message ?? String(err))
    }
  }

  return (
    <aside className="w-52 flex-shrink-0 bg-panel border-r border-border flex flex-col">
      <div className="px-3 py-3 border-b border-border/70">
        <p className="text-[10px] font-mono text-muted tracking-widest uppercase">Workflows</p>
        <div className="flex gap-1 mt-2">
          <button
            type="button"
            onClick={resetWorkflow}
            className="flex-1 text-xs text-slate-700 hover:text-slate-900 border border-border rounded-md px-2 py-1.5 transition-colors bg-surface hover:bg-panel"
          >
            New
          </button>
          <button
            type="button"
            onClick={fetchList}
            className="text-xs text-slate-600 hover:text-slate-800 border border-border rounded-md px-2 py-1.5 transition-colors bg-panel hover:bg-surface"
            title="Refresh list"
          >
            ↻
          </button>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto p-2">
        {loading && (
          <p className="text-[11px] text-slate-500 px-2 py-2">Loading…</p>
        )}
        {error && (
          <p className="text-[11px] text-red-600 px-2 py-2">{error}</p>
        )}
        {!loading && !error && workflows.length === 0 && (
          <p className="text-[11px] text-slate-500 px-2 py-2">No saved workflows</p>
        )}
        {!loading && workflows.length > 0 && (
          <ul className="space-y-1">
            {workflows.map((w) => (
              <li
                key={w.id}
                onClick={() => handleLoad(w.id)}
                className={[
                  'group flex items-center gap-1 rounded-lg border px-2 py-2 cursor-pointer transition-colors',
                  savedWorkflowId === w.id
                    ? 'bg-accent/15 border-accent'
                    : 'border-border hover:bg-surface',
                ].join(' ')}
              >
                <div className="min-w-0 flex-1">
                  <p className="text-xs font-medium text-slate-800 truncate">{w.name}</p>
                  <p className="text-[10px] text-slate-500">{formatDate(w.updated_at)}</p>
                </div>
                <button
                  type="button"
                  onClick={(e) => handleDelete(w.id, e)}
                  className="opacity-0 group-hover:opacity-100 text-slate-400 hover:text-red-600 text-[10px] px-1"
                  title="Delete"
                >
                  ✕
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </aside>
  )
}
