import assert from 'node:assert/strict'
import test from 'node:test'
import { pendingApproval, shouldPauseApproval } from '../src/desktop.mjs'

const event = (type, data) => ({ type, data, time: 1000 })
const waiting = [
  event('tool/call', { callId: 'prior' }),
  event('tool/result', { message: { toolCallId: 'prior' } }),
  event('tool/call', { callId: 'c' }),
  event('approval/asked', { id: 'a', callId: 'c', toolName: 'ops_bash' }),
]

test('approval pause is limited to the outstanding tool', () => {
  assert.deepEqual(pendingApproval(waiting), { id: 'a', callId: 'c', tool: 'ops_bash', since: 1000, blockedOnly: true })
  assert.equal(pendingApproval([...waiting, event('approval/decided', { id: 'a' })]), null)
  assert.equal(pendingApproval([...waiting, event('turn/end', {})]), null)
  assert.equal(pendingApproval([...waiting, event('tool/call', { callId: 'd' })]).blockedOnly, false)
  const running = [...waiting, event('job/registered', { jobId: 'b' })]
  assert.equal(pendingApproval(running).blockedOnly, false)
  assert.equal(pendingApproval([...running, event('job/settled', { jobId: 'b' })]).blockedOnly, true)
  assert.equal(pendingApproval([event('job/registered', { jobId: 'long' })]), null)
})

test('timeout respects user takeover, other work and disabled policy', () => {
  const inbox = { nextTurn: [], nextStep: [] }
  const run = { agent: { inbox }, task: { approval: pendingApproval(waiting) } }
  assert.equal(shouldPauseApproval(run, 600, 600999), false)
  assert.equal(shouldPauseApproval(run, 600, 601000), true)
  assert.equal(shouldPauseApproval(run, 0, 601000), false)
  assert.equal(shouldPauseApproval({ ...run, human: true }, 600, 601000), false)
  assert.equal(shouldPauseApproval({ ...run, stop: 'handoff' }, 600, 601000), false)
  inbox.nextTurn.push('user')
  assert.equal(shouldPauseApproval(run, 600, 601000), false)
})
