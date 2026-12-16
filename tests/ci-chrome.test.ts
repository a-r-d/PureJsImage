import { afterEach, expect, it, vi } from 'vitest'
import { ensureChrome } from '../scripts/ci-chrome.ts'

afterEach(() => vi.restoreAllMocks())

it('uses a working runner Chrome without installing packages', async () => {
  const check = vi.fn<() => Promise<void>>().mockResolvedValue(undefined)
  const install = vi.fn()
  await ensureChrome(check, install)
  expect(check).toHaveBeenCalledOnce()
  expect(install).not.toHaveBeenCalled()
})

it('checks Chrome again after installing it on a runner without Chrome', async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  const check = vi
    .fn<() => Promise<void>>()
    .mockRejectedValueOnce(new Error('missing'))
    .mockResolvedValue(undefined)
  const install = vi.fn()
  await ensureChrome(check, install)
  expect(install).toHaveBeenCalledOnce()
  expect(check).toHaveBeenCalledTimes(2)
})

it('fails the job if Chrome still cannot launch after one install', async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  const check = vi.fn<() => Promise<void>>().mockRejectedValue(new Error('launch failed'))
  const install = vi.fn()
  await expect(ensureChrome(check, install)).rejects.toThrow('launch failed')
  expect(install).toHaveBeenCalledOnce()
})
