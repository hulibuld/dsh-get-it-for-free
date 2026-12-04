// measured rather than muzzled.

import { compressRequest } from './rtk/index.js'
import { activePrompts } from './prompts.js'
import { injectSystem } from './inject.js'

export const PROMPT_FAMILIES = ['caveman', 'ponytail']

export function saverConfig(settings) {
  const section = settings?.tokenSaver ?? {}
  const prompts = section.prompts ?? {}
  return {
    enabled: section.enabled !== false,
    rtk: section.rtk !== false,
    caveman: PROMPT_FAMILIES.includes('caveman') ? String(prompts.caveman ?? 'off') : 'off',
    ponytail: String(prompts.ponytail ?? 'off'),
  }
}

export function applyTokenSavers(payload, wire, config) {
  const report = { prompt: null, rtk: null, saved: 0, bytesBefore: 0, bytesAfter: 0, notes: [] }
  if (config?.enabled === false || payload === null || typeof payload !== 'object') return report
  if (config.caveman !== 'off' || config.ponytail !== 'off') {
    try {
      const prompts = activePrompts({ caveman: config.caveman, ponytail: config.ponytail })
      if (prompts.length > 0) {
        const text = prompts.map(entry => entry.text).join('\n\n')
        const result = injectSystem(payload, wire, text)
        report.prompt = { injected: result.injected === true, reason: result.reason ?? '', families: prompts.map(entry => `${entry.id}:${entry.level}`) }
        if (result.injected !== true && result.reason !== undefined) report.notes.push(`prompt:${result.reason}`)
      }
    } catch (error) {
      report.notes.push(`prompt-failed:${error?.message ?? error}`)
    }
  }
  if (config.rtk !== false) {
    try {
      const result = compressRequest(payload, wire, true)
      report.rtk = result.stats
      report.saved = Number(result.stats?.saved) || 0
      report.bytesBefore = Number(result.stats?.bytesBefore) || 0
      report.bytesAfter = Number(result.stats?.bytesAfter) || 0
    } catch (error) {
      report.notes.push(`rtk-failed:${error?.message ?? error}`)
    }
  }
  return report
}

export function emptySavings() {
  return { bytesBefore: 0, bytesAfter: 0, saved: 0, blocks: 0, calls: 0, promptCalls: 0 }
}

// Percent saved, rounded, or 0 when nothing was measured.
export function savingsPercent(total) {
  const before = Number(total?.bytesBefore) || 0
  const saved = Number(total?.saved) || 0
  if (before <= 0) return 0
  return Math.round((saved / before) * 100)
}

export function describeSavingsTotal(total) {
  const safe = total ?? emptySavings()
  const percent = savingsPercent(safe)
  if (safe.calls === 0) return 'token saver: no requests measured yet'
  return `token saver: ${formatBytes(safe.saved)} saved over ${safe.calls} request(s) (${percent}%), ${safe.blocks} block(s) compacted`
}

export function formatBytes(value) {
  const bytes = Number(value) || 0
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}