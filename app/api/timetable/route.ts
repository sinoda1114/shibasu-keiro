import { NextRequest, NextResponse } from 'next/server'
import { and, eq, exists, gt, gte, inArray, isNotNull, or, sql } from 'drizzle-orm'
import { alias } from 'drizzle-orm/sqlite-core'
import { getDb } from '@/lib/db/client'
import { busStops, busStopTimes, busTrips } from '@/lib/db/schema'
import {
  getActiveVersionId,
  isCalendarExpired,
  loadServiceCalendar,
  resolveServiceIds,
} from '@/lib/gtfs/service-resolver'
import { DAY_SECONDS } from '@/lib/gtfs/direct-trips'
import { formatJstYYYYMMDD, isYYYYMMDD, previousDate } from '@/lib/jst'
import { dataUnavailableResponse, EXPIRED_VERSION_ERROR } from '@/app/api/routes/provider-results'

export interface TimetableDirection {
  headsign: string
  entries: { hour: number; minutes: number[] }[]
  lastDeparture: { hour: number; minute: number }
}

export async function GET(req: NextRequest) {
  const { searchParams } = req.nextUrl
  const stopName = searchParams.get('stopName')?.trim()
  // 検索（/api/routes/direct）と同じく日付で運行日を引き、calendar_dates の例外（祝日・年末年始の運休や臨時便）を反映する
  const dateParam = searchParams.get('date')
  const dateStr = dateParam ?? formatJstYYYYMMDD()
  // 0 時を過ぎてから今日の時刻表を開いたとき、前日の運行日の 24 時以降の便も 0 時台などとして含める（#158）
  const withPreviousLateNight = searchParams.get('lateNight') === '1'
  // 日付なしの URL は日付が変わると別の時刻表を指すので、CDN に残さない
  const cacheControl = dateParam === null ? 'no-store' : 's-maxage=3600, stale-while-revalidate=86400'
  const providerId = searchParams.get('provider') ?? 'nagoya_city_bus'

  if (!stopName) {
    return NextResponse.json({ success: false, error: 'stopName は必須です' }, { status: 400 })
  }
  // 存在しない日付を曜日の計算で別の日に読み替えて黙って返さない
  if (!isYYYYMMDD(dateStr)) {
    return NextResponse.json({ success: false, error: 'date は YYYYMMDD 形式の実在する日付で指定してください' }, { status: 400 })
  }

  const versionId = await getActiveVersionId(providerId)
  if (!versionId) {
    return NextResponse.json(
      { success: false, error: 'データが利用できません。インポートをお待ちください。' },
      { status: 503 }
    )
  }

  const [stops, calendar] = await Promise.all([
    getDb()
      .select({ stopId: busStops.stopId })
      .from(busStops)
      .where(and(eq(busStops.providerId, providerId), eq(busStops.gtfsVersionId, versionId), eq(busStops.stopName, stopName))),
    loadServiceCalendar(providerId, versionId),
  ])

  if (stops.length === 0) {
    return NextResponse.json({ success: false, error: 'バス停が見つかりません' }, { status: 404 })
  }
  const expired = isCalendarExpired(calendar, dateStr)
  if (expired) console.error(`[api/timetable] GTFS の有効期間が切れています: ${providerId}`)
  const serviceIds = resolveServiceIds(calendar, dateStr)
  const previousServiceIds = withPreviousLateNight ? resolveServiceIds(calendar, previousDate(dateStr)) : []
  if (serviceIds.length + previousServiceIds.length === 0) {
    if (expired) return dataUnavailableResponse(EXPIRED_VERSION_ERROR)
    return NextResponse.json({ success: true, data: [] }, { headers: { 'Cache-Control': cacheControl } })
  }

  const stopIds = stops.map((s) => s.stopId)
  const laterStop = alias(busStopTimes, 'later_stop')

  const rows = await getDb()
    .select({
      headsign: busTrips.tripHeadsign,
      serviceId: busTrips.serviceId,
      departureTimeSeconds: busStopTimes.departureTimeSeconds,
    })
    .from(busStopTimes)
    .innerJoin(
      busTrips,
      and(
        eq(busStopTimes.tripId, busTrips.tripId),
        eq(busStopTimes.providerId, busTrips.providerId),
        eq(busStopTimes.gtfsVersionId, busTrips.gtfsVersionId)
      )
    )
    .where(
      and(
        eq(busStopTimes.providerId, providerId),
        eq(busStopTimes.gtfsVersionId, versionId),
        inArray(busStopTimes.stopId, stopIds),
        or(
          inArray(busTrips.serviceId, serviceIds),
          and(inArray(busTrips.serviceId, previousServiceIds), gte(busStopTimes.departureTimeSeconds, DAY_SECONDS))
        ),
        isNotNull(busStopTimes.departureTimeSeconds),
        // GTFS は終点にも発車時刻を持つ。この停留所で終わる便には乗れないので出さない
        exists(
          getDb()
            .select({ one: sql`1` })
            .from(laterStop)
            .where(
              and(
                eq(laterStop.providerId, busStopTimes.providerId),
                eq(laterStop.tripId, busStopTimes.tripId),
                eq(laterStop.gtfsVersionId, busStopTimes.gtfsVersionId),
                gt(laterStop.stopSequence, busStopTimes.stopSequence)
              )
            )
        )
      )
    )
    .orderBy(busStopTimes.departureTimeSeconds)

  // 期間の最終日の深夜便は翌日の 0 時台に走るので、それがあれば期限切れでも返す
  if (expired && rows.length === 0) return dataUnavailableResponse(EXPIRED_VERSION_ERROR)

  // headsign ごとにグループ化して時刻表を構築
  const byHeadsign = new Map<string, Set<number>>()
  for (const row of rows) {
    const key = row.headsign ?? '（方面不明）'
    if (!byHeadsign.has(key)) byHeadsign.set(key, new Set())
    const seconds = row.departureTimeSeconds!
    if (serviceIds.includes(row.serviceId)) byHeadsign.get(key)!.add(seconds)
    if (previousServiceIds.includes(row.serviceId) && seconds >= DAY_SECONDS) byHeadsign.get(key)!.add(seconds - DAY_SECONDS)
  }

  const data: TimetableDirection[] = Array.from(byHeadsign.entries()).map(([headsign, secondsSet]) => {
    const sorted = [...secondsSet].sort((a, b) => a - b)

    const hourMap = new Map<number, number[]>()
    for (const s of sorted) {
      const h = Math.floor(s / 3600)
      const m = Math.floor((s % 3600) / 60)
      if (!hourMap.has(h)) hourMap.set(h, [])
      hourMap.get(h)!.push(m)
    }

    const entries = Array.from(hourMap.entries())
      .sort((a, b) => a[0] - b[0])
      .map(([hour, minutes]) => ({ hour, minutes }))

    const lastSeconds = sorted.at(-1) ?? 0
    const lastH = Math.floor(lastSeconds / 3600)
    const lastM = Math.floor((lastSeconds % 3600) / 60)

    return { headsign, entries, lastDeparture: { hour: lastH, minute: lastM } }
  })

  return NextResponse.json({ success: true, data, expired }, {
    headers: { 'Cache-Control': expired ? 'no-store' : cacheControl },
  })
}
