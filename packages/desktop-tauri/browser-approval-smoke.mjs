import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

export async function approvalFixture(directory) {
  const bin = join(directory, 'bin')
  const project = join(directory, 'approval-project')
  const shell = join(bin, 'fixture-shell')
  const codexHome = join(directory, 'codex-home')
  await Promise.all([bin, project, codexHome].map(path => mkdir(path)))
  await writeFile(shell, `#!/bin/sh
case "$*" in
  *__ANTUMI_PATH__*) printf '__ANTUMI_PATH__%s__ANTUMI_PATH__' "$PATH" ;;
  *) exec "$RANT_SMOKE_LOGIN_SHELL" "$@" ;;
esac
`, { mode: 0o700 })
  await writeFile(join(bin, 'codex'), `#!/usr/bin/env node
const { createInterface } = require('node:readline')
const { randomUUID } = require('node:crypto')
if (process.argv.includes('--version')) {
  console.log('codex-cli 0.172.0')
  process.exit(0)
}
if (process.argv[2] !== 'app-server') process.exit(1)
const thread = { id: randomUUID() }
const turn = { id: randomUUID(), status: 'inProgress' }
const write = frame => console.log(JSON.stringify(frame))
createInterface({ input: process.stdin }).on('line', line => {
  const { id, method } = JSON.parse(line)
  if (id === undefined) return
  const result = {
    initialize: {},
    'thread/start': { thread },
    'turn/start': { turn },
    'model/list': { data: [] },
    'skills/list': { data: [] },
    'config/read': { config: {} }
  }[method] ?? {}
  write({ id, result })
  if (method === 'turn/start') write({ method: 'turn/started', params: { threadId: thread.id, turn } })
})
`, { mode: 0o700 })
  return {
    project,
    env: {
      SHELL: shell,
      RANT_SMOKE_LOGIN_SHELL: process.env.SHELL || '/bin/sh',
      PATH: `${bin}:${process.env.PATH}`,
      CODEX_HOME: codexHome
    }
  }
}

export async function withApprovalConversation(core, project, waitFor, run) {
  const { id } = await core('conversations.create', {
    agent: 'codex', projectPaths: [project], deferStart: true, permissionMode: 'ask', allowBypass: false
  })
  try {
    await core('conversations.continue', { id })
    await core('conversations.send', { id, text: 'Rant browser approval fixture' })
    await waitFor(async () => (await core('conversations.get', { id })).sessionId, 'approval fixture session')
    await run(id)
  } finally {
    await core('conversations.stop', { id })
  }
}

export async function checkBrowserApprovals({ core, waitFor, conversationId, tabId, localRedirect, destination, hits }) {
  async function navigate(url, decision, expected) {
    const result = core('browser.navigate', { conversationId, tabId, to: { url } })
    void result.catch(() => {})
    try {
      const approval = await waitFor(async () => (await core('conversations.watchChat', { id: conversationId })).items
        .find(item => item.kind === 'approval' && item.tool === 'browser_host' && item.resolution === null),
      `site approval for ${url}`)
      assert.equal(hits(), 0)
      await core('conversations.respond', { id: conversationId, requestId: approval.requestId, decision })
      const navigation = await result
      assert.equal(navigation.outcome, expected)
      return navigation
    } finally {
      await result.catch(() => {})
    }
  }
  await navigate(destination, 'deny', 'denied')
  await navigate(localRedirect, 'deny', 'denied')
  await navigate(destination, 'deny', 'denied')
  assert.equal(hits(), 0)
  const approved = await navigate(localRedirect, 'allow', 'done')
  assert.equal(approved.tab.url, destination)
  assert.match(approved.snapshot, /Approved redirect target/)
  assert.equal(hits(), 1)
}
