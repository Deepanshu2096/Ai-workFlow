import { useEffect, useState } from 'react'
import { useWorkflowStore } from '../store/workflowStore'
import { NODE_TYPE_META } from '../utils/nodeTypeMeta'
import { Field, PromptField, SelectField, SliderField, SectionTitle } from './configFields'
import { supabase } from '../lib/supabaseClient'

export function ConfigPanel() {
  const selectedNodeId  = useWorkflowStore(s => s.selectedNodeId)
  const nodes           = useWorkflowStore(s => s.nodes)
  const updateNodeConfig = useWorkflowStore(s => s.updateNodeConfig)
  const updateNodeLabel  = useWorkflowStore(s => s.updateNodeLabel)
  const deleteNode       = useWorkflowStore(s => s.deleteNode)
  const duplicateNode    = useWorkflowStore(s => s.duplicateNode)

  const node = nodes.find(n => n.id === selectedNodeId)

  const [voiceAgents, setVoiceAgents] = useState([])

  useEffect(() => {
    if (node?.type !== 'voice_call') return
    let cancelled = false
    ;(async () => {
      try {
        const { data, error } = await supabase
          .from('voice_agents')
          .select('id, name')
          .order('updated_at', { ascending: false })
        if (cancelled) return
        if (error) throw error
        setVoiceAgents(Array.isArray(data) ? data : [])
      } catch {
        if (!cancelled) setVoiceAgents([])
      }
    })()
    return () => { cancelled = true }
  }, [node?.type, node?.id])

  if (!node) {
    return (
      <aside className="w-64 flex-shrink-0 bg-panel border-l border-border flex flex-col items-center justify-center p-6 animate-fade-in">
        <div className="text-4xl mb-3 opacity-20">⟡</div>
        <p className="text-xs text-muted text-center leading-relaxed">
          Select a node on the canvas to configure it
        </p>
      </aside>
    )
  }

  const meta   = NODE_TYPE_META[node.type]
  const config = node.data.config ?? {}

  function updateConfig(key, value) {
    updateNodeConfig(node.id, { ...config, [key]: value })
  }

  return (
    <aside className="w-64 flex-shrink-0 bg-panel border-l border-border flex flex-col animate-slide-in overflow-hidden">
      {/* Header */}
      <div className={`px-4 py-3 border-b border-border/70 ${meta.bgClass}`}>
        <div className="flex items-center gap-2 mb-2">
          <span className={`text-base ${meta.textClass}`}>{meta.icon}</span>
          <span className={`text-[10px] font-mono tracking-widest uppercase font-semibold ${meta.textClass}`}>
            {meta.label} Node
          </span>
        </div>
        {/* Editable label */}
        <input
          className="w-full bg-surface border border-border rounded px-2 py-1 text-sm text-slate-900 focus:outline-none focus:border-accent placeholder-slate-400"
          value={node.data.label}
          onChange={e => updateNodeLabel(node.id, e.target.value)}
          placeholder="Node label..."
        />
        <p className="text-[10px] font-mono text-slate-500 mt-1.5 truncate" title={node.id}>
          ID: {node.id}
        </p>
      </div>

      {/* Config fields */}
      <div className="flex-1 overflow-y-auto p-4 space-y-4">
        {node.type === 'input' && (
          <div className="space-y-2">
            <p className="text-xs text-slate-600 leading-relaxed">
              Initial data is passed when you run the workflow. Send a POST request to <span className="font-mono text-[10px]">/workflows/run</span> with body:
            </p>
            <pre className="text-[10px] font-mono bg-surface border border-border rounded px-2 py-1.5 text-slate-700 overflow-x-auto">
{`{ "workflow": { ... }, "input": { "key": "value" } }`}
            </pre>
            <p className="text-xs text-slate-600 leading-relaxed">
              The <code className="font-mono text-[10px] bg-panel px-0.5">input</code> object becomes state.data for the entire workflow. In the toolbar, use &quot;Test Single Input&quot; to set the payload when running from the UI.
            </p>
          </div>
        )}

        {node.type === 'output' && (
          <Field
            label="Output Keys"
            hint="Comma-separated keys to export. Leave empty to export all."
            value={(config.input_keys ?? []).join(', ')}
            onChange={v => updateConfig('input_keys', v.split(',').map(s => s.trim()).filter(Boolean))}
            placeholder="summary, title, score"
          />
        )}

        {node.type === 'llm' && (
          <>
            <SectionTitle title="Prompts" />
            <PromptField
              label="System Prompt (optional)"
              value={config.system_prompt ?? ''}
              onChange={v => updateConfig('system_prompt', v)}
              placeholder="You are a helpful assistant..."
              hint="High-level behavior and constraints for the model. Optional but powerful for steering tone and role."
              modalTitle="Edit System Prompt"
              showVariablePreview={false}
            />
            <PromptField
              label="User Prompt"
              value={config.prompt_template ?? ''}
              onChange={v => updateConfig('prompt_template', v)}
              placeholder="Summarize: {{title}} using {{description}}"
              hint="Use {{input}} for the primary key and {{column_name}} for any Extra Input Keys."
              modalTitle="Edit User Prompt"
            />

            <SectionTitle title="Input & Output" />
            <Field
              label="Input Key"
              value={config.input_key ?? ''}
              onChange={v => updateConfig('input_key', v)}
              placeholder="text"
              hint="Key to read from state.data"
            />
            <Field
              label="Extra Input Keys"
              hint="Optional, comma-separated keys also available in the prompt as {{key}}."
              value={(config.input_keys ?? []).join(', ')}
              onChange={v => updateConfig('input_keys', v.split(',').map(s => s.trim()).filter(Boolean))}
              placeholder="title, description"
            />
            <Field
              label="Image Input Keys"
              hint="Vision: reference images for understanding. Image generation (gpt-image-*): first key is used as a reference photo via Images API edits when present."
              value={(config.image_input_keys ?? []).join(', ')}
              onChange={v => updateConfig('image_input_keys', v.split(',').map(s => s.trim()).filter(Boolean))}
              placeholder="image, product_photo"
            />
            <Field
              label="Output Key"
              value={config.output_key ?? ''}
              onChange={v => updateConfig('output_key', v)}
              placeholder="summary"
              hint="Key to write result into"
            />
            <Field
              label="Image Output Key (optional)"
              value={config.image_output_key ?? ''}
              onChange={v => updateConfig('image_output_key', v)}
              placeholder="catalog_images"
              hint="Used in image generation mode. Defaults to Output Key if empty."
            />

            <SectionTitle title="Mode & Response" />
            <SelectField
              label="Mode"
              value={config.mode ?? 'text'}
              onChange={v => updateConfig('mode', v)}
              options={['text', 'vision', 'image_generation']}
              optionLabels={['Text', 'Vision (image understanding)', 'Image generation']}
            />
            <SelectField
              label="Image Detail"
              value={config.image_detail ?? 'auto'}
              onChange={v => updateConfig('image_detail', v)}
              options={['auto', 'low', 'high', 'original']}
            />
            <SelectField
              label="Response Format"
              value={config.response_format ?? 'text'}
              onChange={v => updateConfig('response_format', v)}
              options={['text', 'json', 'images', 'text_and_images']}
            />
            <Field
              label="Image count (gpt-image-*, 1–10)"
              value={config.image_generation_n != null ? String(config.image_generation_n) : ''}
              onChange={v => {
                const t = v.trim()
                if (!t) {
                  updateConfig('image_generation_n', null)
                  return
                }
                const n = Number.parseInt(t, 10)
                if (!Number.isFinite(n)) {
                  updateConfig('image_generation_n', null)
                  return
                }
                updateConfig('image_generation_n', Math.min(10, Math.max(1, n)))
              }}
              placeholder="8"
              hint="How many images to request from the Images API (generate or edit). Leave empty for 1."
            />

            {(config.mode ?? 'text') === 'image_generation' && (
              <>
                <SelectField
                  label="Image Quality"
                  value={config.image_quality ?? ''}
                  onChange={v => updateConfig('image_quality', v || null)}
                  options={['', 'auto', 'low', 'medium', 'high']}
                  optionLabels={['Provider default', 'auto', 'low (cheapest)', 'medium', 'high (most expensive)']}
                />
                <SelectField
                  label="Image Size"
                  value={config.image_size ?? ''}
                  onChange={v => updateConfig('image_size', v || null)}
                  options={['', 'auto', '1024x1024', '1536x1024', '1024x1536']}
                  optionLabels={['Provider default', 'auto', '1024x1024 (square)', '1536x1024 (landscape)', '1024x1536 (portrait)']}
                />
                <SelectField
                  label="Image Background"
                  value={config.image_background ?? ''}
                  onChange={v => updateConfig('image_background', v || null)}
                  options={['', 'auto', 'opaque', 'transparent']}
                  optionLabels={['Provider default', 'auto', 'opaque', 'transparent (PNG/WebP only)']}
                />
                <p className="text-[10px] text-slate-500 leading-relaxed -mt-1">
                  Applied to gpt-image-* (Images API) and gpt-4o* (Responses API image_generation tool). Ignored for Gemini.
                </p>
              </>
            )}

            <SectionTitle title="Model Settings" />
            <SelectField
              label="Model"
              value={config.model ?? 'gpt-4o-mini'}
              onChange={v => updateConfig('model', v)}
              options={['gpt-4o-mini', 'gpt-4o', 'gpt-image-1', 'gemini-2.5-flash-image', 'gpt-4-turbo', 'gpt-3.5-turbo']}
            />
            <SliderField
              label={`Temperature: ${config.temperature ?? 0.2}`}
              value={config.temperature ?? 0.2}
              onChange={v => updateConfig('temperature', v)}
              min={0}
              max={1}
              step={0.1}
            />

            <details className="mt-2 rounded border border-border bg-panel/60 text-xs open:shadow-sm">
              <summary className="cursor-pointer px-3 py-2 flex items-center justify-between gap-2 select-none">
                <span className="text-[10px] font-mono text-muted uppercase tracking-wider">
                  Advanced Settings
                </span>
                <span className="text-[10px] text-slate-500">
                  Model overrides
                </span>
              </summary>
              <div className="px-3 pb-3 pt-1 space-y-2">
                <Field
                  label="Text Model Override (optional)"
                  value={config.model_by_mode?.text_model ?? ''}
                  onChange={v =>
                    updateConfig('model_by_mode', { ...(config.model_by_mode ?? {}), text_model: v })
                  }
                  placeholder="gpt-4o-mini"
                />
                <Field
                  label="Vision Model Override (optional)"
                  value={config.model_by_mode?.vision_model ?? ''}
                  onChange={v =>
                    updateConfig('model_by_mode', { ...(config.model_by_mode ?? {}), vision_model: v })
                  }
                  placeholder="gpt-4o-mini"
                />
                <Field
                  label="Image Gen Model Override (optional)"
                  value={config.model_by_mode?.image_generation_model ?? ''}
                  onChange={v =>
                    updateConfig('model_by_mode', {
                      ...(config.model_by_mode ?? {}),
                      image_generation_model: v,
                    })
                  }
                  placeholder="gpt-image-1"
                />
              </div>
            </details>
          </>
        )}

        {node.type === 'transform' && (
          <>
            <Field
              label="Input Keys"
              hint="Comma-separated input keys (columns) to read from state.data."
              value={(config.input_keys ?? []).join(', ')}
              onChange={v => updateConfig('input_keys', v.split(',').map(s => s.trim()).filter(Boolean))}
              placeholder="col1, col2, col3"
            />
            <Field
              label="Output Keys"
              hint="Comma-separated output keys to write results into, in the same order as Input Keys."
              value={(config.output_keys ?? []).join(', ')}
              onChange={v => updateConfig('output_keys', v.split(',').map(s => s.trim()).filter(Boolean))}
              placeholder="col1_upper, col2_upper, col3_upper"
            />
            <Field
              label="Expression"
              value={config.expression ?? ''}
              onChange={v => updateConfig('expression', v)}
              placeholder="input.upper()"
              multiline
              hint="Python expression applied per key. Use 'input' to reference the current value."
            />
          </>
        )}

        {node.type === 'database' && (
          <>
            <SectionTitle title="Database" />
            <div className="flex items-center gap-4">
              <CheckboxField
                label="AI DB"
                checked={(config.db_source ?? '') === 'ai'}
                onChange={v => updateConfig('db_source', v ? 'ai' : '')}
                hint="Use AI_* credentials from .env"
              />
              <CheckboxField
                label="Eng DB"
                checked={(config.db_source ?? '') === 'eng'}
                onChange={v => updateConfig('db_source', v ? 'eng' : '')}
                hint="Use ENG_* credentials from .env"
              />
            </div>
            <p className="text-[10px] text-slate-500">If neither is selected, default SUPABASE_* / DATABASE_URL are used.</p>

            <SectionTitle title="Table" />
            <SelectField
              label="Operation"
              value={config.operation ?? 'select'}
              onChange={v => updateConfig('operation', v)}
              options={['select', 'upsert']}
              optionLabels={['Read rows (select)', 'Upsert (insert/update)']}
            />
            <Field
              label="Table"
              hint="Supabase table name to query (Table mode)."
              value={config.table ?? ''}
              onChange={v => updateConfig('table', v)}
              placeholder="my_table"
            />
            <Field
              label="Schema"
              hint="Postgres schema name. Defaults to 'public'."
              value={config.schema ?? 'public'}
              onChange={v => updateConfig('schema', v || 'public')}
              placeholder="public"
            />
            {(config.operation ?? 'select') === 'select' && (
              <>
                <Field
                  label="Select Columns"
                  hint="Optional, comma-separated. Leave empty for *."
                  value={(config.select_columns ?? []).join(', ')}
                  onChange={v => updateConfig('select_columns', v.split(',').map(s => s.trim()).filter(Boolean))}
                  placeholder="id, name, created_at"
                />
                <Field
                  label="Filter Columns"
                  hint="Column names to filter on, aligned with Filter Input Keys."
                  value={(config.filter_columns ?? []).join(', ')}
                  onChange={v => updateConfig('filter_columns', v.split(',').map(s => s.trim()).filter(Boolean))}
                  placeholder="user_id, status"
                />
                <Field
                  label="Filter Input Keys"
                  hint={'Keys from the run input payload (e.g. p_id). Same order as Filter Columns. POST /run with input: {"p_id": "1"} → filter by p_id.'}
                  value={(config.filter_input_keys ?? []).join(', ')}
                  onChange={v => updateConfig('filter_input_keys', v.split(',').map(s => s.trim()).filter(Boolean))}
                  placeholder="p_id, status"
                />
                <Field
                  label="Limit"
                  hint="Optional max rows (Table mode)."
                  value={config.limit ?? ''}
                  onChange={v => {
                    const n = Number(v)
                    updateConfig('limit', Number.isNaN(n) || n <= 0 ? null : n)
                  }}
                  placeholder="100"
                />
              </>
            )}
            {(config.operation ?? 'select') === 'upsert' && (
              <>
                <Field
                  label="Value Columns"
                  hint="Columns to write values into when upserting."
                  value={(config.value_columns ?? []).join(', ')}
                  onChange={v => updateConfig('value_columns', v.split(',').map(s => s.trim()).filter(Boolean))}
                  placeholder="project_id, name"
                />
                <Field
                  label="Value Input Keys"
                  hint="Keys from workflow data (state.data) whose values will be written into Value Columns."
                  value={(config.value_input_keys ?? []).join(', ')}
                  onChange={v => updateConfig('value_input_keys', v.split(',').map(s => s.trim()).filter(Boolean))}
                  placeholder="project_id, project_name"
                />
                <Field
                  label="Conflict Columns"
                  hint="Optional: columns to use for on_conflict (upsert key), e.g. primary key or unique key."
                  value={(config.on_conflict_columns ?? []).join(', ')}
                  onChange={v => updateConfig('on_conflict_columns', v.split(',').map(s => s.trim()).filter(Boolean))}
                  placeholder="project_id"
                />
              </>
            )}
            <Field
              label="Output Key"
              hint="Workflow data key to write result rows into."
              value={config.output_key ?? ''}
              onChange={v => updateConfig('output_key', v)}
              placeholder="rows"
            />
          </>
        )}

        {node.type === 'api' && (
          <>
            <p className="text-[10px] text-slate-500 mb-2 leading-relaxed">
              When calling <span className="font-mono px-1 bg-panel/70 text-[10px] rounded">POST /workflows/run</span>, the <span className="font-mono text-[10px] px-1 bg-panel/70">input</span> object becomes
              <span className="font-mono text-[10px] px-1 bg-panel/70">state.data</span>. For POST API nodes, you can either send that full initial input
              payload or a custom JSON body that can reference values from <span className="font-mono text-[10px] px-1 bg-panel/70">state.data</span> using
              <span className="font-mono text-[10px] px-1 bg-panel/70">{'{{key}}'}</span> placeholders.
            </p>
            <Field
              label="Target URL"
              hint="Full URL for the request."
              value={config.url ?? ''}
              onChange={v => updateConfig('url', v)}
              placeholder="https://api.example.com/data"
            />
            <SelectField
              label="Request type"
              value={config.method ?? 'GET'}
              onChange={v => updateConfig('method', v)}
              options={['GET', 'POST']}
            />
            {(config.method ?? 'GET') === 'POST' && (
              <>
                <SelectField
                  label="Payload source"
                  value={config.payload_mode ?? 'full_input'}
                  onChange={v => updateConfig('payload_mode', v)}
                  options={['full_input', 'empty']}
                  optionLabels={[
                    'Full initial input payload (state.data)',
                    'Empty JSON object {}',
                  ]}
                />
                <Field
                  label="Payload (JSON template)"
                  hint='Optional JSON body for POST request. If set, this is sent instead of the Payload source. You can use {{key}} to pull values from state.data (e.g. {"id": "{{user_id}}"}).'
                  value={config.payload ?? ''}
                  onChange={v => updateConfig('payload', v)}
                  placeholder='{"id": "{{user_id}}", "token": "{{token}}"}'
                  multiline
                />
              </>
            )}
            <SelectField
              label="Call mode"
              value={config.sync === false ? 'async' : 'sync'}
              onChange={v => updateConfig('sync', v !== 'async')}
              options={['sync', 'async']}
              optionLabels={['Sync (wait for response)', 'Async (fire and continue)']}
            />
            <Field
              label="Response key"
              hint="State key to write the response into (for use by later nodes). Sync: full response; async: status only."
              value={config.output_key ?? ''}
              onChange={v => updateConfig('output_key', v)}
              placeholder="api_response"
            />
          </>
        )}

        {node.type === 'wait_for_webhook' && (
          <>
            <Field
              label="Wait Key (static)"
              hint="Optional. If set, this exact key must be included in POST /workflows/callback."
              value={config.wait_key ?? ''}
              onChange={v => updateConfig('wait_key', v)}
              placeholder="eval:project_123:run_abc"
            />
            <Field
              label="Wait Key Template"
              hint="Recommended. Supports {{run_id}} / any state.data keys. Example: eval:{{project_id}}:{{run_id}}"
              value={config.wait_key_template ?? ''}
              onChange={v => updateConfig('wait_key_template', v)}
              placeholder="eval:{{project_id}}:{{run_id}}"
            />
            <Field
              label="Output Key"
              hint="State key to write the callback payload into when resumed."
              value={config.output_key ?? ''}
              onChange={v => updateConfig('output_key', v)}
              placeholder="eval_response"
            />
            <Field
              label="Timeout Seconds (optional)"
              hint="Runtime hint for how long callers should wait before treating the run as stale."
              value={String(config.timeout_seconds ?? '')}
              onChange={v => {
                const n = Number(v)
                updateConfig('timeout_seconds', Number.isNaN(n) || n <= 0 ? null : n)
              }}
              placeholder="600"
            />
            <p className="text-[10px] text-slate-500 leading-relaxed">
              When the workflow reaches this node, <span className="font-mono text-[10px] px-1 bg-panel/70">POST /workflows/run</span> returns with
              <span className="font-mono text-[10px] px-1 bg-panel/70">meta.status=waiting</span> and a <span className="font-mono text-[10px] px-1 bg-panel/70">wait_key</span>.
              Resume by POSTing to <span className="font-mono text-[10px] px-1 bg-panel/70">/workflows/callback</span> with that wait_key and the eval results payload.
            </p>
          </>
        )}

        {node.type === 'voice_call' && (
          <>
            <SelectField
              label="Voice agent"
              hint="Saved Voice Studio agent (must have Vapi Assistant ID configured)."
              value={config.voice_agent_id ?? ''}
              onChange={v => updateConfig('voice_agent_id', v)}
              options={['', ...voiceAgents.map(a => a.id)]}
              optionLabels={['— Select agent —', ...voiceAgents.map(a => a.name)]}
            />
            <Field
              label="Output Key"
              hint="Workflow state key written when the call completes."
              value={config.output_key ?? 'voice_result'}
              onChange={v => updateConfig('output_key', v)}
              placeholder="voice_result"
            />
            <Field
              label="Caller input key (optional)"
              hint="If set, reads caller JSON from this state.data key; otherwise uses full input."
              value={config.caller_input_key ?? ''}
              onChange={v => updateConfig('caller_input_key', v)}
              placeholder="customer"
            />
            <p className="text-[10px] text-slate-500 leading-relaxed">
              Run workflow → start browser call when prompted. Outcome is saved to eval_runs and written to the output key.
            </p>
          </>
        )}

        {node.type === 'condition' && (
          <>
            <Field label="Input Key" value={config.input_key ?? ''} onChange={v => updateConfig('input_key', v)} placeholder="score" />
            <SelectField
              label="Operator"
              value={config.operator ?? 'gt'}
              onChange={v => updateConfig('operator', v)}
              options={['gt', 'lt', 'eq', 'neq', 'contains']}
              optionLabels={['greater than (>)', 'less than (<)', 'equals (==)', 'not equals (!=)', 'contains']}
            />
            <Field
              label="Threshold"
              type="number"
              step="any"
              value={String(config.threshold ?? 0)}
              onChange={v => updateConfig('threshold', v)}
              onBlur={v => {
                const normalized = String(v).trim().replace(',', '.')
                if (normalized === '' || normalized === '-' || normalized.endsWith('.')) return
                const n = Number(normalized)
                if (!Number.isNaN(n)) updateConfig('threshold', n)
              }}
              placeholder="0"
              hint="Value to compare against"
            />
            <Field label="True Branch Node ID"  value={config.true_branch  ?? ''} onChange={v => updateConfig('true_branch', v)}  placeholder="node_a" hint="Node ID to go to when condition is true" />
            <Field label="False Branch Node ID" value={config.false_branch ?? ''} onChange={v => updateConfig('false_branch', v)} placeholder="node_b" hint="Node ID to go to when condition is false" />
          </>
        )}
      </div>

      {/* Node actions */}
      <div className="p-3 border-t border-border/70 flex gap-2">
        <button
          onClick={() => duplicateNode(node.id)}
          className="flex-1 text-xs py-1.5 rounded border border-border text-slate-700 hover:text-slate-900 hover:border-slate-300 transition-colors bg-surface/70"
        >
          Duplicate
        </button>
        <button
          onClick={() => deleteNode(node.id)}
          className="flex-1 text-xs py-1.5 rounded border border-red-900/50 text-red-500/70 hover:text-red-400 hover:border-red-700/50 transition-colors"
        >
          Delete
        </button>
      </div>
    </aside>
  )
}

function CheckboxField({ label, checked, onChange, hint }) {
  return (
    <label className="flex items-center gap-2 cursor-pointer">
      <input
        type="checkbox"
        checked={!!checked}
        onChange={e => onChange(e.target.checked)}
        className="rounded border-border accent-accent"
      />
      <span className="text-xs font-medium text-slate-800">{label}</span>
      {hint && <span className="text-[10px] text-slate-500" title={hint}>?</span>}
    </label>
  )
}

function EmptyConfig({ message }) {
  return <p className="text-xs text-slate-600 leading-relaxed">{message}</p>
}
