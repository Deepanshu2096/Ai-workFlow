export function emptyWorkflowPatch() {
  return { node_config_by_id: {} }
}

export function normalizeWorkflowPatch(patch) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
    return emptyWorkflowPatch()
  }
  const byId = patch.node_config_by_id
  if (!byId || typeof byId !== 'object' || Array.isArray(byId)) {
    return emptyWorkflowPatch()
  }
  return { node_config_by_id: { ...byId } }
}
