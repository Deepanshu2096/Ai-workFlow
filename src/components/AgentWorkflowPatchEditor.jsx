import { useMemo, useState } from 'react'
import { NODE_TYPE_META } from '../utils/nodeTypeMeta'
import { normalizeWorkflowPatch } from '../utils/agentWorkflowPatch'
import { Field, PromptField, SelectField, SliderField, SectionTitle } from './configFields'

const MODEL_OPTIONS = ['gpt-4o-mini', 'gpt-4o', 'gpt-image-1', 'gemini-2.5-flash-image', 'gpt-4-turbo', 'gpt-3.5-turbo']

function formatDefault(value) {
  if (value == null || value === '') return '(empty)'
  if (typeof value === 'object') {
    try {
      const s = JSON.stringify(value)
      return s.length > 80 ? `${s.slice(0, 80)}…` : s
    } catch {
      return String(value)
    }
  }
  const s = String(value)
  return s.length > 80 ? `${s.slice(0, 80)}…` : s
}

function DefaultHint({ value }) {
  return (
    <p className="text-[10px] text-slate-500 mt-0.5 leading-relaxed">
      Workflow default: {formatDefault(value)}
    </p>
  )
}

function LlmNodeOverrideCard({ node, baseConfig, nodeOverride, onToggle, onUpdateOverride }) {
  const meta = NODE_TYPE_META.llm
  const enabled = nodeOverride !== undefined
  const override = nodeOverride ?? {}
  const baseMode = baseConfig.mode ?? 'text'

  function setField(key, value) {
    const next = { ...override }
    if (value === '' || value == null) {
      delete next[key]
    } else {
      next[key] = value
    }
    onUpdateOverride(next)
  }

  function setModelByMode(subKey, value) {
    const prev = override.model_by_mode ?? {}
    const nextMode = { ...prev }
    if (value === '' || value == null) {
      delete nextMode[subKey]
    } else {
      nextMode[subKey] = value
    }
    const next = { ...override }
    if (Object.keys(nextMode).length === 0) {
      delete next.model_by_mode
    } else {
      next.model_by_mode = nextMode
    }
    onUpdateOverride(next)
  }

  return (
    <details className="rounded-xl border border-border bg-panel/40 group" open={enabled}>
      <summary className="flex items-center gap-3 px-3 py-2.5 cursor-pointer list-none [&::-webkit-details-marker]:hidden">
        <span className={`text-sm ${meta.textClass}`}>{meta.icon}</span>
        <div className="min-w-0 flex-1">
          <p className="text-sm font-semibold text-slate-900 truncate">{node.label || node.id}</p>
          <p className="text-[10px] font-mono text-muted truncate" title={node.id}>
            {node.id}
          </p>
        </div>
        <label
          className="flex items-center gap-2 shrink-0 text-xs text-slate-700"
          onClick={(e) => e.preventDefault()}
        >
          <input
            type="checkbox"
            checked={enabled}
            onChange={(e) => {
              e.stopPropagation()
              onToggle(e.target.checked)
            }}
            className="rounded border-border accent-accent"
          />
          Override
        </label>
      </summary>

      {enabled && (
        <div className="px-3 pb-3 pt-1 space-y-3 border-t border-border/60">
          <SectionTitle title="Prompts" />
          <PromptField
            label="System Prompt (optional)"
            value={override.system_prompt ?? ''}
            onChange={(v) => setField('system_prompt', v)}
            placeholder="You are a helpful assistant..."
            hint="High-level behavior and constraints for the model."
            modalTitle="Edit System Prompt"
            showVariablePreview={false}
          />
          <DefaultHint value={baseConfig.system_prompt} />

          <PromptField
            label="User Prompt"
            value={override.prompt_template ?? ''}
            onChange={(v) => setField('prompt_template', v)}
            placeholder="Summarize: {{title}} using {{description}}"
            hint="Use {{input}} and {{column_name}} placeholders."
            modalTitle="Edit User Prompt"
          />
          <DefaultHint value={baseConfig.prompt_template} />

          <SectionTitle title="Model Settings" />
          <SelectField
            label="Model"
            value={override.model ?? ''}
            onChange={(v) => setField('model', v)}
            options={['', ...MODEL_OPTIONS]}
            optionLabels={['Use workflow default', ...MODEL_OPTIONS]}
          />
          <DefaultHint value={baseConfig.model} />

          <SliderField
            label={`Temperature: ${override.temperature ?? baseConfig.temperature ?? 0.2}`}
            value={override.temperature ?? baseConfig.temperature ?? 0.2}
            onChange={(v) => setField('temperature', v)}
            min={0}
            max={1}
            step={0.1}
          />
          <DefaultHint value={baseConfig.temperature} />

          <details className="rounded border border-border/70 bg-surface/50 text-xs">
            <summary className="cursor-pointer px-3 py-2 text-[10px] font-mono text-muted uppercase tracking-wider select-none">
              Advanced model overrides
            </summary>
            <div className="px-3 pb-3 space-y-2">
              <Field
                label="Text Model Override"
                value={override.model_by_mode?.text_model ?? ''}
                onChange={(v) => setModelByMode('text_model', v)}
                placeholder="gpt-4o-mini"
              />
              <DefaultHint value={baseConfig.model_by_mode?.text_model} />
              <Field
                label="Vision Model Override"
                value={override.model_by_mode?.vision_model ?? ''}
                onChange={(v) => setModelByMode('vision_model', v)}
                placeholder="gpt-4o-mini"
              />
              <DefaultHint value={baseConfig.model_by_mode?.vision_model} />
              <Field
                label="Image Gen Model Override"
                value={override.model_by_mode?.image_generation_model ?? ''}
                onChange={(v) => setModelByMode('image_generation_model', v)}
                placeholder="gpt-image-1"
              />
              <DefaultHint value={baseConfig.model_by_mode?.image_generation_model} />
            </div>
          </details>

          {baseMode === 'image_generation' && (
            <>
              <SectionTitle title="Image Generation" />
              <SelectField
                label="Image Quality"
                value={override.image_quality ?? ''}
                onChange={(v) => setField('image_quality', v || null)}
                options={['', 'auto', 'low', 'medium', 'high']}
                optionLabels={['Use workflow default', 'auto', 'low', 'medium', 'high']}
              />
              <DefaultHint value={baseConfig.image_quality} />
              <SelectField
                label="Image Size"
                value={override.image_size ?? ''}
                onChange={(v) => setField('image_size', v || null)}
                options={['', 'auto', '1024x1024', '1536x1024', '1024x1536']}
                optionLabels={['Use workflow default', 'auto', '1024x1024', '1536x1024', '1024x1536']}
              />
              <DefaultHint value={baseConfig.image_size} />
              <SelectField
                label="Image Background"
                value={override.image_background ?? ''}
                onChange={(v) => setField('image_background', v || null)}
                options={['', 'auto', 'opaque', 'transparent']}
                optionLabels={['Use workflow default', 'auto', 'opaque', 'transparent']}
              />
              <DefaultHint value={baseConfig.image_background} />
            </>
          )}
        </div>
      )}
    </details>
  )
}

