export interface Problem {
  id: string
  title: string
  keywords: string
  answer: string
  cause: string
  steps: readonly string[]
  check: string
  links: readonly { href: string; label: string }[]
  code: string
  setup: string
  runtime: 'Node.js' | 'Browser' | 'Terminal'
}
