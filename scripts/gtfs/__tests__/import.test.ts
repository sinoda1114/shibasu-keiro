// @vitest-environment node
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { migrate } from 'drizzle-orm/libsql/migrator'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { getDb } from '../../../lib/db/client'
import {
  busRoutes, busStopTimes, busStops, busTrips, gtfsCalendar, gtfsCalendarDates, gtfsImportJobs, gtfsVersions, providers,
} from '../../../lib/db/schema'
import { batchInsert } from '../batch-insert'
import { importGtfs, type GtfsProviderConfig } from '../import'

const config: GtfsProviderConfig = {
  providerId: 'test_bus',
  displayName: 'テストバス',
  areaName: 'テスト市',
  sourceUrl: 'https://example.com/gtfs.zip?acl:consumerKey=SECRET',
}

const FEED = {
  'stops.txt': 'stop_id,stop_name,stop_lat,stop_lon\nA,栄,35.1,136.9\nB,大曽根,,\n',
  'routes.txt': 'route_id,route_short_name,route_long_name\nR1,栄11,\n',
  'trips.txt': 'route_id,service_id,trip_id,trip_headsign,direction_id\nR1,WD,T1,大曽根,0\n',
  'stop_times.txt': 'trip_id,arrival_time,departure_time,stop_id,stop_sequence\nT1,25:30:00,25:30:00,A,1\nT1,25:45:30,,B,2\n',
  'calendar.txt': 'service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date\nWD,1,1,1,1,1,0,0,20260101,20261231\n',
  'calendar_dates.txt': 'service_id,date,exception_type\nWD,20260101,2\n',
}

let dir: string
let feedDir: string

function writeFeed(files: Partial<typeof FEED>) {
  rmSync(feedDir, { recursive: true, force: true })
  mkdirSync(feedDir)
  for (const [name, content] of Object.entries(files)) writeFileSync(path.join(feedDir, name), content)
}

beforeAll(async () => {
  dir = mkdtempSync(path.join(tmpdir(), 'shibasu-import-'))
  feedDir = path.join(dir, 'feed')
  process.env.TURSO_DATABASE_URL = `file:${path.join(dir, 'test.db')}`
  await migrate(getDb(), { migrationsFolder: path.resolve(__dirname, '../../../drizzle/migrations') })
})

beforeEach(async () => {
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(process.stdout, 'write').mockReturnValue(true)
  for (const table of [busStopTimes, busTrips, busRoutes, busStops, gtfsCalendar, gtfsCalendarDates, gtfsImportJobs, gtfsVersions, providers]) {
    await getDb().delete(table)
  }
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})

afterAll(() => {
  getDb().$client.close()
  rmSync(dir, { recursive: true, force: true })
})

describe('importGtfs', () => {
  it('フィードを staging の版として取り込むこと（24 時以降の時刻は秒数にし、空の値は null にする）', async () => {
    writeFeed(FEED)
    const versionId = await importGtfs(feedDir, 'v1', config, 'hash')

    const db = getDb()
    expect(await db.select().from(gtfsVersions)).toEqual([
      expect.objectContaining({ id: versionId, status: 'staging', sourceHash: 'hash' }),
    ])
    expect(await db.select().from(busStops)).toEqual([
      expect.objectContaining({ gtfsVersionId: versionId, stopId: 'A', stopName: '栄', stopLat: 35.1 }),
      expect.objectContaining({ stopId: 'B', stopLat: null, stopLon: null }),
    ])
    expect(await db.select().from(busStopTimes)).toEqual([
      expect.objectContaining({ stopId: 'A', departureTimeSeconds: 91800, stopSequence: 1 }),
      expect.objectContaining({ stopId: 'B', arrivalTimeSeconds: 92730, departureTimeSeconds: null }),
    ])
    expect(await db.select().from(gtfsCalendar)).toEqual([expect.objectContaining({ monday: 1, sunday: 0, endDate: '20261231' })])
    expect(await db.select().from(gtfsImportJobs)).toEqual([expect.objectContaining({ status: 'completed' })])
  })

  it('取得元の URL は、API キーを除いて保存すること', async () => {
    writeFeed(FEED)
    await importGtfs(feedDir, 'v1', config)
    const [version] = await getDb().select().from(gtfsVersions)
    expect(version.sourceUrl).toBe('https://example.com/gtfs.zip')
  })

  it('途中で失敗したら、書き込んだ版を残さず、ジョブに失敗を記録すること', async () => {
    writeFeed({ ...FEED, 'calendar.txt': 'service_id,monday\n"壊れた行' })
    await expect(importGtfs(feedDir, 'v1', config)).rejects.toThrow()
    expect(await getDb().select().from(gtfsVersions)).toEqual([])
    expect(await getDb().select().from(busStopTimes)).toEqual([])
    expect(await getDb().select().from(gtfsImportJobs)).toEqual([expect.objectContaining({ status: 'failed' })])
  })
})

describe('batchInsert', () => {
  it('書き込みに成功したのに応答が失われても、再試行で重複の失敗にせず続けること', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout'] })
    const client = getDb().$client
    const execute = client.execute.bind(client)
    let calls = 0
    vi.spyOn(client, 'execute').mockImplementation(async (...args: Parameters<typeof execute>) => {
      const result = await execute(...args)
      if (calls++ === 0) throw new Error('502 Bad Gateway')
      return result
    })
    const rows = ['A', 'B', 'C'].map((id) => ({ id, providerId: 'p', gtfsVersionId: 'v', stopId: id, stopName: id, createdAt: 'x' }))

    const done = batchInsert(busStops, rows, 2)
    await vi.waitFor(() => expect(vi.getTimerCount()).toBe(1), { interval: 5 })
    await vi.runAllTimersAsync()
    await done

    expect(calls).toBe(3)
    vi.restoreAllMocks()
    expect((await getDb().select().from(busStops)).map((r) => r.id)).toEqual(['A', 'B', 'C'])
  })
})
