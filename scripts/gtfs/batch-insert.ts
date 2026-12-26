import type { SQLiteTable } from 'drizzle-orm/sqlite-core'
import { getDb } from '../../lib/db/client'

const MAX_ATTEMPTS = 5

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/**
 * 行を batchSize 件ずつ INSERT する。Turso の 502 などは待ち時間を倍にしながら再試行する。
 * 書き込みは成功したのに応答だけが失われることがあるので、再試行で同じ id に当たったら飛ばす。
 */
export async function batchInsert<T extends SQLiteTable>(
  table: T,
  rows: T['$inferInsert'][],
  batchSize = 500
): Promise<void> {
  for (let i = 0; i < rows.length; i += batchSize) {
    const batch = rows.slice(i, i + batchSize)
    for (let attempt = 1; ; attempt++) {
      try {
        await getDb().insert(table).values(batch).onConflictDoNothing()
        break
      } catch (err) {
        if (attempt === MAX_ATTEMPTS) throw err
        const waitMs = 1000 * 2 ** attempt
        process.stdout.write(`\n  [retry ${attempt}/${MAX_ATTEMPTS}] wait ${waitMs}ms...`)
        await sleep(waitMs)
      }
    }
    // 連続した書き込みで Turso の制限に当たらないよう、10 回ごとに休む
    if (i > 0 && i % (batchSize * 10) === 0) await sleep(300)
  }
}
