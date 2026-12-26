// @vitest-environment node
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { migrate } from 'drizzle-orm/libsql/migrator'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { getDb } from '../../../lib/db/client'
import { busRoutes, busStops, busStopTimes, busTrips, gtfsCalendar, gtfsVersions } from '../../../lib/db/schema'
import { convertOdpt, feedHash } from '../convert'
import { checkOdptUpdate, importOdpt } from '../import'
import type { OdptBusTimetable } from '../types'

const POLES = [
  { 'owl:sameAs': 'pole:B', 'dc:title': '梅の木' },
  { 'owl:sameAs': 'pole:A', 'dc:title': '横浜駅西口', 'geo:lat': 35.4, 'geo:long': 139.6 },
]
const PATTERNS = [{ 'owl:sameAs': 'pattern:1', 'odpt:busroute': 'odpt.Busroute:SotetsuBus.Hama1', 'odpt:direction': '1', 'odpt:busstopPoleOrder': [] }]

function timetable(id: string, calendar: string, times: string[]): OdptBusTimetable {
  return {
    'owl:sameAs': id,
    'dc:title': '浜1 梅の木行',
    'odpt:calendar': `odpt.Calendar:${calendar}`,
    'odpt:busroutePattern': 'pattern:1',
    'odpt:busTimetableObject': times.map((time, i) => ({
      'odpt:index': i + 1, 'odpt:busstopPole': i === 0 ? 'pole:A' : 'pole:B', 'odpt:departureTime': time, 'odpt:destinationSign': '梅の木',
    })),
  }
}

const departures = (tt: OdptBusTimetable) =>
  convertOdpt(POLES, PATTERNS, [tt]).stopTimes.map((t) => t.departureTimeSeconds! / 60)

describe('convertOdpt', () => {
  it('0 時をまたぐ便と、0 時台に始まる便の時刻を、運行日の 24 時以降に直すこと', () => {
    expect(departures(timetable('a', 'Weekday', ['23:50', '00:10']))).toEqual([23 * 60 + 50, 24 * 60 + 10])
    expect(departures(timetable('b', 'Weekday', ['00:20', '00:40']))).toEqual([24 * 60 + 20, 24 * 60 + 40])
    expect(departures(timetable('c', 'Weekday', ['24:05', '24:15']))).toEqual([24 * 60 + 5, 24 * 60 + 15])
    expect(departures(timetable('d', 'Weekday', ['05:00', '05:20']))).toEqual([300, 320])
    expect(departures(timetable('e', 'Weekday', ['08:05', '08:04']))).toEqual([485, 484])
  })

  it('知らない曜日区分の便は平日として扱わず、除いて件数を残すこと', () => {
    const feed = convertOdpt(POLES, PATTERNS, [
      timetable('a', 'SaturdayHoliday', ['08:00', '08:20']), timetable('b', 'Specific.X', ['09:00', '09:20']),
    ])
    expect(feed.trips.map((t) => [t.tripId, t.serviceId])).toEqual([['a', 'saturday_holiday']])
    expect(feed.services).toEqual([expect.objectContaining({ serviceId: 'saturday_holiday', friday: 0, saturday: 1, sunday: 1 })])
    expect(feed.skippedCalendars).toEqual({ 'odpt.Calendar:Specific.X': 1 })
  })

  it('識別子は、並び順や取り込まない便では変わらず、時刻か有効期間が変われば変わること', () => {
    const END = '20281231'
    const [a, b] = [timetable('a', 'Weekday', ['08:00', '08:20']), timetable('b', 'Weekday', ['09:00', '09:20'])]
    const hash = feedHash(convertOdpt(POLES, PATTERNS, [a, b]), END)
    expect(feedHash(convertOdpt(POLES.toReversed(), PATTERNS, [b, a]), END)).toBe(hash)
    expect(feedHash(convertOdpt(POLES, PATTERNS, [a, b, timetable('c', 'Specific.X', ['10:00'])]), END)).toBe(hash)
    expect(feedHash(convertOdpt(POLES, PATTERNS, [a, b]), '20291231')).not.toBe(hash)
    expect(feedHash(convertOdpt(POLES, PATTERNS, [a, timetable('b', 'Weekday', ['09:00', '09:21'])]), END)).not.toBe(hash)
  })
})

describe('importOdpt', () => {
  let dir: string

  beforeAll(async () => {
    dir = mkdtempSync(path.join(tmpdir(), 'shibasu-odpt-'))
    process.env.TURSO_DATABASE_URL = `file:${path.join(dir, 'test.db')}`
    vi.spyOn(console, 'log').mockImplementation(() => {})
    await migrate(getDb(), { migrationsFolder: path.resolve(__dirname, '../../../drizzle/migrations') })
  })

  afterAll(() => {
    vi.restoreAllMocks()
    getDb().$client.close()
    rmSync(dir, { recursive: true, force: true })
  })

  it('staging として取り込み、有効にした後に同じ内容なら更新なしと判定すること', async () => {
    const feed = convertOdpt(POLES, PATTERNS, [
      timetable('a', 'Weekday', ['08:00', '08:20']), timetable('b', 'Holiday', ['09:00', '09:20']),
    ])
    const { hasUpdate, sourceHash } = await checkOdptUpdate(feed)
    expect(hasUpdate).toBe(true)
    const versionId = await importOdpt(feed, sourceHash)

    const db = getDb()
    expect(await db.select().from(gtfsVersions)).toEqual([expect.objectContaining({ id: versionId, status: 'staging', sourceHash })])
    expect(await db.select().from(busStops)).toHaveLength(2)
    expect(await db.select().from(busRoutes)).toEqual([expect.objectContaining({ routeShortName: '浜1' })])
    expect(await db.select().from(busTrips)).toEqual([
      expect.objectContaining({ tripId: 'a', serviceId: 'weekday', tripHeadsign: '梅の木', directionId: 1 }),
      expect.objectContaining({ tripId: 'b', serviceId: 'holiday' }),
    ])
    expect(await db.select().from(busStopTimes)).toHaveLength(4)
    expect((await db.select().from(gtfsCalendar)).map((c) => [c.serviceId, c.monday, c.saturday, c.sunday]))
      .toEqual([['weekday', 1, 0, 0], ['holiday', 0, 0, 1]])

    await db.update(gtfsVersions).set({ status: 'active' })
    expect((await checkOdptUpdate(feed)).hasUpdate).toBe(false)
  })
})
