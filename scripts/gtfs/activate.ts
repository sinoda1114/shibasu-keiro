import { and, eq, exists, ne } from 'drizzle-orm'
import { getDb } from '../../lib/db/client'
import { gtfsVersions } from '../../lib/db/schema'

/**
 * 旧 active を archived にし、versionId を active に昇格する。
 * 途中で失敗して有効な版が 1 つも無い状態（検索が全部エラーになる）を残さないよう、1 つのトランザクションで切り替える。
 */
export async function activateVersion(versionId: string, providerId: string): Promise<void> {
  const db = getDb()
  // 昇格する版が無いときは、旧版もそのままにする
  const target = db.select({ id: gtfsVersions.id }).from(gtfsVersions).where(eq(gtfsVersions.id, versionId))
  const [, promoted] = await db.batch([
    db
      .update(gtfsVersions)
      .set({ status: 'archived' })
      .where(
        and(
          eq(gtfsVersions.providerId, providerId),
          eq(gtfsVersions.status, 'active'),
          ne(gtfsVersions.id, versionId),
          exists(target)
        )
      ),
    db
      .update(gtfsVersions)
      .set({ status: 'active', importedAt: new Date().toISOString() })
      .where(eq(gtfsVersions.id, versionId))
      .returning({ id: gtfsVersions.id }),
  ])
  if (promoted.length === 0) throw new Error(`Version ${versionId} not found`)

  console.log(`✓ Version ${versionId} activated`)
}
