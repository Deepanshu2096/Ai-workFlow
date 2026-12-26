import { useMemo, useState, useCallback } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { useWorkflowStore } from '../store/workflowStore'
import { extractCatalogImages } from '../utils/extractCatalogImages'
import { extractTextOutputs } from '../utils/extractTextOutputs'

const markdownComponents = {
  table: ({ children }) => (
    <div className="my-2 overflow-x-auto">
      <table className="w-full min-w-max border-collapse text-xs">{children}</table>
    </div>
  ),
  th: ({ children }) => (
    <th className="border border-border bg-panel/80 px-2 py-1 text-left font-semibold">{children}</th>
  ),
  td: ({ children }) => (
    <td className="border border-border px-2 py-1 align-top">{children}</td>
  ),
}

function guessDownloadName(src, i) {
  const base = `bergauto-asset-${String(i + 1).padStart(2, '0')}`
  if (!src || typeof src !== 'string') return `${base}.png`
  if (src.startsWith('data:image/jpeg')) return `${base}.jpg`
  if (src.startsWith('data:image/webp')) return `${base}.webp`
  if (src.startsWith('data:image/png')) return `${base}.png`
  if (src.startsWith('data:')) return `${base}`
  try {
    const url = new URL(src)
    const path = url.pathname.split('/').pop()
    if (path && path.includes('.')) return path
  } catch {
    // ignore
  }
  return `${base}.png`
}

function downloadHrefFor(src) {
  if (!src || typeof src !== 'string') return null
  if (src.startsWith('data:')) return src
  return src
}

const PANEL_MIN_W = 320
const PANEL_MAX_W = 960

