import { randomUUID } from 'node:crypto'
import { appendFileSync, lstatSync, realpathSync, unlinkSync, watch } from 'node:fs'
import { isAbsolute, join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isId, read, storage, terminal, time, write } from './store.mjs'
import { summarize } from './summary.mjs'

export const name = 'codex-dsh-delegation'
export const inject = [
  'agents', 'sessions', 'sessionQuery', 'sessionTitle', 'permissionPresets', 'llm',
  'sessionController', 'tools', 'agentPresets', 'workingDirectory',
]

const deployment = new URL('../deployment/', import.meta.url)
const settings = () => read(fileURLToPath(new URL('settings.json', deployment)))
const local = () => read(fileURLToPath(new URL('local.json', deployment)))
const allowedModes = ['read-only', 'workspace-write']

function containsDirectory(root, path) {
  const diff = relative(root.toLowerCase(), path.toLowerCase())
  return diff !== '..' && !diff.startsWith('..' + sep) && !isAbsolute(diff)
}

function errorKind(error) {
  return typeof error?.code === 'string' ? error.code : error?.name ?? 'Error'
}

// Only pause a blocked delegation. A long simulation is not a timeout.
export function pendingApproval(events) {
  const jobs = new Set()
  const calls = new Set()
  const pending = new Map()
  for (const { type, data, time } of events) {
    if (type === 'job/registered') jobs.add(data.jobId)
    if (type === 'job/settled') jobs.delete(data.jobId)
    if (type === 'tool/call') calls.add(data.callId)
    if (type === 'tool/result') calls.delete(data.message.toolCallId)
    if (type === 'approval/asked') pending.set(data.id, { id: data.id, callId: data.callId, tool: data.toolName, since: time })
    if (type === 'approval/decided') pending.delete(data.id)
    if (type === 'turn/end') {
      pending.clear()
      calls.clear()
    }
  }
  if (pending.size !== 1) return null
  const [item] = pending.values()
  return { ...item, blockedOnly: jobs.size === 0 && calls.size === 1 && calls.has(item.callId) }
}

export function shouldPauseApproval(run, seconds, now) {
  const pending = run.task.approval
  const inbox = run.agent.inbox
  return !run.stop && !run.human && pending?.blockedOnly === true &&
    !inbox.nextTurn.length && !inbox.nextStep.length &&
    seconds > 0 && now - pending.since >= seconds * 1000
}

