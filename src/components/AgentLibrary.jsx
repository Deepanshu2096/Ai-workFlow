import { useEffect, useMemo, useRef, useState } from 'react'
import { supabase } from '../lib/supabaseClient'
import { useWorkflowStore } from '../store/workflowStore'
import { SECTORS, agentsForSector, getSectorById } from '../data/agentCatalog'
import { deepMerge } from '../utils/deepMerge'
import { emptyWorkflowPatch, normalizeWorkflowPatch } from '../utils/agentWorkflowPatch'
import * as XLSX from 'xlsx'
import { AgentWorkflowPatchEditor } from './AgentWorkflowPatchEditor'

const API_BASE = import.meta.env.VITE_BACKEND_API_BASE || 'https://bergauto-backend.onrender.com'

function makeEnvId() {
  try {
    return crypto?.randomUUID?.() ?? `env_${Date.now()}_${Math.random().toString(16).slice(2)}`
  } catch {
    return `env_${Date.now()}_${Math.random().toString(16).slice(2)}`
  }
}

function dbAgentRowToAgent(row) {
  return {
    id: row.id,
    title: row.name,
    subtitle: row.subtitle ?? '',
    description: row.description ?? '',
    sectorId: row.sector_id,
    workflowId: row.workflow_id ?? null,
    environments: Array.isArray(row.environments) ? row.environments : [],
  }
}

function stringifyDefaultInput(v) {
  try {
    if (v == null) return '{}'
    return JSON.stringify(v, null, 2)
  } catch {
    return '{}'
  }
}

function parseEnvWorkflowPatch(env) {
  const raw = env?.workflowPatch ?? env?.workflow_patch
  if (raw && isPlainObject(raw)) return normalizeWorkflowPatch(raw)
  if (typeof env?.workflowPatchText === 'string' && env.workflowPatchText.trim()) {
    try {
      return normalizeWorkflowPatch(JSON.parse(env.workflowPatchText))
    } catch {
      return emptyWorkflowPatch()
    }
  }
  return emptyWorkflowPatch()
}

function isPlainObject(x) {
  return x !== null && typeof x === 'object' && !Array.isArray(x)
}

