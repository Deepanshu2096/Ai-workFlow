import { Handle, Position } from '@xyflow/react'
import { NODE_TYPE_META } from '../utils/nodeTypeMeta'
import { useWorkflowStore } from '../store/workflowStore'

export function BaseNode({ id, type, data, selected, metaMap = NODE_TYPE_META, useStore = useWorkflowStore }) {
  const meta = metaMap[type] ?? metaMap.caller_input ?? NODE_TYPE_META.input
  const runningId   = useStore(s => s.runningNodeId)
  const isRunning   = runningId === id

  const hasInput  = meta.maxInputs  > 0
  const hasOutput = meta.maxOutputs > 0

  const handleStyle = {
    background: meta.color,
    border: '2px solid #fff',
    width: 10,
    height: 10,
  }

  const both = hasInput && hasOutput
  const split = both ? 8 : 0

  return (
    <div
      className={[
        'relative rounded-xl border transition-all duration-150 min-w-[160px]',
        meta.bgClass,
        selected ? `border-[${meta.color}] shadow-[0_0_0_2px_${meta.color}22,0_14px_40px_rgba(15,23,42,0.12)]`
                 : `${meta.borderClass} shadow-[0_10px_30px_rgba(15,23,42,0.08)]`,
        isRunning ? 'node-running' : '',
      ].join(' ')}
      style={selected ? {
        borderColor: meta.color,
        boxShadow: `0 0 0 2px ${meta.color}22, 0 14px 40px rgba(15,23,42,0.12)`,
      } : {}}
    >
      {/* Input handles (midpoint of each side) */}
      {hasInput && (
        <>
          <Handle
            id="l"
            type="target"
            position={Position.Left}
            className="node-handle node-handle--target"
            isConnectableStart={false}
            style={{ ...handleStyle, left: -5, top: split ? `calc(50% - ${split}px)` : undefined }}
          />
          <Handle
            id="t"
            type="target"
            position={Position.Top}
            className="node-handle node-handle--target"
            isConnectableStart={false}
            style={{ ...handleStyle, top: -5, left: split ? `calc(50% - ${split}px)` : undefined }}
          />
          <Handle
            id="r"
            type="target"
            position={Position.Right}
            className="node-handle node-handle--target"
            isConnectableStart={false}
            style={{ ...handleStyle, right: -5, top: split ? `calc(50% - ${split}px)` : undefined }}
          />
          <Handle
            id="b"
            type="target"
            position={Position.Bottom}
            className="node-handle node-handle--target"
            isConnectableStart={false}
            style={{ ...handleStyle, bottom: -5, left: split ? `calc(50% - ${split}px)` : undefined }}
          />
        </>
      )}

      {/* Header */}
      <div className={`flex items-center gap-2 px-3 py-2 border-b ${meta.borderClass}`}>
        <span className={`text-base leading-none ${meta.textClass}`}>{meta.icon}</span>
        <span className={`text-[10px] font-mono font-semibold tracking-widest uppercase ${meta.textClass}`}>
          {meta.label}
        </span>
        {isRunning && (
          <span className="ml-auto flex items-center gap-1">
            <span className={`w-1.5 h-1.5 rounded-full animate-ping ${meta.dotClass}`} />
          </span>
        )}
      </div>

      {/* Body */}
      <div className="px-3 py-2">
        <p className="text-sm font-medium text-slate-900 leading-tight">{data.label}</p>
        {data.config && <NodeSummary type={type} config={data.config} meta={meta} />}
      </div>

      {/* Output handles (midpoint of each side) */}
      {hasOutput && (
        <>
          <Handle
            id="l"
            type="source"
            position={Position.Left}
            className="node-handle node-handle--source"
            isConnectableEnd={false}
            style={{ ...handleStyle, left: -5, top: split ? `calc(50% + ${split}px)` : undefined }}
          />
          <Handle
            id="t"
            type="source"
            position={Position.Top}
            className="node-handle node-handle--source"
            isConnectableEnd={false}
            style={{ ...handleStyle, top: -5, left: split ? `calc(50% + ${split}px)` : undefined }}
          />
          <Handle
            id="r"
            type="source"
            position={Position.Right}
            className="node-handle node-handle--source"
            isConnectableEnd={false}
            style={{ ...handleStyle, right: -5, top: split ? `calc(50% + ${split}px)` : undefined }}
          />
          <Handle
            id="b"
            type="source"
            position={Position.Bottom}
            className="node-handle node-handle--source"
            isConnectableEnd={false}
            style={{ ...handleStyle, bottom: -5, left: split ? `calc(50% + ${split}px)` : undefined }}
          />
        </>
      )}
    </div>
  )
}

function NodeSummary({ type, config, meta }) {
  const snippets = []

  if (type === 'llm') {
    if (config.input_key)  snippets.push(`in: ${config.input_key}`)
    if (config.output_key) snippets.push(`out: ${config.output_key}`)
    if (config.model)      snippets.push(config.model)
  } else if (type === 'transform') {
    if (config.expression) snippets.push(config.expression)
  } else if (type === 'condition') {
    if (config.input_key) snippets.push(`${config.input_key} ${config.operator} ${config.threshold}`)
  } else if (type === 'output') {
    if (config.input_keys?.length) snippets.push(config.input_keys.join(', '))
  } else if (type === 'database') {
    if (config.db_source)  snippets.push(config.db_source === 'ai' ? 'AI DB' : 'Eng DB')
    if (config.table)      snippets.push(config.table)
    if (config.output_key) snippets.push(`→ ${config.output_key}`)
  } else if (type === 'api') {
    if (config.url)        snippets.push(config.method === 'POST' ? 'POST' : 'GET')
    if (config.url)        snippets.push(config.url.replace(/^https?:\/\//, '').slice(0, 24))
    if (config.payload)    snippets.push('payload: tmpl')
    if (config.output_key) snippets.push(`→ ${config.output_key}`)
  } else if (type === 'wait_for_webhook') {
    if (config.wait_key_template) snippets.push(`key: ${config.wait_key_template.slice(0, 28)}`)
    else if (config.wait_key) snippets.push(`key: ${config.wait_key.slice(0, 28)}`)
    if (config.output_key) snippets.push(`→ ${config.output_key}`)
  } else if (type === 'voice_call') {
    if (config.voice_agent_id) snippets.push(`agent: ${config.voice_agent_id.slice(0, 8)}…`)
    if (config.output_key) snippets.push(`→ ${config.output_key}`)
  } else if (type === 'call_script') {
    const count = config.steps?.length ?? 0
    if (count) snippets.push(`${count} step${count === 1 ? '' : 's'}`)
  } else if (type === 'caller_input') {
    const fields = config.expected_fields ?? []
    if (fields.length) snippets.push(fields.slice(0, 2).join(', '))
  } else if (type === 'call_output') {
    if (config.call_status_key) snippets.push(`→ ${config.call_status_key}`)
  }

  if (snippets.length === 0) return null

  return (
    <div className="mt-1.5 space-y-0.5">
      {snippets.map((s, i) => (
        <p key={i} className={`text-[10px] font-mono truncate max-w-[160px] ${meta.textClass} opacity-95`}>
          {s}
        </p>
      ))}
    </div>
  )
}
