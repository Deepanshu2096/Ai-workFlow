import { useVoiceStore, VOICE_NODE_META } from '../store/voiceStore'
import { Field, PromptField, SelectField, SliderField, SectionTitle } from './configFields'

const STEP_KINDS = [
  'identity_check',
  'state_balance',
  'state_due_date',
  'ask_ptp',
  'closing',
  'custom',
]

const LANGUAGE_OPTIONS = ['en-IN', 'hi-IN', 'en-US']
const NO_ANSWER_ACTIONS = ['flag_for_human', 'retry_later', 'voicemail']

export function VoiceConfigPanel() {
  const nodes = useVoiceStore(s => s.nodes)
  const selectedNodeId = useVoiceStore(s => s.selectedNodeId)
  const updateNodeLabel = useVoiceStore(s => s.updateNodeLabel)
  const updateNodeConfig = useVoiceStore(s => s.updateNodeConfig)
  const deleteNode = useVoiceStore(s => s.deleteNode)
  const agentSettings = useVoiceStore(s => s.agentSettings)
  const updateAgentSettings = useVoiceStore(s => s.updateAgentSettings)

  const node = nodes.find(n => n.id === selectedNodeId)

  if (!node) {
    return (
      <aside className="w-72 flex-shrink-0 bg-panel border-l border-border flex flex-col overflow-hidden">
        <div className="px-4 py-4 border-b border-border/70">
          <p className="text-[10px] font-mono text-muted tracking-widest uppercase">Agent Settings</p>
          <p className="text-xs text-slate-600 mt-1">Voice, language, and telephony policy</p>
        </div>
        <div className="flex-1 overflow-y-auto p-4 space-y-3">
          <SelectField
            label="Provider"
            value={agentSettings.provider}
            onChange={v => updateAgentSettings({ provider: v })}
            options={['vapi']}
          />
          <Field
            label="Vapi Assistant ID"
            value={agentSettings.vapi_assistant_id ?? ''}
            onChange={v => updateAgentSettings({ vapi_assistant_id: v })}
            placeholder="Paste assistant ID from Vapi dashboard"
            hint="Required for browser web calls from Workflow Studio."
          />
          <Field
            label="Voice ID"
            value={agentSettings.voice_id}
            onChange={v => updateAgentSettings({ voice_id: v })}
            placeholder="e.g. jennifer-playht"
            hint="TTS voice identifier from your provider."
          />
          <SelectField
            label="Language"
            value={agentSettings.language}
            onChange={v => updateAgentSettings({ language: v })}
            options={LANGUAGE_OPTIONS}
          />
          <SliderField
            label="Speaking rate"
            value={agentSettings.speaking_rate}
            onChange={v => updateAgentSettings({ speaking_rate: v })}
            min={0.5}
            max={1.5}
            step={0.1}
          />
          <SectionTitle title="Telephony" />
          <Field
            label="Max duration (seconds)"
            type="number"
            value={String(agentSettings.max_duration_seconds)}
            onChange={v => updateAgentSettings({ max_duration_seconds: Number(v) || 120 })}
          />
          <Field
            label="Retry count"
            type="number"
            value={String(agentSettings.retry_count)}
            onChange={v => updateAgentSettings({ retry_count: Number(v) || 0 })}
          />
          <SelectField
            label="No-answer action"
            value={agentSettings.no_answer_action}
            onChange={v => updateAgentSettings({ no_answer_action: v })}
            options={NO_ANSWER_ACTIONS}
            optionLabels={['Flag for human', 'Retry later', 'Leave voicemail']}
          />
        </div>
      </aside>
    )
  }

  const meta = VOICE_NODE_META[node.type] ?? VOICE_NODE_META.caller_input
  const config = node.data.config ?? {}

  function updateConfig(key, value) {
    updateNodeConfig(node.id, { ...config, [key]: value })
  }

  function updateStep(index, patch) {
    const steps = [...(config.steps ?? [])]
    steps[index] = { ...steps[index], ...patch }
    updateConfig('steps', steps)
  }

  function addStep() {
    const steps = [...(config.steps ?? []), { step_kind: 'custom', prompt_template: '' }]
    updateConfig('steps', steps)
  }

  function removeStep(index) {
    const steps = (config.steps ?? []).filter((_, i) => i !== index)
    updateConfig('steps', steps)
  }

  function moveStep(index, dir) {
    const steps = [...(config.steps ?? [])]
    const next = index + dir
    if (next < 0 || next >= steps.length) return
    ;[steps[index], steps[next]] = [steps[next], steps[index]]
    updateConfig('steps', steps)
  }

  return (
    <aside className="w-72 flex-shrink-0 bg-panel border-l border-border flex flex-col overflow-hidden">
      <div className={`px-4 py-3 border-b ${meta.borderClass} ${meta.bgClass}`}>
        <div className="flex items-center gap-2">
          <span className={`text-lg ${meta.textClass}`}>{meta.icon}</span>
          <input
            className="flex-1 bg-transparent text-sm font-semibold text-slate-900 focus:outline-none"
            value={node.data.label}
            onChange={e => updateNodeLabel(node.id, e.target.value)}
          />
        </div>
        <p className="text-[10px] font-mono text-slate-500 mt-1 truncate">{node.id}</p>
      </div>

      <div className="flex-1 overflow-y-auto p-4 space-y-3">
        {node.type === 'caller_input' && (
          <>
            <p className="text-xs text-slate-600 leading-relaxed">
              At run time, each call receives JSON with these fields. Use them in script prompts as {'{{customer_name}}'}, etc.
            </p>
            <Field
              label="Expected fields (comma-separated)"
              value={(config.expected_fields ?? []).join(', ')}
              onChange={v => updateConfig('expected_fields', v.split(',').map(s => s.trim()).filter(Boolean))}
              hint="Default: customer_name, phone, outstanding_amount, due_date"
            />
          </>
        )}

        {node.type === 'call_script' && (
          <>
            <p className="text-xs text-slate-600 leading-relaxed">
              Ordered conversation steps. Prompts support caller variables.
            </p>
            {(config.steps ?? []).map((step, i) => (
              <div key={i} className="rounded-lg border border-border bg-surface p-3 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[10px] font-mono text-muted uppercase">Step {i + 1}</span>
                  <div className="flex gap-1">
                    <button type="button" onClick={() => moveStep(i, -1)} className="text-[10px] px-1 text-slate-500 hover:text-slate-800" title="Move up">↑</button>
                    <button type="button" onClick={() => moveStep(i, 1)} className="text-[10px] px-1 text-slate-500 hover:text-slate-800" title="Move down">↓</button>
                    <button type="button" onClick={() => removeStep(i)} className="text-[10px] px-1 text-red-500 hover:text-red-700" title="Remove">✕</button>
                  </div>
                </div>
                <SelectField
                  label="Step kind"
                  value={step.step_kind ?? 'custom'}
                  onChange={v => updateStep(i, { step_kind: v })}
                  options={STEP_KINDS}
                />
                <PromptField
                  label="Prompt"
                  value={step.prompt_template ?? ''}
                  onChange={v => updateStep(i, { prompt_template: v })}
                  placeholder="What the agent says at this step…"
                  showVariablePreview={false}
                />
              </div>
            ))}
            <button
              type="button"
              onClick={addStep}
              className="w-full text-xs border border-dashed border-border rounded-lg py-2 text-slate-600 hover:text-slate-900 hover:bg-surface"
            >
              + Add step
            </button>
          </>
        )}

        {node.type === 'call_output' && (
          <>
            <p className="text-xs text-slate-600 leading-relaxed">
              Keys written to workflow state after the call completes.
            </p>
            <Field label="Call status key" value={config.call_status_key ?? ''} onChange={v => updateConfig('call_status_key', v)} />
            <Field label="PTP date key" value={config.ptp_date_key ?? ''} onChange={v => updateConfig('ptp_date_key', v)} />
            <Field label="Refusal reason key" value={config.refusal_reason_key ?? ''} onChange={v => updateConfig('refusal_reason_key', v)} />
            <Field label="Transcript key" value={config.transcript_key ?? ''} onChange={v => updateConfig('transcript_key', v)} />
          </>
        )}
      </div>

      <div className="p-3 border-t border-border flex gap-2">
        <button
          type="button"
          onClick={() => deleteNode(node.id)}
          className="flex-1 text-xs border border-red-200 text-red-600 rounded-lg py-2 hover:bg-red-50"
        >
          Delete node
        </button>
      </div>
    </aside>
  )
}
