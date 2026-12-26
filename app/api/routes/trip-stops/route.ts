import { NextRequest, NextResponse } from 'next/server'
import { and, eq } from 'drizzle-orm'
import { getDb } from '@/lib/db/client'
import { busStops, busStopTimes } from '@/lib/db/schema'
import {
  getActiveVersionId,
  secondsToHHMM,
} from '@/lib/gtfs/service-resolver'
import { DAY_SECONDS } from '@/lib/gtfs/direct-trips'

export interface TripStop {
  stopName: string
  arrivalTimeSeconds: number | null
  departureTimeSeconds: number | null
  arrivalTime: string | null
  departureTime: string | null
  stopSequence: number
}

export async function GET(req: NextRequest) {
  const { searchParams } = req.nextUrl
  const tripId = searchParams.get('tripId')?.trim()
  const fromName = searchParams.get('from')?.trim()
  const toName = searchParams.get('to')?.trim()
  const providerId = searchParams.get('provider') ?? 'nagoya_city_bus'
  // 検索結果の出発時刻（検索した日の 0 時からの秒数）
  const depParam = searchParams.get('dep')

  if (depParam !== null && !/^\d+$/.test(depParam)) {
    return NextResponse.json(
      { success: false, error: 'dep は秒数で指定してください' },
      { status: 400 }
    )
  }

  if (!tripId || !fromName || !toName) {
    return NextResponse.json(
      { success: false, error: 'tripId, from, to は必須です' },
      { status: 400 }
    )
  }

  const versionId = await getActiveVersionId(providerId)
  if (!versionId) {
    return NextResponse.json(
      { success: false, error: 'データが利用できません' },
      { status: 503 }
    )
  }

  const rows = await getDb()
    .select({
      stopName: busStops.stopName,
      arrivalTimeSeconds: busStopTimes.arrivalTimeSeconds,
      departureTimeSeconds: busStopTimes.departureTimeSeconds,
      stopSequence: busStopTimes.stopSequence,
    })
    .from(busStopTimes)
    .innerJoin(
      busStops,
      and(
        eq(busStopTimes.stopId, busStops.stopId),
        eq(busStopTimes.providerId, busStops.providerId),
        eq(busStopTimes.gtfsVersionId, busStops.gtfsVersionId)
      )
    )
    .where(
      and(
        eq(busStopTimes.providerId, providerId),
        eq(busStopTimes.gtfsVersionId, versionId),
        eq(busStopTimes.tripId, tripId)
      )
    )
    .orderBy(busStopTimes.stopSequence)

  // 前日の深夜便は検索結果では当日の時刻（0:30 など）に直されているので、24 時間後の時刻でも探す
  const dep = depParam === null ? null : Number(depParam)
  const departsAt = (seconds: number) =>
    rows.findIndex((r) => r.stopName === fromName && r.departureTimeSeconds === seconds)
  let offset = 0
  let fromIdx: number
  if (dep === null) {
    fromIdx = rows.findIndex((r) => r.stopName === fromName)
  } else {
    fromIdx = departsAt(dep)
    if (fromIdx < 0) {
      fromIdx = departsAt(dep + DAY_SECONDS)
      offset = DAY_SECONDS
    }
  }
  // 検索（findDirectTrips）と同じく、到着時刻の無い通過は降車地点にしない
  const toIdx = rows.findIndex((r, i) => i > fromIdx && r.stopName === toName && r.arrivalTimeSeconds !== null)

  if (fromIdx < 0 || toIdx < 0) {
    return NextResponse.json({ success: true, data: [] })
  }

  const data: TripStop[] = rows.slice(fromIdx, toIdx + 1).map((r) => {
    const arrival = r.arrivalTimeSeconds === null ? null : r.arrivalTimeSeconds - offset
    const departure = r.departureTimeSeconds === null ? null : r.departureTimeSeconds - offset
    return {
      stopName: r.stopName,
      arrivalTimeSeconds: arrival,
      departureTimeSeconds: departure,
      arrivalTime: arrival === null ? null : secondsToHHMM(arrival),
      departureTime: departure === null ? null : secondsToHHMM(departure),
      stopSequence: r.stopSequence,
    }
  })

  return NextResponse.json({ success: true, data }, {
    headers: { 'Cache-Control': 's-maxage=3600, stale-while-revalidate=86400' },
  })
}
