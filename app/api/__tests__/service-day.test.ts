// @vitest-environment node
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { NextRequest } from 'next/server'
import { migrate } from 'drizzle-orm/libsql/migrator'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { getDb } from '@/lib/db/client'
import {
  busStopTimes, busStops, busTrips, gtfsCalendar, gtfsCalendarDates, gtfsVersions, providers,
} from '@/lib/db/schema'
import { GET as direct } from '@/app/api/routes/direct/route'
import { GET as nearby } from '@/app/api/routes/nearby/route'
import { GET as tripStops } from '@/app/api/routes/trip-stops/route'
import { GET as searchStops } from '@/app/api/stops/search/route'
import { GET as timetable } from '@/app/api/timetable/route'

// 運行日の境目（深夜便）、循環路線、終点、版の期限切れを実際の SQLite で検証する

const NOW = '2026-01-01T00:00:00Z'
const MONDAY = '20260928'
const TUESDAY = '20260929'
const SATURDAY = '20261003'
const SUNDAY = '20261004'
const NEW_YEAR = '20270101' // 金曜。横浜の例外の収録は 2026-12-31 まで

const at = (h: number, m = 0) => h * 3600 + m * 60
let dir: string

type Stop = [stopId: string, seconds: number, untimed?: 'untimed']
interface Trip { id: string; service: string; stops: Stop[] }
const VALID_UNTIL = '20271231' // 名古屋の版の最終日（金曜）
const DAY_AFTER_EXPIRY = '20280101'

async function seedProvider(providerId: string, endDate: string, stops: Record<string, [name: string, lat: number]>, trips: Trip[]) {
  const db = getDb()
  const base = { providerId, gtfsVersionId: `${providerId}-v` }
  await db.insert(providers).values({ id: providerId, name: providerId, displayName: providerId, areaName: 'x', createdAt: NOW, updatedAt: NOW })
  await db.insert(gtfsVersions).values({ id: base.gtfsVersionId, providerId, versionName: 'v', sourceUrl: 'x', status: 'active', createdAt: NOW })
  const days = (wd: number, sat: number, sun: number) =>
    ({ monday: wd, tuesday: wd, wednesday: wd, thursday: wd, friday: wd, saturday: sat, sunday: sun })
  await db.insert(gtfsCalendar).values([
    { ...base, id: `${providerId}-wd`, serviceId: 'WD', ...days(1, 0, 0), startDate: '20260101', endDate },
    { ...base, id: `${providerId}-sa`, serviceId: 'SA', ...days(0, 1, 0), startDate: '20260101', endDate },
    { ...base, id: `${providerId}-su`, serviceId: 'SU', ...days(0, 0, 1), startDate: '20260101', endDate },
  ])
  await db.insert(busStops).values(Object.entries(stops).map(([stopId, [stopName, stopLat]]) =>
    ({ ...base, id: `${providerId}-${stopId}`, stopId, stopName, stopLat, stopLon: 137, createdAt: NOW })))
  await db.insert(busTrips).values(trips.map((t) =>
    ({ ...base, id: `${providerId}-${t.id}`, tripId: t.id, routeId: 'R', serviceId: t.service, tripHeadsign: '行先', createdAt: NOW })))
  await db.insert(busStopTimes).values(trips.flatMap((t) => t.stops.map(([stopId, sec, untimed], i) =>
    ({ ...base, id: `${providerId}-${t.id}-${i}`, tripId: t.id, stopId, arrivalTimeSeconds: untimed ? null : sec, departureTimeSeconds: untimed ? null : sec, stopSequence: i + 1, createdAt: NOW }))))
}

async function get(handler: (req: NextRequest) => Promise<Response>, url: string) {
  const res = await handler(new NextRequest(new URL(url, 'http://localhost')))
  return { status: res.status, cache: res.headers.get('Cache-Control'), body: await res.json() }
}

type Ride = { tripId: string; departureTime: string; arrivalTime: string }
const rides = (list: Ride[]) => list.map((r) => `${r.tripId} ${r.departureTime}-${r.arrivalTime}`)

