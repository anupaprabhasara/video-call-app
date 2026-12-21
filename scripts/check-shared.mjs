#!/usr/bin/env node
// Checks that files shared between the three projects have not drifted apart.
// The projects deploy independently and never import from each other, so each
// keeps its own copy. Run from anywhere: `node scripts/check-shared.mjs`.
// With --fix, copies the first file of each group over the others.
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const groups = [
  ['server/src/protocol.ts', 'client/src/protocol.ts', 'mobile/src/protocol.ts'],
  ['client/src/call/callLayout.ts', 'mobile/src/call/callLayout.ts'],
]
const fix = process.argv.includes('--fix')
let drifted = false

for (const [source, ...copies] of groups) {
  const expected = readFileSync(join(root, source))
  for (const copy of copies) {
    let actual = null
    try {
      actual = readFileSync(join(root, copy))
    } catch {}
    if (actual?.equals(expected)) continue
    if (fix) {
      writeFileSync(join(root, copy), expected)
      console.log(`copied ${source} → ${copy}`)
    } else {
      drifted = true
      console.error(`${copy} differs from ${source}`)
    }
  }
}

if (drifted) {
  console.error('\nShared files have drifted. Edit the first file, then run: node scripts/check-shared.mjs --fix')
  process.exit(1)
}
if (!fix) console.log('Shared files are identical.')
