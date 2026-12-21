import { describe, it, expect, vi, afterEach } from 'vitest'
import { isBodikDatasetUrl, resolveBodikLatestZip } from '../bodik'

const DATASET_ID = 'c5794008-8053-42ab-99b9-ee7f6fdf9a9e'
const OLD_ZIP = `https://data.bodik.jp/dataset/${DATASET_ID}/resource/aaa/download/20250329_bus-gtfs-jp.zip`
const NEW_ZIP = `https://data.bodik.jp/dataset/${DATASET_ID}/resource/bbb/download/20260328_bus-gtfs-jp.zip`

function packageShow(resources: unknown[]): Response {
  return {
    ok: true,
    json: async () => ({ success: true, result: { resources } }),
  } as unknown as Response
}

describe('isBodikDatasetUrl', () => {
  it('BODIK のリソース URL とデータセット URL を判定できること', () => {
    expect(isBodikDatasetUrl(OLD_ZIP)).toBe(true)
    expect(isBodikDatasetUrl(`https://data.bodik.jp/dataset/${DATASET_ID}`)).toBe(true)
  })

  it('BODIK 以外は false であること', () => {
    expect(isBodikDatasetUrl('https://example.com/dataset/x/gtfs.zip')).toBe(false)
    expect(isBodikDatasetUrl('https://api.odpt.org/api/v4/files/odpt/YokohamaMunicipal/Bus.zip')).toBe(false)
  })
})

describe('resolveBodikLatestZip', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('古いリソースの URL を渡しても、データセット内で最も新しい ZIP を返すこと', async () => {
    const mockFetch = vi.fn().mockResolvedValue(
      packageShow([
        { name: '2025年3月29日改正', format: 'ZIP', created: '2025-05-07T00:12:23', url: OLD_ZIP },
        { name: '2026年3月28日改正', format: 'ZIP', created: '2026-03-18T05:06:14', url: NEW_ZIP },
      ])
    )
    vi.stubGlobal('fetch', mockFetch)

    const result = await resolveBodikLatestZip(OLD_ZIP)

    expect(result).toEqual({ url: NEW_ZIP, name: '2026年3月28日改正' })
    expect(mockFetch).toHaveBeenCalledWith(
      `https://data.bodik.jp/api/3/action/package_show?id=${DATASET_ID}`
    )
  })

  it('ZIP 以外のリソースは、新しくても選ばないこと', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        packageShow([
          { name: '改正版', format: 'ZIP', created: '2026-03-18T05:06:14', url: NEW_ZIP },
          { name: '説明資料', format: 'PDF', created: '2026-12-01T00:00:00', url: 'https://data.bodik.jp/x.pdf' },
        ])
      )
    )

    await expect(resolveBodikLatestZip(OLD_ZIP)).resolves.toMatchObject({ url: NEW_ZIP })
  })

  it('ZIP が 1 つも無ければエラーにすること', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(packageShow([{ name: 'pdf', format: 'PDF', created: '2026-01-01', url: 'https://data.bodik.jp/x.pdf' }]))
    )

    await expect(resolveBodikLatestZip(OLD_ZIP)).rejects.toThrow(/ZIP のリソースが見つかりません/)
  })

  it('API が失敗したらエラーにすること', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 503, statusText: 'Service Unavailable' } as unknown as Response))

    await expect(resolveBodikLatestZip(OLD_ZIP)).rejects.toThrow(/503/)
  })
})
