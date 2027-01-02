import { createHash } from 'node:crypto'
import { detectChecks, runCheck } from './diagnostics.mjs'
import { check } from './validate.mjs'

export async function projectCheck(store,{project,approval},signal) {
  const {root}=store.project(project)
  const {permissions,mode}=store.config()
  check(mode!=='chat' && permissions.read!=='deny' && permissions.shell!=='deny',
    'Для проверки проекта разрешите чтение файлов и запуск команд в режиме агента.')
  const context={root,signal,projectCheck:true}
  const plans=await detectChecks(context)
  const fingerprint=createHash('sha256').update(JSON.stringify([root,plans])).digest('hex')
  if (!approval) return {plans,fingerprint}
  check(approval===fingerprint,'Команды изменились. Откройте проверку заново.')
  const results=[]
  for (const plan of plans) {
    signal.throwIfAborted()
    results.push(await runCheck(plan,context))
  }
  return {results}
}
