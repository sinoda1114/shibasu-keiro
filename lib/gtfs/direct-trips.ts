import { and, eq, gte, inArray, isNotNull, lt, or } from 'drizzle-orm'
import { alias } from 'drizzle-orm/sqlite-core'
import { getDb } from '../db/client'
import { busRoutes, busStopTimes, busTrips } from '../db/schema'
import { previousDate } from '../jst'
import { resolveServiceIds, type ServiceCalendar } from './service-resolver'

export const DAY_SECONDS = 24 * 60 * 60

export interface DirectTrip {
  tripId: string
  routeId: string
  headsign: string | null
  fromStopName: string
  /** 検索した日の 0 時からの秒数 */
  departureSeconds: number
  arrivalSeconds: number
}

// 循環路線など同じ停留所を 2 度通る便は、発着の組み合わせが複数できる。
// 後から乗れて先に着く組み合わせが別にあるもの（1 周余計に乗るなど）は除く
function dropDetours(trips: DirectTrip[]): DirectTrip[] {
  const byTrip = Map.groupBy(trips, (t) => JSON.stringify([t.tripId, t.fromStopName]))
  return [...byTrip.values()].flatMap((rides) => {
    const kept: DirectTrip[] = []
    // 出発の遅い順（同時刻なら到着の早い順）に見て、到着がそれまでより早くなるものだけ残す
    for (const ride of rides.toSorted((a, b) => b.departureSeconds - a.departureSeconds || a.arrivalSeconds - b.arrivalSeconds)) {
      const earliest = kept.at(-1)
      if (!earliest || ride.arrivalSeconds < earliest.arrivalSeconds) kept.push(ride)
    }
    return kept
  })
}

/**
 * dateStr の 0 時以降に乗れる直通便を出発順に返す。
 * GTFS は深夜便を前日の運行日の 24 時以降（25:30 など）で持つので、前日の深夜便も当日の時刻に直して含める（#158）。
 */
export async function findDirectTrips(
  { providerId, versionId, calendar, dateStr, fromStops, toStopIds }: {
    providerId: string
    versionId: string
    calendar: ServiceCalendar
    dateStr: string
    fromStops: { stopId: string; stopName: string }[]
    toStopIds: string[]
  }
): Promise<DirectTrip[]> {
  const todayIds = resolveServiceIds(calendar, dateStr)
  const previousIds = resolveServiceIds(calendar, previousDate(dateStr))
  if (todayIds.length + previousIds.length === 0 || fromStops.length === 0 || toStopIds.length === 0) return []

  const fromSt = alias(busStopTimes, 'from_st')
  const toSt = alias(busStopTimes, 'to_st')

  const rows = await getDb()
    .select({
      tripId: fromSt.tripId,
      fromStopId: fromSt.stopId,
      serviceId: busTrips.serviceId,
      routeId: busTrips.routeId,
      routeShortName: busRoutes.routeShortName,
      headsign: busTrips.tripHeadsign,
      depSec: fromSt.departureTimeSeconds,
      arrSec: toSt.arrivalTimeSeconds,
    })
    .from(fromSt)
    .innerJoin(
      toSt,
      and(
        eq(fromSt.tripId, toSt.tripId),
        eq(fromSt.providerId, toSt.providerId),
        eq(fromSt.gtfsVersionId, toSt.gtfsVersionId),
        lt(fromSt.stopSequence, toSt.stopSequence)
      )
    )
    .innerJoin(
      busTrips,
      and(
        eq(fromSt.tripId, busTrips.tripId),
        eq(fromSt.providerId, busTrips.providerId),
        eq(fromSt.gtfsVersionId, busTrips.gtfsVersionId)
      )
    )
    .leftJoin(
      busRoutes,
      and(
        eq(busTrips.routeId, busRoutes.routeId),
        eq(busTrips.providerId, busRoutes.providerId),
        eq(busTrips.gtfsVersionId, busRoutes.gtfsVersionId)
      )
    )
    .where(
      and(
        eq(fromSt.providerId, providerId),
        eq(fromSt.gtfsVersionId, versionId),
        inArray(fromSt.stopId, fromStops.map((s) => s.stopId)),
        inArray(toSt.stopId, toStopIds),
        or(
          inArray(busTrips.serviceId, todayIds),
          and(inArray(busTrips.serviceId, previousIds), gte(fromSt.departureTimeSeconds, DAY_SECONDS))
        ),
        isNotNull(fromSt.departureTimeSeconds),
        isNotNull(toSt.arrivalTimeSeconds)
      )
    )

  const stopNames = new Map(fromStops.map((s) => [s.stopId, s.stopName]))
  const toTrips = (serviceIds: string[], offset: number) =>
    dropDetours(
      rows
        .filter((r) => serviceIds.includes(r.serviceId) && r.depSec! >= offset)
        .map((r) => ({
          tripId: r.tripId,
          routeId: r.routeShortName ?? r.routeId,
          headsign: r.headsign,
          fromStopName: stopNames.get(r.fromStopId)!,
          departureSeconds: r.depSec! - offset,
          arrivalSeconds: r.arrSec! - offset,
        }))
    )

  return [...toTrips(previousIds, DAY_SECONDS), ...toTrips(todayIds, 0)]
    .sort((a, b) => a.departureSeconds - b.departureSeconds)
}
