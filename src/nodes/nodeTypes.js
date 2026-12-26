import {
  ApiNode,
  ConditionNode,
  DatabaseNode,
  InputNode,
  LLMNode,
  OutputNode,
  TransformNode,
  WaitForWebhookNode,
  VoiceCallNode,
} from './index'

// Registered with React Flow in Canvas.jsx
export const nodeTypes = {
  input:     InputNode,
  llm:       LLMNode,
  transform: TransformNode,
  condition: ConditionNode,
  database:  DatabaseNode,
  api:       ApiNode,
  wait_for_webhook: WaitForWebhookNode,
  voice_call: VoiceCallNode,
  output:    OutputNode,
}

