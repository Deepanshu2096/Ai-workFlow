import { useCallback, useEffect, useRef, useState } from 'react'
import Vapi from '@vapi-ai/web'

const PUBLIC_KEY = import.meta.env.VITE_VAPI_PUBLIC_KEY || ''

export function useVapiWebCall() {
  const vapiRef = useRef(null)
  const [isConnected, setIsConnected] = useState(false)
  const [isSpeaking, setIsSpeaking] = useState(false)
  const [transcript, setTranscript] = useState([])
  const [error, setError] = useState(null)

  useEffect(() => {
    if (!PUBLIC_KEY) return undefined

    const vapi = new Vapi(PUBLIC_KEY)
    vapiRef.current = vapi

    vapi.on('call-start', () => {
      setIsConnected(true)
      setError(null)
    })
    vapi.on('call-end', () => {
      setIsConnected(false)
      setIsSpeaking(false)
    })
    vapi.on('speech-start', () => setIsSpeaking(true))
    vapi.on('speech-end', () => setIsSpeaking(false))
    vapi.on('message', (message) => {
      if (message?.type === 'transcript' && message.transcript) {
        setTranscript(prev => [
          ...prev,
          { role: message.role || 'unknown', text: message.transcript },
        ])
      }
    })
    vapi.on('error', (err) => {
      setError(err?.message || String(err))
      setIsConnected(false)
      setIsSpeaking(false)
    })

    return () => {
      try {
        vapi.stop()
      } catch {
        // ignore cleanup errors
      }
      vapiRef.current = null
    }
  }, [])

  const startSession = useCallback(async ({ assistantId, variableValues, metadata }) => {
    if (!PUBLIC_KEY) {
      setError('VITE_VAPI_PUBLIC_KEY is not configured')
      return null
    }
    if (!assistantId) {
      setError('Missing Vapi assistant ID')
      return null
    }

    setTranscript([])
    setError(null)

    const assistantOverrides = {
      variableValues: variableValues || {},
      metadata: metadata || {},
    }

    try {
      const call = await vapiRef.current?.start(assistantId, assistantOverrides)
      return call
    } catch (err) {
      setError(err?.message || String(err))
      return null
    }
  }, [])

  const stopSession = useCallback(() => {
    try {
      vapiRef.current?.stop()
    } catch {
      // ignore
    }
    setIsConnected(false)
    setIsSpeaking(false)
  }, [])

  return {
    isConfigured: Boolean(PUBLIC_KEY),
    isConnected,
    isSpeaking,
    transcript,
    error,
    startSession,
    stopSession,
    clearTranscript: () => setTranscript([]),
  }
}
