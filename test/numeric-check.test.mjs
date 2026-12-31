import test from 'node:test'
import assert from 'node:assert/strict'
import { arithmeticCheck, includesResult } from '../src/numeric-check.mjs'

test('read-back arithmetic uses the arguments in the user request and standard precedence',()=>{
  const question='В функции final_price в price.py проверь цену 200 со скидкой 15%.'
  const proof=arithmeticCheck(question,'price.py','def final_price(price, discount):\n    return price * (1 - discount / 100)\n')
  assert.deepEqual(proof,{value:170,example:'final_price(200, 15) = 170'})
  assert.ok(includesResult('Результат 170 рублей',proof))
  assert.ok(!includesResult('id_fn(3) = 10',{value:3}))
  assert.ok(!includesResult('итого 1700',proof))
  assert.ok(includesResult('final_price(200, 15) = 170.',proof))
  const src='def final_price(price, discount):\n  return price*(1-discount/100)'
  assert.deepEqual(arithmeticCheck('Проверь final_price со скидкой 15% при цене 200.','a.py',src),proof)
  assert.deepEqual(arithmeticCheck('Check final_price with discount=15 and price=200.','a.py',src),proof)
  assert.equal(arithmeticCheck('Check final_price with 15 and 200','a.py',src),undefined)
  assert.equal(arithmeticCheck('Проверь final_price при цене 200 и цене 180 со скидкой 15%','a.py',src),undefined)
  assert.ok(!includesResult('Цена 180. Пример 1700.',proof))
  const js=arithmeticCheck('Try scale(-2,3) on version 3','app.mjs','export function scale(a,b){ return -a + b * 0.5; }')
  assert.deepEqual(js,{value:3.5,example:'scale(-2, 3) = 3.5'})
  assert.ok(includesResult('Ответ 3,50.',js))
})

test('an optional printed example does not change the checked inputs or run the program',()=>{
  const def='def double(x):\n    return x * 2\n\n'
  assert.equal(arithmeticCheck('Проверь double(6)','a.py',def+'print(double(4))').value,12)
  for(const tail of ['print(run())','double = other','print(double(6)); run()','print(double(6))\nraise Exception()'])
    assert.equal(arithmeticCheck('Проверь double(6)','a.py',def+tail),undefined)
})

test('unsupported syntax and ambiguous samples are ignored, project code never runs',()=>{
  for (const expression of ['3/0','a**2','a + unknown','a.thing','fetch(1)','a +','(a','a//2','process.exit(1)','a; throw Error()','"text"','a '.repeat(5000)]) {
    assert.equal(arithmeticCheck('f(3)','x.py','def f(a):\n  return '+expression),undefined)
  }
  for(const query of ['f без чисел','g(1)','try f with 2 or 3']) {
    assert.equal(arithmeticCheck(query,'a.py','def f(a):\n  return a'),undefined)
  }
})
