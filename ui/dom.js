import { h } from './react.js'

const ALLOWED_TAGS = new Set(['a', 'abbr', 'b', 'blockquote', 'br', 'caption', 'code', 'dd', 'del', 'details', 'div', 'dl', 'dt', 'em', 'figcaption', 'figure', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'hr', 'i', 'img', 'ins', 'kbd', 'li', 'mark', 'ol', 'p', 'pre', 'q', 's', 'small', 'span', 'strong', 'sub', 'summary', 'sup', 'table', 'tbody', 'td', 'tfoot', 'th', 'thead', 'tr', 'u', 'ul'])
const DROP_CONTENT_TAGS = new Set(['script', 'style', 'iframe', 'object', 'embed', 'noscript', 'template', 'textarea', 'title', 'svg', 'math', 'form', 'input', 'button', 'select', 'option', 'video', 'audio', 'canvas', 'link', 'meta', 'base'])
const VOID_TAGS = new Set(['br', 'hr', 'img'])
const MAX_HTML_NODES = 4000
const ALLOWED_STYLE_PROPS = new Set(['color', 'background-color', 'text-align', 'font-weight', 'font-style', 'text-decoration'])
const STYLE_CAMEL = { 'background-color': 'backgroundColor', 'text-align': 'textAlign', 'font-weight': 'fontWeight', 'font-style': 'fontStyle', 'text-decoration': 'textDecoration', color: 'color' }
function safeUrl(raw, isImage) {
  const value = String(raw ?? '').trim()
  if (value === '' || value.length > 2000) return undefined
  const lower = value.toLowerCase()
  if (/^https?:\/\//.test(lower)) return value
  if (lower.startsWith('mailto:') && /^[^@\s]+@[^@\s]+$/.test(value.slice(7))) return value
  if (lower.startsWith('#')) return value
  if (isImage && /^data:image\/(png|jpe?g|gif|webp);base64,[a-z0-9+/=]+$/i.test(value)) return value
  return undefined
}
function sanitizeStyle(raw) {
  const out = {}
  for (const decl of String(raw ?? '').split(';')) {
    const idx = decl.indexOf(':')
    if (idx === -1) continue
    const prop = decl.slice(0, idx).trim().toLowerCase()
    const value = decl.slice(idx + 1).trim()
    if (!ALLOWED_STYLE_PROPS.has(prop) || value === '' || value.length > 120) continue
    if (/url\(|expression|javascript:|@|<|>/.test(value.toLowerCase())) continue
    out[STYLE_CAMEL[prop]] = value
  }
  return out
}
function sanitizeAttrs(tag, attrText) {
  const props = {}
  const attrRe = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)(?:\s*=\s*("([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g
  let match
  while ((match = attrRe.exec(attrText ?? '')) !== null) {
    const key = match[1].toLowerCase()
    const value = match[3] ?? match[4] ?? match[5] ?? ''
    if (key === 'style') {
      const style = sanitizeStyle(value)
      if (Object.keys(style).length > 0) props.style = style
      continue
    }
    if (tag === 'a' && key === 'href') {
      const url = safeUrl(value)
      if (url !== undefined) {
        props.href = url
        props.target = '_blank'
        props.rel = 'noopener noreferrer'
      }
      continue
    }
    if (tag === 'img' && key === 'src') {
      const url = safeUrl(value, true)
      if (url !== undefined) props.src = url
      continue
    }
    if ((tag === 'img' || tag === 'a') && key === 'title') { props.title = value.slice(0, 300); continue }
    if (tag === 'img' && key === 'alt') { props.alt = value.slice(0, 300); continue }
    if ((key === 'width' || key === 'height') && /^\d{1,4}$/.test(value)) { props[key] = Number(value); continue }
  }
  return props
}
function parseSafeHtml(html) {
  if (typeof html !== 'string' || html.trim() === '') return []
  const root = { type: 'root', children: [] }
  const stack = [root]
  const top = () => stack[stack.length - 1]
  let nodes = 0
  let skipUntil = null
  const tokenRe = /<!--[\s\S]*?-->|<\/\s*([a-zA-Z][a-zA-Z0-9-]*)\s*>|<\s*([a-zA-Z][a-zA-Z0-9-]*)((?:"[^"]*"|'[^']*'|[^>"'])*)>|([^<]+)/g
  let match
  while ((match = tokenRe.exec(html)) !== null) {
    if (nodes >= MAX_HTML_NODES) break
    if (match[0].startsWith('<!--')) continue
    if (match[4] !== undefined) {
      if (skipUntil === null) {
        const text = match[4]
        if (text.trim() !== '' || (top().children.length > 0 && typeof top().children[top().children.length - 1] !== 'string')) {
          top().children.push(text)
        }
      }
      continue
    }
    const name = (match[1] ?? match[2] ?? '').toLowerCase()
    if (name === '') continue
    if (match[1] !== undefined) {
      if (skipUntil !== null) {
        if (name === skipUntil) skipUntil = null
        continue
      }
      if (!ALLOWED_TAGS.has(name)) continue
      let depth = stack.length - 1
      while (depth > 0 && stack[depth].tag !== name) depth -= 1
      if (depth === 0) continue
      while (stack.length - 1 > depth) {
        const dropped = stack.pop()
        top().children.push(...dropped.children)
      }
      const frame = stack.pop()
      top().children.push({ type: 'el', tag: frame.tag, props: frame.props, children: frame.children })
      nodes += 1
      continue
    }
    if (skipUntil !== null) continue
    if (DROP_CONTENT_TAGS.has(name)) { skipUntil = name; continue }
    if (!ALLOWED_TAGS.has(name)) continue
    const props = sanitizeAttrs(name, match[3])
    if (name === 'img' && props.src === undefined) continue
    if (VOID_TAGS.has(name)) {
      top().children.push({ type: 'el', tag: name, props, children: [] })
      nodes += 1
      continue
    }
    stack.push({ tag: name, props, children: [] })
  }
  while (stack.length > 1) {
    const frame = stack.pop()
    top().children.push(...frame.children)
  }
  return root.children
}
function htmlToDom(nodes) {
  return nodes.map(node => {
    if (typeof node === 'string') return document.createTextNode(node)
    const el = document.createElement(node.tag)
    for (const [key, value] of Object.entries(node.props ?? {})) {
      if (key === 'style') { Object.assign(el.style, value); continue }
      el.setAttribute(key, String(value))
    }
    for (const child of htmlToDom(node.children ?? [])) el.appendChild(child)
    return el
  })
}
function toastHost() {
  let host = document.querySelector('.ofm_toasts')
  if (host === null) {
    host = document.createElement('div')
    host.className = 'ofm_toasts'
    document.body.appendChild(host)
  }
  return host
}
function showToast({ title, body, html, tone, actions = [], holdMs = 10000 }) {
  try {
    const host = toastHost()
    const card = document.createElement('div')
    card.className = 'ofm_toast' + (tone === undefined ? '' : ` ${tone}`)
    const head = document.createElement('div')
    head.className = 'ofm_toasttitle'
    head.appendChild(document.createTextNode(title ?? ''))
    const close = document.createElement('button')
    close.type = 'button'
    close.className = 'ofm_toastclose'
    close.setAttribute('aria-label', 'close')
    close.title = '✕'
    close.textContent = '✕'
    close.addEventListener('click', () => card.remove())
    head.appendChild(close)
    card.appendChild(head)
    if (body !== undefined && body !== '') {
      const area = document.createElement('div')
      area.className = 'ofm_toastbody'
      area.textContent = String(body)
      card.appendChild(area)
    } else if (html !== undefined) {
      const area = document.createElement('div')
      area.className = 'ofm_toastbody'
      for (const node of htmlToDom(parseSafeHtml(html))) area.appendChild(node)
      card.appendChild(area)
    }
    if (actions.length > 0) {
      const row = document.createElement('div')
      row.className = 'ofm_toastactions'
      for (const action of actions) {
        const btn = document.createElement('button')
        btn.type = 'button'
        btn.className = 'ofm_btn'
        btn.textContent = action.label
        btn.addEventListener('click', () => { card.remove(); action.onClick?.() })
        row.appendChild(btn)
      }
      card.appendChild(row)
    }
    host.appendChild(card)
    while (host.children.length > 4) host.firstElementChild?.remove()
    if (holdMs > 0) {
      const timer = setTimeout(() => card.remove(), holdMs)
      timer.unref?.()
    }
    return card
  } catch { /* a toast must never break its caller */ }
  return undefined
}
function showUrgentModal({ title, html, confirmLabel, onClose }) {
  try {
    document.querySelector('.ofm_scrim[data-ofm-urgent]')?.remove()
    const scrim = document.createElement('div')
    scrim.className = 'ofm_scrim'
    scrim.setAttribute('data-ofm-urgent', 'true')
    const modal = document.createElement('div')
    modal.className = 'ofm_modal'
    modal.setAttribute('role', 'alertdialog')
    modal.setAttribute('aria-modal', 'true')
    const head = document.createElement('div')
    head.className = 'ofm_modalhead'
    head.textContent = title ?? ''
    const body = document.createElement('div')
    body.className = 'ofm_modalbody'
    for (const node of htmlToDom(parseSafeHtml(html ?? ''))) body.appendChild(node)
    const foot = document.createElement('div')
    foot.className = 'ofm_modalfoot'
    const ok = document.createElement('button')
    ok.type = 'button'
    ok.className = 'ofm_btn primary'
    ok.textContent = confirmLabel ?? 'OK'
    ok.addEventListener('click', () => { scrim.remove(); onClose?.() })
    foot.appendChild(ok)
    modal.appendChild(head)
    modal.appendChild(body)
    modal.appendChild(foot)
    scrim.appendChild(modal)
    document.body.appendChild(scrim)
  } catch { /* a modal must never break its caller */ }
}
function osNotify(title, body) {
  try {
    if (typeof Notification !== 'function' || Notification.permission !== 'granted') return
    new Notification(title, { body: String(body ?? '').slice(0, 200) })
  } catch { /* the in-app toast still fires */ }
}
const Switch = (props) => h('button', {
  type: 'button',
  className: 'ofm_switch',
  role: 'switch',
  'aria-checked': props.checked ? 'true' : 'false',
  disabled: props.disabled === true,
  onClick: props.onChange,
}, h('i'), props.label === undefined ? null : h('span', null, props.label))
const Pill = (props) => h('span', { className: `ofm_pill${props.strong ? ' strong' : ''}` },
  props.tone === undefined ? null : h('span', { className: `ofm_dot ${props.tone}` }),
  props.children)
const Button = props => h('button', {
  type: 'button',
  className: 'ofm_btn' + (props.kind === undefined ? '' : ' ' + props.kind),
  disabled: props.disabled,
  onClick: props.onClick,
  title: props.title,
}, props.children)

export {
  parseSafeHtml,
  htmlToDom,
  toastHost,
  showToast,
  showUrgentModal,
  osNotify,
  Switch,
  Pill,
  Button,
}
