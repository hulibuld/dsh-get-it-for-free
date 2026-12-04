const RE_DRIVE_PREFIX = /^[A-Za-z]:[\\/]/

const RE_PATH_SHAPE = /[\\/.]/

const RE_PATH_REJECT = /\s/

export function splitGrepHit(line) {
  const start = RE_DRIVE_PREFIX.test(line) ? 2 : 0
  const first = line.indexOf(':', start)
  if (first === -1) return null
  const second = line.indexOf(':', first + 1)
  if (second === -1) return null
  return {
    file: line.slice(0, first),
    line: line.slice(first + 1, second),
    content: line.slice(second + 1),
  }
}

export function isGrepHit(line) {
  const hit = splitGrepHit(line)
  if (hit === null) return false
  if (!/^\d+$/.test(hit.line)) return false
  if (hit.file === '' || RE_PATH_REJECT.test(hit.file)) return false
  return RE_PATH_SHAPE.test(hit.file)
}

export function parseGrepOutput(text) {
  const hits = []
  for (const row of text.split('\n')) {
    if (row.trim() === '') continue
    const hit = splitGrepHit(row)
    if (hit === null || hit.file.trim() === '' || !/^\d+$/.test(hit.line)) return null
    hits.push(hit)
  }
  return hits.length > 0 ? hits : null
}