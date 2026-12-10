import { beforeEach, expect, test, vi } from 'vitest'

const info = { open: 'demo' as string | null }
vi.mock('../lib/ipc', () => ({
  api: {
    updateInstall: vi.fn(),
    appInfo: vi.fn(async () => ({ open: info.open })),
    lock: vi.fn(async () => {}),
  },
  errorMessage: (e: unknown) => String(e),
}))

const { api } = await import('../lib/ipc')
const { useApp } = await import('./store')
const { install } = await import('./updates')

beforeEach(() => {
  useApp.setState({ phase: 'open', data: {} as never, info: { open: 'demo' } as never })
  vi.mocked(api.lock).mockClear()
})

test('a failed install after the database closed clears the window and locks', async () => {
  vi.mocked(api.updateInstall).mockRejectedValueOnce('install failed')
  info.open = null // the backend dropped the session before installing
  await install()
  expect(useApp.getState().phase).toBe('locked')
  expect(useApp.getState().data).toBeNull()
})

test('a failed download keeps the budget open', async () => {
  vi.mocked(api.updateInstall).mockRejectedValueOnce('bad signature')
  info.open = 'demo' // failed before the session was touched
  await install()
  expect(useApp.getState().phase).toBe('open')
  expect(api.lock).not.toHaveBeenCalled()
})
