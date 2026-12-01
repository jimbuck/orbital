// Bundle the spike to CommonJS (as electron-vite builds the main process, with
// dependencies external) and run it. Usage: node scripts/spike/run.mjs <outDir> [claudeOverride]
import { build } from 'esbuild'
import { spawnSync } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'

const [outDir, override] = process.argv.slice(2)
if (!outDir) throw new Error('usage: node scripts/spike/run.mjs <outDir> [claudeOverride]')
mkdirSync(outDir, { recursive: true })
// Inside the repo so the bundle's import() resolves node_modules (ESM ignores NODE_PATH).
const outfile = join('node_modules', '.cache', 'orbital-spike', 'spike.cjs')
await build({
  entryPoints: ['scripts/spike/claude-sdk-spike.ts'],
  bundle: true,
  platform: 'node',
  target: 'node20',
  format: 'cjs',
  packages: 'external',
  outfile
})
const r = spawnSync(process.execPath, [outfile, outDir, ...(override ? [override] : [])], {
  stdio: 'inherit'
})
process.exit(r.status ?? 1)
