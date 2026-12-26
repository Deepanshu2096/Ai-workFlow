import { useEffect, useRef, useState } from 'react'
import { useWorkflowStore } from '../store/workflowStore'
import { serializeWorkflow, preflightCheck, buildSavePayload } from '../utils/serialize'
import * as XLSX from 'xlsx'
import BergLogo from '../assets/B-logo.svg'
import { supabase } from '../lib/supabaseClient'
import { useVapiWebCall } from '../hooks/useVapiWebCall'


const API_BASE = import.meta.env.VITE_BACKEND_API_BASE || 'https://bergauto-backend.onrender.com'

export function Toolbar({ onShowResult }) {
  const nodes          = useWorkflowStore(s => s.nodes)
  const edges          = useWorkflowStore(s => s.edges)
  const workflowId       = useWorkflowStore(s => s.workflowId)
  const workflowName     = useWorkflowStore(s => s.workflowName)
  const setWorkflowName  = useWorkflowStore(s => s.setWorkflowName)
  const savedWorkflowId  = useWorkflowStore(s => s.savedWorkflowId)
  const setSavedWorkflowId = useWorkflowStore(s => s.setSavedWorkflowId)
  const runState       = useWorkflowStore(s => s.runState)
  const setRunState    = useWorkflowStore(s => s.setRunState)
  const setRunResult   = useWorkflowStore(s => s.setRunResult)
  const setRunError    = useWorkflowStore(s => s.setRunError)

  const [inputJson, setInputJson]         = useState('{"text": "[Input test row here]"}')
  const [showInput, setShowInput]         = useState(false)
  const [preflight, setPreflight]         = useState([])
  const [editingName, setEditingName]     = useState(false)
  const [saving, setSaving]               = useState(false)

  // Batch file state
  const fileInputRef                      = useRef(null)
  const [selectedFileName, setSelectedFileName] = useState('')
  const [fileRows, setFileRows]           = useState([])
  const [previewHeaders, setPreviewHeaders] = useState([])
  const [previewRows, setPreviewRows]     = useState([])
  const [outputUrl, setOutputUrl]         = useState(null)

  const [voiceSession, setVoiceSession] = useState(null)
  const [voiceFinalizing, setVoiceFinalizing] = useState(false)
  const wasVoiceConnectedRef = useRef(false)

  const {
    isConfigured: vapiConfigured,
    isConnected: vapiConnected,
    isSpeaking: vapiSpeaking,
    transcript: vapiTranscript,
    error: vapiError,
    startSession,
    stopSession,
    clearTranscript,
  } = useVapiWebCall()

  // Cache batch-upload UI state per active workflow so previews don't leak across workflows.
  const workflowKey = savedWorkflowId ? `saved:${savedWorkflowId}` : `local:${workflowId}`
  const batchStateCacheRef = useRef(new Map())
  const activeWorkflowKeyRef = useRef(workflowKey)
  const BATCH_CACHE_CAP = 8

  function snapshotBatchState() {
    return {
      selectedFileName,
      fileRows,
      previewHeaders,
      previewRows,
      outputUrl,
    }
  }

  function hydrateBatchState(entry) {
    setSelectedFileName(entry?.selectedFileName ?? '')
    setFileRows(entry?.fileRows ?? [])
    setPreviewHeaders(entry?.previewHeaders ?? [])
    setPreviewRows(entry?.previewRows ?? [])
    setOutputUrl(entry?.outputUrl ?? null)
  }

  function touchCacheKey(key, entry) {
    const cache = batchStateCacheRef.current
    if (cache.has(key)) cache.delete(key) // bump to most-recent
    cache.set(key, entry)

    while (cache.size > BATCH_CACHE_CAP) {
      const lruKey = cache.keys().next().value
      const evicted = cache.get(lruKey)
      cache.delete(lruKey)
      if (evicted?.outputUrl) URL.revokeObjectURL(evicted.outputUrl)
    }
  }

  useEffect(() => {
    // Persist outgoing workflow's batch state.
    const prevKey = activeWorkflowKeyRef.current
    touchCacheKey(prevKey, snapshotBatchState())

    // Switch active key, then hydrate incoming workflow's batch state (or clear).
    activeWorkflowKeyRef.current = workflowKey
    const nextEntry = batchStateCacheRef.current.get(workflowKey)
    hydrateBatchState(nextEntry)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workflowKey])

  useEffect(() => {
    return () => {
      // Cleanup any object URLs we've created across workflows.
      const cache = batchStateCacheRef.current
      for (const entry of cache.values()) {
        if (entry?.outputUrl) URL.revokeObjectURL(entry.outputUrl)
      }
      cache.clear()
      if (outputUrl) URL.revokeObjectURL(outputUrl)
    }
    // We intentionally do this once on unmount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  async function pollWorkflowRunCompletion(runId) {
    const maxAttempts = 45
    for (let i = 0; i < maxAttempts; i++) {
      const { data, error } = await supabase
        .from('eval_runs')
        .select('status, output_summary, error')
        .eq('run_id', runId)
        .maybeSingle()
      if (error) throw error
      if (data && data.status !== 'waiting' && data.status !== 'running') {
        return data
      }
      await new Promise(r => setTimeout(r, 2000))
    }
    throw new Error('Timed out waiting for workflow to finish after voice call.')
  }

  useEffect(() => {
    if (vapiConnected) {
      wasVoiceConnectedRef.current = true
      return
    }
    if (!wasVoiceConnectedRef.current || !voiceSession || voiceFinalizing) return

    wasVoiceConnectedRef.current = false
    setVoiceFinalizing(true)
    setRunState('running')

    ;(async () => {
      try {
        const row = await pollWorkflowRunCompletion(voiceSession.run_id)
        const prior = useWorkflowStore.getState().runResult || {}
        const outputSummary = row.output_summary || {}
        setRunState('success')
        setRunResult({
          ...prior,
          run_id: voiceSession.run_id,
          data: outputSummary.output || prior.data || {},
          meta: { ...(prior.meta || {}), status: row.status, voice_outcome: outputSummary },
          status: row.status,
        })
        setVoiceSession(null)
        onShowResult()
      } catch (err) {
        setRunState('error')
        setRunError(err?.message ?? String(err))
        onShowResult()
      } finally {
        setVoiceFinalizing(false)
      }
    })()
  }, [vapiConnected, voiceSession, voiceFinalizing, onShowResult, setRunState, setRunResult, setRunError])

  async function handleStartBrowserCall() {
    if (!voiceSession) return
    clearTranscript()
    await startSession({
      assistantId: voiceSession.vapi_assistant_id,
      variableValues: voiceSession.variable_values,
      metadata: {
        wait_key: voiceSession.wait_key,
        voice_eval_run_id: voiceSession.voice_eval_run_id,
        run_id: voiceSession.run_id,
      },
    })
  }

  async function handleRun() {
    // Client-side preflight
    const errors = preflightCheck(nodes, edges)
    if (errors.length > 0) { setPreflight(errors); return }
    setPreflight([])

    let inputData
    try {
      inputData = JSON.parse(inputJson)
    } catch {
      setPreflight(['Input JSON is not valid. Check your input data.'])
      return
    }

    setRunState('running')
    setRunResult(null)
    setRunError(null)
    setVoiceSession(null)
    setVoiceFinalizing(false)
    wasVoiceConnectedRef.current = false

    try {
      const body = savedWorkflowId
        ? { workflow_id: savedWorkflowId, input: inputData }
        : { workflow: serializeWorkflow(nodes, edges, workflowId), input: inputData }
      const res = await fetch(`${API_BASE}/workflows/run`, {
        method:  'POST',
        headers: { 'Content-Type': 'application/json' },
        body:    JSON.stringify(body),
      })

      const json = await res.json()

      if (!res.ok) {
        setRunState('error')
        setRunError(JSON.stringify(json, null, 2))
        onShowResult()
        return
      }

      if (json.meta?.status === 'waiting' && json.meta?.voice_session) {
        setRunState('voice_active')
        setRunResult(json)
        setVoiceSession({
          ...json.meta.voice_session,
          wait_key: json.meta.wait_key,
          run_id: json.run_id,
        })
        return
      }

      setRunState('success')
      setRunResult(json)
      onShowResult()
    } catch (err) {
      setRunState('error')
      setRunError(err.message)
      onShowResult()
    }
  }

  function resetOutputUrl() {
    if (outputUrl) {
      URL.revokeObjectURL(outputUrl)
      setOutputUrl(null)
    }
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

    resetOutputUrl()

    const errors = preflightCheck(nodes, edges)
    if (errors.length > 0) { setPreflight(errors); return }
    setPreflight([])

    try {
      const rows = await parseFileToRows(file)

      if (!Array.isArray(rows) || rows.length === 0) {
        setPreflight(['Uploaded file has no rows to process.'])
        return
      }

      setSelectedFileName(file.name)
      setFileRows(rows)

      const headers = Object.keys(rows[0] ?? {})
      setPreviewHeaders(headers)
      setPreviewRows(rows.slice(0, 5))

      setPreflight([`Ready: ${rows.length} rows loaded from "${file.name}". Click "Run Workflow" to execute.`])
    } catch (err) {
      setPreflight([`Could not parse file: ${err.message}`])
    } finally {
      if (fileInputRef.current) {
        fileInputRef.current.value = ''
      }
    }
  }

  async function handleRunBatch() {
    if (!fileRows.length) {
      setPreflight(['Choose an input file first using "Choose File".'])
      return
    }

    const errors = preflightCheck(nodes, edges)
    if (errors.length > 0) { setPreflight(errors); return }
    setPreflight([])

    resetOutputUrl()

    setRunState('running')
    setRunResult(null)
    setRunError(null)

    try {
      const body = savedWorkflowId
        ? { workflow_id: savedWorkflowId, records: fileRows }
        : { workflow: serializeWorkflow(nodes, edges, workflowId), records: fileRows }
      const res = await fetch(`${API_BASE}/workflows/run/batch`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })

      let json = await res.json()

      if (!res.ok) {
        setRunState('error')
        setRunError(JSON.stringify(json, null, 2))
        onShowResult()
        return
      }

      // Catalog workflow: OpenAI Batch job (async) — poll until complete
      if (json.job_id) {
        const jobId = json.job_id
        const pollIntervalMs = 5000
        let batchResults = null
        while (true) {
          const statusRes = await fetch(`${API_BASE}/workflows/run/batch/${jobId}`)
          const statusJson = await statusRes.json()
          if (!statusRes.ok) {
            setRunState('error')
            setRunError(JSON.stringify(statusJson, null, 2))
            onShowResult()
            return
          }
          const phase = statusJson.phase
          const total = statusJson.total_rows
          if (phase === 1) {
            setPreflight([
              `OpenAI Batch: phase 1/2 (planner + descriptions)${total != null ? ` — ${total} rows` : ''}…`,
            ])
          } else if (phase === 2) {
            setPreflight([
              `OpenAI Batch: phase 2/2 (generating shots)${total != null ? ` — ${total} rows` : ''}…`,
            ])
          } else if (statusJson.status === 'queued') {
            setPreflight(['OpenAI Batch: job queued, starting…'])
          }
          if (statusJson.status === 'completed') {
            batchResults = statusJson.results
            break
          }
          if (statusJson.status === 'failed') {
            setRunState('error')
            setRunError(statusJson.error || 'Batch job failed')
            onShowResult()
            return
          }
          await new Promise(r => setTimeout(r, pollIntervalMs))
        }
        json = batchResults
      }

      if (!Array.isArray(json)) {
        setRunState('error')
        setRunError('Batch run did not return results array')
        onShowResult()
        return
      }

      const outputRows = json.map((run, index) => {
        const row = {
          ...fileRows[index],
          ...run.data,
        }

        const images = run?.data?.catalog_images
        if (Array.isArray(images)) {
          // Flatten for Excel output only.
          delete row.catalog_images
          for (let i = 0; i < 5; i += 1) {
            row[`catalog_image_url_${i + 1}`] = images[i] ?? null
          }
        }

        return row
      })

      const outWorkbook = XLSX.utils.book_new()
      const outSheet = XLSX.utils.json_to_sheet(outputRows)
      XLSX.utils.book_append_sheet(outWorkbook, outSheet, 'Results')

      const outArray = XLSX.write(outWorkbook, { type: 'array', bookType: 'xlsx' })
      const blob = new Blob([outArray], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' })
      const url = URL.createObjectURL(blob)
      setOutputUrl(url)

      setRunState('success')
      setRunResult({ batch: json })
      setPreflight(['Batch run complete. Click "Download Output" to save results.'])
      onShowResult()
    } catch (err) {
      setRunState('error')
      setRunError(err.message)
      onShowResult()
    }
  }

  async function handleValidate() {
    const errors = preflightCheck(nodes, edges)
    if (errors.length > 0) { setPreflight(errors); return }
    setPreflight([])

    try {
      const workflow = serializeWorkflow(nodes, edges, workflowId)
      const res  = await fetch(`${API_BASE}/workflows/validate`, {
        method:  'POST',
        headers: { 'Content-Type': 'application/json' },
        body:    JSON.stringify(workflow),
      })
      const json = await res.json()
      if (json.valid) {
        setPreflight(['✓ Workflow is valid'])
      } else {
        setPreflight(json.errors)
      }
    } catch (err) {
      setPreflight([`Could not reach backend: ${err.message}`])
    }
  }

  async function handleSave() {
    if (nodes.length === 0) {
      setPreflight(['Add at least one node before saving.'])
      return
    }
    setPreflight([])
    setSaving(true)
    try {
      const { definition, view_state } = buildSavePayload(nodes, edges, workflowId)
      const isUpdate = !!savedWorkflowId
      if (isUpdate) {
        const { data, error } = await supabase
          .from('workflows')
          .update({ name: workflowName, definition, view_state })
          .eq('id', savedWorkflowId)
          .select('id')
          .single()
        if (error) throw error
        setSavedWorkflowId(data.id)
      } else {
        const { data, error } = await supabase
          .from('workflows')
          .insert({ name: workflowName, definition, view_state })
          .select('id')
          .single()
        if (error) throw error
        setSavedWorkflowId(data.id)
      }
      setPreflight(['✓ Workflow saved'])
    } catch (err) {
      setPreflight([`Save failed: ${err?.message ?? String(err)}`])
    } finally {
      setSaving(false)
    }
  }

  const isRunning = runState === 'running' || runState === 'voice_active' || voiceFinalizing

  function handleRunClick() {
    if (fileRows.length > 0) {
      // If a file is loaded, run batch over the file rows
      handleRunBatch()
    } else {
      // Otherwise, run single JSON input
      handleRun()
    }
  }

  return (
    <div className="flex flex-col border-b border-border bg-surface z-10 shadow-[0_1px_0_rgba(15,23,42,0.06)]">
      <div className="flex items-center gap-3 px-4 h-16 relative">        

        <div className="w-px h-5 bg-border" />

        {/* Workflow name */}
        {editingName ? (
          <input
            autoFocus
            className="bg-transparent border-b border-accent text-sm text-slate-900 focus:outline-none px-1 w-44"
            value={workflowName}
            onChange={e => setWorkflowName(e.target.value)}
            onBlur={() => setEditingName(false)}
            onKeyDown={e => e.key === 'Enter' && setEditingName(false)}
          />
        ) : (
          <button
            onClick={() => setEditingName(true)}
            className="text-sm text-slate-700 hover:text-slate-900 transition-colors"
          >
            {workflowName}
          </button>
        )}

        <span className="text-[10px] font-mono text-slate-600 border border-border rounded-full px-2 py-0.5 bg-panel/70">
          {nodes.length} nodes · {edges.length} edges
        </span>

        <div className="flex-1" />

        {/* Run (single JSON or batch if file is loaded) */}
        <button
          onClick={handleRunClick}
          disabled={isRunning}
          className={[
            'flex items-center gap-2 text-xs font-semibold px-4 py-1.5 rounded-md transition-all shadow-sm',
            'absolute left-1/2 -translate-x-1/2',
            isRunning
              ? 'bg-panel text-muted cursor-not-allowed border border-border'
              : 'bg-accent text-white hover:brightness-110 border border-transparent',
          ].join(' ')}
        >
          {isRunning ? (
            <><span className="w-2 h-2 rounded-md bg-accent animate-ping" />Running...</>
          ) : (
            <>▶ Run Workflow</>
          )}
        </button>

        {/* Input toggle */}
        <button
          onClick={() => setShowInput(s => !s)}
          className="text-xs text-slate-700 hover:text-slate-900 border border-border rounded-full px-3 py-1 transition-colors bg-panel/70 hover:bg-panel"
        >
          {showInput ? 'Hide Input' : 'Test Single Input'}
        </button>

        {/* Validate */}
        <button
          onClick={handleValidate}
          className="text-xs text-slate-700 hover:text-slate-900 border border-border rounded-full px-3 py-1 transition-colors bg-panel/70 hover:bg-panel"
        >
          Validate
        </button>

        {/* Save */}
        <button
          onClick={handleSave}
          disabled={saving || nodes.length === 0}
          className="text-xs text-slate-700 hover:text-slate-900 border border-border rounded-full px-3 py-1 transition-colors bg-panel/70 hover:bg-panel disabled:opacity-50"
        >
          {saving ? 'Saving...' : 'Save'}
        </button>

        {/* Batch file controls */}
        <button
          type="button"
          disabled={isRunning}
          onClick={() => fileInputRef.current?.click()}
          className="text-xs text-slate-700 hover:text-slate-900 border border-border rounded-full px-3 py-1 transition-colors bg-panel/70 hover:bg-panel disabled:opacity-50"
        >
          {selectedFileName ? 'Change File' : 'Choose File'}
        </button>

        <button
          type="button"
          disabled={!outputUrl}
          onClick={() => {
            if (!outputUrl) return
            const a = document.createElement('a')
            a.href = outputUrl
            a.download = selectedFileName
              ? selectedFileName.replace(/\.(xlsx|xls|csv)$/i, '') + '-results.xlsx'
              : 'workflow-results.xlsx'
            document.body.appendChild(a)
            a.click()
            a.remove()
          }}
          className="text-xs text-slate-700 hover:text-slate-900 border border-border rounded-full px-3 py-1 transition-colors bg-panel/70 hover:bg-panel disabled:opacity-40"
        >
          Download Output
        </button>

        <input
          ref={fileInputRef}
          type="file"
          accept=".xlsx,.xls,.csv"
          className="hidden"
          onChange={e => {
            const [file] = e.target.files ?? []
            if (file) handleFileChosen(file)
          }}
        />

        {/* Status dot */}
        {runState !== 'idle' && (
          <div className={[
            'w-2 h-2 rounded-full',
            runState === 'running' || voiceFinalizing ? 'bg-yellow-400 animate-ping' :
            runState === 'voice_active' ? 'bg-rose-400 animate-ping' :
            runState === 'success' ? 'bg-accent' : 'bg-red-500',
          ].join(' ')} />
        )}
      </div>

      {voiceSession && (
        <div className="px-4 pb-3 border-t border-border bg-surface/80 animate-fade-in">
          <div className="flex flex-wrap items-center gap-2 mb-2">
            <p className="text-[10px] font-mono text-muted uppercase tracking-widest">Browser voice call</p>
            {!vapiConfigured && (
              <span className="text-[10px] text-red-600">Set VITE_VAPI_PUBLIC_KEY to start calls</span>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2 mb-3">
            {!vapiConnected ? (
              <button
                type="button"
                onClick={handleStartBrowserCall}
                disabled={!vapiConfigured || voiceFinalizing}
                className="text-xs rounded-lg px-3 py-1.5 bg-accent text-white disabled:opacity-50"
              >
                Start browser call
              </button>
            ) : (
              <button
                type="button"
                onClick={stopSession}
                className="text-xs rounded-lg px-3 py-1.5 bg-red-600 text-white"
              >
                End call
              </button>
            )}
            {vapiConnected && (
              <span className="text-[10px] text-slate-600">
                {vapiSpeaking ? 'Assistant speaking…' : 'Listening…'}
              </span>
            )}
            {voiceFinalizing && (
              <span className="text-[10px] text-slate-600">Finalizing outcome…</span>
            )}
            {vapiError && <span className="text-[10px] text-red-600">{vapiError}</span>}
          </div>
          {vapiTranscript.length > 0 && (
            <div className="space-y-1.5 max-h-40 overflow-y-auto">
              {vapiTranscript.map((line, i) => (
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
          )}
        </div>
      )}

      {/* Input JSON row — payload for POST /workflows/run (initial state for input node) */}
      {showInput && (
        <div className="px-4 pb-3 flex items-start gap-2 animate-fade-in border-t border-border pt-3">
          <span className="text-[10px] font-mono text-muted mt-1.5 uppercase tracking-wider whitespace-nowrap" title="Sent as the 'input' field in POST /workflows/run; becomes initial state for the workflow">Initial payload</span>
          <textarea
            rows={2}
            className="flex-1 bg-surface border border-border rounded px-2 py-1 text-xs font-mono text-slate-800 resize-none focus:outline-none focus:border-accent placeholder-slate-400"
            value={inputJson}
            onChange={e => setInputJson(e.target.value)}
          />
        </div>
      )}

      {/* File preview */}
      {previewRows.length > 0 && (
        <div className="px-4 pb-3 border-t border-border bg-surface/60 animate-fade-in">
          <p className="text-[10px] font-mono text-muted uppercase tracking-wider mb-1">
            File Preview{selectedFileName ? ` — ${selectedFileName}` : ''}
          </p>
          <div className="max-h-40 overflow-auto rounded border border-border bg-canvas/60">
            <table className="min-w-full text-[11px] font-mono text-slate-700">
              <thead className="bg-panel/70">
                <tr>
                  {previewHeaders.map(h => (
                    <th key={h} className="px-2 py-1 border-b border-border text-left">
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {previewRows.map((row, idx) => (
                  <tr key={idx} className="odd:bg-panel/40">
                    {previewHeaders.map(h => (
                      <td key={h} className="px-2 py-1 border-b border-border/40 max-w-[160px] truncate">
                        {row[h] != null ? String(row[h]) : ''}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Preflight errors / messages */}
      {preflight.length > 0 && (
        <div className="px-4 pb-2 animate-fade-in">
          {preflight.map((e, i) => (
            <p key={i} className={`text-[11px] font-mono ${e.startsWith('✓') ? 'text-emerald-600' : 'text-red-600'}`}>
              {e}
            </p>
          ))}
        </div>
      )}
    </div>
  )
}
