// @vitest-environment node
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { eq } from 'drizzle-orm'
import { migrate } from 'drizzle-orm/libsql/migrator'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { getDb } from '../../lib/db/client'
import { gtfsCalendar, gtfsCalendarDates, gtfsVersions, providers } from '../../lib/db/schema'
import { PROVIDER_CONFIGS } from '../../lib/providers/providers'
import { checkExpiry } from '../expiry'
import { activateVersion } from '../gtfs/activate'

const NOW = '2026-01-01T00:00:00Z'
let dir: string

async function statuses(providerId: string) {
  const rows = await getDb().select().from(gtfsVersions).where(eq(gtfsVersions.providerId, providerId))
  return Object.fromEntries(rows.map((r) => [r.id, r.status]))
}

beforeAll(async () => {
  dir = mkdtempSync(path.join(tmpdir(), 'shibasu-version-'))
  process.env.TURSO_DATABASE_URL = `file:${path.join(dir, 'test.db')}`
  vi.spyOn(console, 'log').mockImplementation(() => {})
  const db = getDb()
  await migrate(db, { migrationsFolder: path.resolve(__dirname, '../../drizzle/migrations') })
  await db.insert(providers).values(['nagoya_city_bus', 'yokohama_city_bus', 'other'].map((id) =>
    ({ id, name: id, displayName: id, areaName: 'x', createdAt: NOW, updatedAt: NOW })))
  const version = (id: string, providerId: string, status: string) =>
    ({ id, providerId, versionName: id, sourceUrl: 'x', status, createdAt: NOW })
  await db.insert(gtfsVersions).values([
    version('n1', 'nagoya_city_bus', 'active'), version('y1', 'yokohama_city_bus', 'active'),
    version('old', 'other', 'active'), version('new', 'other', 'staging'),
  ])
  const all = { monday: 1, tuesday: 1, wednesday: 1, thursday: 1, friday: 1, saturday: 1, sunday: 1, startDate: '20260101' }
  await db.insert(gtfsCalendar).values([
    { id: 'c1', providerId: 'nagoya_city_bus', gtfsVersionId: 'n1', serviceId: 'S', ...all, endDate: '20270105' },
    { id: 'c2', providerId: 'yokohama_city_bus', gtfsVersionId: 'y1', serviceId: 'S', ...all, endDate: '20270531' },
  ])
  await db.insert(gtfsCalendarDates).values([
    { id: 'd0', providerId: 'nagoya_city_bus', gtfsVersionId: 'n1', serviceId: 'S', date: '20270104', exceptionType: 2 },
    // 通常ダイヤが終わった後の臨時便は、期限を延ばさない
    { id: 'd2', providerId: 'nagoya_city_bus', gtfsVersionId: 'n1', serviceId: 'S', date: '20270331', exceptionType: 1 },
    { id: 'd1', providerId: 'yokohama_city_bus', gtfsVersionId: 'y1', serviceId: 'S', date: '20261231', exceptionType: 2 },
  ])
})

afterAll(() => {
  vi.restoreAllMocks()
  getDb().$client.close()
  rmSync(dir, { recursive: true, force: true })
})

describe('activateVersion', () => {
  it('昇格する版が見つからなければ失敗し、今の有効な版を残すこと', async () => {
    await expect(activateVersion('missing', 'other')).rejects.toThrow('not found')
    expect(await statuses('other')).toEqual({ old: 'active', new: 'staging' })
  })

  it('新しい版を有効にして旧版をアーカイブし、もう一度実行しても変わらないこと', async () => {
    await activateVersion('new', 'other')
    await activateVersion('new', 'other')
    expect(await statuses('other')).toEqual({ old: 'archived', new: 'active' })
    expect(await statuses('nagoya_city_bus')).toEqual({ n1: 'active' })
  })
})

describe('checkExpiry', () => {
  it('版の期限切れが近い・版が無い事業者をエラー、祝日の例外だけが切れる事業者を警告にすること', async () => {
    const { errors, warnings } = await checkExpiry(PROVIDER_CONFIGS, '20261226')
    expect(errors).toEqual([
      expect.stringMatching(/名古屋市バス.*20270105/),
      expect.stringMatching(/相鉄バス.*有効な版がありません/),
    ])
    expect(warnings).toEqual([expect.stringMatching(/横浜市営バス.*20261231/)])
  })

  it('期限まで余裕があれば何も出さないこと', async () => {
    const nagoyaAndYokohama = PROVIDER_CONFIGS.slice(0, 2)
    expect(await checkExpiry(nagoyaAndYokohama, '20261201')).toEqual({ errors: [], warnings: [] })
  })
})
