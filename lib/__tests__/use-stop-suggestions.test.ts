import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useStopSuggestions } from '../use-stop-suggestions'

const pending: { query: string; respond: (names: string[]) => void; fail: () => void }[] = []

beforeEach(() => {
  pending.length = 0
  vi.useFakeTimers()
  vi.stubGlobal('fetch', vi.fn((url: string) => new Promise((resolve, reject) => {
    pending.push({
      query: new URL(url, 'http://localhost').searchParams.get('q')!,
      respond: (names) => resolve({ json: async () => ({ success: true, data: names.map((stopName) => ({ stopName })) }) }),
      fail: () => reject(new TypeError('Failed to fetch')),
    })
  })))
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const wait = () => act(() => vi.advanceTimersByTimeAsync(300))

it('前の入力の応答が遅れて届いても、今の入力の候補を上書きしない', async () => {
  const { result } = renderHook(() => useStopSuggestions('nagoya'))
  act(() => result.current.search('さ'))
  await wait()
  act(() => result.current.search('栄'))
  await wait()

  await act(async () => pending[1].respond(['栄']))
  await act(async () => pending[0].respond(['笹島']))

  expect(pending.map((p) => p.query)).toEqual(['さ', '栄'])
  expect(result.current.data).toEqual(['栄'])
})

it('検索を待っている間に入力を消したら、読み込み中の表示を終える', async () => {
  const { result } = renderHook(() => useStopSuggestions('nagoya'))
  act(() => result.current.search('栄'))
  expect(result.current.loading).toBe(true)

  act(() => result.current.show(['名古屋駅']))
  await wait()

  expect(result.current).toMatchObject({ loading: false, data: ['名古屋駅'] })
  expect(fetch).not.toHaveBeenCalled()
})

it('通信に失敗しても、読み込み中のまま残さない', async () => {
  const { result } = renderHook(() => useStopSuggestions('nagoya'))
  act(() => result.current.search('栄'))
  await wait()
  await act(async () => pending[0].fail())
  expect(result.current).toMatchObject({ loading: false, data: [] })
})
