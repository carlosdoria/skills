import { test, beforeEach, afterEach, mock } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'

import { createStorage } from '../lib/storage.mjs'
import { fsNode } from '../lib/fs-node.mjs'
import { demandIn } from './helpers.mjs'
import { startServer } from '../dashboard/server.mjs'

const ID = 'D-K3F9X2'
let tmp

beforeEach(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'demands-dash-'))
  const storage = createStorage({ root: tmp, fs: fsNode })
  await storage.init()
  await storage.write(demandIn('created'))
})
afterEach(async () => { await fs.rm(tmp, { recursive: true, force: true }) })

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

async function changeTitle (root, id, title) {
  const storage = createStorage({ root, fs: fsNode })
  const d = await storage.read(id)
  await storage.write({ ...d, title })
}

/**
 * Abre a conexão SSE e espera os cabeçalhos. Devolve `next(name)`, que resolve
 * com o próximo evento com esse nome, `events` (todos os eventos recebidos),
 * `raw` (o texto bruto recebido) e `close()`.
 */
async function subscribe (url) {
  const ctrl = new AbortController()
  const res = await fetch(url, { signal: ctrl.signal })
  assert.equal(res.status, 200)
  assert.match(res.headers.get('content-type'), /^text\/event-stream/)
  const events = []
  const waiting = []
  let raw = ''
  let buffer = ''
  const decoder = new TextDecoder()
  ;(async () => {
    try {
      for await (const chunk of res.body) {
        const text = decoder.decode(chunk, { stream: true })
        raw += text
        buffer += text
        let i
        while ((i = buffer.indexOf('\n\n')) >= 0) {
          const block = buffer.slice(0, i)
          buffer = buffer.slice(i + 2)
          const name = /^event: (.*)$/m.exec(block)?.[1]
          const data = /^data: (.*)$/m.exec(block)?.[1]
          if (!name || data === undefined) continue
          const event = { name, data: JSON.parse(data) }
          events.push(event)
          const w = waiting.findIndex(x => x.name === name)
          if (w >= 0) waiting.splice(w, 1)[0].resolve(event.data)
        }
      }
    } catch {}
  })()
  return {
    events,
    get raw () { return raw },
    next: name => new Promise(resolve => waiting.push({ name, resolve })),
    close: () => ctrl.abort()
  }
}

function getWithHost (url, host) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, { headers: { host } }, res => { res.resume(); resolve(res.statusCode) })
    req.on('error', reject)
  })
}

test('ouve só em 127.0.0.1 e devolve o estado', async () => {
  const s = await startServer({ project: tmp, port: 0 })
  try {
    assert.match(s.url, /^http:\/\/127\.0\.0\.1:\d+$/)
    const res = await fetch(`${s.url}/api/state`)
    assert.equal(res.status, 200)
    assert.match(res.headers.get('content-type'), /^application\/json/)
    const state = await res.json()
    assert.deepEqual(Object.keys(state).sort(), ['autoApprove', 'branch', 'demands', 'errors', 'project', 'updatedAt'])
    assert.deepEqual(state.demands.map(d => d.id), [ID])
    assert.equal(state.project, path.basename(tmp))
    assert.equal(state.branch, null) // pasta temporária fora do git
    assert.equal(state.autoApprove, false)
    assert.deepEqual(state.errors, [])
    assert.ok(!Number.isNaN(Date.parse(state.updatedAt)))
  } finally {
    await s.close()
  }
})

test('autoApprove vem do config e arquivo inválido vai para errors', async () => {
  await fs.writeFile(path.join(tmp, 'demands', 'config.json'), JSON.stringify({ version: 1, autoApprove: true }))
  await fs.writeFile(path.join(tmp, 'demands', 'D-7QH2MA.md'), 'sem cabeçalho\n')
  const s = await startServer({ project: tmp, port: 0 })
  try {
    const state = await (await fetch(`${s.url}/api/state`)).json()
    assert.equal(state.autoApprove, true)
    assert.deepEqual(state.demands.map(d => d.id), [ID])
    assert.deepEqual(state.errors.map(e => e.file), ['D-7QH2MA.md'])
  } finally {
    await s.close()
  }
})

test('config.json inválido não derruba o estado', async () => {
  await fs.writeFile(path.join(tmp, 'demands', 'config.json'), '{ quebrado')
  const s = await startServer({ project: tmp, port: 0 })
  try {
    const state = await (await fetch(`${s.url}/api/state`)).json()
    assert.equal(state.autoApprove, false)
    assert.deepEqual(state.demands.map(d => d.id), [ID])
    assert.deepEqual(state.errors.map(e => e.file), ['config.json'])
  } finally {
    await s.close()
  }
})

test('mudança em demands/ chega por SSE', async () => {
  const s = await startServer({ project: tmp, port: 0 })
  const sub = await subscribe(`${s.url}/api/events`)
  try {
    const event = sub.next('state')
    await changeTitle(tmp, ID, 'Novo')
    const state = await event
    assert.equal(state.demands[0].title, 'Novo')
    assert.deepEqual(Object.keys(state).sort(), ['autoApprove', 'branch', 'demands', 'errors', 'project', 'updatedAt'])
  } finally {
    sub.close()
    await s.close()
  }
})

