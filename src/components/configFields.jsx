import { useState } from 'react'
import { createPortal } from 'react-dom'

export function PromptField({ label, value, onChange, placeholder, hint, modalTitle, showVariablePreview = true }) {
  const [isOpen, setIsOpen] = useState(false)

  function renderHighlighted(text) {
    if (!text) return <span className="text-slate-400">Variables like {'{{input}}'} will be highlighted here.</span>
    const regex = /(\{\{[^}]+\}\})/g
    const parts = text.split(regex)
    return parts.map((part, idx) => {
      if (!part) return null
      if (regex.test(part)) {
        regex.lastIndex = 0
        return (
          <span
            key={idx}
            className="inline-flex items-center px-1.5 py-0.5 mx-0.5 rounded bg-accent/10 text-accent text-[11px] font-mono"
          >
            {part}
          </span>
        )
      }
      return (
        <span key={idx}>
          {part}
        </span>
      )
    })
  }

  return (
    <div>
      <div className="flex items-center justify-between gap-2 mb-1">
        <label className="block text-[10px] font-mono text-muted uppercase tracking-wider">
          {label}
        </label>
        <div className="flex items-center gap-1">
          {hint && (
            <span
              className="text-[10px] text-slate-500 cursor-help"
              title={hint}
            >
              ?
            </span>
          )}
          <button
            type="button"
            onClick={() => setIsOpen(true)}
            className="h-6 px-2 rounded border border-border bg-surface text-[10px] text-slate-600 hover:text-slate-900 hover:bg-panel"
            title="Expand editor"
          >
            ⤢
          </button>
        </div>
      </div>
      <textarea
        rows={4}
        className="w-full bg-surface border border-border rounded px-2 py-1.5 text-xs text-slate-800 font-mono resize-none focus:outline-none focus:border-accent placeholder-slate-400"
        style={{ minHeight: 80, maxHeight: 240 }}
        value={value}
        onChange={e => onChange(e.target.value)}
        onInput={e => {
          const el = e.target
          el.style.height = 'auto'
          const max = 240
          el.style.height = `${Math.min(el.scrollHeight, max)}px`
        }}
        placeholder={placeholder}
      />
      {showVariablePreview && (
        <div className="mt-1 rounded border border-dashed border-border/70 bg-panel/80 px-2 py-1.5 text-[11px] text-slate-600 font-mono leading-relaxed">
          {renderHighlighted(value)}
        </div>
      )}

      {isOpen && (
        typeof document !== 'undefined' &&
        createPortal(
          <>
            <button
              type="button"
              className="fixed inset-0 bg-slate-900/30 z-40"
              onClick={() => setIsOpen(false)}
              aria-label="Close prompt editor"
            />
            <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
              <div className="w-full max-w-3xl bg-panel border border-border shadow-xl rounded-xl overflow-hidden">
                <div className="p-4 border-b border-border/80 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-[10px] font-mono text-muted uppercase tracking-widest">
                      {modalTitle || 'Edit Prompt'}
                    </p>
                    <h2 className="text-sm font-semibold text-slate-900 mt-1 truncate">
                      {label}
                    </h2>
                  </div>
                  <button
                    type="button"
                    onClick={() => setIsOpen(false)}
                    className="flex-shrink-0 rounded-lg border border-border bg-surface w-8 h-8 text-slate-600 hover:text-slate-900 hover:bg-canvas text-sm leading-none"
                    aria-label="Close prompt editor"
                  >
                    X
                  </button>
                </div>
                <div className="p-4 space-y-3 max-h-[70vh] overflow-y-auto">
                  <textarea
                    value={value}
                    onChange={e => onChange(e.target.value)}
                    rows={14}
                    spellCheck={false}
                    className="w-full rounded-lg border border-border bg-surface font-mono text-xs leading-relaxed px-3 py-2 text-slate-800"
                    placeholder={placeholder}
                  />
                  {showVariablePreview && (
                    <div>
                      <p className="text-[10px] font-mono text-muted uppercase tracking-widest mb-1">
                        Variable preview
                      </p>
                      <div className="rounded border border-dashed border-border/70 bg-panel/80 px-3 py-2 text-[11px] text-slate-600 font-mono leading-relaxed">
                        {renderHighlighted(value)}
                      </div>
                    </div>
                  )}
                </div>
                <div className="p-4 border-t border-border/80 bg-surface/80 flex items-center justify-end">
                  <button
                    type="button"
                    onClick={() => setIsOpen(false)}
                    className="rounded-lg border border-border bg-surface px-4 py-2 text-sm font-semibold hover:bg-panel"
                  >
                    Close
                  </button>
                </div>
              </div>
            </div>
          </>,
          document.body,
        )
      )}
    </div>
  )
}

export function Field({ label, value, onChange, onBlur, placeholder, hint, multiline, type = 'text', step }) {
  return (
    <div>
      <label className="block text-[10px] font-mono text-muted uppercase tracking-wider mb-1">{label}</label>
      {multiline ? (
        <textarea
          rows={4}
          className="w-full bg-surface border border-border rounded px-2 py-1.5 text-xs text-slate-800 font-mono resize-none focus:outline-none focus:border-accent placeholder-slate-400"
          value={value}
          onChange={e => onChange(e.target.value)}
          onBlur={onBlur ? (e => onBlur(e.target.value)) : undefined}
          placeholder={placeholder}
        />
      ) : (
        <input
          type={type}
          step={step}
          className="w-full bg-surface border border-border rounded px-2 py-1.5 text-xs text-slate-800 font-mono focus:outline-none focus:border-accent placeholder-slate-400"
          value={value}
          onChange={e => onChange(e.target.value)}
          onBlur={onBlur ? (e => onBlur(e.target.value)) : undefined}
          placeholder={placeholder}
        />
      )}
      {hint && <p className="text-[10px] text-slate-500 mt-1 leading-relaxed">{hint}</p>}
    </div>
  )
}

export function SelectField({ label, value, onChange, options, optionLabels }) {
  return (
    <div>
      <label className="block text-[10px] font-mono text-muted uppercase tracking-wider mb-1">{label}</label>
      <select
        className="w-full bg-surface border border-border rounded px-2 py-1.5 text-xs text-slate-800 focus:outline-none focus:border-accent"
        value={value}
        onChange={e => onChange(e.target.value)}
      >
        {options.map((opt, i) => (
          <option key={opt} value={opt}>{optionLabels?.[i] ?? opt}</option>
        ))}
      </select>
    </div>
  )
}

export function SliderField({ label, value, onChange, min, max, step }) {
  return (
    <div>
      <label className="block text-[10px] font-mono text-muted uppercase tracking-wider mb-1">{label}</label>
      <input
        type="range"
        min={min} max={max} step={step}
        value={value}
        onChange={e => onChange(parseFloat(e.target.value))}
        className="w-full accent-accent"
      />
    </div>
  )
}

export function SectionTitle({ title }) {
  return (
    <h3 className="text-[10px] font-mono text-muted uppercase tracking-wider mt-4 mb-2 pt-2 border-t border-border/50">
      {title}
    </h3>
  )
}
