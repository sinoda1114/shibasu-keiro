import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { decideImport, feedPeriod } from '../effective'

let dir: string

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'gtfs-effective-'))
})

afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

const CALENDAR_HEADER = 'service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date'

describe('feedPeriod', () => {
  it('calendar.txt の 最も早い start_date と最も遅い end_date を返すこと', () => {
    writeFileSync(
      path.join(dir, 'calendar.txt'),
      `${CALENDAR_HEADER}\nweekday,1,1,1,1,1,0,0,20270327,20280430\nsat,0,0,0,0,0,1,0,20270403,20280430\n`
    )
    expect(feedPeriod(dir)).toEqual({ start: '20270327', end: '20280430' })
  })

  it('calendar_dates.txt の運行追加日（exception_type=1）がより早ければ、その日を始まりにすること', () => {
    writeFileSync(path.join(dir, 'calendar.txt'), `${CALENDAR_HEADER}\nweekday,1,1,1,1,1,0,0,20270327,20280430\n`)
    writeFileSync(
      path.join(dir, 'calendar_dates.txt'),
      'service_id,date,exception_type\nweekday,20270320,1\nweekday,20270301,2\n'
    )
    expect(feedPeriod(dir)).toEqual({ start: '20270320', end: '20280430' })
  })

  it('期間の終わりは通常ダイヤの最後の日にし、その後の単発の臨時便で延ばさないこと', () => {
    writeFileSync(path.join(dir, 'calendar.txt'), `${CALENDAR_HEADER}\nweekday,1,1,1,1,1,0,0,20270327,20280430\n`)
    writeFileSync(path.join(dir, 'calendar_dates.txt'), 'service_id,date,exception_type\nweekday,20280531,1\n')
    expect(feedPeriod(dir)?.end).toBe('20280430')
  })

  it('日付の列挙だけで運行を表すフィードは、最後の追加日を終わりにすること', () => {
    writeFileSync(path.join(dir, 'calendar_dates.txt'), 'service_id,date,exception_type\nS,20270327,1\nS,20270930,1\n')
    expect(feedPeriod(dir)).toEqual({ start: '20270327', end: '20270930' })
  })

  it('運行カレンダーが無ければ null を返すこと', () => {
    expect(feedPeriod(dir)).toBeNull()
  })
})

describe('decideImport', () => {
  const period = { start: '20270327', end: '20280430' }

  it('期間に入っていれば取り込み、始まる前なら待つこと', () => {
    expect(decideImport(period, '20270327')).toBe('import')
    expect(decideImport(period, '20270326')).toBe('wait')
  })

  it('運行カレンダーが無い・期間が終わったフィードは、取り込まずに止めること', () => {
    expect(() => decideImport(null, '20270327')).toThrow('運行カレンダーがありません')
    expect(() => decideImport(period, '20280501')).toThrow('20280430 で終わっています')
  })
})