beforeAll(async () => {
  dir = mkdtempSync(path.join(tmpdir(), 'shibasu-day-'))
  process.env.TURSO_DATABASE_URL = `file:${path.join(dir, 'test.db')}`
  await migrate(getDb(), { migrationsFolder: path.resolve(__dirname, '../../../drizzle/migrations') })
  await seedProvider('nagoya_city_bus', VALID_UNTIL,
    { A: ['栄', 35.1], B: ['中間', 35.2], C: ['大曽根', 35.3], L: ['循環起点', 35.4], M: ['循環途中', 35.5], P: ['100%広場', 35.6] },
    [
      { id: 'WD-early', service: 'WD', stops: [['A', at(6)], ['B', at(6, 10)], ['C', at(6, 20)]] },
      { id: 'WD-late', service: 'WD', stops: [['A', at(24, 30)], ['B', at(24, 40)], ['C', at(24, 50)]] },
      { id: 'SA-late', service: 'SA', stops: [['A', at(25)], ['C', at(25, 20)]] },
      { id: 'LOOP', service: 'WD', stops: [['L', at(10)], ['M', at(10, 10)], ['L', at(10, 30)], ['M', at(10, 40)]] },
      { id: 'UNTIMED', service: 'WD', stops: [['P', at(8)], ['M', 0, 'untimed'], ['B', at(8, 20)], ['M', at(8, 30)]] },
      ...Array.from({ length: 510 }, (_, i) => ({ id: `BUSY${i}`, service: 'SU', stops: [['B', at(5) + i * 60], ['C', at(5, 9) + i * 60]] as Stop[] })),
    ])
  await seedProvider('yokohama_city_bus', '20270531', { A: ['横浜駅前', 35.1], C: ['高島町', 35.3] }, [
    { id: 'Y-WD', service: 'WD', stops: [['A', at(8)], ['C', at(8, 20)]] },
    { id: 'Y-SU', service: 'SU', stops: [['A', at(9)], ['C', at(9, 20)]] },
  ])
  await getDb().insert(gtfsCalendarDates).values(
    { id: 'x', providerId: 'yokohama_city_bus', gtfsVersionId: 'yokohama_city_bus-v', serviceId: 'WD', date: '20261231', exceptionType: 2 })
  await seedProvider('sotetsu_bus', '20261231', { A: ['横浜駅西口', 35.1], C: ['梅の木', 35.3] }, [
    { id: 'S-WD', service: 'WD', stops: [['A', at(8)], ['C', at(8, 20)]] },
  ])
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

afterAll(() => {
  vi.restoreAllMocks()
  getDb().$client.close()
  rmSync(dir, { recursive: true, force: true })
})

describe('深夜便（前日の運行日の 24 時以降の便）', () => {
  it('検索は、前日の深夜便を当日 0 時台の便として含め、当日の深夜便は 24 時台で返す', async () => {
    const { body } = await get(direct, `/api/routes/direct?from=栄&to=大曽根&date=${TUESDAY}`)
    expect(rides(body.data)).toEqual(['WD-late 00:30-00:50', 'WD-early 06:00-06:20', 'WD-late 24:30-24:50'])
  })

  it('前日と当日で曜日区分が違えば、前日の区分の深夜便だけを含める', async () => {
    const monday = await get(direct, `/api/routes/direct?from=栄&to=大曽根&date=${MONDAY}`)
    expect(rides(monday.body.data)).toEqual(['WD-early 06:00-06:20', 'WD-late 24:30-24:50'])
    const sunday = await get(direct, `/api/routes/direct?from=栄&to=大曽根&date=${SUNDAY}`)
    expect(rides(sunday.body.data)).toEqual(['SA-late 01:00-01:20'])
    const saturday = await get(direct, `/api/routes/direct?from=栄&to=大曽根&date=${SATURDAY}`)
    expect(rides(saturday.body.data)).toEqual(['WD-late 00:30-00:50', 'SA-late 25:00-25:20'])
  })

  it('近くから探すでも前日の深夜便を含める', async () => {
    const { body } = await get(nearby, `/api/routes/nearby?lat=35.1&lon=137&to=大曽根&date=${SUNDAY}`)
    expect(body.data).toHaveLength(1)
    expect(body.data[0]).toMatchObject({ stopName: '栄', distanceM: 0 })
    expect(rides(body.data[0].trips)).toEqual(['SA-late 01:00-01:20'])
  })

  it('時刻表は lateNight=1 のときだけ、前日の深夜便を 0 時台に含める', async () => {
    const hours = async (query: string) => {
      const { body } = await get(timetable, `/api/timetable?stopName=栄&date=${TUESDAY}${query}`)
      return body.data[0].entries
    }
    expect(await hours('')).toEqual([{ hour: 6, minutes: [0] }, { hour: 24, minutes: [30] }])
    expect(await hours('&lateNight=1')).toEqual([
      { hour: 0, minutes: [30] }, { hour: 6, minutes: [0] }, { hour: 24, minutes: [30] },
    ])
  })

  it('経路の詳細は、検索結果の出発時刻に合わせて当日の時刻で返す', async () => {
    const url = (dep: number) => `/api/routes/trip-stops?tripId=WD-late&from=栄&to=大曽根&dep=${dep}`
    const times = async (dep: number) =>
      (await get(tripStops, url(dep))).body.data.map((s: { departureTime: string }) => s.departureTime)
    expect(await times(at(0, 30))).toEqual(['00:30', '00:40', '00:50'])
    expect(await times(at(24, 30))).toEqual(['24:30', '24:40', '24:50'])
  })
})

describe('同じ停留所を 2 度通る循環路線', () => {
  it('1 周余計に乗る組み合わせを除き、乗れる機会ごとに 1 件ずつ返す', async () => {
    const { body } = await get(direct, `/api/routes/direct?from=循環起点&to=循環途中&date=${TUESDAY}`)
    expect(rides(body.data)).toEqual(['LOOP 10:00-10:10', 'LOOP 10:30-10:40'])
  })

  it('経路の詳細は、選んだ便の区間だけを返す', async () => {
    const { body } = await get(tripStops, `/api/routes/trip-stops?tripId=LOOP&from=循環起点&to=循環途中&dep=${at(10, 30)}`)
    expect(body.data.map((s: { stopSequence: number }) => s.stopSequence)).toEqual([3, 4])
  })

  it('経路の詳細は、先に通る到着時刻の無い同名の停留所で終わらず、検索結果の降車地点まで返す', async () => {
    const search = await get(direct, `/api/routes/direct?from=${encodeURIComponent('100%広場')}&to=循環途中&date=${TUESDAY}`)
    expect(rides(search.body.data)).toEqual(['UNTIMED 08:00-08:30'])
    const { body } = await get(tripStops, `/api/routes/trip-stops?tripId=UNTIMED&from=${encodeURIComponent('100%広場')}&to=循環途中&dep=${at(8)}`)
    expect(body.data.map((s: { stopSequence: number }) => s.stopSequence)).toEqual([1, 2, 3, 4])
  })
})

it('1 日の便が 500 本を超える区間でも、終バスまで返す', async () => {
  const { body } = await get(direct, `/api/routes/direct?from=中間&to=大曽根&date=${SUNDAY}`)
  expect(body.data).toHaveLength(510)
  expect(body.data.at(-1).tripId).toBe('BUSY509')
})

it('時刻表は、その停留所が終点の便を発車時刻として出さない', async () => {
  const { status, body } = await get(timetable, `/api/timetable?stopName=大曽根&date=${TUESDAY}`)
  expect(status).toBe(200)
  expect(body.data).toEqual([])
})

describe('版の有効期間', () => {
  it('祝日の例外の収録が終わった後の祝日は、平日ダイヤではなく日曜ダイヤで引く', async () => {
    const { body } = await get(direct, `/api/routes/direct?from=横浜駅前&to=高島町&area=yokohama&date=${NEW_YEAR}`)
    expect(rides(body.data)).toEqual(['Y-SU 09:00-09:20'])
  })

  it('一部の事業者だけ期限切れなら、expiredProviders で知らせて CDN に残さない', async () => {
    const { status, cache, body } = await get(direct, `/api/routes/direct?from=横浜駅西口&to=梅の木&area=yokohama&date=${NEW_YEAR}`)
    expect(status).toBe(200)
    expect(body).toMatchObject({ data: [], expiredProviders: ['sotetsu_bus'], missingProviders: [], sotetsuStopsExist: false })
    expect(cache).toBe('no-store')
  })

  it('最終日の翌日でも、前日から続く深夜便は期限切れの知らせと一緒に返す', async () => {
    const search = await get(direct, `/api/routes/direct?from=栄&to=大曽根&date=${DAY_AFTER_EXPIRY}`)
    expect(search).toMatchObject({ status: 200, cache: 'no-store', body: { expiredProviders: ['nagoya_city_bus'] } })
    expect(rides(search.body.data)).toEqual(['WD-late 00:30-00:50'])

    const near = await get(nearby, `/api/routes/nearby?lat=35.1&lon=137&to=大曽根&date=${DAY_AFTER_EXPIRY}`)
    expect(near).toMatchObject({ status: 200, body: { expiredProviders: ['nagoya_city_bus'] } })
    expect(rides(near.body.data[0].trips)).toEqual(['WD-late 00:30-00:50'])

    const board = await get(timetable, `/api/timetable?stopName=栄&date=${DAY_AFTER_EXPIRY}&lateNight=1`)
    expect(board).toMatchObject({ status: 200, cache: 'no-store', body: { expired: true } })
    expect(board.body.data[0].entries).toEqual([{ hour: 0, minutes: [30] }])
    expect((await get(timetable, `/api/timetable?stopName=栄&date=${DAY_AFTER_EXPIRY}`)).status).toBe(503)
  })

  it.each([
    ['検索', direct, '/api/routes/direct?from=栄&to=大曽根'],
    ['近くから探す', nearby, '/api/routes/nearby?lat=35.1&lon=137&to=大曽根'],
    ['時刻表', timetable, '/api/timetable?stopName=栄'],
  ])('全事業者が期限切れなら、%sは空の結果ではなく 503 を返す', async (_name, handler, url) => {
    const { status, cache, body } = await get(handler, `${url}&date=20280103`)
    expect(status).toBe(503)
    expect(cache).toBe('no-store')
    expect(body.error).toContain('有効期間')
  })
})

describe('入力の検証', () => {
  it('バス停検索は % と _ をワイルドカードとして扱わない', async () => {
    const names = async (q: string) =>
      (await get(searchStops, `/api/stops/search?q=${encodeURIComponent(q)}`)).body.data.map((s: { stopName: string }) => s.stopName)
    expect(await names('%')).toEqual(['100%広場'])
    expect(await names('_')).toEqual([])
  })

  it.each(['lat=35abc&lon=137', 'lat=Infinity&lon=137', 'lat=35&lon=137&date=20260230'])(
    '近くから探すは不正な入力（%s）に 400 を返す',
    async (query) => {
      const { status } = await get(nearby, `/api/routes/nearby?to=大曽根&${query}`)
      expect(status).toBe(400)
    },
  )
})
