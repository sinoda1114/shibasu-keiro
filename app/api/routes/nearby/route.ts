import { NextRequest, NextResponse } from 'next/server'
import { and, between, eq } from 'drizzle-orm'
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

export interface NearbyTrip {
  tripId: string
  routeId: string
  headsign: string | null
  departureTime: string
  arrivalTime: string
  departureSeconds: number
  arrivalSeconds: number
  providerId: string
  providerDisplayName: string
}

export interface NearbyStop {
  stopName: string
  distanceM: number
  trips: NearbyTrip[]
}

export interface NearbyRouteResponse {
  success: boolean
  data: NearbyStop[]
  date: string
  /** 有効な GTFS の版が無く、検索できなかった事業者の ID。欠けが無ければ空配列 */
  missingProviders: string[]
  /** GTFS の有効期間が検索日より前に終わっていて、検索できなかった事業者の ID */
  expiredProviders: string[]
}

// 500m の緯度・経度オフセット（概算）
const LAT_DELTA = 500 / 111000       // ≒ 0.0045°
const LON_DELTA = 500 / 91000        // ≒ 0.0055°（北緯35°付近）

function haversineM(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371000
  const dLat = ((lat2 - lat1) * Math.PI) / 180
  const dLon = ((lon2 - lon1) * Math.PI) / 180
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLon / 2) ** 2
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a))
}

async function queryOneProvider(
  providerId: string,
  lat: number,
  lon: number,
  toName: string,
  dateStr: string
): Promise<ProviderResult<NearbyStop[]>> {
  const versionId = await getActiveVersionId(providerId)
  if (!versionId) return { status: 'missing' }

  const [calendar, boxStops, toStops] = await Promise.all([
    loadServiceCalendar(providerId, versionId),
    getDb()
      .select({
        stopId: busStops.stopId,
        stopName: busStops.stopName,
        stopLat: busStops.stopLat,
        stopLon: busStops.stopLon,
      })
      .from(busStops)
      .where(
        and(
          eq(busStops.providerId, providerId),
          eq(busStops.gtfsVersionId, versionId),
          between(busStops.stopLat, lat - LAT_DELTA, lat + LAT_DELTA),
          between(busStops.stopLon, lon - LON_DELTA, lon + LON_DELTA)
        )
      ),
    getDb()
      .select({ stopId: busStops.stopId })
      .from(busStops)
      .where(
        and(
          eq(busStops.providerId, providerId),
          eq(busStops.gtfsVersionId, versionId),
          eq(busStops.stopName, toName)
        )
      ),
  ])
  if (isCalendarExpired(calendar, dateStr)) return { status: 'expired' }

  const nearbyStops = boxStops
    .map((s) => ({ ...s, distanceM: haversineM(lat, lon, s.stopLat!, s.stopLon!) }))
    .filter((s) => s.distanceM <= 500)

  const trips = await findDirectTrips({
    providerId,
    versionId,
    calendar,
    dateStr,
    fromStops: nearbyStops,
    toStopIds: toStops.map((s) => s.stopId),
  })

  const providerDisplayName = providerIdToDisplayName(providerId)
  const tripsByStopName = Map.groupBy(trips, (t) => t.fromStopName)

  return {
    status: 'ok',
    value: [...tripsByStopName].map(([stopName, stopTrips]) => ({
      stopName,
      // 同じ名前ののりばのうち、いちばん近いものまでの距離
      distanceM: Math.round(Math.min(...nearbyStops.filter((s) => s.stopName === stopName).map((s) => s.distanceM))),
      trips: stopTrips.map((t) => ({
        tripId: t.tripId,
        routeId: t.routeId,
        headsign: t.headsign,
        departureTime: secondsToHHMM(t.departureSeconds),
        arrivalTime: secondsToHHMM(t.arrivalSeconds),
        departureSeconds: t.departureSeconds,
        arrivalSeconds: t.arrivalSeconds,
        providerId,
        providerDisplayName,
      })),
    })),
  }
}

export async function GET(req: NextRequest) {
  const { searchParams } = req.nextUrl
  const latStr = searchParams.get('lat')
  const lonStr = searchParams.get('lon')
  const toName = searchParams.get('to')?.trim()
  const dateStr = searchParams.get('date') ?? formatJstYYYYMMDD()
  const areaId = searchParams.get('area') ?? 'nagoya'

  if (!latStr || !lonStr || !toName) {
    return NextResponse.json(
      { success: false, error: 'lat・lon・to は必須です' },
      { status: 400 }
    )
  }

  const lat = Number(latStr)
  const lon = Number(lonStr)
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
    return NextResponse.json(
      { success: false, error: 'lat・lon は数値で指定してください' },
      { status: 400 }
    )
  }

  if (!isYYYYMMDD(dateStr)) {
    return NextResponse.json(
      { success: false, error: 'date は YYYYMMDD 形式の実在する日付で指定してください' },
      { status: 400 }
    )
  }

  const area = getAreaConfig(areaId)
  const outcome = collectProviderResults(
    'api/routes/nearby',
    area.providerIds,
    await Promise.all(area.providerIds.map((pid) => queryOneProvider(pid, lat, lon, toName, dateStr)))
  )
  if (!outcome.ok) return outcome.response

  // 全プロバイダーの NearbyStop をマージ: 同stopName は distanceM が小さい方を代表に
  const merged = new Map<string, NearbyStop>()
  for (const stops of outcome.results) {
    for (const stop of stops) {
      const existing = merged.get(stop.stopName)
      if (!existing) {
        merged.set(stop.stopName, { ...stop })
      } else {
        if (stop.distanceM < existing.distanceM) {
          existing.distanceM = stop.distanceM
        }
        existing.trips = [...existing.trips, ...stop.trips]
        existing.trips.sort((a, b) => a.departureSeconds - b.departureSeconds)
      }
    }
  }

  const data = Array.from(merged.values()).sort((a, b) => a.distanceM - b.distanceM)

  const { missingProviders, expiredProviders } = outcome
  const body: NearbyRouteResponse = { success: true, data, date: dateStr, missingProviders, expiredProviders }
  return NextResponse.json(body)
}
