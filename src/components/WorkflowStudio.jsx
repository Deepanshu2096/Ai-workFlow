import { useMemo } from 'react'
import { ReactFlowProvider } from '@xyflow/react'
import { NodePalette } from './NodePalette'
import { WorkflowList } from './WorkflowList'
import { Canvas } from './Canvas'
import { ConfigPanel } from './ConfigPanel'
import { Toolbar } from './Toolbar'
import { useWorkflowStore } from '../store/workflowStore'

export function WorkflowStudio({ onShowResult }) {
  const addNode = useWorkflowStore(s => s.addNode)
  const nodes = useWorkflowStore(s => s.nodes)

  // Keep the "Run result" panel in the parent; this is just the studio UI.
  const handlePaletteAdd = useMemo(() => {
    return (type) => addNode(type, { x: 100 + nodes.length * 220, y: 200 })
  }, [addNode, nodes.length])

  return (
    <ReactFlowProvider>
      <div className="flex flex-col h-full overflow-hidden bg-canvas">
        <Toolbar onShowResult={onShowResult} />
        <div className="flex flex-1 min-h-0">
          <WorkflowList />
          <NodePalette onAddNode={handlePaletteAdd} />
          <Canvas />
          <ConfigPanel />
        </div>
      </div>
    </ReactFlowProvider>
  )
}

