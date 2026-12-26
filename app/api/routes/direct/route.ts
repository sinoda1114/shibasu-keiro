import { NextRequest, NextResponse } from 'next/server'
import { and, eq, inArray } from 'drizzle-orm'
import { getDb } from '@/lib/db/client'
import { busStops } from '@/lib/db/schema'
import {
  getActiveVersionId,
  isCalendarExpired,
  loadServiceCalendar,
  secondsToHHMM,
} from '@/lib/gtfs/service-resolver'
import { findDirectTrips } from '@/lib/gtfs/direct-trips'
import { getAreaConfig, providerIdToDisplayName } from '@/lib/providers/providers'
import { formatJstYYYYMMDD, isYYYYMMDD } from '@/lib/jst'
import { collectProviderResults, type ProviderResult } from '@/app/api/routes/provider-results'

export interface DirectRouteResult {
  tripId: string
  routeId: string
  headsign: string | null
  departureStopName: string
  arrivalStopName: string
  departureTime: string
  arrivalTime: string
  departureSeconds: number
  arrivalSeconds: number
  providerId: string
  providerDisplayName: string
}

export interface DirectRouteResponse {
  success: true
  data: DirectRouteResult[]
  date: string
  sotetsuStopsExist: boolean
  /** 有効な GTFS の版が無く、検索できなかった事業者の ID。欠けが無ければ空配列 */
  missingProviders: string[]
  /** GTFS の有効期間が検索日より前に終わっていて、検索できなかった事業者の ID */
  expiredProviders: string[]
}

async function queryOneProvider(
  providerId: string,
  fromName: string,
  toName: string,
  dateStr: string
): Promise<ProviderResult<DirectRouteResult[]>> {
  const versionId = await getActiveVersionId(providerId)
  if (!versionId) return { status: 'missing' }

  const [calendar, stops] = await Promise.all([
    loadServiceCalendar(providerId, versionId),
    getDb()
      .select({ stopId: busStops.stopId, stopName: busStops.stopName })
      .from(busStops)
      .where(and(
        eq(busStops.providerId, providerId),
        eq(busStops.gtfsVersionId, versionId),
        inArray(busStops.stopName, [fromName, toName])
      )),
  ])
  if (isCalendarExpired(calendar, dateStr)) return { status: 'expired' }

  const trips = await findDirectTrips({
    providerId,
    versionId,
    calendar,
    dateStr,
    fromStops: stops.filter((s) => s.stopName === fromName),
    toStopIds: stops.filter((s) => s.stopName === toName).map((s) => s.stopId),
  })

  const providerDisplayName = providerIdToDisplayName(providerId)
  return {
    status: 'ok',
    value: trips.map((t) => ({
      tripId: t.tripId,
      routeId: t.routeId,
      headsign: t.headsign,
      departureStopName: fromName,
      arrivalStopName: toName,
      departureTime: secondsToHHMM(t.departureSeconds),
      arrivalTime: secondsToHHMM(t.arrivalSeconds),
      departureSeconds: t.departureSeconds,
      arrivalSeconds: t.arrivalSeconds,
      providerId,
      providerDisplayName,
    })),
  }
}

async function checkSotetsuStopsExist(fromName: string, toName: string): Promise<boolean> {
  const versionId = await getActiveVersionId('sotetsu_bus')
  if (!versionId) return false
  const [fromStops, toStops] = await Promise.all([
    getDb().select({ stopId: busStops.stopId }).from(busStops)
      .where(and(eq(busStops.providerId, 'sotetsu_bus'), eq(busStops.gtfsVersionId, versionId), eq(busStops.stopName, fromName))),
    getDb().select({ stopId: busStops.stopId }).from(busStops)
      .where(and(eq(busStops.providerId, 'sotetsu_bus'), eq(busStops.gtfsVersionId, versionId), eq(busStops.stopName, toName))),
  ])
  return fromStops.length > 0 && toStops.length > 0
}

export async function GET(req: NextRequest) {
  const { searchParams } = req.nextUrl
  const fromName = searchParams.get('from')?.trim()
  const toName = searchParams.get('to')?.trim()
  const dateParam = searchParams.get('date')
  const dateStr = dateParam ?? formatJstYYYYMMDD()
  const areaId = searchParams.get('area') ?? 'nagoya'

  if (!fromName || !toName) {
    return NextResponse.json(
      { success: false, error: 'from と to は必須です' },
      { status: 400 }
    )
  }

  // 存在しない日付を曜日の計算で別の日に読み替えて黙って返さない（時刻表と同じ判定）
  if (!isYYYYMMDD(dateStr)) {
    return NextResponse.json(
      { success: false, error: 'date は YYYYMMDD 形式の実在する日付で指定してください' },
      { status: 400 }
    )
  }

  const area = getAreaConfig(areaId)
  const outcome = collectProviderResults(
    'api/routes/direct',
    area.providerIds,
    await Promise.all(area.providerIds.map((pid) => queryOneProvider(pid, fromName, toName, dateStr)))
  )
  if (!outcome.ok) return outcome.response

  const data = outcome.results
    .flat()
    .sort((a, b) => a.departureSeconds - b.departureSeconds)

  const { missingProviders, expiredProviders } = outcome
  const unavailable = [...missingProviders, ...expiredProviders]
  // データの無い相鉄バスは調べない（「バス停はあるが未収録」ではなく、事業者ごとの注意書きで伝える）
  const hasSotetsu = area.providerIds.includes('sotetsu_bus') && !unavailable.includes('sotetsu_bus')
  const sotetsuStopsExist = hasSotetsu && data.length === 0
    ? await checkSotetsuStopsExist(fromName, toName)
    : false

  // 一部の事業者が欠けた結果は、データが戻った後も CDN に残り続けないようキャッシュしない。
  // 日付なしの URL も、日付が変わると別の結果を指すので CDN に残さない
  const cacheControl = unavailable.length > 0 || dateParam === null
    ? 'no-store'
    : 's-maxage=3600, stale-while-revalidate=86400'
  const body: DirectRouteResponse = { success: true, data, date: dateStr, sotetsuStopsExist, missingProviders, expiredProviders }
  return NextResponse.json(body, {
    headers: { 'Cache-Control': cacheControl },
  })
}
