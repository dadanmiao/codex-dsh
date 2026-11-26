const tokenFields = ['inputTokens', 'outputTokens', 'totalTokens', 'cacheReadTokens', 'cacheWriteTokens', 'reasoningTokens']

export function summarize(events, from = 0) {
  let result = { text: '', outcome: 'unknown' }
  const totals = {}
  let usageCount = 0
  const coverage = {}
  let requests = 0
  let route
  for (const event of events) {
    if (event.seq < from) continue
    const data = event.data
    if (event.type === 'turn/start') result = { text: '', outcome: 'running', route }
    if (event.type === 'step/start') requests++
    if (event.type === 'request/header') {
      const { provider, model, reasoningEffort } = data.header.config
      result.route = route = { provider, model, reasoningEffort }
    }
    if (event.type === 'assistant/message' || event.type === 'assistant/attempt') {
      const usage = data.stream?.findLast(item => item.type === 'chunk' && item.chunk.type === 'usage')?.chunk.usage
      if (usage) {
        usageCount++
        for (const field of tokenFields) {
          if (!Number.isFinite(usage[field])) continue
          totals[field] = (totals[field] ?? 0) + usage[field]
          coverage[field] = (coverage[field] ?? 0) + 1
        }
      }
      if (event.type !== 'assistant/message') continue
      const text = (data.message?.content ?? []).filter(block => block.type === 'text').map(block => block.text).join('')
      if (text.trim()) result.text = text
    }
    if (event.type === 'turn/end') {
      result.outcome = data.reason.kind
      result.endedAt = event.time
      if (data.reason.kind === 'error') result.errorCode = data.reason.error?.code
    }
  }
  const max = 4000
  if (result.text.length > max) {
    result.text = result.text.slice(0, max)
    result.truncated = true
  }
  if (usageCount) result.usage = { reportedResponses: usageCount, totals, coverage }
  result.steps = requests
  return result
}
