const IMAGE_KEYS = new Set([
  'catalog_images',
  'catalog',
  'generated_images',
  'images',
  'catalog_image_urls',
])

function isProbablyDataUrl(s) {
  return typeof s === 'string' && /^data:/i.test(s.trim())
}

function isProbablyHttpUrl(s) {
  return typeof s === 'string' && /^https?:\/\//i.test(s.trim())
}

function looksLikeBase64ImagePayload(s) {
  if (typeof s !== 'string') return false
  const t = s.trim()
  if (t.length < 200) return false
  if (isProbablyDataUrl(t) || isProbablyHttpUrl(t)) return false
  // Heuristic: base64-ish and long enough to plausibly be an image.
  return /^[A-Za-z0-9+/=\s]+$/.test(t) && t.replace(/\s/g, '').length > 400
}

function valueLooksLikeImage(val) {
  if (val == null) return false
  if (typeof val === 'string') {
    return isProbablyDataUrl(val) || isProbablyHttpUrl(val) || looksLikeBase64ImagePayload(val)
  }
  if (Array.isArray(val)) {
    if (val.length === 0) return false
    let hits = 0
    for (const item of val) if (valueLooksLikeImage(item)) hits += 1
    return hits / val.length >= 0.6
  }
  if (typeof val === 'object') {
    const url = val.url ?? val.href ?? val.src
    const b64 = val.b64_json ?? val.base64 ?? val.result
    return valueLooksLikeImage(url) || valueLooksLikeImage(b64)
  }
  return false
}

function safeStringify(val) {
  try {
    return JSON.stringify(val, null, 2)
  } catch {
    try {
      return String(val)
    } catch {
      return ''
    }
  }
}

/**
 * Extract non-image outputs from a run result for display in the UI.
 * @param {any} runResult
 * @returns {{ key: string, kind: 'text' | 'json', text: string }[]}
 */
export function extractTextOutputs(runResult) {
  const data = runResult?.data && typeof runResult.data === 'object' ? runResult.data : null
  const metaOut =
    runResult?.meta?.output && typeof runResult.meta.output === 'object' ? runResult.meta.output : null

  const sources = [data, metaOut].filter(Boolean)
  const seen = new Set()
  /** @type {{ key: string, kind: 'text' | 'json', text: string }[]} */
  const out = []

  for (const obj of sources) {
    for (const [key, raw] of Object.entries(obj)) {
      if (!key || seen.has(key)) continue
      if (IMAGE_KEYS.has(key)) continue
      if (valueLooksLikeImage(raw)) continue

      let kind = 'json'
      let text = ''
      if (typeof raw === 'string') {
        kind = 'text'
        text = raw
      } else if (raw == null || typeof raw === 'number' || typeof raw === 'boolean') {
        kind = 'text'
        text = String(raw)
      } else {
        text = safeStringify(raw)
      }

      if (!text || !String(text).trim()) continue
      out.push({ key, kind, text })
      seen.add(key)
    }
  }

  out.sort((a, b) => a.key.localeCompare(b.key))
  return out
}

