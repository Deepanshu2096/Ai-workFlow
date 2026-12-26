import { create } from 'zustand'
import { addEdge, applyNodeChanges, applyEdgeChanges, reconnectEdge } from '@xyflow/react'

const API_BASE = import.meta.env.VITE_BACKEND_API_BASE || 'https://bergauto-backend.onrender.com'

export const VOICE_NODE_META = {
  caller_input: {
    label: 'Caller Input',
    description: 'Entry point. Per-call account data injected at run time.',
    color: '#2dd4bf',
    bgClass: 'bg-teal-500/10',
    borderClass: 'border-teal-500/40',
    textClass: 'text-teal-500',
    dotClass: 'bg-teal-400',
    icon: '☎',
    maxInputs: 0,
    maxOutputs: 1,
  },
  call_script: {
    label: 'Call Script',
    description: 'Ordered conversation steps for the voice agent.',
    color: '#f472b6',
    bgClass: 'bg-rose-500/10',
    borderClass: 'border-rose-500/40',
    textClass: 'text-rose-400',
    dotClass: 'bg-rose-400',
    icon: '◈',
    maxInputs: 1,
    maxOutputs: 1,
  },
  call_output: {
    label: 'Call Output',
    description: 'Structured call outcome keys written after the call ends.',
    color: '#34d399',
    bgClass: 'bg-emerald-500/10',
    borderClass: 'border-emerald-500/40',
    textClass: 'text-emerald-400',
    dotClass: 'bg-emerald-400',
    icon: '⬆',
    maxInputs: 1,
    maxOutputs: 0,
  },
}

export const VOICE_NODE_TYPES_ORDER = ['caller_input', 'call_script', 'call_output']

export const DEFAULT_AGENT_SETTINGS = {
  provider: 'vapi',
  vapi_assistant_id: '',
  voice_id: '',
  language: 'en-IN',
  speaking_rate: 1.0,
  max_duration_seconds: 120,
  retry_count: 0,
  no_answer_action: 'flag_for_human',
}

const PTP_SCRIPT_STEPS = [
  {
    step_kind: 'identity_check',
    prompt_template:
      'Hello, am I speaking with {{customer_name}}? I am calling from your lender regarding your account.',
  },
  {
    step_kind: 'state_balance',
    prompt_template:
      'Your outstanding balance is {{outstanding_amount}} rupees. I want to help you resolve this today.',
  },
  {
    step_kind: 'state_due_date',
    prompt_template:
      'This amount was due on {{due_date}}. Can you confirm you received our earlier reminder?',
  },
  {
    step_kind: 'ask_ptp',
    prompt_template:
      'When can you make a payment? Please share a promise-to-pay date so we can note it on your account.',
  },
  {
    step_kind: 'closing',
    prompt_template:
      'Thank you. I have noted your response. You will receive a payment link shortly if applicable. Have a good day.',
  },
]

const DEFAULT_CONFIGS = {
  caller_input: {
    expected_fields: ['customer_name', 'phone', 'outstanding_amount', 'due_date'],
  },
  call_script: {
    steps: PTP_SCRIPT_STEPS.map(s => ({ ...s })),
  },
  call_output: {
    call_status_key: 'call_status',
    ptp_date_key: 'ptp_date',
    refusal_reason_key: 'refusal_reason',
    transcript_key: 'transcript',
  },
}

function buildPtpGraph() {
  const inputId = 'node_caller_input'
  const scriptId = 'node_call_script'
  const outputId = 'node_call_output'
  const spacing = 280

  const nodes = [
    {
      id: inputId,
      type: 'caller_input',
      position: { x: 80, y: 200 },
      data: {
        label: 'Caller Input',
        config: { ...DEFAULT_CONFIGS.caller_input },
      },
    },
    {
      id: scriptId,
      type: 'call_script',
      position: { x: 80 + spacing, y: 200 },
      data: {
        label: 'PTP Script',
        config: { steps: PTP_SCRIPT_STEPS.map(s => ({ ...s })) },
      },
    },
    {
      id: outputId,
      type: 'call_output',
      position: { x: 80 + spacing * 2, y: 200 },
      data: {
        label: 'Call Output',
        config: { ...DEFAULT_CONFIGS.call_output },
      },
    },
  ]

  const edges = [
    { id: 'e_input_script', source: inputId, target: scriptId },
    { id: 'e_script_output', source: scriptId, target: outputId },
  ]

  return { nodes, edges, entryNodeId: inputId }
}

