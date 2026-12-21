import { parseGtfsFile, type GtfsCalendar, type GtfsCalendarDate } from './parse'

const SERVICE_ADDED = '1'

/**
 * フィードで最初に運行がある日（YYYYMMDD）を返す。運行カレンダーが無ければ null。
 *
 * 改正版のフィードは改正日以降の運行しか持たないことがある。
 * 改正日前に有効化すると当日の便が消えるので、取込の可否をこの日付で決める。
 */
export function feedStartDate(dir: string): string | null {
  const starts = [
    ...parseGtfsFile<GtfsCalendar>(dir, 'calendar.txt').map((c) => c.start_date),
    ...parseGtfsFile<GtfsCalendarDate>(dir, 'calendar_dates.txt')
      .filter((d) => d.exception_type === SERVICE_ADDED)
      .map((d) => d.date),
  ].filter(Boolean)
  if (starts.length === 0) return null
  return starts.reduce((a, b) => (b < a ? b : a))
}
