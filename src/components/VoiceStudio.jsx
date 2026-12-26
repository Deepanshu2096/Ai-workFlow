import { useMemo, useState, useEffect, useCallback } from 'react'
import { ReactFlowProvider } from '@xyflow/react'
import { NodePalette } from './NodePalette'
import { Canvas } from './Canvas'
import { VoiceConfigPanel } from './VoiceConfigPanel'
import { BaseNode } from '../nodes/BaseNode'
import {
  useVoiceStore,
  VOICE_NODE_META,
  VOICE_NODE_TYPES_ORDER,
  buildVoiceSavePayload,
  preflightVoiceCheck,
  validateVoiceAgentOnServer,
} from '../store/voiceStore'
import { supabase } from '../lib/supabaseClient'

const VOICE_DRAG_MIME = 'application/voice-node-type'

const DEFAULT_TEST_INPUT = {
  customer_name: 'Rajesh Kumar',
  phone: '+919876543210',
  outstanding_amount: 12500,
  due_date: '2026-06-10',
}

function formatDate(iso) {
  if (!iso) return ''
  const d = new Date(iso)
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
}

function voiceNodeTypesFactory() {
  const wrap = (type) => (props) => (
    <BaseNode {...props} type={type} metaMap={VOICE_NODE_META} useStore={useVoiceStore} />
  )
  return {
    caller_input: wrap('caller_input'),
    call_script: wrap('call_script'),
    call_output: wrap('call_output'),
  }
}

const voiceNodeTypes = voiceNodeTypesFactory()

