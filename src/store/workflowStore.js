import { create } from 'zustand'
import { addEdge, applyNodeChanges, applyEdgeChanges, reconnectEdge } from '@xyflow/react'
import { NODE_TYPE_META } from '../utils/nodeTypeMeta'

// Default configs per node type
const DEFAULT_CONFIGS = {
  input:     {},
  output:    { input_keys: [] },
  llm:       {
    input_key: '',
    input_keys: [],
    mode: 'text',
    image_input_keys: [],
    image_detail: 'auto',
    response_format: 'text',
    image_output_key: '',
    model_by_mode: { text_model: '', vision_model: '', image_generation_model: '' },
    output_key: '',
    prompt_template: 'Summarize: {{input}}',
    model: 'gpt-4o-mini',
    temperature: 0.2,
    system_prompt: '',
    // Image-generation tunables (OpenAI Responses API tool + Images API).
    // null = use provider default (typically "auto"); explicit values force
    // a specific tier (e.g. "low" to control cost).
    image_quality: null,
    image_size: null,
    image_background: null,
  },
  transform: { input_keys: [], output_keys: [], expression: 'input.upper()' },
  condition: { input_key: '', operator: 'gt', threshold: 0, true_branch: '', false_branch: '' },
  database:  {
    operation: 'select',
    table: '',
    schema: 'public',
    select_columns: [],
    filter_columns: [],
    filter_input_keys: [],
    value_columns: [],
    value_input_keys: [],
    on_conflict_columns: [],
    output_key: '',
    limit: null,
    query: '',
    db_source: '',
  },
  api:       { url: '', method: 'GET', sync: true, output_key: '', payload: '' },
  wait_for_webhook: { wait_key: '', wait_key_template: 'eval:{{run_id}}:{{node_id}}', output_key: 'eval_response', timeout_seconds: 600 },
  voice_call: { voice_agent_id: '', output_key: 'voice_result', caller_input_key: '' },
}

const INITIAL_NODES = []
const INITIAL_EDGES = []

export const useWorkflowStore = create((set, get) => ({
  // ── Canvas state ──────────────────────────────────────────────────────────
  nodes: INITIAL_NODES,
  edges: INITIAL_EDGES,
  selectedNodeId: null,
  hasActiveWorkflow: false,

  onNodesChange: (changes) =>
    set({ nodes: applyNodeChanges(changes, get().nodes) }),

  onEdgesChange: (changes) =>
    set({ edges: applyEdgeChanges(changes, get().edges) }),

  onConnect: (connection) =>
    set({ edges: addEdge({ ...connection, animated: false }, get().edges) }),

  onReconnect: (oldEdge, newConnection) =>
    set({ edges: reconnectEdge(oldEdge, newConnection, get().edges) }),

  setSelectedNodeId: (id) => set({ selectedNodeId: id }),

  // ── Node mutations ────────────────────────────────────────────────────────
  addNode: (type, position) => {
    const prettyFromType = (t) =>
      String(t || 'Node')
        .replace(/_/g, ' ')
        .replace(/\b\w/g, (m) => m.toUpperCase())

    const id = `node_${Date.now()}`
    const newNode = {
      id,
      type,
      position,
      data: {
        label: NODE_TYPE_META[type]?.label ?? prettyFromType(type),
        config: { ...DEFAULT_CONFIGS[type] },
      },
    }
    set({ nodes: [...get().nodes, newNode], selectedNodeId: id, hasActiveWorkflow: true })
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

  duplicateNode: (nodeId) => {
    const node = get().nodes.find(n => n.id === nodeId)
    if (!node) return
    const id = `node_${Date.now()}`
    set({
      nodes: [...get().nodes, {
        ...node,
        id,
        position: { x: node.position.x + 40, y: node.position.y + 40 },
        data: { ...node.data, label: node.data.label + ' (copy)' },
      }],
      selectedNodeId: id,
    })
  },

  // ── Run state ─────────────────────────────────────────────────────────────
  runState: 'idle',         // 'idle' | 'running' | 'success' | 'error'
  runResult: null,
  runError: null,
  runningNodeId: null,

  setRunState: (runState) => set({ runState }),
  setRunResult: (runResult) => set({ runResult }),
  setRunError: (runError) => set({ runError }),

  // ── Workflow metadata ─────────────────────────────────────────────────────
  workflowId: 'workflow_1',
  workflowName: 'My Workflow',
  setWorkflowName: (name) => set({ workflowName: name }),

  // ── Persisted workflow (Supabase) ──────────────────────────────────────────
  savedWorkflowId: null,

  /**
   * Load a workflow from saved definition and optional view_state.
   * If view_state has nodes/edges with position, use them; else derive from definition with default layout.
   */
  loadWorkflow: (definition, viewState, name, savedId) => {
    let nodes
    let edges
    if (viewState?.nodes?.length && viewState?.edges) {
      nodes = viewState.nodes
      edges = viewState.edges
    } else {
      const nodeList = definition.nodes ?? []
      const edgeList = definition.edges ?? []
      const spacing = 250
      nodes = nodeList.map((n, i) => ({
        id: n.id,
        type: n.type,
        position: { x: 80 + i * spacing, y: 200 },
        data: {
          label: n.label ?? n.type ?? 'Node',
          config: n.config ?? (DEFAULT_CONFIGS[n.type] ?? {}),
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
      workflowId: definition.id ?? get().workflowId,
      workflowName: name ?? definition.id ?? 'My Workflow',
      savedWorkflowId: savedId ?? null,
      selectedNodeId: null,
      hasActiveWorkflow: true,
    })
  },

  /** Reset canvas to initial demo workflow and clear saved id. */
  resetWorkflow: () => {
    set({
      nodes: INITIAL_NODES,
      edges: INITIAL_EDGES,
      workflowId: 'workflow_1',
      workflowName: 'My Workflow',
      savedWorkflowId: null,
      selectedNodeId: null,
      hasActiveWorkflow: true,
    })
  },

  setSavedWorkflowId: (id) => set({ savedWorkflowId: id }),
}))