export function serializeVoiceAgent(nodes, edges, agentSettings, agentId = 'voice_agent_1') {
  const entryNode = nodes.find(n => n.type === 'caller_input') ?? nodes[0]
  if (!entryNode) throw new Error('Voice agent must have at least one node.')

  return {
    id: agentId,
    version: '1.0',
    entry_node: entryNode.id,
    agent_settings: { ...agentSettings },
    nodes: nodes.map(node => ({
      id: node.id,
      type: node.type,
      label: node.data.label ?? node.type,
      config: node.data.config ?? {},
    })),
    edges: edges.map(edge => ({
      source: edge.source,
      target: edge.target,
    })),
  }
}

export function buildVoiceSavePayload(nodes, edges, agentSettings, agentId = 'voice_agent_1') {
  return {
    definition: serializeVoiceAgent(nodes, edges, agentSettings, agentId),
    view_state: { nodes, edges },
  }
}

export function preflightVoiceCheck(nodes, edges, agentSettings) {
  const errors = []

  if (nodes.length === 0) {
    errors.push('Add at least one node to test a voice agent.')
    return errors
  }

  const inputNodes = nodes.filter(n => n.type === 'caller_input')
  const outputNodes = nodes.filter(n => n.type === 'call_output')
  const scriptNodes = nodes.filter(n => n.type === 'call_script')

  if (inputNodes.length === 0) errors.push('Voice agent must have a Caller Input node.')
  if (inputNodes.length > 1) errors.push('Voice agent can only have one Caller Input node.')
  if (outputNodes.length === 0) errors.push('Voice agent must have a Call Output node.')
  if (outputNodes.length > 1) errors.push('Voice agent can only have one Call Output node.')

  if (scriptNodes.length === 0) errors.push('Voice agent must have a Call Script node.')

  const nodeIds = new Set(nodes.map(n => n.id))
  for (const edge of edges) {
    if (!nodeIds.has(edge.source)) errors.push(`Edge references unknown source: ${edge.source}`)
    if (!nodeIds.has(edge.target)) errors.push(`Edge references unknown target: ${edge.target}`)
  }

  for (const node of nodes) {
    if (node.type === 'call_script') {
      const steps = node.data.config?.steps ?? []
      if (steps.length === 0) {
        errors.push(`Call Script "${node.data.label}" needs at least one step.`)
      }
      for (const [i, step] of steps.entries()) {
        if (!step.prompt_template?.trim()) {
          errors.push(`Call Script step ${i + 1} needs a prompt template.`)
        }
      }
    }
  }

  if (!agentSettings?.language) {
    errors.push('Agent settings: language is required.')
  }

  return errors
}

function buildMockTranscript(callerInput) {
  const name = callerInput?.customer_name ?? 'the customer'
  return [
    { role: 'assistant', text: `Hello, am I speaking with ${name}?` },
    { role: 'user', text: 'Yes, speaking.' },
    { role: 'assistant', text: `Your outstanding balance is ${callerInput?.outstanding_amount ?? '—'} rupees, due on ${callerInput?.due_date ?? '—'}. When can you make a payment?` },
    { role: 'user', text: 'I can pay by the 20th of this month.' },
    { role: 'assistant', text: 'Thank you. I have noted June 20th as your promise-to-pay date.' },
  ]
}

export function buildMockTestResult(callerInput) {
  return {
    call_status: 'ptp_captured',
    ptp_date: '2026-06-20',
    refusal_reason: null,
    duration_seconds: 87,
    transcript: buildMockTranscript(callerInput),
    mock: true,
  }
}

