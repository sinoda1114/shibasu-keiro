import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fetchBusstopPoles, fetchBusTimetables } from '../fetch'

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn())
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

function respond(status: number) {
  vi.mocked(fetch).mockResolvedValue({ ok: status < 400, status, statusText: 'x', json: async () => [] } as unknown as Response)
}

describe('ODPT API の取得', () => {
  it.each([401, 403])('HTTP %i なら、キーが原因と分かる文言で止まり、キーの値は含めない', async (status) => {
    respond(status)
    for (const call of [fetchBusstopPoles, (key: string) => fetchBusTimetables(key, ['P'])]) {
      const error = await call('SECRET_TEST_TOKEN').catch((e: Error) => e)
      expect(String(error)).toMatch(new RegExp(`認証エラー（HTTP ${status}）`))
      expect(String(error)).not.toMatch(/SECRET_TEST_TOKEN/)
    }
  })

  it('CI（ODPT_CONSUMER_KEY なし）では、キーの取り出し元の GitHub の Secret YOKOHAMA_GTFS_URL を案内する', async () => {
    vi.stubEnv('GITHUB_ACTIONS', 'true')
    vi.stubEnv('ODPT_CONSUMER_KEY', '')
    respond(403)
    await expect(fetchBusstopPoles('SECRET_TEST_TOKEN')).rejects.toThrow(/GitHub の Secret YOKOHAMA_GTFS_URL/)
  })

  it('手元で ODPT_CONSUMER_KEY を使っているときは .env.local の ODPT_CONSUMER_KEY を案内する', async () => {
    vi.stubEnv('GITHUB_ACTIONS', '')
    vi.stubEnv('ODPT_CONSUMER_KEY', 'SECRET_TEST_TOKEN')
    respond(403)
    await expect(fetchBusstopPoles('SECRET_TEST_TOKEN')).rejects.toThrow(/\.env\.local の ODPT_CONSUMER_KEY/)
  })

  it('一時的なエラーは再試行し、続くなら状態コードを示して止まる', async () => {
    vi.useFakeTimers()
    try {
      respond(500)
      const failed = expect(fetchBusstopPoles('SECRET_TEST_TOKEN')).rejects.toThrow(/failed: 500/)
      await vi.runAllTimersAsync()
      await failed
      expect(fetch).toHaveBeenCalledTimes(4)
    } finally {
      vi.useRealTimers()
    }
  })

  it('要求の誤り（HTTP 400）は再試行しない', async () => {
    respond(400)
    await expect(fetchBusstopPoles('SECRET_TEST_TOKEN')).rejects.toThrow(/failed: 400/)
    expect(fetch).toHaveBeenCalledTimes(1)
  })
})

describe('時刻表の取得', () => {
  // 本物の API と同じく、絞り込みに合うものを上限の 1000 件で切って返す
  function serve(counts: Record<string, number>, ignoreFilter = false) {
    const all = Object.entries(counts).flatMap(([pattern, count]) =>
      Array.from({ length: count }, (_, i) => ({ 'owl:sameAs': `${pattern}-${i}`, 'odpt:busroutePattern': pattern })))
    vi.mocked(fetch).mockImplementation(async (url) => {
      const pattern = new URL(String(url)).searchParams.get('odpt:busroutePattern')
      return Response.json(all.filter((t) => ignoreFilter || t['odpt:busroutePattern'] === pattern).slice(0, 1000))
    })
  }

  it('合計が 1000 件を超えても、系統ごとに分けて全便を取る', async () => {
    serve({ A: 700, B: 600, C: 0 })
    expect(await fetchBusTimetables('KEY', ['A', 'B', 'C'])).toHaveLength(1300)
  })

  it('1 つの系統が上限に達したら、欠けたデータを返さずに失敗する', async () => {
    serve({ A: 1200 })
    await expect(fetchBusTimetables('KEY', ['A'])).rejects.toThrow('上限の 1000 件')
  })

  it('絞り込みが効いていなければ失敗する', async () => {
    serve({ A: 3, B: 3 }, true)
    await expect(fetchBusTimetables('KEY', ['A', 'B'])).rejects.toThrow('別の系統')
  })
})
