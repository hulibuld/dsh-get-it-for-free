import { STATUS_MAX_FILES, STATUS_MAX_UNTRACKED, GIT_DIFF_HUNK_MAX_LINES, GIT_LOG_MAX_LINES, GREP_PER_FILE_MAX, FIND_PER_DIR_MAX, FIND_TOTAL_DIR_MAX, LS_EXT_SUMMARY_TOP, LS_NOISE_DIRS, TREE_MAX_LINES, DEDUP_LINE_MAX, SEARCH_LIST_PER_DIR_MAX, SEARCH_LIST_TOTAL_DIR_MAX, SMART_TRUNCATE_HEAD, SMART_TRUNCATE_TAIL, SMART_TRUNCATE_MIN_LINES } from '../constants.js'
import { parseGrepOutput } from '../hitLine.js'

/**
 * 文本压缩过滤器集合。
 *
 * 每个过滤器吃一段 CLI 输出、吐一段更短的，判据都在 autodetect.js 里。
 * 原先一个函数一个文件，导入表比实现还长，合并成一个模块。
 */

export function gitStatus(input) {
  const lines = input.split('\n')
  if (lines.length === 0 || (lines.length === 1 && !lines[0].trim())) {
    return 'Clean working tree'
  }
  let branch = ''
  const stagedFiles = []
  const modifiedFiles = []
  const untrackedFiles = []
  let staged = 0
  let modified = 0
  let untracked = 0
  let conflicts = 0
  for (const raw of lines) {
    if (!raw.trim()) continue
    const longBranch = raw.match(/^On branch (\S+)/)
    if (longBranch) { branch = longBranch[1]; continue }
    if (raw.startsWith('##')) { branch = raw.replace(/^##\s*/, ''); continue }
    if (raw.length >= 3 && /^[ MADRCU?!][ MADRCU?!] /.test(raw)) {
      const x = raw[0]
      const y = raw[1]
      const file = raw.slice(3)
      if (raw.slice(0, 2) === '??') {
        untracked++
        untrackedFiles.push(file)
        continue
      }
      if ('MADRC'.includes(x)) {
        staged++
        stagedFiles.push(file)
      } else if (x === 'U') {
        conflicts++
      }
      if (y === 'M' || y === 'D') {
        modified++
        modifiedFiles.push(file)
      }
      continue
    }
    const longMatch = raw.match(/^\s*(modified|new file|deleted|renamed|both modified):\s+(.+)$/)
    if (longMatch) {
      const kind = longMatch[1]
      const path = longMatch[2].trim()
      if (kind === 'both modified') { conflicts++ }
      else if (kind === 'modified' || kind === 'deleted') { modified++; modifiedFiles.push(path) }
      else if (kind === 'new file' || kind === 'renamed') { staged++; stagedFiles.push(path) }
      continue
    }
  }
  let out = ''
  if (branch) out += `* ${branch}\n`
  if (staged > 0) {
    out += `+ Staged: ${staged} files\n`
    for (const f of stagedFiles.slice(0, STATUS_MAX_FILES)) out += `   ${f}\n`
    if (stagedFiles.length > STATUS_MAX_FILES) {
      out += `   ... +${stagedFiles.length - STATUS_MAX_FILES} more\n`
    }
  }
  if (modified > 0) {
    out += `~ Modified: ${modified} files\n`
    for (const f of modifiedFiles.slice(0, STATUS_MAX_FILES)) out += `   ${f}\n`
    if (modifiedFiles.length > STATUS_MAX_FILES) {
      out += `   ... +${modifiedFiles.length - STATUS_MAX_FILES} more\n`
    }
  }
  if (untracked > 0) {
    out += `? Untracked: ${untracked} files\n`
    for (const f of untrackedFiles.slice(0, STATUS_MAX_UNTRACKED)) out += `   ${f}\n`
    if (untrackedFiles.length > STATUS_MAX_UNTRACKED) {
      out += `   ... +${untrackedFiles.length - STATUS_MAX_UNTRACKED} more\n`
    }
  }
  if (conflicts > 0) {
    out += `conflicts: ${conflicts} files\n`
  }
  if (staged === 0 && modified === 0 && untracked === 0 && conflicts === 0) {
    out += 'clean — nothing to commit\n'
  }
  return out.replace(/\n+$/, '')
}

gitStatus.filterName = 'git-status'

export function gitDiff(diff, maxLines = 500) {
  const result = []
  let currentFile = ''
  let added = 0
  let removed = 0
  let inHunk = false
  let hunkShown = 0
  let hunkSkipped = 0
  let wasTruncated = false
  const maxHunkLines = GIT_DIFF_HUNK_MAX_LINES
  const lines = diff.split('\n')
  outer: for (const line of lines) {
    if (line.startsWith('diff --git')) {
      if (hunkSkipped > 0) {
        result.push(`  ... (${hunkSkipped} lines truncated)`)
        wasTruncated = true
        hunkSkipped = 0
      }
      if (currentFile && (added > 0 || removed > 0)) {
        result.push(`  +${added} -${removed}`)
      }
      const parts = line.split(' b/')
      currentFile = parts.length > 1 ? parts.slice(1).join(' b/') : 'unknown'
      result.push(`\n${currentFile}`)
      added = 0
      removed = 0
      inHunk = false
      hunkShown = 0
    } else if (line.startsWith('@@')) {
      if (hunkSkipped > 0) {
        result.push(`  ... (${hunkSkipped} lines truncated)`)
        wasTruncated = true
        hunkSkipped = 0
      }
      inHunk = true
      hunkShown = 0
      result.push(`  ${line}`)
    } else if (inHunk) {
      if (line.startsWith('+') && !line.startsWith('+++')) {
        added += 1
        if (hunkShown < maxHunkLines) {
          result.push(`  ${line}`)
          hunkShown += 1
        } else {
          hunkSkipped += 1
        }
      } else if (line.startsWith('-') && !line.startsWith('---')) {
        removed += 1
        if (hunkShown < maxHunkLines) {
          result.push(`  ${line}`)
          hunkShown += 1
        } else {
          hunkSkipped += 1
        }
      } else if (hunkShown < maxHunkLines && !line.startsWith('\\')) {
        if (hunkShown > 0) {
          result.push(`  ${line}`)
          hunkShown += 1
        }
      }
    }
    if (result.length >= maxLines) {
      result.push('\n... (more changes truncated)')
      wasTruncated = true
      break outer
    }
  }
  if (hunkSkipped > 0) {
    result.push(`  ... (${hunkSkipped} lines truncated)`)
    wasTruncated = true
  }
  if (currentFile && (added > 0 || removed > 0)) {
    result.push(`  +${added} -${removed}`)
  }
  if (wasTruncated) {
    result.push('[full diff: rtk git diff --no-compact]')
  }
  return result.join('\n')
}

gitDiff.filterName = 'git-diff'

export function gitLog(text, maxLines = GIT_LOG_MAX_LINES) {
  if (!text) return ''
  const input = String(text)
  const lines = input.split('\n')
  const out = []
  let skipped = 0
  let inCommit = false
  let subjectSeen = false
  function pushLine(l) {
    if (out.length < maxLines) {
      out.push(l)
      return true
    }
    skipped++
    return false
  }
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i]
    const line = raw.trimEnd()
    const trimmed = line.trim()
    if (/^commit [0-9a-f]{7,40}$/i.test(trimmed) || /^[*|/\\ ]+commit [0-9a-f]{7,40}/i.test(trimmed)) {
      inCommit = true
      subjectSeen = false
      pushLine(line)
      continue
    }
    if (inCommit) {
      if (/^[*|/\\ ]*(Author|Date):/i.test(trimmed)) {
        pushLine(trimmed)
        continue
      }
      if (trimmed === '') continue
      if (!subjectSeen && /^[*|/\\ ]*    \S/.test(line)) {
        pushLine('  Subject: ' + trimmed)
        subjectSeen = true
        continue
      }
      if (/^\d+ file\w* changed/.test(trimmed)) {
        pushLine('  ' + trimmed)
        continue
      }
      if (/^diff --git /.test(trimmed)) {
        pushLine('  ... diff body omitted')
        continue
      }
      continue
    }
    const graphMatch = trimmed.match(/^[*|/\\ ]+([0-9a-f]{7,40}\s+.+)/i)
    if (graphMatch) {
      pushLine(graphMatch[1])
      continue
    }
    if (/^[0-9a-f]{7,40}\s+/.test(trimmed)) {
      pushLine(trimmed)
      continue
    }
    if (/^[*|/\\ ]+$/.test(trimmed) && /[*|/\\]/.test(trimmed)) {
      continue
    }
    pushLine(trimmed)
  }
  if (skipped > 0) out.push(`... (${skipped} more lines)`)
  const result = out.join('\n')
  if (!result && input) return input
  if (result.length > input.length) return input
  return result
}

