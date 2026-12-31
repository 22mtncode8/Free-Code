import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { openStore } from '../src/store.mjs'

async function profile(t) {
  const dir = await mkdtemp(path.join(tmpdir(), 'free-code-theme-'))
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 3 }))
  return dir
}

test('new profiles use a dark theme from the initial HTML through startup', async t => {
  const store = await openStore(await profile(t))
  try {
    assert.equal(store.config().theme, 'dark')
    const html = await readFile(new URL('../public/index.html', import.meta.url), 'utf8')
    assert.match(html, /<html [^>]*data-theme="dark"/)
  } finally { store.close() }
})

for (const theme of ['light', 'system']) {
  test('stored theme survives restart: ' + theme, async t => {
    const home = await profile(t)
    const store = await openStore(home)
    try { store.configure({ theme }) } finally { store.close() }
    const reopened = await openStore(home)
    try { assert.equal(reopened.config().theme, theme) } finally { reopened.close() }
  })
}