test('várias mudanças seguidas viram um evento só (agrupadas em 200 ms)', async () => {
  const s = await startServer({ project: tmp, port: 0 })
  const sub = await subscribe(`${s.url}/api/events`)
  try {
    const event = sub.next('state')
    await changeTitle(tmp, ID, 'Um')
    await changeTitle(tmp, ID, 'Dois')
    await changeTitle(tmp, ID, 'Três')
    assert.equal((await event).demands[0].title, 'Três')
    await sleep(500)
    assert.equal(sub.events.length, 1)
  } finally {
    sub.close()
    await s.close()
  }
})

test('arquivos .tmp e que começam com "." não disparam evento', async () => {
  const s = await startServer({ project: tmp, port: 0 })
  const sub = await subscribe(`${s.url}/api/events`)
  try {
    const dir = path.join(tmp, 'demands')
    await fs.writeFile(path.join(dir, `.${ID}.md.a1b2c3.tmp`), 'x')
    await fs.writeFile(path.join(dir, '.oculto'), 'x')
    await fs.writeFile(path.join(dir, 'rascunho.tmp'), 'x')
    await fs.rm(path.join(dir, '.oculto'))
    await sleep(700)
    assert.equal(sub.events.length, 0)

    // controle: uma mudança de verdade continua chegando
    const event = sub.next('state')
    await changeTitle(tmp, ID, 'Depois')
    assert.equal((await event).demands[0].title, 'Depois')
  } finally {
    sub.close()
    await s.close()
  }
})

test('demands/ apagada e recriada (troca de branch) continua sendo observada', async () => {
  const s = await startServer({ project: tmp, port: 0 })
  const sub = await subscribe(`${s.url}/api/events`)
  try {
    const gone = sub.next('state')
    await fs.rm(path.join(tmp, 'demands'), { recursive: true })
    assert.deepEqual((await gone).demands, [])

    const back = sub.next('state')
    const storage = createStorage({ root: tmp, fs: fsNode })
    await storage.init()
    await storage.write(demandIn('todo', { title: 'De volta' }))
    const state = await back
    assert.equal(state.demands.length, 1)
    assert.equal(state.demands[0].title, 'De volta')

    const later = sub.next('state')
    await changeTitle(tmp, ID, 'Ainda observada')
    assert.equal((await later).demands[0].title, 'Ainda observada')
  } finally {
    sub.close()
    await s.close()
  }
})

test('manda ": ping" a cada 15 s', async () => {
  mock.timers.enable({ apis: ['setInterval'] })
  let s, sub
  try {
    s = await startServer({ project: tmp, port: 0 })
    sub = await subscribe(`${s.url}/api/events`)
    assert.doesNotMatch(sub.raw, /: ping/)
    mock.timers.tick(15000)
    for (let i = 0; i < 50 && !/: ping\n\n/.test(sub.raw); i++) await sleep(10)
    assert.match(sub.raw, /^: ping$/m)
  } finally {
    mock.timers.reset()
    sub?.close()
    await s?.close()
  }
})

test('não serve arquivo fora de public/', async () => {
  const s = await startServer({ project: tmp, port: 0 })
  try {
    for (const p of [
      '/..%2F..%2Fpackage.json',
      '/..%2fserver.mjs',
      '/%2e%2e/server.mjs',
      '/..%5Cserver.mjs',
      '/vendor/..%2F..%2Fserver.mjs',
      '/%2Fetc%2Fpasswd',
      '/index.html%00',
      '/%E0%A4%A',
      '/nao-existe.js',
      '/vendor'
    ]) {
      assert.equal((await fetch(`${s.url}${p}`)).status, 404, p)
    }
  } finally {
    await s.close()
  }
})

test('recusa Host estranho (DNS rebinding) e métodos que não são GET', async () => {
  const s = await startServer({ project: tmp, port: 0 })
  try {
    const { port } = new URL(s.url)
    assert.equal(await getWithHost(`${s.url}/api/state`, 'exemplo.invalid'), 403)
    assert.equal(await getWithHost(`${s.url}/api/state`, `localhost:${port}`), 200)
    assert.equal((await fetch(`${s.url}/api/state`, { method: 'POST' })).status, 405)
  } finally {
    await s.close()
  }
})

test('host diferente de 127.0.0.1 é recusado', async () => {
  await assert.rejects(startServer({ project: tmp, port: 0, host: '0.0.0.0' }), /127\.0\.0\.1/)
})

test('close() encerra conexões SSE abertas', async () => {
  const s = await startServer({ project: tmp, port: 0 })
  const sub = await subscribe(`${s.url}/api/events`)
  await s.close()
  sub.close()
  await assert.rejects(fetch(`${s.url}/api/state`))
})
