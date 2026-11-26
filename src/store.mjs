import { randomUUID } from 'node:crypto'
import { readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export const read = path => JSON.parse(readFileSync(path, 'utf8'))
export const isId = id => typeof id === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id)
export const terminal = status => ['completed', 'failed', 'paused', 'interrupted', 'handed-off'].includes(status)
export const time = () => new Date().toISOString()

export function write(path, data) {
  const temporary = path + '.' + randomUUID() + '.tmp'
  writeFileSync(temporary, JSON.stringify(data) + '\n', { flag: 'wx' })
  renameSync(temporary, path)
}

export function storage(root, inbox) {
  const dir = kind => join(kind === 'tasks' ? root : inbox, kind)
  const path = (kind, id) => {
    if (!isId(id)) throw new Error('无效的任务或请求 ID')
    return join(dir(kind), id + '.json')
  }
  return {
    root, inbox,
    path,
    ids(kind) {
      return readdirSync(dir(kind))
        .filter(name => name.endsWith('.json') && isId(name.slice(0, -5)))
        .map(name => name.slice(0, -5))
    },
    load: (kind, id) => read(path(kind, id)),
    save: (kind, id, data) => write(path(kind, id), data),
  }
}
