const paths = {
  folder: ['M3 7h7l2 2h9v10H3z', 'M3 7V5h6l2 2'],
  activity: ['M2 12h4l3-9 6 18 3-9h4'],
  stats: ['M4 3v17h17M8 16v-5m5 5V5m5 11V8'],
  refresh: ['M20 10a8 8 0 1 0-1 8', 'M20 3v7h-7'],
  import: ['M12 3v12m-4-4 4 4 4-4', 'M4 16v5h16v-5'],
  export: ['M12 16V3m-4 4 4-4 4 4', 'M4 16v5h16v-5'],
  down: ['m6 9 6 6 6-6'],
  up: ['m6 15 6-6 6 6'],
  right: ['m9 6 6 6-6 6'],
  close: ['m6 6 12 12M6 18 18 6'],
  search: ['M21 21l-5-5', 'M18 10a8 8 0 1 1-16 0 8 8 0 0 1 16 0'],
  fold: ['M4 4h16M4 20h16m-8-4V8m-3 3 3-3 3 3m-6 2 3 3 3-3'],
  expand: ['M8 3H3v5m13-5h5v5M3 16v5h5m13-5v5h-5'],
  shrink: ['M3 8h5V3m8 0v5h5M8 21v-5H3m18 0h-5v5'],
  wrap: ['M3 6h18M3 12h14a4 4 0 0 1 0 8h-5m2-2-2 2 2 2M3 18h4'],
  copy: ['M8 8h12v13H8z', 'M16 8V3H3v13h5'],
  check: ['m4 12 5 5L20 6'],
  user: ['M16 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0', 'M4 21v-3a8 8 0 0 1 16 0v3'],
  assistant: ['M4 6h16v12H4z', 'M12 2v4m-4 5h.01M16 11h.01M8 15h8M1 10v4m22-4v4'],
  tool: ['m8 4-5 8 5 8m8-16 5 8-5 8m-3-16-2 16'],
  meta: ['M12 8v5m0 3h.01', 'M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0'],
  diff: ['M6 3h9l4 4v14H6z', 'M15 3v5h4M9 12h7M9 17h4m-2-2v4'],
  prompt: ['M12 3 2 21h20z', 'M12 9v4m0 4h.01'],
  turn: ['M8 5H4v14h4m8-14h4v14h-4']
}
export function icon(name) {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  s.setAttribute('viewBox', '0 0 24 24')
  s.setAttribute('fill', 'none')
  s.setAttribute('stroke', 'currentColor')
  s.setAttribute('stroke-width', '1.6')
  s.setAttribute('stroke-linecap', 'round')
  s.setAttribute('stroke-linejoin', 'round')
  s.setAttribute('aria-hidden', 'true')
  for (const d of paths[name] ?? paths.meta) {
    const p = document.createElementNS(s.namespaceURI, 'path')
    p.setAttribute('d', d)
    s.append(p)
  }
  return s
}
export function icons(root = document) {
  for (const e of root.querySelectorAll('[data-icon]')) e.replaceChildren(icon(e.dataset.icon))
}
