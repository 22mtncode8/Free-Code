import { randomUUID } from 'node:crypto'
import { check } from './validate.mjs'

export class Approvals {
  pending = new Map()

  ask(request, send, signal) {
    signal.throwIfAborted()
    const id = randomUUID()
    return new Promise((resolve, reject) => {
      const finish = (allow, reason) => {
        this.pending.delete(id)
        signal.removeEventListener('abort', abort)
        clearTimeout(timer)
        if (allow) resolve()
        else reject(new Error(reason || 'Вы отклонили действие'))
      }
      const timer = setTimeout(() => finish(false, 'Время подтверждения истекло'), 300000)
      timer.unref()
      const abort = () => finish(false, 'Остановлено')
      signal.addEventListener('abort', abort, { once: true })
      this.pending.set(id, finish)
      send({ type: 'approval', id, ...request })
    })
  }
  decide(id, allow) {
    const finish = this.pending.get(id)
    check(finish && typeof allow === 'boolean', 'Запрос больше не активен')
    finish(allow)
  }
}
