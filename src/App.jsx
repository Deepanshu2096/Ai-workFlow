import { useState } from 'react'
import { ResultPanel } from './components/ResultPanel'
import { LeftNav } from './components/LeftNav'
import { AgentLibrary } from './components/AgentLibrary'
import { DemoShowcase } from './components/DemoShowcase'
import { EvalPage } from './components/EvalPage'
import { VoiceStudio } from './components/VoiceStudio'
import { WorkflowStudio } from './components/WorkflowStudio'

export default function App() {
  const [active, setActive] = useState('demo') // 'demo' | 'voice' | 'workflows' | 'agents' | 'eval'
  const [showResult, setShowResult] = useState(false)
  const [resultPanelWidth, setResultPanelWidth] = useState(480)
  const [navCollapsed, setNavCollapsed] = useState(false)

  function navigate(next) {
    setActive(next)
    setShowResult(false)
  }

  return (
    <div className="flex h-screen overflow-hidden bg-canvas">
      <LeftNav
        active={active}
        onNavigate={navigate}
        collapsed={navCollapsed}
        onToggleCollapsed={setNavCollapsed}
      />

      <div className="flex-1 min-w-0 flex flex-col">
        <div className="flex-1 min-h-0 overflow-hidden relative">
          <div
            className={[
              'h-full min-h-0 overflow-hidden',
              showResult ? 'max-sm:pr-0 sm:pr-[var(--result-panel-w)]' : '',
            ].join(' ')}
            style={showResult ? { '--result-panel-w': `${resultPanelWidth}px` } : undefined}
          >
            {active === 'demo' && (
              <DemoShowcase
                navCollapsed={navCollapsed}
                onShowResult={() => setShowResult(true)}
              />
            )}

            {active === 'voice' && (
              <VoiceStudio />
            )}

            {active === 'workflows' && (
              <WorkflowStudio onShowResult={() => setShowResult(true)} />
            )}

            {active === 'agents' && (
              <AgentLibrary
                navCollapsed={navCollapsed}
                onShowResult={() => setShowResult(true)}
              />
            )}

            {active === 'eval' && (
              <EvalPage />
            )}
          </div>

          {showResult && (
            <ResultPanel
              width={resultPanelWidth}
              onWidthChange={setResultPanelWidth}
              onClose={() => setShowResult(false)}
            />
          )}
        </div>
      </div>
    </div>
  )
}