/**
 * nodeTypes.js
 * Single source of truth for visual node metadata.
 * Used by the sidebar palette, node cards, and config panel.
 */

export const NODE_TYPE_META = {
  input: {
    label:       'Input',
    description: 'Entry point. Injects initial data into the workflow.',
    color:       '#22d3ee',   // cyan
    bgClass:     'bg-cyan-500/10',
    borderClass: 'border-cyan-500/40',
    textClass:   'text-cyan-400',
    dotClass:    'bg-cyan-400',
    icon:        '⬇',
    maxInputs:   0,
    maxOutputs:  1,
  },
  llm: {
    label:       'LLM',
    description: 'Call an OpenAI model with a prompt template.',
    color:       '#a78bfa',   // violet
    bgClass:     'bg-violet-500/10',
    borderClass: 'border-violet-500/40',
    textClass:   'text-violet-400',
    dotClass:    'bg-violet-400',
    icon:        '✦',
    maxInputs:   1,
    maxOutputs:  1,
  },
  transform: {
    label:       'Transform',
    description: 'Apply a Python expression to transform a value.',
    color:       '#fb923c',   // orange
    bgClass:     'bg-orange-500/10',
    borderClass: 'border-orange-500/40',
    textClass:   'text-orange-400',
    dotClass:    'bg-orange-400',
    icon:        '⟲',
    maxInputs:   1,
    maxOutputs:  1,
  },
  condition: {
    label:       'Condition',
    description: 'Branch the workflow based on a value comparison.',
    color:       '#facc15',   // yellow
    bgClass:     'bg-yellow-500/10',
    borderClass: 'border-yellow-500/40',
    textClass:   'text-yellow-400',
    dotClass:    'bg-yellow-400',
    icon:        '⑂',
    maxInputs:   1,
    maxOutputs:  2,
  },
  output: {
    label:       'Output',
    description: 'Collect and return final data from the workflow.',
    color:       '#6ee7b7',   // emerald (accent)
    bgClass:     'bg-emerald-500/10',
    borderClass: 'border-emerald-500/40',
    textClass:   'text-emerald-400',
    dotClass:    'bg-emerald-400',
    icon:        '⬆',
    maxInputs:   1,
    maxOutputs:  0,
  },
  database: {
    label:       'Database',
    description: 'Query a Supabase table and write the result into state.',
    color:       '#38bdf8',   // sky
    bgClass:     'bg-sky-500/10',
    borderClass: 'border-sky-500/40',
    textClass:   'text-sky-400',
    dotClass:    'bg-sky-400',
    icon:        '🗄',
    maxInputs:   1,
    maxOutputs:  1,
  },
  api: {
    label:       'API',
    description: 'HTTP GET or POST; sync (wait for response) or async (fire and continue).',
    color:       '#f472b6',   // pink
    bgClass:     'bg-pink-500/10',
    borderClass: 'border-pink-500/40',
    textClass:   'text-pink-400',
    dotClass:    'bg-pink-400',
    icon:        '⎔',
    maxInputs:   1,
    maxOutputs:  1,
  },
  wait_for_webhook: {
    label:       'Wait',
    description: 'Pause workflow and resume when a callback webhook arrives.',
    color:       '#6366f1',   // indigo (stands out, distinct from API pink)
    bgClass:     'bg-indigo-500/10',
    borderClass: 'border-indigo-500/40',
    textClass:   'text-indigo-500',
    dotClass:    'bg-indigo-500',
    icon:        '⏸',
    maxInputs:   1,
    maxOutputs:  1,
  },
  voice_call: {
    label:       'Voice Call',
    description: 'Pause workflow and run a Vapi browser web call (AR collection demo).',
    color:       '#f472b6',
    bgClass:     'bg-rose-500/10',
    borderClass: 'border-rose-500/40',
    textClass:   'text-rose-400',
    dotClass:    'bg-rose-400',
    icon:        '☎',
    maxInputs:   1,
    maxOutputs:  1,
  },
}

export const NODE_TYPES_ORDER = ['input', 'llm', 'transform', 'condition', 'database', 'api', 'voice_call', 'wait_for_webhook', 'output']
