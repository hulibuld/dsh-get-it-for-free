// A live probe of this lane (2026-09-24) settled the design: the gateway accepts

export const LEVELS = [
  { id: 'light', name: 'Light', zh: '精简', ceiling: 2048, hint: 'terse deliberation, the fastest answer here.' },
  { id: 'balanced', name: 'Balanced', zh: '均衡', ceiling: 8192, hint: 'enough to reason through a normal turn.' },
  { id: 'deep', name: 'Deep', zh: '深思', ceiling: undefined, hint: 'the model\'s full output capacity, extended deliberation.' },
]

export const DEFAULT_LEVEL = 'balanced'

export const ALWAYS_THINKING_FACTOR = 2

export function supportsEffort(model) {
  return model?.reasoning === true
}

const LEVEL_ALIASES = new Map(Object.entries({
  light: 'light', minimal: 'light', low: 'light', none: 'light', off: 'light', disabled: 'light',
  balanced: 'balanced', medium: 'balanced',
  deep: 'deep', high: 'deep', xhigh: 'deep', max: 'deep',
}))

export function normalizeLevel(level) {
  return typeof level === 'string' ? LEVEL_ALIASES.get(level.trim().toLowerCase()) : undefined
}

export function resolveLevel(level, model) {
  if (hasDeclaredEffortMenu(model)) {
    const chosen = model.efforts.includes(level) ? level : eacDefaultLevel(model)
    return { id: chosen }
  }
  if (!supportsEffort(model)) return undefined
  const wanted = normalizeLevel(level)
  return LEVELS.find(candidate => candidate.id === wanted)
    ?? LEVELS.find(candidate => candidate.id === DEFAULT_LEVEL)
}

function ceilingOf(entry, model) {
  if (entry === undefined || entry.ceiling === undefined) return undefined
  return model?.canDisableThinking === false ? entry.ceiling * ALWAYS_THINKING_FACTOR : entry.ceiling
}

export function budgetFor(level, model, requested, fallback) {
  const capacity = Math.min(
    model?.maxOutput ?? 32768,
    usableTokens(requested),
    usableTokens(fallback),
  )
  if (hasDeclaredEffortMenu(model)) return Math.max(MIN_BUDGET, Math.trunc(capacity))
  const ceiling = ceilingOf(resolveLevel(level, model), model)
  if (ceiling === undefined) return Math.max(MIN_BUDGET, Math.trunc(capacity))
  return Math.max(MIN_BUDGET, Math.trunc(Math.min(ceiling, capacity)))
}

function usableTokens(value) {
  return Number.isFinite(value) && value > 0 ? value : Number.POSITIVE_INFINITY
}

export const MIN_BUDGET = 512

export function budgetLadder(model, requested, fallback) {
  return LEVELS.map(entry => ({
    id: entry.id,
    name: entry.name,
    tokens: budgetFor(entry.id, model, requested, fallback),
    isDefault: entry.id === DEFAULT_LEVEL,
  }))
}

function instantiatePatch(patch, effort) {
  const walk = value => {
    if (typeof value === 'string') return value === '$effort' ? effort : value
    if (Array.isArray(value)) return value.map(walk)
    if (value !== null && typeof value === 'object') {
      const out = {}
      for (const [key, inner] of Object.entries(value)) out[key] = walk(inner)
      return out
    }
    return value
  }
  return walk(patch)
}

function declaredEffortsFor(model) {
  const levels = Array.isArray(model?.efforts) ? model.efforts : undefined
  if (levels === undefined || levels.length === 0) return undefined
  const names = { disabled: 'Off', low: 'Low', medium: 'Medium', high: 'High', max: 'Max' }
  return levels.map(id => ({
    id,
    name: names[id] ?? id,
    description: id === 'disabled'
      ? 'thinking switched off for this turn; the answer alone'
      : `thinking level "${id}", sent to the gateway as this model's own effort field`,
  }))
}

export function eacDefaultLevel(model) {
  const levels = Array.isArray(model?.efforts) ? model.efforts : []
  if (levels.length === 0) return undefined
  return levels.includes(model.effortDefault) ? model.effortDefault : levels[0]
}

export function effortPatchFor(level, model) {
  if (!Array.isArray(model?.efforts) || model.efforts.length === 0) return null
  const chosen = model.efforts.includes(level) ? level : eacDefaultLevel(model)
  if (chosen === 'disabled' && model.effortOffPatch !== undefined) {
    return instantiatePatch(model.effortOffPatch, chosen)
  }
  if (model.effortPatch === undefined) return null
  return instantiatePatch(model.effortPatch, chosen)
}

export function hasDeclaredEffortMenu(model) {
  return Array.isArray(model?.efforts) && model.efforts.length > 0
}

export function defaultEffortFor(model) {
  if (hasDeclaredEffortMenu(model)) return eacDefaultLevel(model) ?? DEFAULT_LEVEL
  return DEFAULT_LEVEL
}

export function effortsFor(model, requested, fallback) {
  if (hasDeclaredEffortMenu(model)) return declaredEffortsFor(model)
  if (!supportsEffort(model)) return undefined
  return budgetLadder(model, requested, fallback).map(row => ({
    id: row.id,
    name: row.name,
    description: `${kilos(row.tokens)} output ceiling, shared by thinking and the answer`
      + (model.canDisableThinking === false ? ' (thinking cannot be switched off on this model)' : '')
      + `: ${LEVELS.find(level => level.id === row.id)?.hint ?? ''}`,
  }))
}

function kilos(tokens) {
  return `${Math.round(tokens / 1024)} K`
}