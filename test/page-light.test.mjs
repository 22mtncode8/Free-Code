import test from 'node:test'
import assert from 'node:assert/strict'
import { wantsLightCheck } from '../src/diagnostics/page-switch.mjs'
import { preservesLayout } from '../src/site-fit.mjs'

test('only an explicit brightness slider requests a light test, and preferences can veto it',()=>{
  const tasks=['Сделай сцену. Ползунок меняет свечение.','Добавь ползунок яркости','Add a slider to change the glow']
  for (const task of tasks) {
    assert.ok(wantsLightCheck(task))
    for (const veto of ['Без кликов','Не проверяй ползунок','Не трогай ползунки','Не двигай ползунок',
      'No interactions','Do not change the slider','Static checks only']) {
      assert.equal(wantsLightCheck(task,veto),false,veto)
    }
  }
  for(const task of ['', 'Покажи ползунок громкости','Без ползунка яркости','Студия света с ползунком для цены',
    'No brightness slider','Adjust light with keys','A slider for speed','Use the slider to decrease brightness as it moves right'])
    assert.equal(wantsLightCheck(task),false,task)
})

test('edits must not erase a verified canvas input or weaken its light response',()=>{
  const state=lightResponse=>({lightResponse,ok:lightResponse!==false,errors:[],blocked:0,widths:[320,390,1280].map(width=>({
    width,overflow:0,brokenImages:0,unnamed:0,visibleImages:0,visibleControls:2,textLength:38
  }))})
  assert.equal(preservesLayout(state(true),state(false)),false)
  assert.equal(preservesLayout(state(true),state()),false)
  assert.equal(preservesLayout(state(false),state()),false)
  assert.equal(preservesLayout(state(false),state(true)),true)
  assert.equal(preservesLayout(state(),state(false)),false)
})
