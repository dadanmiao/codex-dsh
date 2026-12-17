import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync, unlinkSync, watch } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { read, storage, terminal } from './store.mjs'

const usage = `用法
  ping | list | status <任务ID>
  start --name <名称> --cwd <目录> --prompt <UTF-8文件|-> [--mode read-only|workspace-write]
  resume <任务ID> --prompt <UTF-8文件|-> [--reclaim]
  wait <任务ID> [--seconds 45]
  cancel <任务ID> | handoff <任务ID> | collect <任务ID>`

function until(path, deadline, accept) {
  return new Promise((resolve, reject) => {
    const watcher = watch(dirname(path), check)
    const fallback = setInterval(check, 1000)
    const timeout = setTimeout(() => finish(resolve), deadline)
    watcher.once('error', error => finish(reject, error))
    check()

    function finish(settle, value) {
      watcher.close()
      clearInterval(fallback)
      clearTimeout(timeout)
      settle(value)
    }

    function check() {
      try {
        const data = read(path)
        if (accept(data)) finish(resolve, data)
      } catch (error) {
        if (error.code !== 'ENOENT') finish(reject, error)
      }
    }
  })
}

async function main() {
  const { positionals, values } = parseArgs({ allowPositionals: true, options: {
    name: { type: 'string' }, cwd: { type: 'string' }, prompt: { type: 'string' },
    mode: { type: 'string', default: 'read-only' }, seconds: { type: 'string', default: '45' },
    reclaim: { type: 'boolean' }, help: { type: 'boolean' },
  } })
  const [command, id] = positionals
  if (!command || values.help) return usage
  const { jobs, inbox } = read(new URL('../deployment/local.json', import.meta.url))
  const store = storage(jobs, inbox)
  function task() { return store.load('tasks', id) }
  if (command === 'status') return task()
  if (command === 'list') {
    return store.ids('tasks').map(taskId => {
      const { id, sessionId, title, cwd, status, owner, updatedAt } = store.load('tasks', taskId)
      return { id, sessionId, title, cwd, status, owner, updatedAt }
    }).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  }
  if (command === 'wait') {
    const seconds = Number(values.seconds)
    if (!Number.isSafeInteger(seconds) || seconds < 1 || seconds > 60) throw new Error('--seconds 必须为 1 至 60')
    return await until(store.path('tasks', id), seconds * 1000, data => terminal(data.status)) ?? task()
  }
  if (!['ping', 'start', 'resume', 'cancel', 'handoff', 'collect'].includes(command)) throw new Error(usage)
  const hostPath = join(store.root, 'host.json')
  if (!existsSync(hostPath)) throw new Error('Desktop 调度插件未启动')
  const host = read(hostPath)
  const request = { command, id, instance: host.instance }
  if (['start', 'resume'].includes(command)) {
    if (!values.prompt) throw new Error('需要 --prompt <UTF-8文件|->')
    request.prompt = readFileSync(values.prompt === '-' ? 0 : values.prompt, 'utf8')
    if (request.prompt.trim()) request.prompt += '\n\n临时目录若因沙箱权限无法删除，请保留并在摘要中说明，不要为清理临时目录请求提权。'
    request.reclaim = values.reclaim
  }
  if (command === 'start') {
    request.title = values.name
    request.cwd = resolve(values.cwd ?? process.cwd())
    request.mode = values.mode
  }
  const requestId = randomUUID()
  store.save('requests', requestId, request)
  const responsePath = store.path('responses', requestId)
  const response = await until(responsePath, 12_000, () => true)
  if (!response) throw new Error(`Desktop 未及时确认。请确认 Desktop 已打开并先查任务状态。请求 ID ${requestId}`)
  unlinkSync(responsePath)
  if (response.error) throw new Error(response.error)
  return response.value
}

try {
  const answer = await main()
  console.log(typeof answer === 'string' ? answer : JSON.stringify(answer))
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
}
