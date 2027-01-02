import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, rm } from 'node:fs/promises'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { settings } from '../src/settings.mjs'
import { openStore } from '../src/store.mjs'

async function profile(t) {
  const home=await mkdtemp(path.join(tmpdir(),'fc-site-settings-'))
  t.after(()=>rm(home,{recursive:true,force:true,maxRetries:3}))
  return home
}

test('templates require explicit opt-in and keep strict boolean validation',async t=>{
  assert.equal(settings({}).quickSites,false)
  assert.equal(settings({quickSites:true}).quickSites,true)
  for(const quickSites of [null,1,'true',{}]) assert.throws(()=>settings({quickSites}))
  const home=await profile(t)
  const store=await openStore(home,{quickSites:true})
  try {
    assert.equal(store.config().quickSites,true)
    store.configure({effort:'max'})
  } finally {store.close()}
  const reopened=await openStore(home)
  try {
    assert.equal(reopened.config().quickSites,true)
    assert.equal(reopened.projectConfig(reopened.projects()[0].id).quickSites,true)
  } finally {reopened.close()}
})

test('old automatic template settings are ignored without rewriting the profile, then an explicit choice survives restart',async t=>{
  const home=await profile(t)
  const legacy={quickSites:true,theme:'system',effort:'high'}
  let store=await openStore(home)
  try {
    assert.equal(store.config().quickSites,false)
    store.set('settings',legacy)
  } finally {store.close()}
  store=await openStore(home)
  try {
    assert.equal(store.config().quickSites,false)
    assert.equal(store.config().theme,'system')
    assert.deepEqual(store.get('settings'),legacy)
    assert.equal(store.configure({theme:'light'}).quickSites,false)
    store.configure({quickSites:true})
  } finally {store.close()}
  store=await openStore(home)
  try {
    assert.equal(store.config().quickSites,true)
    assert.equal(store.config().effort,'high')
    store.configure({quickSites:false})
  } finally {store.close()}
  store=await openStore(home)
  try {assert.equal(store.config().quickSites,false)} finally {store.close()}
})
