import { formatJstYYYYMMDD } from '../lib/jst'
import { PROVIDER_CONFIGS } from '../lib/providers/providers'
import { checkExpiry } from './expiry'

async function main() {
  const { errors, warnings } = await checkExpiry(PROVIDER_CONFIGS, formatJstYYYYMMDD())
  // GitHub Actions の注釈として実行結果の画面に出す
  for (const message of warnings) console.log(`::warning::${message}`)
  for (const message of errors) console.log(`::error::${message}`)
  if (errors.length > 0) process.exit(1)
  console.log('✓ GTFS expiry check finished')
}

main().catch((e: unknown) => {
  console.error(e)
  process.exit(1)
})
