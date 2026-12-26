/**
 * Extract image URLs/data URLs for catalog demo previews from a workflow run response.
 *
 * Recommended convention: workflow final `data` should include:
 *   catalog_images: string[]
 * Each string may be:
 *   - https://... URL
 *   - raw base64 (no prefix) — normalized to data URL for <img src>
 *   - data:image/...;base64,... data URL
 *
 * Fallback keys (tried in order): generated_images, images, catalog_image_urls
 * Also checks runResult.meta?.output for the same keys.
 */

const PRIMARY_KEY = 'catalog_images'
const FALLBACK_KEYS = ['catalog', 'generated_images', 'images', 'catalog_image_urls']
const SHOT_KEYS = ['shot1', 'shot2', 'shot3', 'shot4', 'shot5']

function looksLikeBase64(s) {
  if (typeof s !== 'string' || s.length < 40) return false
  if (/^data:image\//i.test(s)) return false
  if (/^https?:\/\//i.test(s)) return false
  return /^[A-Za-z0-9+/=\s]+$/.test(s.trim()) && s.length > 100
}

/**
 * Normalize a single entry to something usable as img src.
 * @param {unknown} raw
 * @returns {string | null}
 */
export function normalizeImageSrc(raw) {
  if (raw == null) return null
  if (typeof raw === 'string') {
    const t = raw.trim()
    if (!t) return null
    if (/^https?:\/\//i.test(t)) return t
    if (/^data:image\//i.test(t)) return t
    if (looksLikeBase64(t)) {
      const b64 = t.replace(/\s/g, '')
      return `data:image/png;base64,${b64}`
    }
    return null
  }
  if (typeof raw === 'object' && raw !== null) {
    const url = raw.url ?? raw.href ?? raw.src
    if (typeof url === 'string') return normalizeImageSrc(url)
    const b64 = raw.b64_json ?? raw.base64 ?? raw.result
    if (typeof b64 === 'string') return normalizeImageSrc(b64)
  }
  return null
}

function tryExpandEmbeddedJson(val) {
  if (typeof val !== 'string') return val
  const t = val.trim()
  if (!t.startsWith('[') && !t.startsWith('{')) return val
  try {
    return JSON.parse(t)
  } catch {
    return val
  }
}

function collectFromObject(obj) {
  if (!obj || typeof obj !== 'object') return []

  const keys = [PRIMARY_KEY, ...FALLBACK_KEYS]
  const out = []

  for (const key of keys) {
    let val = obj[key]
    if (val == null) continue

    val = tryExpandEmbeddedJson(val)

    if (Array.isArray(val)) {
      for (const item of val) {
        const src = normalizeImageSrc(item)
        if (src) out.push(src)
      }
    } else if (val && typeof val === 'object') {
      const direct = normalizeImageSrc(val)
      if (direct) {
        out.push(direct)
      } else {
        const nested = collectFromObject(val)
        for (const src of nested) out.push(src)
      }
    } else {
      const src = normalizeImageSrc(val)
      if (src) out.push(src)
    }
  }

  return out
}

function collectShotsInOrder(obj) {
  if (!obj || typeof obj !== 'object') return []

  const out = []
  for (const key of SHOT_KEYS) {
    let val = obj[key]
    if (val == null) continue

    val = tryExpandEmbeddedJson(val)

    if (Array.isArray(val)) {
      for (const item of val) {
        const src = normalizeImageSrc(item)
        if (src) out.push(src)
      }
      continue
    }

    const direct = normalizeImageSrc(val)
    if (direct) out.push(direct)
  }
  return out
}

/**
 * @param {object | null | undefined} runResult - API RunResponse shape: { data?, meta?, ... }
 * @returns {{ images: string[] }}
 */
export function extractCatalogImages(runResult) {
  if (!runResult || typeof runResult !== 'object') return { images: [] }

  // Prefer the newer optimized-catalog workflow convention: discrete shot keys.
  // Keep stable ordering (shot1 → shot5), then fall back to legacy array keys.
  const fromDataShots = collectShotsInOrder(runResult.data)
  const fromMetaShots = collectShotsInOrder(runResult.meta?.output)

  const fromDataLegacy = collectFromObject(runResult.data)
  const fromMetaLegacy = collectFromObject(runResult.meta?.output)

  const seen = new Set()
  const merged = []
  for (const src of [...fromDataShots, ...fromMetaShots, ...fromDataLegacy, ...fromMetaLegacy]) {
    if (seen.has(src)) continue
    seen.add(src)
    merged.push(src)
  }

  return { images: merged }
}