export function AgentLibrary({ onShowResult, navCollapsed = false }) {
  const [sectorFilter, setSectorFilter] = useState('all')

  const [agents, setAgents] = useState([])
  const [workflows, setWorkflows] = useState([])
  const [loadingAgents, setLoadingAgents] = useState(true)
  const [loadingWorkflows, setLoadingWorkflows] = useState(true)

  const [loadError, setLoadError] = useState(null)

  const [selectedAgentId, setSelectedAgentId] = useState(null)
  const [environmentId, setEnvironmentId] = useState(null)
  const [inputJson, setInputJson] = useState('{}')
  const [localError, setLocalError] = useState(null)

  const fileInputRef = useRef(null)
  const [selectedFileName, setSelectedFileName] = useState('')
  const [fileRows, setFileRows] = useState([])

  const selectedAgent = useMemo(
    () => agents.find((a) => a.id === selectedAgentId) ?? null,
    [agents, selectedAgentId],
  )

  const workflowId = selectedAgent?.workflowId ?? ''

  const activeEnvironment = useMemo(() => {
    if (!selectedAgent?.environments?.length) return null
    return selectedAgent.environments.find((e) => e.id === environmentId) ?? selectedAgent.environments[0]
  }, [selectedAgent, environmentId])

  const setRunState = useWorkflowStore((s) => s.setRunState)
  const setRunResult = useWorkflowStore((s) => s.setRunResult)
  const setRunError = useWorkflowStore((s) => s.setRunError)
  const runState = useWorkflowStore((s) => s.runState)

  const [modalOpen, setModalOpen] = useState(false)
  const [modalMode, setModalMode] = useState('create') // 'create' | 'edit'
  const [editingAgentId, setEditingAgentId] = useState(null)
  const [modalSaving, setModalSaving] = useState(false)
  const [modalError, setModalError] = useState(null)

  const [draftName, setDraftName] = useState('')
  const [draftSubtitle, setDraftSubtitle] = useState('')
  const [draftDescription, setDraftDescription] = useState('')
  const [draftSectorId, setDraftSectorId] = useState('ecommerce')
  const [draftWorkflowId, setDraftWorkflowId] = useState('')
  const [draftEnvironments, setDraftEnvironments] = useState([])

  const [draftWorkflowDefinition, setDraftWorkflowDefinition] = useState(null)
  const [loadingDraftWorkflow, setLoadingDraftWorkflow] = useState(false)
  const [draftWorkflowLoadError, setDraftWorkflowLoadError] = useState(null)

  const sectorTabs = SECTORS.filter((s) => s.id !== 'all')
  const filteredAgents = agentsForSector(agents, sectorFilter)

  useEffect(() => {
    let cancelled = false

    async function fetchAgents() {
      setLoadingAgents(true)
      setLoadError(null)
      try {
        const { data, error } = await supabase
          .from('bergauto_agents')
          .select('id,name,subtitle,description,sector_id,workflow_id,environments,updated_at')
          .order('updated_at', { ascending: false })
        if (error) throw error
        if (cancelled) return
        setAgents((Array.isArray(data) ? data : []).map(dbAgentRowToAgent))
      } catch (err) {
        if (cancelled) return
        setLoadError(err?.message ?? String(err))
        setAgents([])
      } finally {
        if (!cancelled) setLoadingAgents(false)
      }
    }

    async function fetchWorkflows() {
      setLoadingWorkflows(true)
      try {
        const { data, error } = await supabase
          .from('workflows')
          .select('id,name,updated_at')
          .order('updated_at', { ascending: false })
        if (error) throw error
        if (cancelled) return
        setWorkflows(Array.isArray(data) ? data : [])
      } catch {
        if (cancelled) return
        setWorkflows([])
      } finally {
        if (!cancelled) setLoadingWorkflows(false)
      }
    }

    fetchAgents()
    fetchWorkflows()

    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => {
    if (!modalOpen || !draftWorkflowId) {
      setDraftWorkflowDefinition(null)
      setLoadingDraftWorkflow(false)
      setDraftWorkflowLoadError(null)
      return
    }

    let cancelled = false
    setLoadingDraftWorkflow(true)
    setDraftWorkflowLoadError(null)

    supabase
      .from('workflows')
      .select('definition')
      .eq('id', draftWorkflowId)
      .single()
      .then(({ data, error }) => {
        if (cancelled) return
        if (error) throw error
        setDraftWorkflowDefinition(data?.definition ?? null)
      })
      .catch((err) => {
        if (cancelled) return
        setDraftWorkflowDefinition(null)
        setDraftWorkflowLoadError(err?.message ?? String(err))
      })
      .finally(() => {
        if (cancelled) return
        setLoadingDraftWorkflow(false)
      })

    return () => {
      cancelled = true
    }
  }, [modalOpen, draftWorkflowId])

  function openAgent(agent) {
    setSelectedAgentId(agent.id)
    const firstEnv = agent.environments?.[0]
    setEnvironmentId(firstEnv?.id ?? null)
    setInputJson(stringifyDefaultInput(firstEnv?.defaultInput ?? {}))
    setLocalError(null)
  }

  function closeDrawer() {
    setSelectedAgentId(null)
    setEnvironmentId(null)
    setInputJson('{}')
    setLocalError(null)
    setSelectedFileName('')
    setFileRows([])
  }

  function handleEnvironmentChange(nextId) {
    if (!selectedAgent) return
    setEnvironmentId(nextId)
    const env = selectedAgent.environments?.find((e) => e.id === nextId)
    setInputJson(stringifyDefaultInput(env?.defaultInput ?? {}))
    setLocalError(null)
    setSelectedFileName('')
    setFileRows([])
  }

  async function parseFileToRows(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader()
      reader.onerror = () => reject(new Error('Failed to read file'))
      reader.onload = (e) => {
        try {
          const data = new Uint8Array(e.target.result)
          const workbook = XLSX.read(data, { type: 'array' })
          const firstSheetName = workbook.SheetNames[0]
          const sheet = workbook.Sheets[firstSheetName]
          const json = XLSX.utils.sheet_to_json(sheet, { defval: null })
          resolve(json)
        } catch (err) {
          reject(err)
        }
      }
      reader.readAsArrayBuffer(file)
    })
  }

  async function handleFileChosen(file) {
    if (!file) return
    try {
      const rows = await parseFileToRows(file)
      if (!Array.isArray(rows) || rows.length === 0) {
        setLocalError('Uploaded file has no rows to process.')
        return
      }
      setSelectedFileName(file.name)
      setFileRows(rows)
      setLocalError(null)
    } catch (err) {
      setLocalError(`Could not parse file: ${err?.message ?? String(err)}`)
    } finally {
      if (fileInputRef.current) fileInputRef.current.value = ''
    }
  }

  async function runAgentBatch({ workflowId, workflowPatch, envDefaults, userPayload }) {
    if (!fileRows.length) {
      setLocalError('Choose an input file first.')
      return
    }

    const records = fileRows.map((row) => {
      const merged = deepMerge(envDefaults, row ?? {})
      return deepMerge(merged, userPayload)
    })

    const res = await fetch(`${API_BASE}/workflows/run/batch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ workflow_id: workflowId, records, workflow_patch: workflowPatch }),
    })
    const json = await res.json()

    // Catalog optimized workflow may return an async job.
    if (json && typeof json === 'object' && json.job_id) {
      const jobId = json.job_id
      while (true) {
        await new Promise((r) => setTimeout(r, 5000))
        const statusRes = await fetch(`${API_BASE}/workflows/run/batch/${jobId}`)
        const statusJson = await statusRes.json()
        if (!statusRes.ok) throw new Error(statusJson?.detail ?? 'Batch status failed')
        const status = statusJson?.status
        if (status === 'completed') return statusJson?.results ?? []
        if (status === 'failed' || status === 'expired' || status === 'cancelled') {
          throw new Error(statusJson?.error || 'Batch job failed')
        }
      }
    }

    return json
  }

  async function refreshAgents() {
    setLoadingAgents(true)
    try {
      const { data, error } = await supabase
        .from('bergauto_agents')
        .select('id,name,subtitle,description,sector_id,workflow_id,environments,updated_at')
        .order('updated_at', { ascending: false })
      if (error) throw error
      setAgents((Array.isArray(data) ? data : []).map(dbAgentRowToAgent))
    } catch {
      setAgents([])
    } finally {
      setLoadingAgents(false)
    }
  }

  function resetDraftToDefaults() {
    const defaultSector = sectorTabs[0]?.id ?? 'ecommerce'
    const firstWorkflowId = workflows[0]?.id ?? ''

    setDraftName('')
    setDraftSubtitle('')
    setDraftDescription('')
    setDraftSectorId(defaultSector)
    setDraftWorkflowId(firstWorkflowId)
    setDraftEnvironments([
      {
        id: makeEnvId(),
        label: 'Default',
        defaultInputText: '{\n  "text": ""\n}',
        workflowPatch: emptyWorkflowPatch(),
      },
    ])
  }

  function openCreateModal() {
    setModalMode('create')
    setEditingAgentId(null)
    setModalError(null)
    resetDraftToDefaults()
    setModalOpen(true)
  }

  function openEditModal(agent) {
    setModalMode('edit')
    setEditingAgentId(agent.id)
    setModalError(null)

    setDraftName(agent.title ?? '')
    setDraftSubtitle(agent.subtitle ?? '')
    setDraftDescription(agent.description ?? '')
    setDraftSectorId(agent.sectorId ?? 'ecommerce')
    setDraftWorkflowId(agent.workflowId ?? '')

    const envs = Array.isArray(agent.environments) ? agent.environments : []
    setDraftEnvironments(
      envs.length
        ? envs.map((e) => ({
            id: e.id ?? makeEnvId(),
            label: e.label ?? '',
            defaultInputText: stringifyDefaultInput(e.defaultInput ?? {}),
            workflowPatch: parseEnvWorkflowPatch(e),
          }))
        : [
            {
              id: makeEnvId(),
              label: 'Default',
              defaultInputText: '{\n  "text": ""\n}',
              workflowPatch: emptyWorkflowPatch(),
            },
          ],
    )
    setModalOpen(true)
  }

  function closeModal() {
    if (modalSaving) return
    setModalOpen(false)
    setModalError(null)
    setEditingAgentId(null)
  }

  function addEnvironmentRow() {
    setDraftEnvironments((prev) => [
      ...prev,
      {
        id: makeEnvId(),
        label: '',
        defaultInputText: '{\n  "text": ""\n}',
        workflowPatch: emptyWorkflowPatch(),
      },
    ])
  }

  function updateEnvironmentRow(envId, patch) {
    setDraftEnvironments((prev) =>
      prev.map((e) => (e.id === envId ? { ...e, ...patch } : e)),
    )
  }

  function removeEnvironmentRow(envId) {
    setDraftEnvironments((prev) => prev.filter((e) => e.id !== envId))
  }

  async function handleSaveAgent() {
    if (modalSaving) return

    const name = (draftName ?? '').trim()
    const sectorId = draftSectorId
    const workflowId = draftWorkflowId || null

    if (!name) {
      setModalError('Agent name is required.')
      return
    }
    if (!sectorId || sectorId === 'all') {
      setModalError('Please pick a valid sector.')
      return
    }
    if (!workflowId) {
      setModalError('Please select a workflow to run.')
      return
    }
    if (!Array.isArray(draftEnvironments) || draftEnvironments.length === 0) {
      setModalError('Please add at least one environment.')
      return
    }

    const environments = []
    for (const env of draftEnvironments) {
      const label = (env.label ?? '').trim()
      if (!label) {
        setModalError('Each environment needs a label.')
        return
      }
      let parsed
      try {
        parsed = JSON.parse(env.defaultInputText || '{}')
      } catch {
        setModalError(`Invalid JSON in defaultInput for environment "${label}".`)
        return
      }
      if (!isPlainObject(parsed)) {
        setModalError(`defaultInput for environment "${label}" must be a JSON object.`)
        return
      }

      const workflowPatch = normalizeWorkflowPatch(env.workflowPatch)
      if (!isPlainObject(workflowPatch.node_config_by_id)) {
        setModalError(`Workflow patch for environment "${label}" must include node_config_by_id object.`)
        return
      }

      if (draftWorkflowDefinition?.nodes) {
        const knownIds = new Set((draftWorkflowDefinition.nodes ?? []).map((n) => n.id))
        const unknown = Object.keys(workflowPatch.node_config_by_id).filter((id) => !knownIds.has(id))
        if (unknown.length > 0) {
          setModalError(
            `Environment "${label}" references unknown node ids: ${unknown.join(', ')}. Remove them or pick the correct workflow.`,
          )
          return
        }
      }

      environments.push({ id: env.id, label, defaultInput: parsed, workflowPatch })
    }

    setModalError(null)
    setModalSaving(true)

    try {
      const payload = {
        name,
        subtitle: (draftSubtitle ?? '').trim() || null,
        description: (draftDescription ?? '').trim() || null,
        sector_id: sectorId,
        workflow_id: workflowId,
        environments,
      }

      if (modalMode === 'create') {
        const { error } = await supabase.from('bergauto_agents').insert(payload)
        if (error) throw error
      } else {
        const { error } = await supabase.from('bergauto_agents').update(payload).eq('id', editingAgentId)
        if (error) throw error
      }

      await refreshAgents()
      setModalOpen(false)
      setModalError(null)
      setEditingAgentId(null)
    } catch (err) {
      setModalError(err?.message ?? String(err))
    } finally {
      setModalSaving(false)
    }
  }

  async function handleDeleteAgent() {
    if (modalMode !== 'edit') return
    if (!editingAgentId) return
    if (!confirm('Delete this agent?')) return

    setModalSaving(true)
    setModalError(null)
    try {
      const { error } = await supabase.from('bergauto_agents').delete().eq('id', editingAgentId)
      if (error) throw error
      await refreshAgents()

      if (selectedAgentId === editingAgentId) closeDrawer()

      setModalOpen(false)
      setEditingAgentId(null)
    } catch (err) {
      setModalError(err?.message ?? String(err))
    } finally {
      setModalSaving(false)
    }
  }

  async function handleRunAgent() {
    if (!selectedAgent) return
    if (!workflowId) {
      setLocalError('This agent has no workflow selected. Edit the agent to choose one.')
      return
    }

    const envDefaults = activeEnvironment?.defaultInput ?? {}

    let userPayload
    try {
      userPayload = JSON.parse(inputJson || '{}')
    } catch {
      setLocalError('Input JSON is invalid.')
      return
    }
    if (!isPlainObject(userPayload)) {
      setLocalError('Input JSON must be an object.')
      return
    }

    const input = deepMerge(envDefaults, userPayload)
    const workflowPatch = activeEnvironment?.workflowPatch ?? {}

    setLocalError(null)
    setRunState('running')
    setRunResult(null)
    setRunError(null)

    try {
      if (fileRows.length) {
        const results = await runAgentBatch({ workflowId, workflowPatch, envDefaults, userPayload })
        setRunState('success')
        setRunResult({ batch: results })
        onShowResult?.()
        return
      }

      const res = await fetch(`${API_BASE}/workflows/run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ workflow_id: workflowId, input, workflow_patch: workflowPatch }),
      })
      const json = await res.json()
      if (!res.ok) {
        setRunState('error')
        setRunError(JSON.stringify(json, null, 2))
        onShowResult?.()
        return
      }
      setRunState('success')
      setRunResult(json)
      onShowResult?.()
    } catch (err) {
      setRunState('error')
      setRunError(err?.message ?? String(err))
      onShowResult?.()
    }
  }

  const runDisabled = runState === 'running' || !selectedAgent || !workflowId || !activeEnvironment

  const sectionsToRender =
    sectorFilter === 'all'
      ? sectorTabs.map((s) => ({ sector: s, agents: agentsForSector(agents, s.id) }))
      : [{ sector: getSectorById(sectorFilter), agents: filteredAgents }].filter((x) => x.sector)

  return (
    <div className="h-full overflow-auto p-6 relative">
      <div className={`${navCollapsed ? 'max-w-6xl' : 'max-w-5xl'} mx-auto space-y-8`}>
        <header className="space-y-2">
          <div className="flex items-start justify-between gap-6">
            <div className="space-y-2">
              <p className="text-[10px] font-mono text-muted uppercase tracking-widest">Agent library</p>
              <h1 className="text-3xl font-semibold text-slate-900">Run agents by sector</h1>
              <p className="text-sm text-slate-600 leading-relaxed max-w-2xl">
                Each agent runs a saved workflow with merged environment defaults. Create agents from your saved workflows.
              </p>
            </div>

            <div className="flex-shrink-0 pt-1">
              <button
                type="button"
                onClick={openCreateModal}
                disabled={loadingWorkflows || workflows.length === 0}
                className={[
                  'rounded-lg px-4 py-2 text-sm font-semibold transition-colors border',
                  'bg-accent text-white border-accent hover:bg-accent-dim',
                  (loadingWorkflows || workflows.length === 0) ? 'opacity-60 cursor-not-allowed' : '',
                ].join(' ')}
              >
                + Create agent
              </button>
            </div>
          </div>
        </header>

        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => setSectorFilter('all')}
            className={[
              'px-3.5 py-2 rounded-full text-sm font-medium border transition-colors',
              sectorFilter === 'all'
                ? 'bg-accent/15 border-accent text-slate-900'
                : 'bg-surface border-border text-slate-700 hover:bg-panel',
            ].join(' ')}
          >
            All
          </button>
          {sectorTabs.map((s) => (
            <button
              key={s.id}
              type="button"
              onClick={() => setSectorFilter(s.id)}
              className={[
                'px-3.5 py-2 rounded-full text-sm font-medium border transition-colors',
                sectorFilter === s.id
                  ? 'bg-accent/15 border-accent text-slate-900'
                  : 'bg-surface border-border text-slate-700 hover:bg-panel',
              ].join(' ')}
            >
              {s.label}
            </button>
          ))}
        </div>

        {loadError && (
          <div className="rounded-lg border border-red-200 bg-red-50 text-red-800 px-3 py-2 text-sm">
            Failed to load agents: {loadError}
          </div>
        )}

        {loadingAgents && (
          <div className="text-sm text-slate-600 py-4">Loading agents...</div>
        )}

        {!loadingAgents && agents.length === 0 && (
          <div className="rounded-xl border border-border/80 bg-surface p-6 space-y-2">
            <h2 className="text-lg font-semibold text-slate-900">No agents yet</h2>
            <p className="text-sm text-slate-600">
              Create your first agent to bind a saved workflow to sector-specific environment presets.
            </p>
          </div>
        )}

        {agents.length > 0 && (
          <>
            {sectionsToRender.map(({ sector, agents: sectorAgents }) => (
              <section key={sector.id} className="animate-fade-in space-y-4">
                <div className="flex items-end justify-between gap-4 border-b border-border/80 pb-2">
                  <div>
                    <h2 className="text-lg font-semibold text-slate-900">{sector.label}</h2>
                    {sector.blurb && <p className="text-xs text-slate-600 mt-0.5">{sector.blurb}</p>}
                  </div>
                  <p className="text-xs text-muted">{sectorAgents.length} agents</p>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                  {sectorAgents.map((agent) => {
                    const configured = Boolean(agent.workflowId) && (agent.environments?.length ?? 0) > 0
                    return (
                      <button
                        key={agent.id}
                        type="button"
                        onClick={() => openAgent(agent)}
                        className={[
                          'text-left rounded-xl border bg-surface p-4 shadow-sm transition-all',
                          'hover:border-accent/40 hover:shadow-md focus:outline-none focus-visible:ring-2 focus-visible:ring-accent/30',
                          'border-border flex flex-col gap-2 min-h-[140px]',
                        ].join(' ')}
                      >
                        <div className="flex items-start justify-between gap-3">
                          <span className="text-[10px] font-mono uppercase tracking-wider text-accent w-fit">
                            {getSectorById(agent.sectorId)?.label ?? agent.sectorId}
                          </span>
                          <span className="text-[10px] font-mono uppercase tracking-widest text-muted">
                            {agent.environments?.length ?? 0} envs
                          </span>
                        </div>
                        <h3 className="text-base font-semibold text-slate-900 leading-snug">{agent.title}</h3>
                        {agent.subtitle && <p className="text-xs text-slate-500">{agent.subtitle}</p>}
                        <p className="text-sm text-slate-600 line-clamp-2 flex-1">{agent.description}</p>
                        {!configured && (
                          <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200/80 rounded-md px-2 py-1.5 mt-1">
                            Configure workflow + environments in Edit
                          </p>
                        )}
                      </button>
                    )
                  })}
                </div>
              </section>
            ))}
          </>
        )}
      </div>

      {selectedAgent && (
        <>
          <button
            type="button"
            aria-label="Close agent panel"
            className="fixed inset-0 bg-slate-900/20 z-40 animate-fade-in"
            onClick={closeDrawer}
          />
          <aside
            className={[
              'fixed top-0 right-0 h-full w-full max-w-md z-50',
              'bg-panel border-l border-border shadow-xl flex flex-col',
              'animate-slide-in',
            ].join(' ')}
          >
            <div className="p-5 border-b border-border/80 flex items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="text-[10px] font-mono text-muted uppercase tracking-widest">
                  {getSectorById(selectedAgent.sectorId)?.label}
                </p>
                <h2 className="text-xl font-semibold text-slate-900 mt-1">{selectedAgent.title}</h2>
                {selectedAgent.description && <p className="text-sm text-slate-600 mt-1">{selectedAgent.description}</p>}
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => openEditModal(selectedAgent)}
                  className="rounded-lg border border-border bg-surface w-9 h-9 text-slate-600 hover:text-slate-900 hover:bg-canvas text-sm leading-none"
                  aria-label="Edit agent"
                  title="Edit agent"
                >
                  Edit
                </button>
                <button
                  type="button"
                  onClick={closeDrawer}
                  className="flex-shrink-0 rounded-lg border border-border bg-surface w-9 h-9 text-slate-600 hover:text-slate-900 hover:bg-canvas text-lg leading-none"
                  aria-label="Close"
                >
                  X
                </button>
              </div>
            </div>

            <div className="flex-1 overflow-y-auto p-5 space-y-5">
              {!workflowId && (
                <div className="rounded-lg border border-amber-200 bg-amber-50 text-amber-950 text-sm px-3 py-2">
                  This agent has no workflow selected. Open Edit to choose one.
                </div>
              )}

              <div>
                <label htmlFor="agent-env" className="block text-[10px] font-mono text-muted uppercase tracking-widest mb-2">
                  Environment
                </label>
                <select
                  id="agent-env"
                  value={environmentId ?? ''}
                  onChange={(e) => handleEnvironmentChange(e.target.value)}
                  className="w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-slate-900"
                >
                  {(selectedAgent.environments ?? []).map((e) => (
                    <option key={e.id} value={e.id}>
                      {e.label}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <p className="text-[10px] font-mono text-muted uppercase tracking-widest mb-2">
                  Batch input (Excel/CSV)
                </p>
                <div className="flex items-center gap-2">
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept=".xlsx,.xls,.csv"
                    className="hidden"
                    onChange={(e) => handleFileChosen(e.target.files?.[0])}
                  />
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="rounded-lg border border-border bg-surface px-3 py-2 text-sm hover:bg-canvas"
                    disabled={runState === 'running'}
                  >
                    Choose file
                  </button>
                  <div className="text-xs text-slate-600 min-w-0 truncate">
                    {selectedFileName
                      ? `${selectedFileName} (${fileRows.length} rows)`
                      : 'No file selected (optional)'}
                  </div>
                  {selectedFileName && (
                    <button
                      type="button"
                      onClick={() => { setSelectedFileName(''); setFileRows([]) }}
                      className="ml-auto rounded-lg border border-border bg-surface px-3 py-2 text-sm hover:bg-canvas"
                      disabled={runState === 'running'}
                    >
                      Clear
                    </button>
                  )}
                </div>
                {selectedFileName && (
                  <p className="text-xs text-slate-600 mt-2">
                    When a file is selected, “Run agent” will execute a batch run over all rows.
                  </p>
                )}
              </div>

              <div>
                <label
                  htmlFor="agent-input-json"
                  className="block text-[10px] font-mono text-muted uppercase tracking-widest mb-2"
                >
                  Input JSON (merged over environment defaults)
                </label>
                <textarea
                  id="agent-input-json"
                  value={inputJson}
                  onChange={(e) => setInputJson(e.target.value)}
                  rows={12}
                  spellCheck={false}
                  className="w-full rounded-lg border border-border bg-surface font-mono text-xs leading-relaxed px-3 py-2 text-slate-800"
                />
              </div>

              {localError && (
                <p className="text-sm text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2">{localError}</p>
              )}
            </div>

            <div className="p-5 border-t border-border/80 bg-surface/80">
              <button
                type="button"
                disabled={runDisabled}
                onClick={handleRunAgent}
                className={[
                  'w-full rounded-lg px-4 py-3 text-sm font-semibold transition-colors',
                  runDisabled
                    ? 'bg-slate-200 text-slate-500 cursor-not-allowed'
                    : 'bg-accent text-white hover:bg-accent-dim',
                ].join(' ')}
              >
                {runState === 'running' ? 'Running...' : 'Run agent'}
              </button>
            </div>
          </aside>
        </>
      )}

      {modalOpen && (
        <>
          <button
            type="button"
            aria-label="Close create/edit modal"
            className="fixed inset-0 bg-slate-900/20 z-40 animate-fade-in"
            onClick={closeModal}
          />
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 animate-slide-in">
            <div className="w-full max-w-2xl bg-panel border border-border shadow-xl rounded-xl overflow-hidden">
              <div className="p-5 border-b border-border/80 flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-[10px] font-mono text-muted uppercase tracking-widest">
                    {modalMode === 'create' ? 'Create agent' : 'Edit agent'}
                  </p>
                  <h2 className="text-xl font-semibold text-slate-900 mt-1">
                    {modalMode === 'create' ? 'New agent' : 'Configure agent'}
                  </h2>
                </div>
                <button
                  type="button"
                  onClick={closeModal}
                  className="flex-shrink-0 rounded-lg border border-border bg-surface w-9 h-9 text-slate-600 hover:text-slate-900 hover:bg-canvas text-lg leading-none"
                  aria-label="Close modal"
                >
                  X
                </button>
              </div>

              <div className="p-5 max-h-[80vh] overflow-y-auto space-y-5">
                {modalError && (
                  <div className="rounded-lg border border-red-200 bg-red-50 text-red-800 px-3 py-2 text-sm">
                    {modalError}
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-[10px] font-mono text-muted uppercase tracking-widest mb-2">
                      Name
                    </label>
                    <input
                      value={draftName}
                      onChange={(e) => setDraftName(e.target.value)}
                      className="w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-slate-900"
                      placeholder="Agent title"
                    />
                  </div>

                  <div>
                    <label className="block text-[10px] font-mono text-muted uppercase tracking-widest mb-2">
                      Subtitle
                    </label>
                    <input
                      value={draftSubtitle}
                      onChange={(e) => setDraftSubtitle(e.target.value)}
                      className="w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-slate-900"
                      placeholder="Optional"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-[10px] font-mono text-muted uppercase tracking-widest mb-2">
                    Description
                  </label>
                  <textarea
                    value={draftDescription}
                    onChange={(e) => setDraftDescription(e.target.value)}
                    rows={3}
                    className="w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-slate-900"
                    placeholder="What does this agent do?"
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-[10px] font-mono text-muted uppercase tracking-widest mb-2">
                      Sector
                    </label>
                    <select
                      value={draftSectorId}
                      onChange={(e) => setDraftSectorId(e.target.value)}
                      className="w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-slate-900"
                    >
                      {SECTORS.filter((s) => s.id !== 'all').map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.label}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="block text-[10px] font-mono text-muted uppercase tracking-widest mb-2">
                      Workflow to run
                    </label>
                    <select
                      value={draftWorkflowId}
                      onChange={(e) => setDraftWorkflowId(e.target.value)}
                      className="w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-slate-900"
                      disabled={loadingWorkflows}
                    >
                      {loadingWorkflows ? (
                        <option value="">Loading workflows...</option>
                      ) : (
                        workflows.map((w) => (
                          <option key={w.id} value={w.id}>
                            {w.name || w.id}
                          </option>
                        ))
                      )}
                    </select>
                  </div>
                </div>

                <div className="space-y-3">
                  <div className="flex items-center justify-between gap-3">
                    <div>
                      <p className="text-[10px] font-mono text-muted uppercase tracking-widest">Environments</p>
                      <p className="text-xs text-slate-600 mt-1">Each environment defines default input keys for a run.</p>
                    </div>
                    <button
                      type="button"
                      onClick={addEnvironmentRow}
                      className="rounded-lg border border-border bg-surface px-3 py-2 text-sm hover:bg-panel"
                    >
                      + Add environment
                    </button>
                  </div>

                  {draftEnvironments.map((env, idx) => (
                    <div key={env.id} className="rounded-xl border border-border bg-surface p-3 space-y-3">
                      <div className="flex items-center justify-between gap-3">
                        <p className="text-xs font-semibold text-slate-900">
                          Environment {idx + 1}
                        </p>
                        <button
                          type="button"
                          onClick={() => removeEnvironmentRow(env.id)}
                          className="rounded-lg border border-border bg-surface px-3 py-1.5 text-sm text-slate-700 hover:text-slate-900 hover:bg-panel"
                        >
                          Remove
                        </button>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <div>
                          <label className="block text-[10px] font-mono text-muted uppercase tracking-widest mb-2">
                            Label
                          </label>
                          <input
                            value={env.label}
                            onChange={(e) => updateEnvironmentRow(env.id, { label: e.target.value })}
                            className="w-full rounded-lg border border-border bg-panel px-3 py-2 text-sm text-slate-900"
                            placeholder="Sandbox, Production, QA..."
                          />
                        </div>
                        <div className="text-xs text-slate-600">
                          Used as the dropdown name in the run panel.
                        </div>
                      </div>

                      <div>
                        <label className="block text-[10px] font-mono text-muted uppercase tracking-widest mb-2">
                          defaultInput (JSON object)
                        </label>
                        <textarea
                          value={env.defaultInputText}
                          onChange={(e) => updateEnvironmentRow(env.id, { defaultInputText: e.target.value })}
                          rows={6}
                          spellCheck={false}
                          className="w-full rounded-lg border border-border bg-panel font-mono text-xs leading-relaxed px-3 py-2 text-slate-800"
                        />
                      </div>

                      <div>
                        <AgentWorkflowPatchEditor
                          definition={draftWorkflowDefinition}
                          patch={env.workflowPatch}
                          loading={loadingDraftWorkflow}
                          loadError={draftWorkflowLoadError}
                          onChange={(next) => updateEnvironmentRow(env.id, { workflowPatch: next })}
                        />
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              <div className="p-5 border-t border-border/80 bg-surface/80 flex items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  {modalMode === 'edit' && (
                    <button
                      type="button"
                      disabled={modalSaving}
                      onClick={handleDeleteAgent}
                      className="rounded-lg border border-red-200 bg-red-50 px-4 py-2 text-sm font-semibold text-red-800 hover:bg-red-100"
                    >
                      Delete
                    </button>
                  )}
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={modalSaving}
                    onClick={closeModal}
                    className="rounded-lg border border-border bg-surface px-4 py-2 text-sm font-semibold hover:bg-panel"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    disabled={modalSaving}
                    onClick={handleSaveAgent}
                    className="rounded-lg px-4 py-2 text-sm font-semibold transition-colors bg-accent text-white hover:bg-accent-dim"
                  >
                    {modalSaving ? 'Saving...' : 'Save agent'}
                  </button>
                </div>
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  )
}