import { useEffect, useMemo, useRef, useState } from 'react'
import { supabase } from '../lib/supabaseClient'
import { useWorkflowStore } from '../store/workflowStore'
import { extractCatalogImages } from '../utils/extractCatalogImages'

const API_BASE = import.meta.env.VITE_BACKEND_API_BASE || 'https://bergauto-backend.onrender.com'

const EXAMPLE_PROMPTS = [
  'Generate 6 catalog photos with a clean white studio background and soft shadows.',
  'Make the product photo look premium and cinematic. Keep branding subtle.',
  'Create three variants: (1) front angle, (2) 45-degree angle, (3) close-up detail shot.',
]

function makeBuiltinWorkflow({ id, outputKey, promptTemplate }) {
  return {
    id,
    version: '1.0',
    description: 'Built-in demo workflow',
    entry_node: 'input_1',
    nodes: [
      { id: 'input_1', type: 'input', label: 'Input', config: {} },
      {
        id: 'llm_1',
        type: 'llm',
        label: 'LLM (text + image)',
        config: {
          input_key: 'text',
          input_keys: ['image', 'image_2'],
          output_key: outputKey,
          prompt_template: promptTemplate,
          model: 'gpt-4o-mini',
          temperature: 0.2,
          max_tokens: 450,
          system_prompt: '',
        },
      },
      { id: 'output_1', type: 'output', label: 'Output', config: { input_keys: [] } },
    ],
    edges: [
      { source: 'input_1', target: 'llm_1' },
      { source: 'llm_1', target: 'output_1' },
      { source: 'output_1', target: 'END' },
    ],
  }
}

const DEMO_PRESETS = [
  {
    id: 'summarize',
    title: 'Summarize & Extract',
    subtitle: 'Extract key insights',
    workflow: makeBuiltinWorkflow({
      id: 'demo_summarize_1',
      outputKey: 'summary',
      promptTemplate:
        'Text:\\n{{input}}\\n\\nImage:\\n{{image}}\\n\\nTask:\\n1) Summarize the text in 5-8 bullet points.\\n2) Extract 3-6 key insights.\\n3) If an image is provided, mention any relevant visual details.\\n\\nReturn JSON with keys: bullets (array of strings), insights (array of strings), image_notes (string).',
    }),
  },
  {
    id: 'classify',
    title: 'Classify & Route',
    subtitle: 'Categorize and route',
    workflow: makeBuiltinWorkflow({
      id: 'demo_classify_1',
      outputKey: 'classification',
      promptTemplate:
        'Text:\\n{{input}}\\n\\nImage:\\n{{image}}\\n\\nTask:\\nClassify the input into one category and propose the next step.\\n\\nReturn JSON with keys: category (string), confidence (0-1), route (string), rationale (string).',
    }),
  },
  {
    id: 'report',
    title: 'Generate Report',
    subtitle: 'Structured output',
    workflow: makeBuiltinWorkflow({
      id: 'demo_report_1',
      outputKey: 'report',
      promptTemplate:
        'Text:\\n{{input}}\\n\\nImage:\\n{{image}}\\n\\nTask:\\nGenerate a professional report with these sections:\\n- Executive Summary (3-5 sentences)\\n- Key Findings (bullets)\\n- Recommendations (bullets)\\n- Image Notes (if image is provided, otherwise "N/A")\\n\\nReturn JSON with keys: executive_summary (string), key_findings (array), recommendations (array), image_notes (string).',
    }),
  },
]

function parseTextOrJson(inputText) {
  const raw = (inputText ?? '').trim()
  if (!raw) return {}

  // Heuristic: if it looks like JSON, try parsing; otherwise treat as plain text.
  const looksLikeJson = raw.startsWith('{') || raw.startsWith('[')
  if (!looksLikeJson) return { text: raw }

  const parsed = JSON.parse(raw)
  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed
  return { text: raw }
}

const DEMO_FILE_ACCEPT =
  'image/*,.pdf,application/pdf,.doc,.docx,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document'

function isImageDataUrl(dataUrl) {
  return typeof dataUrl === 'string' && /^data:image\//i.test(dataUrl.trim())
}

async function fileToDataUrl(file) {
  if (!file) return ''
  return await new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(new Error('Failed to read file'))
    reader.onload = (e) => resolve(String(e.target?.result || ''))
    reader.readAsDataURL(file)
  })
}

