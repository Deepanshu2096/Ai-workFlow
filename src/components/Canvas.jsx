import { useCallback, useRef } from 'react'
import {
  ReactFlow,
  Background,
  Controls,
  MiniMap,
  BackgroundVariant,
  SelectionMode,
  ConnectionLineType,
} from '@xyflow/react'
import { useWorkflowStore } from '../store/workflowStore'
import { nodeTypes } from '../nodes/nodeTypes'
import { NODE_TYPE_META } from '../utils/nodeTypeMeta'

export function Canvas({
  useStore = useWorkflowStore,
  registeredNodeTypes = nodeTypes,
  dragMimeType = 'application/workflow-node-type',
  metaMap = NODE_TYPE_META,
  emptySelectHint = 'Select a workflow or create a new one',
  emptyCanvasHint = 'Drag nodes from the palette or click to add them',
  hasActiveKey = 'hasActiveWorkflow',
}) {
  const nodes           = useStore(s => s.nodes)
  const edges           = useStore(s => s.edges)
  const onNodesChange   = useStore(s => s.onNodesChange)
  const onEdgesChange   = useStore(s => s.onEdgesChange)
  const onConnect       = useStore(s => s.onConnect)
  const onReconnect     = useStore(s => s.onReconnect)
  const setSelectedNodeId = useStore(s => s.setSelectedNodeId)
  const addNode         = useStore(s => s.addNode)
  const hasActiveWorkflow = useStore(s => s[hasActiveKey])

  const reactFlowWrapper = useRef(null)
  const rfInstance = useRef(null)

  const onNodeClick = useCallback((_event, node) => {
    setSelectedNodeId(node.id)
  }, [setSelectedNodeId])

  const onPaneClick = useCallback(() => {
    setSelectedNodeId(null)
  }, [setSelectedNodeId])

  // Handle drop from palette
  const onDrop = useCallback((event) => {
    event.preventDefault()
    const type = event.dataTransfer.getData(dragMimeType)
    if (!type || !rfInstance.current) return

    const bounds   = reactFlowWrapper.current.getBoundingClientRect()
    const position = rfInstance.current.screenToFlowPosition({
      x: event.clientX - bounds.left,
      y: event.clientY - bounds.top,
    })

    addNode(type, position)
  }, [addNode, dragMimeType])

  const onDragOver = useCallback((event) => {
    event.preventDefault()
    event.dataTransfer.dropEffect = 'copy'
  }, [])

  return (
    <div ref={reactFlowWrapper} className="flex-1 relative">
      <ReactFlow
        nodes={nodes}
        edges={edges}
        nodeTypes={registeredNodeTypes}
        onNodesChange={onNodesChange}
        onEdgesChange={onEdgesChange}
        onConnect={onConnect}
        onReconnect={onReconnect}
        onNodeClick={onNodeClick}
        onPaneClick={onPaneClick}
        onDrop={onDrop}
        onDragOver={onDragOver}
        onInit={instance => { rfInstance.current = instance }}
        selectionMode={SelectionMode.Partial}
        connectionLineType={ConnectionLineType.SmoothStep}
        fitView
        fitViewOptions={{ padding: 0.3 }}
        defaultEdgeOptions={{
          type: 'smoothstep',
          animated: false,
          pathOptions: { offset: 28, borderRadius: 16 },
        }}
        proOptions={{ hideAttribution: true }}
      >
        <Background
          variant={BackgroundVariant.Dots}
          gap={26}
          size={1.2}
          color="rgba(109, 40, 217, 0.18)"
        />
        <Controls />
        <MiniMap
          nodeColor={node => metaMap[node.type]?.color ?? '#2a2a35'}
          maskColor="rgba(15, 23, 42, 0.08)"
          style={{
            background: 'rgba(255, 255, 255, 0.9)',
            border: '1px solid rgba(15, 23, 42, 0.08)',
            borderRadius: 8,
          }}
        />

        {/* Empty state hint */}
        {!hasActiveWorkflow && (
          <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
            <div className="text-center">
              <p className="text-4xl mb-3 opacity-10">⟡</p>
              <p className="text-sm text-slate-500">{emptySelectHint}</p>
            </div>
          </div>
        )}
        {hasActiveWorkflow && nodes.length === 0 && (
          <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
            <div className="text-center">
              <p className="text-4xl mb-3 opacity-10">⟡</p>
              <p className="text-sm text-slate-500">{emptyCanvasHint}</p>
            </div>
          </div>
        )}
      </ReactFlow>
    </div>
  )
}