export function AgentWorkflowPatchEditor({ definition, patch, onChange, loading, loadError }) {
  const [jsonError, setJsonError] = useState(null)
  const normalized = normalizeWorkflowPatch(patch)

  const llmNodes = useMemo(() => {
    const nodes = definition?.nodes
    if (!Array.isArray(nodes)) return []
    return nodes.filter((n) => n.type === 'llm')
  }, [definition])

  const jsonText = useMemo(() => JSON.stringify(normalized, null, 2), [normalized])

  function emit(nextById) {
    onChange({ node_config_by_id: nextById })
  }

  function setNodeOverride(nodeId, nextOverride) {
    const byId = { ...normalized.node_config_by_id }
    if (!nextOverride || Object.keys(nextOverride).length === 0) {
      byId[nodeId] = {}
    } else {
      byId[nodeId] = nextOverride
    }
    emit(byId)
  }

  function toggleNode(nodeId, enabled) {
    const byId = { ...normalized.node_config_by_id }
    if (enabled) {
      byId[nodeId] = byId[nodeId] ?? {}
    } else {
      delete byId[nodeId]
    }
    emit(byId)
  }

  if (loading) {
    return <p className="text-xs text-slate-600 py-2">Loading workflow nodes…</p>
  }

  if (loadError) {
    return (
      <div className="rounded-lg border border-amber-200 bg-amber-50 text-amber-950 text-xs px-3 py-2">
        Could not load workflow: {loadError}
      </div>
    )
  }

  if (!definition) {
    return (
      <p className="text-xs text-slate-600 py-2">
        Select a workflow above to configure per-environment node overrides.
      </p>
    )
  }

  if (llmNodes.length === 0) {
    return (
      <p className="text-xs text-slate-600 py-2">
        This workflow has no LLM nodes to override.
      </p>
    )
  }

  return (
    <div className="space-y-3">
      <div>
        <p className="text-[10px] font-mono text-muted uppercase tracking-widest mb-1">
          Workflow node overrides
        </p>
        <p className="text-xs text-slate-600">
          Enable overrides per LLM node. Only fields you set here replace the saved workflow config at run time.
        </p>
      </div>

      <div className="space-y-2">
        {llmNodes.map((node) => (
          <LlmNodeOverrideCard
            key={node.id}
            node={node}
            baseConfig={node.config ?? {}}
            nodeOverride={normalized.node_config_by_id[node.id]}
            onToggle={(enabled) => toggleNode(node.id, enabled)}
            onUpdateOverride={(next) => setNodeOverride(node.id, next)}
          />
        ))}
      </div>

      <details className="rounded-lg border border-border/70 bg-surface/50">
        <summary className="cursor-pointer px-3 py-2 text-[10px] font-mono text-muted uppercase tracking-wider select-none">
          Advanced: edit JSON
        </summary>
        <div className="px-3 pb-3">
          <textarea
            rows={8}
            spellCheck={false}
            className="w-full rounded-lg border border-border bg-panel font-mono text-xs leading-relaxed px-3 py-2 text-slate-800"
            value={jsonText}
            onChange={(e) => {
              try {
                const parsed = JSON.parse(e.target.value || '{}')
                if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
                  setJsonError('Patch must be a JSON object.')
                  return
                }
                const byId = parsed.node_config_by_id
                if (byId != null && (typeof byId !== 'object' || Array.isArray(byId))) {
                  setJsonError('node_config_by_id must be an object.')
                  return
                }
                setJsonError(null)
                onChange(normalizeWorkflowPatch(parsed))
              } catch {
                setJsonError('Invalid JSON.')
              }
            }}
          />
          {jsonError && (
            <p className="text-xs text-red-700 mt-1">{jsonError}</p>
          )}
        </div>
      </details>
    </div>
  )
}
