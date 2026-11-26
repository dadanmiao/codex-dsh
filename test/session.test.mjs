import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { storage, terminal } from '../src/store.mjs'
import { summarize } from '../src/summary.mjs'

test('persist and replace a task without exposing request files in the task list', t => {
  const root = mkdtempSync(join(tmpdir(), 'codex-dsh-test-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  for (const dir of ['tasks', 'requests', 'responses']) mkdirSync(join(root, dir))
  const store = storage(root, root)
  const taskId = randomUUID()
  const requestId = randomUUID()
  store.save('requests', requestId, { prompt: 'private task instructions' })
  store.save('tasks', taskId, { status: 'running' })
  assert.equal(terminal(store.load('tasks', taskId).status), false)
  store.save('tasks', taskId, { status: 'handed-off' })
  assert.equal(terminal(store.load('tasks', taskId).status), true)
  assert.deepEqual(store.ids('tasks'), [taskId])
  assert.throws(() => store.load('tasks', '../outside'), /ID/)
})

test('summarize a resumed interval with the committed route, final reply and reported usage', () => {
  const events = [
    { seq: 1, type: 'assistant/message', data: { message: { content: [{ type: 'text', text: 'Earlier reply' }] } } },
    { seq: 2, type: 'turn/start', data: {} },
    { seq: 3, type: 'step/start', data: {} },
    { seq: 4, type: 'request/header', data: { header: {
      config: { provider: 'linyun', model: 'deepseek-v4-1-flash-261017', reasoningEffort: 'max' },
    } } },
    { seq: 5, type: 'assistant/message', data: {
      message: { content: [{ type: 'reasoning', text: 'private' }, { type: 'text', text: 'Latest reply' }] },
      stream: [{ type: 'chunk', chunk: { type: 'usage', usage: { inputTokens: 10, outputTokens: 2, totalTokens: 12 } } }],
    } },
    { seq: 6, time: 17, type: 'turn/end', data: { reason: { kind: 'completed' } } },
  ]
  assert.deepEqual(summarize(events, 2), {
    text: 'Latest reply',
    outcome: 'completed',
    route: { provider: 'linyun', model: 'deepseek-v4-1-flash-261017', reasoningEffort: 'max' },
    endedAt: 17,
    usage: {
      reportedResponses: 1,
      totals: { inputTokens: 10, outputTokens: 2, totalTokens: 12 },
      coverage: { inputTokens: 1, outputTokens: 1, totalTokens: 1 },
    },
    steps: 1,
  })
})

test('an interrupted last turn does not inherit a previous success or reply', () => {
  const events = [
    { seq: 1, type: 'assistant/message', data: { message: { content: [{ type: 'text', text: 'old' }] } } },
    { seq: 2, time: 16, type: 'turn/end', data: { reason: { kind: 'completed' } } },
    { seq: 3, type: 'turn/start', data: {} },
    { seq: 4, time: 18, type: 'turn/end', data: { reason: { kind: 'aborted' } } },
  ]
  const result = summarize(events)
  assert.equal(result.outcome, 'aborted')
  assert.equal(result.text, '')
  assert.equal(result.usage, undefined)
})
