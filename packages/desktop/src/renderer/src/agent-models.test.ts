import { describe, expect, it, vi } from 'vitest'
import { createRpcClient, ModelProvider, type RpcConnection } from '@antumi/protocol'
import { askAgentCatalog, cachedAgentCatalog } from './agent-models'

const catalog = (id: string) => ({ models: [{ id, label: id, description: null, efforts: [], isDefault: true }] })

// A connection whose calls are answered by hand, as core would.
function connection() {
  const send = vi.fn()
  const rpc = { ...createRpcClient(send), features: [], close() {}, closed: Promise.resolve() } as RpcConnection
  const answer = (result: unknown) => {
    const request = JSON.parse(send.mock.calls.at(-1)![0])
    rpc.receive(JSON.stringify({ jsonrpc: '2.0', id: request.id, result }))
    return request
  }
  const notify = (params: Record<string, unknown>) => rpc.receive(JSON.stringify({ jsonrpc: '2.0', method: 'conversations.catalogChanged', params }))
  // The answer reaches the picker through the client's own promise chain.
  const settled = () => new Promise((resolve) => setTimeout(resolve, 0))
  return { rpc, send, answer, notify, settled }
}

const provider = ModelProvider.parse({
  id: 'example', name: 'Example', preset: 'custom', anthropic: null,
  openai: { responsesUrl: 'https://example.com/v1', chatUrl: null },
  models: [{ id: 'model', label: null, contextWindow: null, maxOutput: null, efforts: [] }],
  defaultModel: 'model', smallModel: 'model', agents: ['claude'], hasKey: true, revision: 1, createdAt: 0, updatedAt: 0
})

describe('the agent model lists a connection keeps', () => {
  it('asks once for a list however many pickers show it', async () => {
    const { rpc, send, answer, settled } = connection()
    expect(askAgentCatalog(rpc, 'claude')).toBeUndefined()
    expect(askAgentCatalog(rpc, 'claude')).toBeUndefined()
    expect(send).toHaveBeenCalledTimes(1)
    answer(catalog('sonnet'))
    await settled()
    expect(send).toHaveBeenCalledTimes(1)
    expect(cachedAgentCatalog(rpc, 'claude')).toEqual(catalog('sonnet'))
  })

  it('drops the list it holds when core says the agent lists new models', async () => {
    const { rpc, answer, notify, settled } = connection()
    askAgentCatalog(rpc, 'claude')
    answer(catalog('sonnet'))
    await settled()
    expect(cachedAgentCatalog(rpc, 'claude')).toEqual(catalog('sonnet'))
    let told = 0
    rpc.on('conversations.catalogChanged', () => told++)
    notify({ agent: 'claude', catalog: catalog('opus') })
    expect(told).toBe(1)
    expect(cachedAgentCatalog(rpc, 'claude')).toEqual(catalog('opus'))
  })

  it('asks again once told, without one it was answered after a newer one came', async () => {
    const { rpc, send, answer, notify, settled } = connection()
    askAgentCatalog(rpc, 'claude')
    notify({ agent: 'claude' })
    expect(cachedAgentCatalog(rpc, 'claude')).toBeUndefined()
    // The answer to the question asked before the notice is not what core lists now.
    answer(catalog('old'))
    await settled()
    expect(cachedAgentCatalog(rpc, 'claude')).toBeUndefined()
    askAgentCatalog(rpc, 'claude')
    expect(send).toHaveBeenCalledTimes(2)
    answer(catalog('new'))
    await settled()
    expect(cachedAgentCatalog(rpc, 'claude')).toEqual(catalog('new'))
  })

  it('keeps a provider’s list apart from the agent’s own', async () => {
    const { rpc, answer, settled } = connection()
    askAgentCatalog(rpc, 'claude')
    answer(catalog('sonnet'))
    await settled()
    expect(cachedAgentCatalog(rpc, 'claude', provider)).toBeUndefined()
    expect(cachedAgentCatalog(rpc, 'claude')).toEqual(catalog('sonnet'))
  })
})