export function apply(ctx) {
  const { jobs, inbox } = local()
  const store = storage(jobs, inbox)
  const pid = process.pid
  const instance = randomUUID()
  const active = new Map()
  const requestDir = join(store.inbox, 'requests')
  const diagnostics = join(store.root, 'host.jsonl')
  const hostFile = join(store.root, 'host.json')
  let closed = false
  let scanning = false

  function log(event, fields = {}) {
    appendFileSync(diagnostics, JSON.stringify({ at: time(), event, ...fields }) + '\n')
  }

  function update(task, changes) {
    Object.assign(task, changes, { updatedAt: time() })
    store.save('tasks', task.id, task)
  }

  function checkApprovals() {
    for (const run of active.values()) {
      const { task, agent } = run
      if (!agent || run.stop || run.human || !['running', 'waiting-approval'].includes(task.status)) continue
      const { session } = agent
      if (run.checkedSeq !== session.seq) {
        const current = pendingApproval(session.snapshotEvents(task.from))
        if (current?.id !== task.approval?.id || current?.blockedOnly !== task.approval?.blockedOnly) {
          update(task, { approval: current, status: current ? 'waiting-approval' : 'running' })
        }
        run.checkedSeq = session.seq
      }
      const pending = task.approval
      if (!pending?.blockedOnly) continue
      const seconds = settings().approvalTimeoutSeconds ?? 600
      if (!shouldPauseApproval(run, seconds, Date.now())) continue
      run.stop = 'approval-timeout'
      update(task, { status: 'stopping', pauseReason: run.stop })
      log(run.stop, { id: task.id, tool: pending.tool })
      agent.cancel({ kind: 'user' }, { keepInbox: true })
    }
  }

  const publish = (id, response) => store.save('responses', id, response)
  const getTask = id => store.load('tasks', id)

  async function turn(task, prompt, resume, route, run) {
    let handle
    try {
      await ctx.llm.resolveCallConfig(route)
      if (run.stop) return
      if (ctx.agents.get(task.sessionId)) throw Object.assign(new Error('Desktop 已持有会话，请先关闭接管会话'), { code: 'DESKTOP_OWNS_SESSION' })
      const setup = async (scope, agent) => {
        if (agent.inbox.nextTurn.length || agent.inbox.nextStep.length) {
          throw Object.assign(new Error('已有待处理的人类输入'), { code: 'PENDING_SESSION_INPUT' })
        }
        const cwd = ctx.workingDirectory.get(agent.session)
        if (!cwd || realpathSync(cwd).toLowerCase() !== task.cwd.toLowerCase()) {
          throw Object.assign(new Error('会话工作目录已改变'), { code: 'SESSION_CWD_CHANGED' })
        }
        await ctx.agentPresets.mount(scope, ctx.agentPresets.presetForSession(agent.session) ?? 'standard')
        ctx.permissionPresets.set(agent.session, task.mode)
        if (!resume) ctx.sessionTitle.rename(agent.session, task.title)
        agent.model.select(route)
        scope.on('agent/pre-step', async ({ modelSelection }, next) => {
          return run.human || (modelSelection.provider === route.provider && modelSelection.model === route.model
            && modelSelection.reasoningEffort === route.reasoningEffort) ? next() : { kind: 'reject' }
        })
        scope.tools.guard(exec => !run.human && /subagent|agent_team|spawn_agent|workflow|schedule|plugin_manager|mcp_manager|^config_/i.test(exec.name)
          ? '请在授权工作区直接完成任务。' : undefined)
      }
      handle = await (resume
        ? ctx.agents.resume({ resumeSessionId: task.sessionId, agentOptions: route, setup })
        : ctx.agents.create({ sessionId: task.sessionId, meta: { cwd: task.cwd, agentPreset: 'standard' }, agentOptions: route, setup }))
      const agent = handle.agent
      run.agent = agent
      await agent.whenIdle()
      if (run.stop || run.human) return
      const from = agent.session.seq
      update(task, { status: 'running', from })
      await ctx.sessionController.prompt({
        sessionId: task.sessionId, requestId: run.requestId, mode: 'queue',
        content: [{ type: 'text', text: prompt }],
      }, new AbortController().signal)
      if (run.stop && !run.human) agent.cancel({ kind: 'user' })
      for (;;) {
        await agent.whenIdle()
        const seq = agent.session.seq
        if (!await ctx.get('subagents')?.waitForTreeWork(agent)
          && agent.status === 'idle' && seq === agent.session.seq) break
      }
      await ctx.sessions.flush(agent.session)
      run.result = summarize(agent.session.snapshotEvents(from), from)
    } catch (error) {
      run.error = errorKind(error)
      log('run-error', { id: task.id, error: run.error })
    } finally {
      try {
        await handle?.dispose()
      } catch (error) {
        run.error = errorKind(error)
        log('dispose-error', { id: task.id, error: run.error })
      } finally {
        active.delete(task.id)
        const status = run.error ? 'failed' : run.human || run.stop === 'handoff' ? 'handed-off'
          : run.stop ? 'paused' : run.result?.outcome === 'completed' ? 'completed'
            : run.result?.outcome === 'aborted' ? 'paused' : 'failed'
        update(task, {
          status, approval: null, finishedAt: time(), owner: run.error ? 'unknown' : status === 'handed-off' ? 'human' : 'released',
          result: run.result ?? null, error: run.error ?? null,
        })
        log(status, { id: task.id, sessionId: task.sessionId })
      }
      if (handle) {
        const { items } = await ctx.sessionController.list({}, new AbortController().signal)
        const row = items.find(item => item.sessionId === task.sessionId)
        if (row) ctx.emit('api-session/added', row)
      }
    }
  }

  function launch(id, req) {
    const { maxParallel, provider, model, reasoningEffort } = settings()
    if (!Number.isSafeInteger(maxParallel) || maxParallel < 1 || reasoningEffort !== 'max') throw new Error('调度配置无效')
    if (active.size >= maxParallel) throw new Error('外部任务已达并行上限')
    if (typeof req.prompt !== 'string' || !req.prompt.trim()) throw new Error('需要非空的任务指令')
    const resume = req.command === 'resume'
    let task
    if (resume) {
      task = getTask(req.id)
      if (!terminal(task.status) || active.has(task.id)) throw new Error('任务仍在执行')
      if (task.owner === 'human' && req.reclaim !== true) throw new Error('会话已交接给用户')
      if (ctx.agents.get(task.sessionId)) throw new Error('Desktop 正在持有会话')
    } else {
      if (typeof req.title !== 'string' || !req.title.trim() || req.title.length > 80) throw new Error('需要不超过 80 字的任务名称')
      if (!allowedModes.includes(req.mode) || typeof req.cwd !== 'string' || !isAbsolute(req.cwd)) throw new Error('需要绝对工作目录和受支持的权限模式')
      const cwd = realpathSync(req.cwd)
      if (!lstatSync(cwd).isDirectory()) throw new Error('工作目录必须是目录')
      task = { id, sessionId: 'session-' + id, title: '[Codex委派] ' + req.title.trim(), cwd,
        mode: req.mode, createdAt: time(), runs: 0 }
    }
    if (task.mode === 'workspace-write' && [...active.values()].some(item =>
      item.task.mode === task.mode && (containsDirectory(item.task.cwd, task.cwd) || containsDirectory(task.cwd, item.task.cwd)))) {
      throw new Error('重叠工作目录已有写入任务，请使用独立 worktree')
    }
    const route = { provider, model, reasoningEffort }
    const run = { task, requestId: id }
    update(task, { ...route, owner: 'codex', status: 'starting', approval: null, pauseReason: null, startedAt: time(),
      finishedAt: null, result: null, error: null, runs: task.runs + 1 })
    active.set(task.id, run)
    log(resume ? 'resume' : 'start', { id: task.id, sessionId: task.sessionId })
    run.done = turn(task, req.prompt, resume, route, run)
    void run.done.catch(error => log('state-error', { id: task.id, error: errorKind(error) }))
    return { ...task }
  }

  async function command(id, req) {
    if (req.command === 'ping') return { pid, instance, maxParallel: settings().maxParallel, approvalTimeoutSeconds: settings().approvalTimeoutSeconds ?? 600, active: active.size }
    if (req.command === 'start' || req.command === 'resume') return launch(id, req)
    const task = getTask(req.id)
    const run = active.get(req.id)
    if (req.command === 'cancel' || req.command === 'handoff') {
      if (run) {
        run.stop = req.command
        if (!run.human) run.agent?.cancel({ kind: 'user' })
        update(run.task, { status: 'stopping' })
        return { ...run.task }
      }
      if (req.command === 'handoff') update(task, { owner: 'human', status: 'handed-off' })
      return task
    }
    if (req.command === 'collect') {
      if (run) throw new Error('会话仍在执行，请先等待结束或交接')
      const observed = await ctx.sessionQuery.observeSession(task.sessionId)
      try {
        const { items } = await ctx.sessionController.list({}, new AbortController().signal)
        return { ...task, latest: summarize(observed.events), native: items.some(item => item.sessionId === task.sessionId) }
      } finally {
        observed[Symbol.dispose]()
      }
    }
    throw new Error('未知命令')
  }

  async function scan() {
    if (closed || scanning) return
    scanning = true
    try {
      for (const id of store.ids('requests')) {
        if (closed) break
        const file = store.path('requests', id)
        let req
        try {
          req = read(file)
          // Consume before sending a model prompt. A host crash never replays a paid request.
          unlinkSync(file)
          if (req.instance !== instance) throw new Error('请求属于已关闭的 Desktop，请重新派发')
          publish(id, { value: await command(id, req) })
        } catch (error) {
          publish(id, { error: error instanceof Error ? error.message : String(error) })
        }
      }
    } finally {
      scanning = false
    }
  }

  const scanNow = () => void scan().catch(error => log('queue-error', { error: errorKind(error) }))
  for (const id of store.ids('tasks')) {
    const task = getTask(id)
    if (!terminal(task.status)) update(task, { status: 'interrupted', owner: 'released', finishedAt: time() })
  }
  const watcher = watch(requestDir, scanNow)
  watcher.on('error', error => log('watch-error', { error: errorKind(error) }))
  const retry = setInterval(() => {
    scanNow()
    try { checkApprovals() } catch (error) { log('approval-check-error', { error: errorKind(error) }) }
  }, 3000)
  const offStatus = ctx.on('api-session/status', (sessionId, running) => {
    const run = [...active.values()].find(item => item.task.sessionId === sessionId)
    if (run) log('desktop-status', { id: run.task.id, sessionId, running })
  }, { global: true })
  const off = ctx.on('agent/inbox/inserted', ({ agent, message }) => {
    const run = [...active.values()].find(item => item.agent === agent)
    if (!run || run.human || !['user', 'retry'].includes(message.source.kind)
      || message.source.rpcId === run.requestId) return
    run.human = true
    // Let the native inbox own the human input, while ending Codex's current activity.
    queueMicrotask(() => agent.cancel({ kind: 'user' }, { keepInbox: true }))
  }, { global: true })
  write(hostFile, { pid, instance, startedAt: time() })
  log('ready', { pid })
  scanNow()
  ctx.effect(() => async () => {
    closed = true
    watcher.close()
    clearInterval(retry)
    off()
    offStatus()
    for (const run of active.values()) {
      run.stop = 'shutdown'
      run.agent?.cancel({ kind: 'user' })
    }
    await Promise.allSettled([...active.values()].map(run => run.done))
  })
}