gitLog.filterName = 'git-log'

export function grep(input) {
  const hits = parseGrepOutput(input)
  if (hits === null) return input
  const byFile = new Map()
  const total = hits.length
  for (const { file, line: lineNumStr, content } of hits) {
    if (!byFile.has(file)) byFile.set(file, [])
    byFile.get(file).push([lineNumStr, content])
  }
  const files = Array.from(byFile.keys()).sort()
  let out = `${total} matches in ${files.length}F:\n\n`
  for (const file of files) {
    const matches = byFile.get(file)
    out += `[file] ${file} (${matches.length}):\n`
    const show = matches.slice(0, GREP_PER_FILE_MAX)
    for (const [lineNum, content] of show) {
      out += `  ${lineNum.padStart(4)}: ${content.trim()}\n`
    }
    if (matches.length > GREP_PER_FILE_MAX) {
      out += `  +${matches.length - GREP_PER_FILE_MAX}\n`
    }
    out += '\n'
  }
  return out
}

grep.filterName = 'grep'

export function find(input) {
  const lines = input.split('\n').filter(l => l.trim())
  if (lines.length === 0) return input
  const byDir = new Map()
  for (const path of lines) {
    const lastSep = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'))
    let dir
    let basename
    if (lastSep === -1) {
      dir = '.'
      basename = path
    } else {
      dir = path.slice(0, lastSep) || '/'
      basename = path.slice(lastSep + 1)
    }
    if (!byDir.has(dir)) byDir.set(dir, [])
    byDir.get(dir).push(basename)
  }
  const dirs = Array.from(byDir.keys()).sort()
  let out = `${lines.length} files in ${dirs.length} dirs:\n\n`
  const showDirs = dirs.slice(0, FIND_TOTAL_DIR_MAX)
  for (const dir of showDirs) {
    const files = byDir.get(dir)
    const dirLabel = dir.replace(/\\/g, '/')
    out += `${dirLabel}/  (${files.length})\n`
    const showFiles = files.slice(0, FIND_PER_DIR_MAX)
    for (const f of showFiles) out += `  ${f}\n`
    if (files.length > FIND_PER_DIR_MAX) {
      out += `  +${files.length - FIND_PER_DIR_MAX}\n`
    }
  }
  if (dirs.length > FIND_TOTAL_DIR_MAX) {
    out += `\n+${dirs.length - FIND_TOTAL_DIR_MAX} more dirs\n`
  }
  return out
}

