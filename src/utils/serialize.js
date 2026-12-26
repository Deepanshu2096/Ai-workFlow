/**
 * serialize.js
 * Converts React Flow nodes/edges → your backend WorkflowDefinition DSL.
 */

export function serializeWorkflow(nodes, edges, workflowId = 'workflow_1') {
  // Entry node = input type node, fallback to first node
  const entryNode = nodes.find(n => n.type === 'input') ?? nodes[0]

  if (!entryNode) throw new Error('Workflow must have at least one node.')

  return {
    id:           workflowId,
    version:      '1.0',
    entry_node:   entryNode.id,
    nodes: nodes.map(node => ({
      id:     node.id,
      type:   node.type,
      label:  node.data.label ?? node.type,
      config: node.data.config ?? {},
    })),
    edges: edges.map(edge => ({
      source: edge.source,
      target: edge.target,
    })),
  }
}

/**
 * Build payload for saving: definition (for run/validate) and view_state (nodes/edges with position).
 */
export function buildSavePayload(nodes, edges, workflowId = 'workflow_1') {
  return {
    definition:  serializeWorkflow(nodes, edges, workflowId),
    view_state:  { nodes, edges },
  }
}

/**
 * Quick client-side pre-flight checks before hitting the API.
 * Returns array of error strings (empty = ok to submit).
 */
export function preflightCheck(nodes, edges) {
  const errors = []

  if (nodes.length === 0) {
    errors.push('Add at least one node to run a workflow.')
    return errors
  }

  const inputNodes = nodes.filter(n => n.type === 'input')
  if (inputNodes.length === 0) errors.push('Workflow must have an Input node.')
  if (inputNodes.length > 1)   errors.push('Workflow can only have one Input node.')

  const nodeIds = new Set(nodes.map(n => n.id))
  for (const edge of edges) {
    if (!nodeIds.has(edge.source)) errors.push(`Edge references unknown source: ${edge.source}`)
    if (!nodeIds.has(edge.target)) errors.push(`Edge references unknown target: ${edge.target}`)
  }

  for (const node of nodes) {
    if (node.type === 'llm') {
      const hasSingle = !!node.data.config?.input_key
      const extra     = node.data.config?.input_keys ?? []
      if (!hasSingle && extra.length === 0)   errors.push(`LLM node "${node.data.label}" needs at least one Input Key or Extra Input Key.`)
      if (!node.data.config?.output_key)      errors.push(`LLM node "${node.data.label}" needs an Output Key.`)
      if (!node.data.config?.prompt_template) errors.push(`LLM node "${node.data.label}" needs a User Prompt.`)
    }

    if (node.type === 'transform') {
      const inputKeys  = node.data.config?.input_keys ?? []
      const outputKeys = node.data.config?.output_keys ?? []

      if (inputKeys.length === 0) errors.push(`Transform node "${node.data.label}" needs at least one Input Key.`)
      if (outputKeys.length === 0) errors.push(`Transform node "${node.data.label}" needs at least one Output Key.`)
      if (inputKeys.length > 0 && outputKeys.length > 0 && inputKeys.length !== outputKeys.length) {
        errors.push(`Transform node "${node.data.label}" must have the same number of Input and Output Keys.`)
      }
      if (!node.data.config?.expression) errors.push(`Transform node "${node.data.label}" needs an Expression.`)
    }
  }

  return errors
}