export function VoiceStudio() {
  const addNode = useVoiceStore(s => s.addNode)
  const nodes = useVoiceStore(s => s.nodes)
  const edges = useVoiceStore(s => s.edges)
  const agentSettings = useVoiceStore(s => s.agentSettings)
  const agentId = useVoiceStore(s => s.agentId)
  const agentName = useVoiceStore(s => s.agentName)
  const setAgentName = useVoiceStore(s => s.setAgentName)
  const savedVoiceAgentId = useVoiceStore(s => s.savedVoiceAgentId)
  const setSavedVoiceAgentId = useVoiceStore(s => s.setSavedVoiceAgentId)
  const loadVoiceAgent = useVoiceStore(s => s.loadVoiceAgent)
  const resetVoiceAgent = useVoiceStore(s => s.resetVoiceAgent)
  const loadPtpTemplate = useVoiceStore(s => s.loadPtpTemplate)
  const runMockTestCall = useVoiceStore(s => s.runMockTestCall)
  const runState = useVoiceStore(s => s.runState)
  const runResult = useVoiceStore(s => s.runResult)
  const runError = useVoiceStore(s => s.runError)
  const showTestResult = useVoiceStore(s => s.showTestResult)
  const setShowTestResult = useVoiceStore(s => s.setShowTestResult)

  const [agents, setAgents] = useState([])
  const [listLoading, setListLoading] = useState(true)
  const [listError, setListError] = useState(null)
  const [saving, setSaving] = useState(false)
  const [saveMessage, setSaveMessage] = useState(null)
  const [testInputJson, setTestInputJson] = useState(JSON.stringify(DEFAULT_TEST_INPUT, null, 2))
  const [showTestInput, setShowTestInput] = useState(false)

  const handlePaletteAdd = useMemo(() => {
    return (type) => addNode(type, { x: 100 + nodes.length * 220, y: 200 })
  }, [addNode, nodes.length])

  const fetchList = useCallback(async () => {
    setListLoading(true)
    setListError(null)
    try {
      const { data, error } = await supabase
        .from('voice_agents')
        .select('id, name, created_at, updated_at')
        .order('updated_at', { ascending: false })
      if (error) throw error
      setAgents(Array.isArray(data) ? data : [])
    } catch (err) {
      setListError(err?.message ?? String(err))
      setAgents([])
    } finally {
      setListLoading(false)
    }
  }, [])

  useEffect(() => {
    fetchList()
  }, [fetchList])

  async function handleLoad(id) {
    try {
      const { data, error } = await supabase
        .from('voice_agents')
        .select('id, name, definition, view_state')
        .eq('id', id)
        .single()
      if (error) throw error
      loadVoiceAgent(data.definition, data.view_state ?? null, data.name, data.id)
      setSaveMessage(null)
    } catch (err) {
      setListError(err?.message ?? String(err))
    }
  }

  async function handleDelete(id, e) {
    e.stopPropagation()
    if (!confirm('Delete this voice agent?')) return
    try {
      const { error } = await supabase.from('voice_agents').delete().eq('id', id)
      if (error) throw error
      if (savedVoiceAgentId === id) resetVoiceAgent()
      await fetchList()
    } catch (err) {
      setListError(err?.message ?? String(err))
    }
  }

  async function handleSave() {
    setSaving(true)
    setSaveMessage(null)
    try {
      const clientErrors = preflightVoiceCheck(nodes, edges, agentSettings)
      if (clientErrors.length > 0) {
        setSaveMessage(clientErrors.join(' '))
        return
      }

      const { definition, view_state } = buildVoiceSavePayload(nodes, edges, agentSettings, agentId)
      const validation = await validateVoiceAgentOnServer(definition)
      if (!validation.valid) {
        setSaveMessage((validation.errors || []).join(' ') || 'Validation failed')
        return
      }

      const row = {
        name: agentName,
        definition,
        view_state,
        updated_at: new Date().toISOString(),
      }

      if (savedVoiceAgentId) {
        const { data, error } = await supabase
          .from('voice_agents')
          .update(row)
          .eq('id', savedVoiceAgentId)
          .select('id')
          .single()
        if (error) throw error
        setSavedVoiceAgentId(data.id)
      } else {
        const { data, error } = await supabase
          .from('voice_agents')
          .insert(row)
          .select('id')
          .single()
        if (error) throw error
        setSavedVoiceAgentId(data.id)
      }
      setSaveMessage('Saved')
      await fetchList()
    } catch (err) {
      setSaveMessage(`Save failed: ${err?.message ?? String(err)}`)
    } finally {
      setSaving(false)
    }
  }

  async function handleTestCall() {
    let callerInput
    try {
      callerInput = JSON.parse(testInputJson)
    } catch {
      setShowTestResult(true)
      useVoiceStore.setState({
        runState: 'error',
        runError: 'Invalid JSON for test caller input.',
        runResult: null,
      })
      return
    }
    setShowTestInput(false)
    await runMockTestCall(callerInput)
  }

  const isRunning = runState === 'running'

  return (
    <ReactFlowProvider>
      <div className="flex flex-col h-full overflow-hidden bg-canvas">
        <div className="flex-shrink-0 border-b border-border bg-panel px-4 py-3 space-y-2">
          <div className="flex flex-wrap items-center gap-3">
            <div className="min-w-0 flex-1">
              <p className="text-[10px] font-mono text-muted uppercase tracking-widest">Voice Studio</p>
              <input
                className="mt-1 w-full max-w-md bg-transparent text-lg font-semibold text-slate-900 focus:outline-none border-b border-transparent focus:border-accent"
                value={agentName}
                onChange={e => setAgentName(e.target.value)}
              />
              <p className="text-xs text-slate-500 mt-0.5">PTP / Collection voice agents</p>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setShowTestInput(v => !v)}
                disabled={isRunning}
                className="text-xs border border-border rounded-lg px-3 py-2 bg-surface hover:bg-panel disabled:opacity-50"
              >
                Test Call
              </button>
              <button
                type="button"
                onClick={handleSave}
                disabled={saving}
                className="text-xs rounded-lg px-3 py-2 bg-accent text-white font-medium hover:opacity-90 disabled:opacity-50"
              >
                {saving ? 'Saving…' : savedVoiceAgentId ? 'Update' : 'Save'}
              </button>
            </div>
          </div>

          {showTestInput && (
            <div className="rounded-lg border border-border bg-surface p-3 space-y-2">
              <p className="text-[10px] font-mono text-muted uppercase tracking-wider">Test caller JSON</p>
              <textarea
                rows={5}
                className="w-full bg-panel border border-border rounded px-2 py-1.5 text-xs font-mono text-slate-800 resize-none focus:outline-none focus:border-accent"
                value={testInputJson}
                onChange={e => setTestInputJson(e.target.value)}
              />
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={handleTestCall}
                  disabled={isRunning}
                  className="text-xs rounded-lg px-3 py-1.5 bg-accent text-white disabled:opacity-50"
                >
                  {isRunning ? 'Calling…' : 'Run mock call'}
                </button>
                <button
                  type="button"
                  onClick={() => setShowTestInput(false)}
                  className="text-xs border border-border rounded-lg px-3 py-1.5"
                >
                  Cancel
                </button>
              </div>
            </div>
          )}

          {(saveMessage || listError) && (
            <p className={`text-xs ${saveMessage?.startsWith('Save failed') || listError ? 'text-red-600' : 'text-emerald-600'}`}>
              {saveMessage || listError}
            </p>
          )}

          {showTestResult && (
            <div className="rounded-lg border border-border bg-surface overflow-hidden">
              <div className="flex items-center justify-between px-3 py-2 border-b border-border bg-panel">
                <span className="text-[10px] font-mono text-muted uppercase tracking-widest">Test result</span>
                <button type="button" onClick={() => setShowTestResult(false)} className="text-xs text-slate-500 hover:text-slate-800">✕</button>
              </div>
              <div className="p-3 max-h-48 overflow-y-auto">
                {isRunning && <p className="text-xs text-slate-500">Simulating call…</p>}
                {runState === 'error' && <p className="text-xs text-red-600">{runError}</p>}
                {runState === 'success' && runResult && (
                  <div className="space-y-3">
                    <div className="flex items-center gap-2">
                      <span className="text-[10px] font-mono uppercase px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-700 border border-emerald-500/30">
                        {runResult.call_status}
                      </span>
                      {runResult.ptp_date && (
                        <span className="text-xs text-slate-600">PTP: {runResult.ptp_date}</span>
                      )}
                      <span className="text-[10px] text-slate-500">{runResult.duration_seconds}s · mock</span>
                    </div>
                    <div className="space-y-1.5">
                      {(runResult.transcript ?? []).map((line, i) => (
                        <div
                          key={i}
                          className={[
                            'text-xs rounded-lg px-2 py-1.5 max-w-[90%]',
                            line.role === 'assistant'
                              ? 'bg-rose-500/10 text-slate-800 mr-auto'
                              : 'bg-panel text-slate-700 ml-auto text-right',
                          ].join(' ')}
                        >
                          <span className="text-[9px] font-mono uppercase text-slate-500 block">{line.role}</span>
                          {line.text}
                        </div>
                      ))}
                    </div>
                    <details className="text-[10px]">
                      <summary className="cursor-pointer text-slate-500">Raw JSON</summary>
                      <pre className="mt-1 p-2 bg-panel rounded border border-border overflow-x-auto font-mono text-slate-700">
                        {JSON.stringify(runResult, null, 2)}
                      </pre>
                    </details>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>

        <div className="flex flex-1 min-h-0">
          <aside className="w-52 flex-shrink-0 bg-panel border-r border-border flex flex-col">
            <div className="px-3 py-3 border-b border-border/70">
              <p className="text-[10px] font-mono text-muted tracking-widest uppercase">Voice Agents</p>
              <div className="flex flex-col gap-1 mt-2">
                <button
                  type="button"
                  onClick={loadPtpTemplate}
                  className="text-xs text-slate-700 hover:text-slate-900 border border-border rounded-md px-2 py-1.5 bg-accent/10 border-accent/30"
                >
                  PTP template
                </button>
                <div className="flex gap-1">
                  <button
                    type="button"
                    onClick={resetVoiceAgent}
                    className="flex-1 text-xs text-slate-700 hover:text-slate-900 border border-border rounded-md px-2 py-1.5 bg-surface hover:bg-panel"
                  >
                    New
                  </button>
                  <button
                    type="button"
                    onClick={fetchList}
                    className="text-xs text-slate-600 border border-border rounded-md px-2 py-1.5"
                    title="Refresh"
                  >
                    ↻
                  </button>
                </div>
              </div>
            </div>
            <div className="flex-1 overflow-y-auto p-2">
              {listLoading && <p className="text-[11px] text-slate-500 px-2 py-2">Loading…</p>}
              {!listLoading && agents.length === 0 && (
                <p className="text-[11px] text-slate-500 px-2 py-2">No saved agents</p>
              )}
              <ul className="space-y-1">
                {agents.map(a => (
                  <li
                    key={a.id}
                    onClick={() => handleLoad(a.id)}
                    className={[
                      'group flex items-center gap-1 rounded-lg border px-2 py-2 cursor-pointer transition-colors',
                      savedVoiceAgentId === a.id ? 'bg-accent/15 border-accent' : 'border-border hover:bg-surface',
                    ].join(' ')}
                  >
                    <div className="min-w-0 flex-1">
                      <p className="text-xs font-medium text-slate-800 truncate">{a.name}</p>
                      <p className="text-[10px] text-slate-500">{formatDate(a.updated_at)}</p>
                    </div>
                    <button
                      type="button"
                      onClick={e => handleDelete(a.id, e)}
                      className="opacity-0 group-hover:opacity-100 text-slate-400 hover:text-red-600 text-[10px]"
                    >
                      ✕
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          </aside>

          <NodePalette
            onAddNode={handlePaletteAdd}
            meta={VOICE_NODE_META}
            order={VOICE_NODE_TYPES_ORDER}
            dragMimeType={VOICE_DRAG_MIME}
            title="Voice Nodes"
          />
          <Canvas
            useStore={useVoiceStore}
            registeredNodeTypes={voiceNodeTypes}
            dragMimeType={VOICE_DRAG_MIME}
            metaMap={VOICE_NODE_META}
            hasActiveKey="hasActiveAgent"
            emptySelectHint="Load PTP template or create a new voice agent"
            emptyCanvasHint="Drag voice nodes from the palette or click to add them"
          />
          <VoiceConfigPanel />
        </div>
      </div>
    </ReactFlowProvider>
  )
}
