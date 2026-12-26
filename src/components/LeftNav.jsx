import BergLogo from '../assets/B-logo.svg'

export function LeftNav({ active, onNavigate, collapsed, onToggleCollapsed }) {
  const navItemClass = (isActive) => [
    'w-full flex items-center gap-2 px-3 py-2.5 rounded-lg border text-sm transition-colors',
    isActive
      ? 'bg-accent/15 border-accent text-slate-900'
      : 'bg-panel border-border hover:bg-surface hover:text-slate-900',
  ].join(' ')

  return (
    <aside
      className={[
        'flex-shrink-0 bg-panel border-r border-border flex flex-col transition-[width] duration-200 ease-out',
        collapsed ? 'w-16' : 'w-56',
      ].join(' ')}
    >
      <div className="px-3 py-4 border-b border-border/70">
        <button
          type="button"
          onClick={() => onNavigate('demo')}
          className="w-full text-left"
          title="Back to Demo Showcase"
        >
          <div className="flex items-center gap-2 mr-1">
            <img
              src={BergLogo}
              alt="BergAuto logo"
              className="h-6 w-6"
            />
            {!collapsed && (
              <span className="text-accent font-semibold tracking-wider text-xl font-sans">
                BergAuto
              </span>
            )}
          </div>
          {!collapsed && (
            <p className="text-xs text-slate-600 mt-2">
              Demo Showcase
            </p>
          )}
        </button>

        <div className="mt-3 flex items-center justify-between gap-2">
          {!collapsed && (
            <div className="text-[10px] text-slate-500 font-mono uppercase tracking-widest">
              Menu
            </div>
          )}
          <button
            type="button"
            onClick={() => onToggleCollapsed?.((v) => !v)}
            className={[
              'ml-auto flex items-center justify-center rounded-md border bg-surface',
              'h-8 w-8 text-slate-600 hover:text-slate-900 hover:bg-panel',
              'border-border/70 hover:border-border',
            ].join(' ')}
            title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          >
            {collapsed ? '»' : '«'}
          </button>
        </div>
      </div>

      <nav className="p-2 space-y-1">
        <button
          type="button"
          onClick={() => onNavigate('voice')}
          className={navItemClass(active === 'voice')}
        >
          <span className="opacity-80">☎</span>
          {!collapsed && <span className="font-medium">Voice</span>}
        </button>
        <button
          type="button"
          onClick={() => onNavigate('workflows')}
          className={navItemClass(active === 'workflows')}
        >
          <span className="opacity-80">⟡</span>
          {!collapsed && <span className="font-medium">Workflows</span>}
        </button>
        <button
          type="button"
          onClick={() => onNavigate('agents')}
          className={navItemClass(active === 'agents')}
        >
          <span className="opacity-80">⧉</span>
          {!collapsed && <span className="font-medium">Agents</span>}
        </button>
        <button
          type="button"
          onClick={() => onNavigate('eval')}
          className={navItemClass(active === 'eval')}
        >
          <span className="opacity-80">≋</span>
          {!collapsed && <span className="font-medium">Eval</span>}
        </button>
      </nav>

      {!collapsed && (
        <div className="mt-auto p-3 border-t border-border/70">
          <p className="text-[10px] text-slate-500 leading-relaxed">
            Run a demo workflow, then view results at the bottom.
          </p>
        </div>
      )}
    </aside>
  )
}