export async function validateVoiceAgentOnServer(agent) {
  try {
    const res = await fetch(`${API_BASE}/voice/validate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ agent }),
    })
    if (!res.ok) return { valid: false, errors: [`Validate failed: HTTP ${res.status}`] }
    return await res.json()
  } catch (err) {
    return { valid: false, errors: [err?.message ?? String(err)] }
  }
}

async function runVoiceOnServer({ agent, voiceAgentId, callerInput }) {
  const body = voiceAgentId
    ? { voice_agent_id: voiceAgentId, input: callerInput }
    : { agent, input: callerInput }
  const res = await fetch(`${API_BASE}/voice/run`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  if (!res.ok) {
    const text = await res.text()
    throw new Error(text || `HTTP ${res.status}`)
  }
  return res.json()
}

function applyLocalMockResult(set, get, callerInput) {
  const result = buildMockTestResult(callerInput)
  set({
    runState: 'success',
    runResult: result,
    runError: null,
    runningNodeId: null,
  })
  return []
}

const INITIAL_NODES = []
const INITIAL_EDGES = []

export const useVoiceStore = create((set, get) => ({
  nodes: INITIAL_NODES,
  edges: INITIAL_EDGES,
  selectedNodeId: null,
  hasActiveAgent: false,
  agentSettings: { ...DEFAULT_AGENT_SETTINGS },

  onNodesChange: (changes) =>
    set({ nodes: applyNodeChanges(changes, get().nodes) }),

  onEdgesChange: (changes) =>
    set({ edges: applyEdgeChanges(changes, get().edges) }),

  onConnect: (connection) =>
    set({ edges: addEdge({ ...connection, animated: false }, get().edges) }),

  onReconnect: (oldEdge, newConnection) =>
    set({ edges: reconnectEdge(oldEdge, newConnection, get().edges) }),

  setSelectedNodeId: (id) => set({ selectedNodeId: id }),

  addNode: (type, position) => {
    const prettyFromType = (t) =>
      String(t || 'Node')
        .replace(/_/g, ' ')
        .replace(/\b\w/g, (m) => m.toUpperCase())

    const id = `node_${Date.now()}`
    const config = DEFAULT_CONFIGS[type]
      ? JSON.parse(JSON.stringify(DEFAULT_CONFIGS[type]))
      : {}

    const newNode = {
      id,
      type,
      position,
      data: {
        label: VOICE_NODE_META[type]?.label ?? prettyFromType(type),
        config,
      },
    }
    set({ nodes: [...get().nodes, newNode], selectedNodeId: id, hasActiveAgent: true })
  },

  updateNodeLabel: (nodeId, label) =>
    set({
      nodes: get().nodes.map(n =>
        n.id === nodeId ? { ...n, data: { ...n.data, label } } : n
      ),
    }),

  updateNodeConfig: (nodeId, config) =>
    set({
      nodes: get().nodes.map(n =>
        n.id === nodeId ? { ...n, data: { ...n.data, config } } : n
      ),
    }),

  deleteNode: (nodeId) =>
    set({
      nodes: get().nodes.filter(n => n.id !== nodeId),
      edges: get().edges.filter(e => e.source !== nodeId && e.target !== nodeId),
      selectedNodeId: get().selectedNodeId === nodeId ? null : get().selectedNodeId,
    }),

  updateAgentSettings: (patch) =>
    set({ agentSettings: { ...get().agentSettings, ...patch } }),

  runState: 'idle',
  runResult: null,
  runError: null,
  runningNodeId: null,
  testCallerInput: null,
  showTestResult: false,

  setRunState: (runState) => set({ runState }),
  setRunResult: (runResult) => set({ runResult }),
  setRunError: (runError) => set({ runError }),
  setShowTestResult: (show) => set({ showTestResult: show }),

  runMockTestCall: async (callerInput) => {
    const { nodes, edges, agentSettings, agentId, savedVoiceAgentId } = get()
    const errors = preflightVoiceCheck(nodes, edges, agentSettings)
    if (errors.length > 0) {
      set({ runState: 'error', runError: errors.join(' '), runResult: null, showTestResult: true })
      return errors
    }

    set({
      runState: 'running',
      runError: null,
      runResult: null,
      testCallerInput: callerInput,
      showTestResult: true,
      runningNodeId: nodes.find(n => n.type === 'call_script')?.id ?? null,
    })

    try {
      const agent = serializeVoiceAgent(nodes, edges, agentSettings, agentId)
      const json = await runVoiceOnServer({
        agent,
        voiceAgentId: savedVoiceAgentId,
        callerInput,
      })
      if (json.status === 'succeeded' && json.data) {
        const outputNode = nodes.find(n => n.type === 'call_output')
        const cfg = outputNode?.data?.config ?? {}
        const normalized = {
          ...json.data,
          call_status: json.data[cfg.call_status_key || 'call_status'],
          ptp_date: json.data[cfg.ptp_date_key || 'ptp_date'],
          transcript: json.data[cfg.transcript_key || 'transcript'],
        }
        set({
          runState: 'success',
          runResult: normalized,
          runError: null,
          runningNodeId: null,
        })
        return []
      }
      const err = json.error || 'Voice run failed'
      set({ runState: 'error', runError: err, runResult: null, runningNodeId: null })
      return [err]
    } catch {
      await new Promise(r => setTimeout(r, 800))
      return applyLocalMockResult(set, get, callerInput)
    }
  },

  agentId: 'voice_agent_1',
  agentName: 'PTP Collection Agent',
  setAgentName: (name) => set({ agentName: name }),

  savedVoiceAgentId: null,
  setSavedVoiceAgentId: (id) => set({ savedVoiceAgentId: id }),

  loadVoiceAgent: (definition, viewState, name, savedId) => {
    let nodes
    let edges
    if (viewState?.nodes?.length && viewState?.edges) {
      nodes = viewState.nodes
      edges = viewState.edges
    } else {
      const nodeList = definition.nodes ?? []
      const edgeList = definition.edges ?? []
      const spacing = 280
      nodes = nodeList.map((n, i) => ({
        id: n.id,
        type: n.type,
        position: { x: 80 + i * spacing, y: 200 },
        data: {
          label: n.label ?? n.type ?? 'Node',
          config: n.config ?? (DEFAULT_CONFIGS[n.type] ? JSON.parse(JSON.stringify(DEFAULT_CONFIGS[n.type])) : {}),
        },
      }))
      edges = edgeList.map((e, i) => ({
        id: e.id ?? `e_${e.source}_${e.target}_${i}`,
        source: e.source,
        target: e.target,
      }))
    }

    set({
      nodes,
      edges,
      agentId: definition.id ?? get().agentId,
      agentName: name ?? definition.id ?? 'Voice Agent',
      agentSettings: { ...DEFAULT_AGENT_SETTINGS, ...(definition.agent_settings ?? {}) },
      savedVoiceAgentId: savedId ?? null,
      selectedNodeId: null,
      hasActiveAgent: true,
      runState: 'idle',
      runResult: null,
      runError: null,
      showTestResult: false,
    })
  },

  loadPtpTemplate: () => {
    const { nodes, edges } = buildPtpGraph()
    set({
      nodes,
      edges,
      agentId: 'voice_agent_ptp',
      agentName: 'PTP Collection Agent',
      agentSettings: { ...DEFAULT_AGENT_SETTINGS },
      savedVoiceAgentId: null,
      selectedNodeId: null,
      hasActiveAgent: true,
      runState: 'idle',
      runResult: null,
      runError: null,
      showTestResult: false,
    })
  },

  resetVoiceAgent: () => {
    set({
      nodes: INITIAL_NODES,
      edges: INITIAL_EDGES,
      agentId: 'voice_agent_1',
      agentName: 'PTP Collection Agent',
      agentSettings: { ...DEFAULT_AGENT_SETTINGS },
      savedVoiceAgentId: null,
      selectedNodeId: null,
      hasActiveAgent: true,
      runState: 'idle',
      runResult: null,
      runError: null,
      showTestResult: false,
    })
  },
}))
