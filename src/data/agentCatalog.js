/**
 * Sector catalog for the Agent Library UI.
 *
 * Agents (including workflows + environment presets) are stored in the Supabase
 * `agents` table and loaded dynamically by the UI.
 */

export const SECTORS = [
  { id: 'all', label: 'All', blurb: 'Every sector' },
  { id: 'ecommerce', label: 'E-commerce', blurb: 'Catalog, support, and merchandising' },
  { id: 'finance', label: 'Finance', blurb: 'Reporting, risk, and ops' },
  { id: 'legal', label: 'Legal', blurb: 'Review, compliance, and drafting assist' },
  { id: 'edtech', label: 'EdTech', blurb: 'Curriculum and learner support' },
]

export function getSectorById(sectorId) {
  return SECTORS.find((s) => s.id === sectorId)
}

/**
 * @template T
 * @param {T[]} agents
 * @param {string} sectorId
 * @returns {T[]}
 */
export function agentsForSector(agents, sectorId) {
  if (sectorId === 'all') return agents
  return agents.filter((a) => a.sectorId === sectorId)
}
