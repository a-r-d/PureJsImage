export interface Parameter {
  name: string
  type: string
  description: string
  default?: string
}

export interface Method {
  id: string
  name: string
  signature: string
  summary: string
  parameters: readonly Parameter[]
  returns: string
  example: string
  expected: string
  pitfall: string
  memory: string
  related: readonly string[]
  source: string
  runtime: 'Node.js' | 'Browser'
  unreleased?: true
  guide?: { href: string; label: string }
}

export interface Chapter {
  id: string
  title: string
  summary: string
  sections: readonly {
    id: string
    title: string
    text: string
    code?: string
    expected?: string
    links?: readonly { href: string; label: string; summary?: string }[]
  }[]
  runtime?: 'Node.js' | 'Browser'
  related: readonly string[]
}
