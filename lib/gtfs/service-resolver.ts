import { and, eq } from 'drizzle-orm'
import { getDb } from '../db/client'
import { gtfsVersions, gtfsCalendar, gtfsCalendarDates } from '../db/schema'
import { isJpHoliday } from '../jp-holidays'
import { PROVIDER_CONFIGS } from '../providers/providers'

const CACHE_TTL_MS = 5 * 60 * 1000 // 5分

interface CacheEntry<T> {
  value: T
  expiresAt: number
}

const versionCache = new Map<string, CacheEntry<string>>()
const calendarCache = new Map<string, CacheEntry<ServiceCalendar>>()

function pruneExpired<T>(cache: Map<string, CacheEntry<T>>): void {
  const now = Date.now()
  for (const [key, entry] of cache) {
    if (entry.expiresAt <= now) cache.delete(key)
  }
}

export async function getActiveVersionId(providerId: string): Promise<string | null> {
  const now = Date.now()
  const cached = versionCache.get(providerId)
  if (cached && cached.expiresAt > now) return cached.value

  const rows = await getDb()
    .select({ id: gtfsVersions.id })
    .from(gtfsVersions)
    .where(and(eq(gtfsVersions.providerId, providerId), eq(gtfsVersions.status, 'active')))
    .limit(1)
  const value = rows[0]?.id ?? null

  // 版が無い（インポートの障害）結果はキャッシュしない。キャッシュすると復旧後も最長 TTL の間 503 が続く
  if (value === null) return null

  pruneExpired(versionCache)
  versionCache.set(providerId, { value, expiresAt: now + CACHE_TTL_MS })
  return value
}

// 相鉄バス（ODPT から合成）は平日・土曜・休日の 3 種の calendar だけで、祝日の例外を持たない。
// データの形から推測せず、事業者の定義で決める（無関係な例外が 1 行入っても判定が変わらないように）
function holidaysInCalendarDates(providerId: string): boolean {
  return PROVIDER_CONFIGS.find((p) => p.id === providerId)?.holidaysInCalendarDates ?? true
}

function isHolidayDate(dateStr: string): boolean {
  return isJpHoliday(Number(dateStr.slice(0, 4)), Number(dateStr.slice(4, 6)), Number(dateStr.slice(6, 8)))
}

const SERVICE_ADDED = 1
const SERVICE_REMOVED = 2

type CalendarRow = Pick<typeof gtfsCalendar.$inferSelect, 'serviceId' | 'startDate' | 'endDate' | DowColumn>
type CalendarException = Pick<typeof gtfsCalendarDates.$inferSelect, 'serviceId' | 'date' | 'exceptionType'>

/** 1 つの版の運行カレンダー全体 */
export interface ServiceCalendar {
  providerId: string
  calendars: CalendarRow[]
  exceptions: CalendarException[]
}

/** 版の運行カレンダーをまとめて読む。版は取り込み後に変わらないのでキャッシュし、日付ごとの判定は DB を引かずに行う */
export async function loadServiceCalendar(providerId: string, gtfsVersionId: string): Promise<ServiceCalendar> {
  const now = Date.now()
  const cached = calendarCache.get(gtfsVersionId)
  if (cached && cached.expiresAt > now) return cached.value

  const [calendars, exceptions] = await Promise.all([
    getDb()
      .select({
        serviceId: gtfsCalendar.serviceId,
        startDate: gtfsCalendar.startDate,
        endDate: gtfsCalendar.endDate,
        monday: gtfsCalendar.monday,
        tuesday: gtfsCalendar.tuesday,
        wednesday: gtfsCalendar.wednesday,
        thursday: gtfsCalendar.thursday,
        friday: gtfsCalendar.friday,
        saturday: gtfsCalendar.saturday,
        sunday: gtfsCalendar.sunday,
      })
      .from(gtfsCalendar)
      .where(and(eq(gtfsCalendar.providerId, providerId), eq(gtfsCalendar.gtfsVersionId, gtfsVersionId))),
    getDb()
      .select({
        serviceId: gtfsCalendarDates.serviceId,
        date: gtfsCalendarDates.date,
        exceptionType: gtfsCalendarDates.exceptionType,
      })
      .from(gtfsCalendarDates)
      .where(and(eq(gtfsCalendarDates.providerId, providerId), eq(gtfsCalendarDates.gtfsVersionId, gtfsVersionId))),
  ])

  const value = { providerId, calendars, exceptions }
  pruneExpired(calendarCache)
  calendarCache.set(gtfsVersionId, { value, expiresAt: now + CACHE_TTL_MS })
  return value
}

function latest(dates: string[]): string | null {
  return dates.reduce<string | null>((max, d) => (max === null || d > max ? d : max), null)
}

/**
 * 通常の運行が定義されている最後の日。カレンダーが空なら null。
 * 通常ダイヤが終わった後の単発の臨時便（例外の追加日）は数えない。日付の列挙だけで運行を表す版では、追加日が通常の運行になる
 */
export function lastServiceDate({ calendars, exceptions }: ServiceCalendar): string | null {
  return latest(calendars.map((c) => c.endDate))
    ?? latest(exceptions.filter((e) => e.exceptionType === SERVICE_ADDED).map((e) => e.date))
}

/** 祝日などの例外が収録されている最後の日。例外が無ければ null */
export function lastExceptionDate({ exceptions }: ServiceCalendar): string | null {
  return latest(exceptions.map((e) => e.date))
}

/** 版の期間が dateStr より前に終わっているか。期限切れを「運行が無い日」と区別するために使う（#136） */
export function isCalendarExpired(calendar: ServiceCalendar, dateStr: string): boolean {
  const last = lastServiceDate(calendar)
  return last === null || last < dateStr
}

/**
 * 指定日付に有効な service_id 集合を解決する。
 * calendar_dates の例外（追加/削除）を calendar の曜日判定に重ねる。
 */
export function resolveServiceIds(calendar: ServiceCalendar, dateStr: string): string[] {
  // 祝日を例外で表さない事業者と、例外の収録が終わった後の祝日は、日曜のダイヤとして扱う。
  // 後者を曜日どおりにすると、例外だけが先に切れた版で元日などが平日ダイヤになる
  const exceptionsCover = holidaysInCalendarDates(calendar.providerId) && dateStr <= (lastExceptionDate(calendar) ?? '')
  const dowCol = isHolidayDate(dateStr) && !exceptionsCover ? 'sunday' : getDowColumn(dateStr)

  const active = new Set(
    calendar.calendars
      .filter((c) => c.startDate <= dateStr && dateStr <= c.endDate && c[dowCol] === 1)
      .map((c) => c.serviceId)
  )
  for (const ex of calendar.exceptions) {
    if (ex.date !== dateStr) continue
    if (ex.exceptionType === SERVICE_ADDED) active.add(ex.serviceId)
    if (ex.exceptionType === SERVICE_REMOVED) active.delete(ex.serviceId)
  }
  return Array.from(active)
}

type DowColumn = 'monday' | 'tuesday' | 'wednesday' | 'thursday' | 'friday' | 'saturday' | 'sunday'

function getDowColumn(dateStr: string): DowColumn {
  const y = parseInt(dateStr.slice(0, 4))
  const m = parseInt(dateStr.slice(4, 6)) - 1
  const d = parseInt(dateStr.slice(6, 8))
  const dow = new Date(y, m, d).getDay() // 0=Sun ... 6=Sat
  const cols: DowColumn[] = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday']
  return cols[dow]
}

export function secondsToHHMM(seconds: number): string {
  const h = Math.floor(seconds / 3600)
  const m = Math.floor((seconds % 3600) / 60)
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`
}
