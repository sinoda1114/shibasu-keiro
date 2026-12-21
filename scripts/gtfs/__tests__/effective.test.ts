import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { feedStartDate } from '../effective'

let dir: string

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'gtfs-effective-'))
})

afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

const CALENDAR_HEADER = 'service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date'

describe('feedStartDate', () => {
  it('calendar.txt の start_date のうち最も早い日を返すこと', () => {
    writeFileSync(
      path.join(dir, 'calendar.txt'),
      `${CALENDAR_HEADER}\nweekday,1,1,1,1,1,0,0,20270327,20280430\nsat,0,0,0,0,0,1,0,20270403,20280430\n`
    )
    expect(feedStartDate(dir)).toBe('20270327')
  })

  it('calendar_dates.txt の運行追加日（exception_type=1）がより早ければ、その日を返すこと', () => {
    writeFileSync(path.join(dir, 'calendar.txt'), `${CALENDAR_HEADER}\nweekday,1,1,1,1,1,0,0,20270327,20280430\n`)
    writeFileSync(
      path.join(dir, 'calendar_dates.txt'),
      'service_id,date,exception_type\nweekday,20270320,1\nweekday,20270301,2\n'
    )
    expect(feedStartDate(dir)).toBe('20270320')
  })

  it('運行カレンダーが無ければ null を返すこと', () => {
    expect(feedStartDate(dir)).toBeNull()
  })
})
