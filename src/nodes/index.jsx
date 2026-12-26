import { BaseNode } from './BaseNode'

// Each node type is just BaseNode with its type prop forwarded.
// React Flow requires separate components per type for proper memoization.

export const InputNode     = (props) => <BaseNode {...props} type="input"     />
export const LLMNode       = (props) => <BaseNode {...props} type="llm"       />
export const TransformNode = (props) => <BaseNode {...props} type="transform" />
export const ConditionNode = (props) => <BaseNode {...props} type="condition" />
export const OutputNode    = (props) => <BaseNode {...props} type="output"    />
export const DatabaseNode  = (props) => <BaseNode {...props} type="database"  />
export const ApiNode      = (props) => <BaseNode {...props} type="api"      />
export const WaitForWebhookNode = (props) => <BaseNode {...props} type="wait_for_webhook" />
export const VoiceCallNode = (props) => <BaseNode {...props} type="voice_call" />