export function ResultPanel({ onClose, width = 480, onWidthChange }) {
  const runState  = useWorkflowStore(s => s.runState)
  const runResult = useWorkflowStore(s => s.runResult)
  const runError  = useWorkflowStore(s => s.runError)

  const isSuccess = runState === 'success'
  const isError   = runState === 'error'
  const isRunning = runState === 'running'

  const previewImages = useMemo(() => {
    if (!isSuccess || !runResult) return []
    return extractCatalogImages(runResult).images
  }, [isSuccess, runResult])

  const textOutputs = useMemo(() => {
    if (!isSuccess || !runResult) return []
    return extractTextOutputs(runResult)
  }, [isSuccess, runResult])

  const [activeTab, setActiveTab] = useState('assets') // 'assets' | 'metadata' | 'logs'
  const [expandedSrc, setExpandedSrc] = useState(null)

  const startResize = useCallback(
    (e) => {
      e.preventDefault()
      const startX = e.clientX
      const startW = width
      const onMove = (ev) => {
        const next = Math.min(PANEL_MAX_W, Math.max(PANEL_MIN_W, startW + (startX - ev.clientX)))
        onWidthChange?.(next)
      }
      const onUp = () => {
        window.removeEventListener('mousemove', onMove)
        window.removeEventListener('mouseup', onUp)
      }
      window.addEventListener('mousemove', onMove)
      window.addEventListener('mouseup', onUp)
    },
    [width, onWidthChange],
  )

  return (
    <>
      <div
        className="absolute inset-y-0 right-0 flex w-full animate-slide-in sm:w-[var(--result-panel-w)]"
        style={{ '--result-panel-w': `${width}px` }}
      >
        <button
          type="button"
          aria-label="Resize results panel"
          onMouseDown={startResize}
          className="hidden sm:block w-1.5 shrink-0 cursor-col-resize bg-border/80 hover:bg-accent/40 active:bg-accent/60 border-0 p-0"
        />
        <div className="h-full min-w-0 flex-1 bg-surface border-t sm:border-t-0 sm:border-l border-border/70 shadow-2xl flex flex-col">
          {/* Header */}
          <div className="sticky top-0 z-10 bg-surface border-b border-border/70 px-4 py-3">
            <div className="flex items-center gap-2">
              <span
                className={[
                  'w-2 h-2 rounded-full',
                  isSuccess ? 'bg-accent' : isError ? 'bg-red-500' : 'bg-yellow-400',
                ].join(' ')}
              />
              <div className="min-w-0">
                <div className="text-sm font-semibold text-slate-900">Generated Results</div>
                <div className="text-[10px] font-mono text-muted uppercase tracking-wider">
                  {isSuccess ? 'Run completed' : isError ? 'Run failed' : isRunning ? 'Running…' : 'Ready'}
                  {runResult ? (
                    <span className="text-slate-500">
                      {' '}
                      · {Object.keys(runResult.data ?? {}).length} output keys
                    </span>
                  ) : null}
                </div>
              </div>
              <div className="flex-1" />
              <button
                onClick={onClose}
                className="text-slate-600 hover:text-slate-900 text-xs px-2"
              >
                ✕ Close
              </button>
            </div>

            {/* Tabs */}
            <div className="mt-3 flex items-center gap-2">
              <TabButton
                active={activeTab === 'assets'}
                onClick={() => setActiveTab('assets')}
                label={`Assets${previewImages.length ? ` (${previewImages.length})` : ''}`}
              />
              <TabButton
                active={activeTab === 'metadata'}
                onClick={() => setActiveTab('metadata')}
                label="Metadata"
              />
              <TabButton
                active={activeTab === 'logs'}
                onClick={() => setActiveTab('logs')}
                label="Logs"
              />
            </div>
          </div>

          {/* Body */}
          <div className="flex-1 min-h-0 overflow-auto p-4">
            {isError && (
              <div className="mb-4 rounded-xl border border-red-200 bg-red-50 px-3 py-2">
                <div className="text-[10px] font-mono uppercase tracking-widest text-red-600 mb-2">
                  Error
                </div>
                <pre className="text-xs text-red-700 whitespace-pre-wrap">{runError}</pre>
              </div>
            )}

            {activeTab === 'assets' && (
              <div className="flex flex-col gap-3">
                {textOutputs.length > 0 && (
                  <div className="rounded-xl border border-border bg-panel/40 p-4">
                    <div className="flex items-center justify-between gap-3 mb-3">
                      <div>
                        <div className="text-[10px] font-mono uppercase tracking-widest text-slate-500">
                          Text outputs
                        </div>
                        <div className="text-sm text-slate-700">
                          {textOutputs.length} key{textOutputs.length === 1 ? '' : 's'}
                        </div>
                      </div>
                    </div>

                    <div className="space-y-3">
                      {textOutputs.map(({ key, kind, text }) => (
                        <div
                          key={`text-out-${key}`}
                          className="rounded-xl border border-border bg-surface/70 overflow-hidden"
                        >
                          <div className="px-3 py-2 border-b border-border/70 flex items-center justify-between gap-2">
                            <div className="min-w-0">
                              <div className="text-[10px] font-mono uppercase tracking-widest text-muted">
                                {kind === 'text' ? 'text' : 'json'}
                              </div>
                              <div className="text-xs font-semibold text-slate-900 truncate">
                                {key}
                              </div>
                            </div>
                            <button
                              type="button"
                              onClick={() => navigator.clipboard?.writeText?.(text)}
                              className="text-[11px] px-2 py-1 rounded-md border border-border bg-panel/70 text-slate-700 hover:bg-surface hover:text-slate-900"
                              title="Copy"
                            >
                              Copy
                            </button>
                          </div>
                          {kind === 'text' ? (
                            <div className="markdown-output px-3 py-3 text-sm text-slate-700 leading-relaxed overflow-auto max-h-[420px]">
                              <ReactMarkdown remarkPlugins={[remarkGfm]} components={markdownComponents}>
                                {text}
                              </ReactMarkdown>
                            </div>
                          ) : (
                            <pre className="px-3 py-3 text-xs font-mono text-slate-700 whitespace-pre-wrap leading-relaxed overflow-auto max-h-[260px]">
                              {text}
                            </pre>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {previewImages.length > 0 ? (
                  <div className="grid grid-cols-2 gap-3">
                    {previewImages.map((src, i) => {
                      const downloadHref = downloadHrefFor(src)
                      const downloadName = guessDownloadName(src, i)
                      return (
                        <div
                          key={`drawer-asset-${i}`}
                          className="group relative rounded-xl border border-border bg-panel/40 overflow-hidden aspect-square"
                        >
                          <img
                            src={src}
                            alt={`Generated ${i + 1}`}
                            className="w-full h-full object-cover"
                            loading="lazy"
                          />

                          <div className="absolute inset-0 bg-slate-900/0 group-hover:bg-slate-900/30 transition-colors" />
                          <div className="absolute top-2 right-2 flex items-center gap-2 opacity-0 group-hover:opacity-100 transition-opacity">
                            {downloadHref && (
                              <a
                                href={downloadHref}
                                download={downloadName}
                                target={downloadHref.startsWith('http') ? '_blank' : undefined}
                                rel={downloadHref.startsWith('http') ? 'noreferrer' : undefined}
                                className="h-8 w-8 rounded-lg bg-surface/95 border border-border flex items-center justify-center text-slate-700 hover:text-slate-900"
                                title="Download"
                              >
                                ⤓
                              </a>
                            )}
                            <button
                              type="button"
                              onClick={() => setExpandedSrc(src)}
                              className="h-8 w-8 rounded-lg bg-surface/95 border border-border flex items-center justify-center text-slate-700 hover:text-slate-900"
                              title="Expand"
                            >
                              ⤢
                            </button>
                          </div>
                        </div>
                      )
                    })}
                  </div>
                ) : (
                  <div className="rounded-xl border border-border bg-panel/40 px-4 py-4 text-sm text-slate-600 leading-relaxed">
                    No images found in the response yet. If your workflow returns images, ensure it writes to one of the
                    supported keys (e.g. <span className="font-mono text-xs bg-surface px-1 rounded">catalog_images</span>).
                  </div>
                )}
              </div>
            )}

            {activeTab === 'metadata' && (
              <div className="space-y-4">
                <Section title="data" color="text-accent">
                  {JSON.stringify(runResult?.data ?? null, null, 2)}
                </Section>
                <Section title="meta.output" color="text-violet-400">
                  {JSON.stringify(runResult?.meta?.output ?? null, null, 2)}
                </Section>
              </div>
            )}

            {activeTab === 'logs' && (
              <div className="space-y-4">
                <Section title="logs" color="text-orange-400">
                  {JSON.stringify(runResult?.logs ?? null, null, 2)}
                </Section>
              </div>
            )}
          </div>
        </div>
      </div>

      {expandedSrc && (
        <div
          className="absolute inset-0 z-20 bg-slate-900/70 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={() => setExpandedSrc(null)}
          role="presentation"
        >
          <div
            className="relative max-w-4xl w-full"
            onClick={(e) => e.stopPropagation()}
            role="presentation"
          >
            <button
              type="button"
              onClick={() => setExpandedSrc(null)}
              className="absolute -top-3 -right-3 h-9 w-9 rounded-full bg-surface border border-border text-slate-700 hover:text-slate-900 shadow-lg"
              title="Close"
            >
              ✕
            </button>
            <div className="rounded-2xl overflow-hidden border border-border bg-surface shadow-2xl">
              <img
                src={expandedSrc}
                alt="Expanded preview"
                className="w-full h-auto block"
              />
            </div>
          </div>
        </div>
      )}
    </>
  )
}

function Section({ title, color, children }) {
  return (
    <div className="flex-1 min-w-0">
      <p className={`text-[10px] uppercase tracking-widest mb-2 ${color}`}>{title}</p>
      <pre className="text-slate-600 whitespace-pre-wrap leading-relaxed overflow-auto max-h-[340px] text-xs font-mono bg-panel/40 border border-border rounded-xl p-3">
        {children}
      </pre>
    </div>
  )
}

function TabButton({ active, onClick, label }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={[
        'text-xs px-3 py-1.5 rounded-full border transition-colors',
        active
          ? 'bg-accent/15 border-accent text-slate-900'
          : 'bg-panel border-border text-slate-700 hover:bg-surface hover:text-slate-900',
      ].join(' ')}
    >
      {label}
    </button>
  )
}
