import { and, desc, eq, inArray } from 'drizzle-orm'
import { getDb } from '../../lib/db/client'
import {
  providers,
  gtfsVersions,
  gtfsImportJobs,
  busStops,
  busRoutes,
  busTrips,
  busStopTimes,
  gtfsCalendar,
} from '../../lib/db/schema'
import { batchInsert } from '../gtfs/batch-insert'
import { generateId } from '../gtfs/utils'
import { convertOdpt, feedHash, type OdptFeed } from './convert'
import { fetchBusstopPoles, fetchBusroutePatterns, fetchBusTimetables } from './fetch'

const PROVIDER_ID = 'sotetsu_bus'
const DISPLAY_NAME = '相鉄バス'
const AREA_NAME = '横浜市'
const SOURCE_URL = 'https://ckan.odpt.org/organization/sotetsu_bus'

function calendarEndDate(): string {
  return `${new Date().getFullYear() + 2}1231`
}

/** ODPT の全データを読み、取り込める形にする。DB には書き込まない */
export async function fetchOdptFeed(consumerKey: string): Promise<OdptFeed> {
  const [poles, patterns] = await Promise.all([fetchBusstopPoles(consumerKey), fetchBusroutePatterns(consumerKey)])
  console.log(`  ${poles.length} stops, ${patterns.length} patterns fetched. Fetching timetables per pattern...`)
  const timetables = await fetchBusTimetables(consumerKey, patterns.map((p) => p['owl:sameAs']))
  const feed = convertOdpt(poles, patterns, timetables)
  console.log(`  ${timetables.length} timetables fetched (${feed.trips.length} trips, ${feed.stopTimes.length} stop_times)`)
  for (const [calendar, count] of Object.entries(feed.skippedCalendars)) {
    console.log(`::warning::相鉄バス: 曜日区分 ${calendar} の ${count} 便は、走る曜日が分からないため取り込んでいません`)
  }
  if (feed.stops.length === 0 || feed.trips.length === 0) throw new Error('ODPT のバス停か時刻表が空です。今の版を残します。')
  return feed
}

export async function checkOdptUpdate(feed: OdptFeed): Promise<{ hasUpdate: boolean; sourceHash: string }> {
  const newHash = feedHash(feed, calendarEndDate())

  const latest = await getDb()
    .select({ sourceHash: gtfsVersions.sourceHash })
    .from(gtfsVersions)
    .where(
      and(
        eq(gtfsVersions.providerId, PROVIDER_ID),
        inArray(gtfsVersions.status, ['active', 'archived'])
      )
    )
    .orderBy(desc(gtfsVersions.createdAt))
    .limit(1)

  const prevHash = latest[0]?.sourceHash ?? null
  return { hasUpdate: prevHash !== newHash, sourceHash: newHash }
}

export async function importOdpt(feed: OdptFeed, sourceHash: string): Promise<string> {
  const versionId = generateId()
  const jobId = generateId()
  const now = new Date().toISOString()
  const versionName = now.split('T')[0]

  // providers テーブルにプロバイダーが存在しなければ挿入
  const existing = await getDb()
    .select()
    .from(providers)
    .where(eq(providers.id, PROVIDER_ID))
    .limit(1)
  if (existing.length === 0) {
    await getDb().insert(providers).values({
      id: PROVIDER_ID,
      name: PROVIDER_ID,
      displayName: DISPLAY_NAME,
      areaName: AREA_NAME,
      gtfsSourceUrl: SOURCE_URL,
      isActive: 1,
      createdAt: now,
      updatedAt: now,
    })
    console.log(`Inserted provider: ${PROVIDER_ID}`)
  }

  await getDb().insert(gtfsImportJobs).values({
    id: jobId,
    providerId: PROVIDER_ID,
    gtfsVersionId: versionId,
    status: 'running',
    startedAt: now,
    sourceUrl: SOURCE_URL,
    createdAt: now,
  })

  try {
    await getDb().insert(gtfsVersions).values({
      id: versionId,
      providerId: PROVIDER_ID,
      versionName,
      sourceUrl: SOURCE_URL,
      sourceHash,
      status: 'staging',
      createdAt: now,
    })

    const base = { providerId: PROVIDER_ID, gtfsVersionId: versionId }
    await batchInsert(busStops, feed.stops.map((row) => ({ id: generateId(), ...base, ...row, createdAt: now })))
    console.log(`  ✓ ${feed.stops.length} stops`)
    await batchInsert(busRoutes, feed.routes.map((row) => ({ id: generateId(), ...base, ...row, createdAt: now })))
    console.log(`  ✓ ${feed.routes.length} routes`)
    await batchInsert(busTrips, feed.trips.map((row) => ({ id: generateId(), ...base, ...row, createdAt: now })))
    console.log(`  ✓ ${feed.trips.length} trips`)
    await batchInsert(busStopTimes, feed.stopTimes.map((row) => ({ id: generateId(), ...base, ...row, createdAt: now })))
    console.log(`  ✓ ${feed.stopTimes.length} stop_times`)

    const startDate = now.split('T')[0].replace(/-/g, '')
    const endDate = calendarEndDate()
    await batchInsert(gtfsCalendar, feed.services.map((row) => ({ id: generateId(), ...base, ...row, startDate, endDate })))
    console.log(`  ✓ ${feed.services.length} calendar entries`)

    await getDb()
      .update(gtfsImportJobs)
      .set({ status: 'completed', finishedAt: new Date().toISOString() })
      .where(eq(gtfsImportJobs.id, jobId))

    console.log('\n✓ Import completed (staging). Ready to activate.')
    return versionId
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    await getDb()
      .update(gtfsImportJobs)
      .set({ status: 'failed', finishedAt: new Date().toISOString(), errorMessage: msg })
      .where(eq(gtfsImportJobs.id, jobId))

    try {
      await getDb().delete(busStopTimes).where(eq(busStopTimes.gtfsVersionId, versionId))
      await getDb().delete(busTrips).where(eq(busTrips.gtfsVersionId, versionId))
      await getDb().delete(busRoutes).where(eq(busRoutes.gtfsVersionId, versionId))
      await getDb().delete(busStops).where(eq(busStops.gtfsVersionId, versionId))
      await getDb().delete(gtfsCalendar).where(eq(gtfsCalendar.gtfsVersionId, versionId))
      await getDb().delete(gtfsVersions).where(eq(gtfsVersions.id, versionId))
    } catch (cleanupErr) {
      console.error('クリーンアップ中にエラーが発生しました:', cleanupErr)
    }

    throw err
  }
}
