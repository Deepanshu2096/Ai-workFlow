import { NODE_TYPE_META, NODE_TYPES_ORDER } from '../utils/nodeTypeMeta'

export function NodePalette({
  onAddNode,
  meta = NODE_TYPE_META,
  order = NODE_TYPES_ORDER,
  dragMimeType = 'application/workflow-node-type',
  title = 'Node Palette',
  subtitle = 'Drag onto canvas or click to add',
}) {
  function handleDragStart(e, type) {
    e.dataTransfer.setData(dragMimeType, type)
    e.dataTransfer.effectAllowed = 'copy'
  }

  return (
    <aside className="w-56 flex-shrink-0 bg-panel border-r border-border flex flex-col">
      {/* Header */}
      <div className="px-4 py-4 border-b border-border/70">
        <p className="text-[10px] font-mono text-muted tracking-widest uppercase">{title}</p>
        <p className="text-xs text-slate-600 mt-1">{subtitle}</p>
      </div>

      {/* Node type cards */}
      <div className="flex-1 overflow-y-auto p-3 space-y-2">
        {order.map(type => {
          const metaItem = meta[type]
          return (
            <div
              key={type}
              draggable
              onDragStart={e => handleDragStart(e, type)}
              onClick={() => onAddNode(type)}
              className={[
                'group flex items-center gap-3 px-3 py-2.5 rounded-xl border cursor-pointer',
                'transition-all duration-150 hover:scale-[1.02] active:scale-[0.98]',
                metaItem.bgClass,
                metaItem.borderClass,
                'hover:brightness-125',
              ].join(' ')}
            >
              <span className={`text-lg w-6 text-center ${metaItem.textClass}`}>{metaItem.icon}</span>
              <div className="min-w-0">
                <p className={`text-xs font-semibold ${metaItem.textClass}`}>{metaItem.label}</p>
                <p className="text-[10px] text-slate-500 leading-tight mt-0.5 line-clamp-2">
                  {meta.description}
                </p>
              </div>
              <span className="ml-auto text-slate-400 group-hover:text-slate-600 text-xs">+</span>
            </div>
          )
        })}
      </div>

      {/* Footer hint */}
      <div className="px-4 py-3 border-t border-border">
        <p className="text-[10px] text-slate-600 leading-relaxed">
          Connect nodes by dragging between any of the side handles (top/right/bottom/left) to keep edges tidy.
        </p>
      </div>
    </aside>
  )
}
