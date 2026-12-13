import { searchTerms } from './search-terms.ts'

interface Entry {
  title: string
  href: string
  keywords: string
}

const isEntry = (value: unknown): value is Entry =>
  typeof value === 'object' &&
  value !== null &&
  'title' in value &&
  typeof value.title === 'string' &&
  'keywords' in value &&
  typeof value.keywords === 'string' &&
  'href' in value &&
  typeof value.href === 'string' &&
  /^\/[a-z0-9/#-]+$/u.test(value.href) &&
  !value.href.startsWith('//')

export function initializeSearch() {
  const button = document.querySelector<HTMLButtonElement>('[data-open-search]')
  const dialog = document.querySelector<HTMLDialogElement>('#docs-search')
  const input = dialog?.querySelector('input')
  const results = dialog?.querySelector('nav')
  const status = dialog?.querySelector('p')
  if (!button || !dialog || !input || !results || !status) return

  let entries: Entry[] = []
  const display = () => {
    const query = input.value.toLowerCase().trim().replace(/\(\)$/u, '')
    const terms = searchTerms(query)
    const matches = entries.filter(({ title, keywords }) => {
      const text = `${title} ${keywords}`.toLowerCase()
      return terms.every((term) => text.includes(term))
    })
    if (query) {
      const rank = (entry: Entry) => {
        const title = entry.title.toLowerCase()
        if (title.startsWith(`${query}(`)) return 3
        const words = searchTerms(title)
        if (terms.every((term) => words.includes(term))) return 2
        return Number(title.startsWith(query))
      }
      matches.sort((a, b) => rank(b) - rank(a))
    }
    const visible = query ? matches : matches.slice(0, 5)
    if (!query) status.textContent = 'Start here'
    else if (!matches.length) status.textContent = 'No matches. Try “resize” or “PNG”.'
    else status.textContent = matches.length === 1 ? '1 result' : `${matches.length} results`
    dialog.scrollTop = 0
    results.replaceChildren(
      ...visible.map(({ title, href }) => {
        const link = document.createElement('a')
        link.href = href
        link.textContent = title
        return link
      }),
    )
  }
  const open = async () => {
    dialog.showModal()
    input.focus()
    input.select()
    if (entries.length) return
    status.textContent = 'Loading…'
    try {
      const response = await fetch('/search.json')
      const data: unknown = await response.json()
      if (!response.ok || !Array.isArray(data) || !data.length || !data.every(isEntry))
        throw new Error()
      entries = data
      display()
    } catch {
      status.textContent = 'Could not load search. Close and try again, or open Guides.'
    }
  }
  button.hidden = false
  button.addEventListener('click', () => {
    button.focus()
    void open()
  })
  document.addEventListener('keydown', (event) => {
    if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== 'k' || event.altKey) return
    event.preventDefault()
    if (!dialog.open) void open()
  })
  results.addEventListener('click', (event) => {
    if (event.target instanceof HTMLAnchorElement) dialog.close()
  })
  input.addEventListener('input', () => {
    if (entries.length) display()
  })
  input.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' || event.isComposing) return
    event.preventDefault()
    results.querySelector('a')?.click()
  })
  dialog.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !event.isComposing) {
      // Search inputs can consume Escape to clear their value before the dialog sees it.
      event.preventDefault()
      event.stopPropagation()
      dialog.close()
      return
    }
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
    const links: Element[] = [input, ...results.querySelectorAll('a')]
    const index = document.activeElement ? links.indexOf(document.activeElement) : -1
    if (index === -1) return
    event.preventDefault()
    const next = index + (event.key === 'ArrowDown' ? 1 : -1)
    const target = links[(next + links.length) % links.length]
    if (target instanceof HTMLElement) target.focus()
  })
}
