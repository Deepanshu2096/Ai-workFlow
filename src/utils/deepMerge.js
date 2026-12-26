/**
 * Deep-merge plain objects. Arrays and non-plain objects are replaced by the source value.
 */
export function deepMerge(base, override) {
  if (override === undefined || override === null) return base
  if (base === undefined || base === null) return override
  if (typeof override !== 'object' || Array.isArray(override)) return override
  if (typeof base !== 'object' || Array.isArray(base)) return { ...override }

  const out = { ...base }
  for (const key of Object.keys(override)) {
    const bv = base[key]
    const ov = override[key]
    if (ov !== null && typeof ov === 'object' && !Array.isArray(ov) && bv !== null && typeof bv === 'object' && !Array.isArray(bv)) {
      out[key] = deepMerge(bv, ov)
    } else {
      out[key] = ov
    }
  }
  return out
}