export function DemoShowcase({ onShowResult, navCollapsed = false }) {
  const runState = useWorkflowStore(s => s.runState)
  const runResult = useWorkflowStore(s => s.runResult)
  const setRunState = useWorkflowStore(s => s.setRunState)
  const setRunResult = useWorkflowStore(s => s.setRunResult)
  const setRunError = useWorkflowStore(s => s.setRunError)

  const catalogImages = useMemo(() => {
    if (runState !== 'success' || !runResult) return []
    return extractCatalogImages(runResult).images
  }, [runState, runResult])

  // Fallback demo presets when no saved workflows exist.
  const [presetId, setPresetId] = useState('summarize')
  const [inputText, setInputText] = useState('')

  const [image1FileName, setImage1FileName] = useState('')
  const [image1DataUrl, setImage1DataUrl] = useState(null)

  const [image2FileName, setImage2FileName] = useState('')
  const [image2DataUrl, setImage2DataUrl] = useState(null)

  const [savedWorkflows, setSavedWorkflows] = useState([])
  const [loadingWorkflows, setLoadingWorkflows] = useState(true)
  const [selectedWorkflowId, setSelectedWorkflowId] = useState(null) // Supabase UUID

  const selectedPreset = DEMO_PRESETS.find(p => p.id === presetId) ?? DEMO_PRESETS[0]
  const hasSavedWorkflows = savedWorkflows.length > 0

  const runDisabled = runState === 'running'
  const fileInputRef1 = useRef(null)
  const fileInputRef2 = useRef(null)

  useEffect(() => {
    let cancelled = false
    async function fetchSavedWorkflows() {
      setLoadingWorkflows(true)
      try {
        const { data, error } = await supabase
          .from('workflows')
          .select('id, name')
          .order('updated_at', { ascending: false })

        if (error) throw error
        if (cancelled) return
        const list = Array.isArray(data) ? data : []
        setSavedWorkflows(list)
        setSelectedWorkflowId(list[0]?.id ?? null)
      } catch {
        if (cancelled) return
        setSavedWorkflows([])
        setSelectedWorkflowId(null)
      } finally {
        if (!cancelled) setLoadingWorkflows(false)
      }
    }

    fetchSavedWorkflows()
    return () => {
      cancelled = true
    }
  }, [])

  async function handleFileChosen(slot, file) {
    if (!file) return
    const dataUrl = await fileToDataUrl(file)

    if (slot === 2) {
      setImage2FileName(file.name)
      setImage2DataUrl(dataUrl)
      return
    }

    setImage1FileName(file.name)
    setImage1DataUrl(dataUrl)
  }

  function clearAttachment(slot) {
    if (slot === 2) {
      setImage2FileName('')
      setImage2DataUrl(null)
      if (fileInputRef2.current) fileInputRef2.current.value = ''
      return
    }
    setImage1FileName('')
    setImage1DataUrl(null)
    if (fileInputRef1.current) fileInputRef1.current.value = ''
  }

  async function handleRun() {
    let inputObj
    try {
      inputObj = parseTextOrJson(inputText)
    } catch {
      setRunState('error')
      setRunError('Input must be valid JSON or plain text.')
      onShowResult()
      return
    }

    // Plain-text demos send `{ text: "..." }`, but catalog-style LLM nodes often use
    // `input_key: "creative_direction"` so `{{input}}` resolves from that key — not `text`.
    const plainText = typeof inputObj.text === 'string' ? inputObj.text.trim() : ''
    const creative = inputObj.creative_direction
    const creativeEmpty =
      creative == null || (typeof creative === 'string' && creative.trim() === '')
    if (plainText && creativeEmpty) {
      inputObj = { ...inputObj, creative_direction: plainText }
    }

    if (image1DataUrl) inputObj = { ...inputObj, image: image1DataUrl }
    if (image2DataUrl) inputObj = { ...inputObj, image_2: image2DataUrl }

    setRunState('running')
    setRunResult(null)
    setRunError(null)

    try {
      const body = selectedWorkflowId
        ? { workflow_id: selectedWorkflowId, input: inputObj }
        : { workflow: selectedPreset.workflow, input: inputObj }

      const res = await fetch(`${API_BASE}/workflows/run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })

      const json = await res.json()
      if (!res.ok) {
        setRunState('error')
        setRunError(JSON.stringify(json, null, 2))
        onShowResult()
        return
      }

      setRunState('success')
      setRunResult(json)
      onShowResult()
    } catch (err) {
      setRunState('error')
      setRunError(err?.message ?? String(err))
      onShowResult()
    }
  }

  return (
    <div className="h-full overflow-auto">
      <div className="px-6 py-10">
        <div className={`${navCollapsed ? 'max-w-5xl' : 'max-w-4xl'} mx-auto`}>
          <div className="text-center">
            <h1 className="text-4xl font-semibold text-slate-900 tracking-tight">Try a workflow</h1>
            <p className="mt-3 text-sm text-slate-600 leading-relaxed max-w-xl mx-auto">
              Describe what you want. Attach an image, PDF, or Word doc if needed. Run once, then review results in the drawer.
            </p>
          </div>

          <div className="mt-10 flex flex-col items-center">
            <div className="w-full max-w-2xl bg-surface border border-border/70 rounded-2xl shadow-[0_18px_45px_rgba(15,23,42,0.12)]">
              <div className="px-4 pt-4 pb-2 flex items-center gap-3">
                {loadingWorkflows ? (
                  <div className="text-xs text-slate-600 py-1.5">Loading workflows…</div>
                ) : (
                  <select
                    id="demo-workflow-select"
                    value={hasSavedWorkflows ? (selectedWorkflowId ?? '') : presetId}
                    onChange={(e) => {
                      if (hasSavedWorkflows) setSelectedWorkflowId(e.target.value || null)
                      else setPresetId(e.target.value)
                    }}
                    disabled={runDisabled}
                    className={[
                      'text-xs font-medium rounded-full px-3 py-1.5 border transition-colors',
                      'bg-panel border-border text-slate-900 hover:bg-surface',
                      'focus:outline-none focus:border-accent',
                      runDisabled ? 'opacity-70 cursor-not-allowed' : '',
                    ].join(' ')}
                    title="Workflow"
                  >
                    {hasSavedWorkflows
                      ? savedWorkflows.map((w) => (
                          <option key={w.id} value={w.id}>
                            {w.name || w.id}
                          </option>
                        ))
                      : DEMO_PRESETS.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.title}
                          </option>
                        ))}
                  </select>
                )}

                <div className="flex-1" />
                <span className="text-[10px] font-mono text-muted uppercase tracking-widest">
                  {(image1DataUrl || image2DataUrl)
                    ? `Files attached (${[image1DataUrl, image2DataUrl].filter(Boolean).length}/2)`
                    : 'No file'}
                </span>
              </div>

              <div className="px-4 pb-2">
                <textarea
                  rows={5}
                  value={inputText}
                  onChange={(e) => setInputText(e.target.value)}
                  disabled={runDisabled}
                  className={[
                    'w-full bg-transparent text-slate-900 placeholder-slate-400',
                    'text-base leading-relaxed resize-none',
                    'focus:outline-none',
                    runDisabled ? 'opacity-70 cursor-not-allowed' : '',
                  ].join(' ')}
                  placeholder="Describe the change you want. Example: “Generate 6 clean studio product shots with a white background and soft shadows.”"
                />
              </div>

              <div className="px-4 pb-4 flex items-end gap-3">
                <input
                  ref={fileInputRef1}
                  type="file"
                  accept={DEMO_FILE_ACCEPT}
                  className="hidden"
                  onChange={(e) => handleFileChosen(1, e.target.files?.[0])}
                  disabled={runDisabled}
                />
                <input
                  ref={fileInputRef2}
                  type="file"
                  accept={DEMO_FILE_ACCEPT}
                  className="hidden"
                  onChange={(e) => handleFileChosen(2, e.target.files?.[0])}
                  disabled={runDisabled}
                />

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={runDisabled}
                    onClick={() => fileInputRef1.current?.click()}
                    className={[
                      'h-10 w-10 rounded-xl border flex items-center justify-center transition-colors',
                      'bg-panel/60 border-border hover:bg-panel',
                      runDisabled ? 'opacity-70 cursor-not-allowed' : '',
                    ].join(' ')}
                    title="Attach file 1 (image, PDF, or Word)"
                    aria-label="Attach file 1"
                  >
                    📎
                  </button>

                  <button
                    type="button"
                    disabled={runDisabled}
                    onClick={() => fileInputRef2.current?.click()}
                    className={[
                      'h-10 w-10 rounded-xl border flex items-center justify-center transition-colors',
                      'bg-panel/60 border-border hover:bg-panel',
                      runDisabled ? 'opacity-70 cursor-not-allowed' : '',
                    ].join(' ')}
                    title="Attach file 2 (image, PDF, or Word)"
                    aria-label="Attach file 2"
                  >
                    📎
                  </button>

                  {(image1DataUrl || image2DataUrl) && (
                    <div className="flex items-center gap-2">
                      {image1DataUrl && (
                        isImageDataUrl(image1DataUrl) ? (
                          <img
                            src={image1DataUrl}
                            alt={image1FileName ? `Attached preview: ${image1FileName}` : 'Attached preview 1'}
                            className="h-10 w-10 rounded-xl border border-border object-cover bg-panel/40"
                          />
                        ) : (
                          <span
                            className="h-10 max-w-[7rem] px-2 rounded-xl border border-border bg-panel/40 text-[10px] font-mono text-slate-700 truncate flex items-center"
                            title={image1FileName || 'File 1'}
                          >
                            {image1FileName || 'File 1'}
                          </span>
                        )
                      )}
                      {image2DataUrl && (
                        isImageDataUrl(image2DataUrl) ? (
                          <img
                            src={image2DataUrl}
                            alt={image2FileName ? `Attached preview: ${image2FileName}` : 'Attached preview 2'}
                            className="h-10 w-10 rounded-xl border border-border object-cover bg-panel/40"
                          />
                        ) : (
                          <span
                            className="h-10 max-w-[7rem] px-2 rounded-xl border border-border bg-panel/40 text-[10px] font-mono text-slate-700 truncate flex items-center"
                            title={image2FileName || 'File 2'}
                          >
                            {image2FileName || 'File 2'}
                          </span>
                        )
                      )}
                      <button
                        type="button"
                        disabled={runDisabled}
                        onClick={() => {
                          clearAttachment(1)
                          clearAttachment(2)
                        }}
                        className={[
                          'text-xs px-3 py-1.5 rounded-full border transition-colors',
                          'bg-panel/70 border-border text-slate-700 hover:bg-surface hover:text-slate-900',
                          runDisabled ? 'opacity-70 cursor-not-allowed' : '',
                        ].join(' ')}
                        title="Remove attached files"
                      >
                        Remove
                      </button>
                    </div>
                  )}
                </div>

                <div className="flex-1" />

                <button
                  type="button"
                  disabled={runDisabled}
                  onClick={handleRun}
                  className={[
                    'h-11 w-11 rounded-full border shadow-sm transition-all flex items-center justify-center',
                    runDisabled
                      ? 'bg-panel text-muted cursor-not-allowed border-border'
                      : 'bg-accent text-white hover:brightness-110 border-transparent',
                  ].join(' ')}
                  title="Run"
                  aria-label="Run workflow"
                >
                  {runDisabled ? <span className="animate-pulse">…</span> : <span aria-hidden="true">➜</span>}
                </button>
              </div>
            </div>

            <div className="w-full max-w-2xl mt-5">
              <div className="text-[10px] font-mono text-muted uppercase tracking-widest mb-2 text-center">
                Example prompts
              </div>
              <div className="flex flex-wrap items-center justify-center gap-2">
                {EXAMPLE_PROMPTS.map((p) => (
                  <button
                    key={p}
                    type="button"
                    disabled={runDisabled}
                    onClick={() => setInputText(p)}
                    className={[
                      'text-xs px-3 py-1.5 rounded-full border transition-colors',
                      'bg-panel/70 border-border text-slate-700 hover:bg-surface hover:text-slate-900',
                      runDisabled ? 'opacity-70 cursor-not-allowed' : '',
                    ].join(' ')}
                    title="Use example prompt"
                  >
                    {p}
                  </button>
                ))}
              </div>
            </div>

            {(runState === 'success' && catalogImages.length > 0) && (
              <div className="mt-6 text-xs text-slate-500">
                Results are available in the right drawer (Assets tab).
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}

