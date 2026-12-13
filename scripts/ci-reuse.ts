import { execFileSync } from 'node:child_process'

export const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

type Lookup = (path: string) => Promise<unknown>

// GitHub indexes PR runs by contributor head, even though checkout tests a synthetic
// merge. Its SHA is recorded at the start of the run name, before the editable title.
export async function verifiedMerge(
  base: string,
  head: string,
  tree: string,
  lookup: Lookup,
): Promise<boolean> {
  if (![base, head, tree].every((sha) => /^[a-f0-9]{40}$/u.test(sha))) return false
  const result = await lookup(`actions/workflows/ci.yml/runs?event=pull_request&head_sha=${head}`)
  if (!record(result) || !Array.isArray(result.workflow_runs)) return false
  const run: unknown = result.workflow_runs[0]
  if (
    !record(run) ||
    run.path !== '.github/workflows/ci.yml' ||
    run.event !== 'pull_request' ||
    run.head_sha !== head ||
    run.status !== 'completed' ||
    run.conclusion !== 'success' ||
    typeof run.display_title !== 'string'
  )
    return false

  const sha = /^PR #\d+ \[([a-f0-9]{40})\]/u.exec(run.display_title)?.[1]
  if (!sha) return false
  const tested = await lookup(`git/commits/${sha}`)
  return (
    record(tested) &&
    tested.sha === sha &&
    record(tested.tree) &&
    tested.tree.sha === tree &&
    Array.isArray(tested.parents) &&
    tested.parents.length === 2 &&
    record(tested.parents[0]) &&
    tested.parents[0].sha === base &&
    record(tested.parents[1]) &&
    tested.parents[1].sha === head
  )
}

export async function canReuseChecks(): Promise<boolean> {
  const { BASE_SHA, GITHUB_EVENT_NAME, GITHUB_REF, GITHUB_REPOSITORY, GH_TOKEN } = process.env
  if (
    GITHUB_EVENT_NAME !== 'push' ||
    GITHUB_REF !== 'refs/heads/main' ||
    !BASE_SHA ||
    !GITHUB_REPOSITORY ||
    !GH_TOKEN
  )
    return false
  try {
    const [tree, base, head, extra] = execFileSync(
      'git',
      ['show', '-s', '--format=%T %P', 'HEAD'],
      {
        encoding: 'utf8',
      },
    )
      .trim()
      .split(' ')
    if (!tree || base !== BASE_SHA || !head || extra) return false
    const signal = AbortSignal.timeout(8000)
    return await verifiedMerge(base, head, tree, async (path) => {
      const response = await fetch(`https://api.github.com/repos/${GITHUB_REPOSITORY}/${path}`, {
        headers: { Authorization: `Bearer ${GH_TOKEN}` },
        signal,
        redirect: 'error',
      })
      if (!response.ok) throw new Error(`GitHub returned ${response.status}`)
      return response.json()
    })
  } catch {
    console.warn('Could not confirm the PR checks. Running the selected checks again.')
    return false
  }
}