find.filterName = 'find'

const LS_DATE_RE = /\s+(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s+\d{1,2}\s+(\d{4}|\d{2}:\d{2})\s+/

function humanSize(bytes) {
  if (bytes >= 1_048_576) return `${(bytes / 1_048_576).toFixed(1)}M`
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)}K`
  return `${bytes}B`
}

function parseLsLine(line) {
  const m = LS_DATE_RE.exec(line)
  if (!m) return null
  const name = line.slice(m.index + m[0].length)
  const beforeDate = line.slice(0, m.index)
  const beforeParts = beforeDate.split(/\s+/).filter(Boolean)
  if (beforeParts.length < 4) return null
  const perms = beforeParts[0]
  const fileType = perms.charAt(0)
  let size = 0
  for (let i = beforeParts.length - 1; i >= 0; i--) {
    const n = Number(beforeParts[i])
    if (Number.isInteger(n) && String(n) === beforeParts[i]) { size = n; break }
  }
  return { fileType, size, name }
}

export function ls(input) {
  const dirs = []
  const files = [] // [name, sizeStr]
  const byExt = new Map()
  for (const line of input.split('\n')) {
    if (line.startsWith('total ') || line.length === 0) continue
    const parsed = parseLsLine(line)
    if (!parsed) continue
    if (parsed.name === '.' || parsed.name === '..') continue
    if (LS_NOISE_DIRS.includes(parsed.name)) continue
    if (parsed.fileType === 'd') {
      dirs.push(parsed.name)
    } else if (parsed.fileType === '-' || parsed.fileType === 'l') {
      const dot = parsed.name.lastIndexOf('.')
      const ext = dot > 0 ? parsed.name.slice(dot) : 'no ext'
      byExt.set(ext, (byExt.get(ext) || 0) + 1)
      files.push([parsed.name, humanSize(parsed.size)])
    }
  }
  if (dirs.length === 0 && files.length === 0) return input
  let out = ''
  for (const d of dirs) out += `${d}/\n`
  for (const [name, size] of files) out += `${name}  ${size}\n`
  let summary = `\nSummary: ${files.length} files, ${dirs.length} dirs`
  if (byExt.size > 0) {
    const ext = Array.from(byExt.entries()).sort((a, b) => b[1] - a[1])
    const parts = ext.slice(0, LS_EXT_SUMMARY_TOP).map(([e, c]) => `${c} ${e}`)
    summary += ` (${parts.join(', ')}`
    if (ext.length > LS_EXT_SUMMARY_TOP) {
      summary += `, +${ext.length - LS_EXT_SUMMARY_TOP} more`
    }
    summary += ')'
  }
  return out + summary
}

ls.filterName = 'ls'

export function tree(input) {
  const lines = input.split('\n')
  if (lines.length === 0) return input
  const filtered = []
  for (const line of lines) {
    if (line.includes('director') && line.includes('file')) continue
    if (line.trim() === '' && filtered.length === 0) continue
    filtered.push(line)
  }
  while (filtered.length > 0 && filtered[filtered.length - 1].trim() === '') {
    filtered.pop()
  }
  if (filtered.length > TREE_MAX_LINES) {
    const cut = filtered.length - TREE_MAX_LINES
    return filtered.slice(0, TREE_MAX_LINES).join('\n') + `\n... +${cut} more lines`
  }
  return filtered.join('\n')
}

tree.filterName = 'tree'

const RE_CARGO_ERR_CONT = /^\s*(-->|\||\d+\s*\||=)/
const DEPRECATION_KEEP = 3

export function buildOutput(input) {
  const lines = input.split('\n')
  if (lines.length === 0) return input
  const errors = []
  const warnings = []
  const deprecations = []
  let summary = null
  let compilingCount = 0
  let downloadingCount = 0
  let inCargoError = false
  for (const line of lines) {
    const trimmed = line.trim()
    if (inCargoError) {
      if (!trimmed) { inCargoError = false; continue }
      if (RE_CARGO_ERR_CONT.test(line)) { errors.push(line); continue }
      inCargoError = false
    }
    if (!trimmed) continue
    if (/^npm (ERR!|error)/i.test(trimmed) || /^yarn error/i.test(trimmed)) {
      errors.push(line)
      continue
    }
    if (/^npm warn deprecated/i.test(trimmed)) {
      deprecations.push(line)
      continue
    }
    if (/^npm warn/i.test(trimmed) || /^yarn warn/i.test(trimmed)) {
      warnings.push(line)
      continue
    }
    if (/^error(\[|:)/i.test(trimmed) || trimmed.startsWith('error -->')) {
      errors.push(line)
      inCargoError = true
      continue
    }
    if (/^warning(\[|:)/i.test(trimmed) || trimmed.startsWith('warning -->')) {
      warnings.push(line)
      inCargoError = true
      continue
    }
    if (/^ERROR:/i.test(trimmed)) {
      errors.push(line)
      continue
    }
    if (/^\[ERROR\]/i.test(trimmed) || /^BUILD FAILED/i.test(trimmed)) {
      errors.push(line)
      continue
    }
    if (/^\[WARNING\]/i.test(trimmed)) {
      warnings.push(line)
      continue
    }
    if (/^\s*Compiling\s+\S+/i.test(trimmed)) {
      compilingCount++
      continue
    }
    if (/^\s*Downloading\s+\S+/i.test(trimmed) || /^Fetching\s+/i.test(trimmed)) {
      downloadingCount++
      continue
    }
    if (
      /^(added|removed|changed|audited|installed)\s+\d+\s+package/i.test(trimmed) ||
      /^\s*Finished\s+/i.test(trimmed) ||
      /^BUILD SUCCESS/i.test(trimmed) ||
      /^\d+\s+(vulnerabilities|packages?|warnings?|errors?)/i.test(trimmed) ||
      /^Successfully (installed|built)/i.test(trimmed) ||
      /^To address .* issues/i.test(trimmed) ||
      /^Run `npm (audit|fund)`/i.test(trimmed) ||
      /packages are looking for funding/i.test(trimmed)
    ) {
      summary = summary ? `${summary}\n${line}` : line
      continue
    }
  }
  let out = ''
  const keepDep = deprecations.slice(0, DEPRECATION_KEEP)
  for (const d of keepDep) out += `${d}\n`
  if (deprecations.length > DEPRECATION_KEEP) {
    out += `... +${deprecations.length - DEPRECATION_KEEP} more deprecated packages\n`
  }
  if (compilingCount > 0) {
    out += `Compiled ${compilingCount} packages\n`
  }
  if (downloadingCount > 0) {
    out += `Downloaded ${downloadingCount} packages\n`
  }
  for (const e of errors) out += `${e}\n`
  const keepWarnings = warnings.slice(0, 5)
  for (const w of keepWarnings) out += `${w}\n`
  if (warnings.length > 5) {
    out += `... +${warnings.length - 5} more warnings\n`
  }
  if (summary) out += `${summary}\n`
  return out.replace(/\n+$/, '') || input
}

buildOutput.filterName = 'build-output'

export function dedupLog(input) {
  const lines = input.split('\n')
  const out = []
  let prev = null
  let runCount = 0
  let blankStreak = 0
  const flushRun = () => {
    if (prev !== null && runCount > 1) {
      out.push(`  ... (${runCount - 1} duplicate lines)`)
    }
  }
  for (const line of lines) {
    if (line.trim() === '') {
      if (blankStreak < 1) out.push(line)
      blankStreak += 1
      flushRun()
      prev = null
      runCount = 0
      continue
    }
    blankStreak = 0
    if (line === prev) {
      runCount += 1
      continue
    }
    flushRun()
    out.push(line)
    prev = line
    runCount = 1
    if (out.length >= DEDUP_LINE_MAX) {
      out.push(`... (truncated at ${DEDUP_LINE_MAX} lines)`)
      return out.join('\n')
    }
  }
  flushRun()
  return out.join('\n')
}

dedupLog.filterName = 'dedup-log'

const HEADER_RE = /^Result of search in '[^']*' \(total (\d+) files?\):/

export function searchList(input) {
  const lines = input.split('\n')
  if (lines.length === 0) return input
  const header = lines[0] || ''
  const rest = lines.slice(1)
  const paths = []
  for (const raw of rest) {
    const t = raw.trim()
    if (!t.startsWith('- ')) continue
    paths.push(t.slice(2))
  }
  if (paths.length === 0) return input
  const byDir = new Map()
  for (const p of paths) {
    const slash = p.lastIndexOf('/')
    const dir = slash === -1 ? '.' : (p.slice(0, slash) || '/')
    const name = slash === -1 ? p : p.slice(slash + 1)
    if (!byDir.has(dir)) byDir.set(dir, [])
    byDir.get(dir).push(name)
  }
  const dirs = Array.from(byDir.keys()).sort()
  let out = `${header}\n${paths.length} files in ${dirs.length} dirs:\n\n`
  for (const dir of dirs.slice(0, SEARCH_LIST_TOTAL_DIR_MAX)) {
    const names = byDir.get(dir)
    out += `${dir}/ (${names.length}):\n`
    for (const n of names.slice(0, SEARCH_LIST_PER_DIR_MAX)) out += `  ${n}\n`
    if (names.length > SEARCH_LIST_PER_DIR_MAX) {
      out += `  +${names.length - SEARCH_LIST_PER_DIR_MAX}\n`
    }
    out += '\n'
  }
  if (dirs.length > SEARCH_LIST_TOTAL_DIR_MAX) {
    out += `+${dirs.length - SEARCH_LIST_TOTAL_DIR_MAX} more dirs\n`
  }
  return out.replace(/\n+$/, '')
}

searchList.filterName = 'search-list'
export const SEARCH_LIST_HEADER_RE = HEADER_RE

const LINE_RE = /^\s*\d+\|/

export function readNumbered(input) {
  const lines = input.split('\n')
  if (lines.length < SMART_TRUNCATE_MIN_LINES) return input
  const head = lines.slice(0, SMART_TRUNCATE_HEAD)
  const tail = lines.slice(lines.length - SMART_TRUNCATE_TAIL)
  const cut = lines.length - head.length - tail.length
  return [
    ...head,
    `... +${cut} lines truncated (file continues)`,
    ...tail
  ].join('\n')
}

readNumbered.filterName = 'read-numbered'

export const READ_NUMBERED_LINE_RE = LINE_RE

export function smartTruncate(input) {
  const lines = input.split('\n')
  if (lines.length < SMART_TRUNCATE_MIN_LINES) return input
  const head = lines.slice(0, SMART_TRUNCATE_HEAD)
  const tail = lines.slice(lines.length - SMART_TRUNCATE_TAIL)
  const cut = lines.length - head.length - tail.length
  return [...head, `... +${cut} lines truncated`, ...tail].join('\n')
}

smartTruncate.filterName = 'smart-truncate'