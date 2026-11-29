import { test, beforeEach, afterEach, mock } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { spawn } from 'node:child_process'

import { createStorage } from '../lib/storage.mjs'
import { fsNode } from '../lib/fs-node.mjs'
import { demandIn } from './helpers.mjs'
import { startServer } from '../dashboard/server.mjs'

const ID = 'D-K3F9X2'
const NOW_ISO = '2026-11-28T13:00:00.000Z'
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

/**
 * Roda o CLI e espera a linha com a URL. Resolve com { url, child } ou rejeita
 * se o processo sair antes (ou em 10 s), com o que ele escreveu.
 */
function runCli (script, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [script, ...args], { stdio: ['ignore', 'pipe', 'pipe'] })
    let out = ''
    const timer = setTimeout(() => { child.kill(); reject(new Error(`sem URL em 10 s: ${out}`)) }, 10000)
    const onData = chunk => {
      out += chunk
      const url = /http:\/\/127\.0\.0\.1:\d+/.exec(out)?.[0]
      if (url) { clearTimeout(timer); resolve({ url, child }) }
    }
    child.stdout.on('data', onData)
    child.stderr.on('data', chunk => { out += chunk })
    child.on('exit', code => { clearTimeout(timer); reject(new Error(`o CLI saiu com ${code} sem ouvir: ${out}`)) })
  })
}

test('CLI sobe quando o caminho do plugin passa por um link simbólico', async () => {
  const links = await fs.mkdtemp(path.join(os.tmpdir(), 'demands-link-'))
  const plugin = path.join(links, 'plugin')
  await fs.symlink(fileURLToPath(new URL('..', import.meta.url)), plugin, 'dir')
  let child
  try {
    const run = await runCli(path.join(plugin, 'dashboard', 'server.mjs'), ['--project', tmp, '--port', '0'])
    child = run.child
    const state = await (await fetch(`${run.url}/api/state`)).json()
    assert.deepEqual(state.demands.map(d => d.id), [ID])
  } finally {
    if (child && child.exitCode === null) {
      const exited = new Promise(resolve => child.once('exit', resolve))
      child.kill('SIGTERM')
      await exited
    }
    await fs.rm(links, { recursive: true, force: true })
  }
})

test('serve index.html em / e arquivos de public/', async () => {
  const s = await startServer({ project: tmp, port: 0 })
  try {
    const res = await fetch(`${s.url}/`)
    assert.equal(res.status, 200)
    assert.match(res.headers.get('content-type'), /^text\/html/)
    assert.match(await res.text(), /<html/i)
    const csp = res.headers.get('content-security-policy')
    assert.match(csp, /default-src 'self'/)
    assert.match(csp, /connect-src 'self'/)
    assert.doesNotMatch(csp, /https?:/)
    const js = await fetch(`${s.url}/app.js`)
    assert.equal(js.status, 200)
    assert.match(js.headers.get('content-type'), /javascript/)
  } finally {
    await s.close()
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

// --- Tela (public/) -------------------------------------------------------

const PUBLIC = fileURLToPath(new URL('../dashboard/public/', import.meta.url))

async function filesUnder (dir) {
  const out = []
  for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name)
    if (entry.isDirectory()) out.push(...await filesUnder(p))
    else out.push(p)
  }
  return out
}

test('a tela não aponta para nada fora de 127.0.0.1', async () => {
  const own = (await filesUnder(PUBLIC)).filter(f => !f.includes(`${path.sep}vendor${path.sep}`) && /\.(html|js|css)$/.test(f))
  assert.ok(own.length >= 3)
  for (const f of own) {
    const urls = (await fs.readFile(f, 'utf8')).match(/https?:\/\/[^\s'"`)<>]*/g) ?? []
    assert.deepEqual(urls.filter(u => !/^https?:\/\/127\.0\.0\.1[:/]/.test(u) && !/^https?:\/\/$/.test(u)), [], f)
  }
})

test('index.html só carrega arquivos locais e usa os nomes em inglês da API', async () => {
  const html = await fs.readFile(path.join(PUBLIC, 'index.html'), 'utf8')
  const refs = [...html.matchAll(/(?<![:\w-])(?:src|href)="([^"]+)"/g)].map(m => m[1])
  assert.ok(refs.length >= 5)
  for (const r of refs) assert.match(r, /^(?:data:|[\w./-]+$)/, r)
  const app = await fs.readFile(path.join(PUBLIC, 'app.js'), 'utf8')
  assert.match(app, /'\/api\/state'/)
  assert.match(app, /'\/api\/events'/)
  assert.match(app, /addEventListener\('state'/)
})

test('tudo o que a tela carrega existe em public/ e é servido', async () => {
  const html = await fs.readFile(path.join(PUBLIC, 'index.html'), 'utf8')
  const refs = [...html.matchAll(/(?<![:\w-])(?:src|href)="([^"]+)"/g)].map(m => m[1]).filter(r => !r.startsWith('data:'))
  const shoelace = ['utilities/base-path.js', ...['drawer', 'badge', 'alert'].map(n => `components/${n}/${n}.js`)].map(f => `vendor/shoelace/${f}`)
  const s = await startServer({ project: tmp, port: 0 })
  try {
    for (const r of [...refs, ...shoelace, 'vendor/VERSIONS.md']) {
      assert.equal((await fetch(`${s.url}/${r}`)).status, 200, r)
    }
  } finally {
    await s.close()
  }
})

/**
 * Carrega public/app.js no Node com window/document falsos e devolve o objeto
 * do componente Alpine "dashboard". `withMarked` põe o marked de vendor/ em window.
 */
async function loadApp (t, { withMarked = true } = {}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'demands-app-'))
  const file = path.join(dir, 'app.mjs')
  await fs.writeFile(file, await fs.readFile(path.join(PUBLIC, 'app.js'), 'utf8'))
  let init = null
  let factory = null
  const g = globalThis
  const saved = { window: g.window, document: g.document }
  const marked = withMarked ? createRequire(import.meta.url)('../dashboard/public/vendor/marked/marked.umd.js') : undefined
  g.window = {
    marked,
    matchMedia: () => ({ matches: false, addEventListener () {} }),
    Alpine: { data: (name, fn) => { if (name === 'dashboard') factory = fn } }
  }
  g.document = {
    documentElement: { classList: { toggle () {} } },
    addEventListener: (name, fn) => { if (name === 'alpine:init') init = fn }
  }
  t.after(() => { g.window = saved.window; g.document = saved.document })
  const warn = console.warn
  console.warn = () => {}
  try {
    await import(file + `?t=${Date.now()}`)
    init()
    return factory()
  } finally {
    console.warn = warn
    await fs.rm(dir, { recursive: true, force: true })
  }
}

test('Markdown: HTML embutido aparece como texto, imagens não carregam, só links http(s)', async t => {
  const app = await loadApp(t)
  const out = app.renderMarkdown([
    '## Plano',
    '',
    '<script>alert(1)</script>',
    '',
    'texto <b>negrito</b> e <img src=x onerror=alert(1)>',
    '',
    '![foto](http' + '://exemplo.invalid/a.png)',
    '',
    '[ruim](javascript:alert(1)) e [bom](https' + '://exemplo.invalid/pr/1)'
  ].join('\n'))
  assert.doesNotMatch(out, /<script/i)
  assert.doesNotMatch(out, /<b>/)
  assert.doesNotMatch(out, /<img/i)
  assert.doesNotMatch(out, /href="javascript:/i)
  assert.match(out, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/)
  assert.match(out, /&lt;b&gt;negrito&lt;\/b&gt;/)
  assert.match(out, /\[imagem: foto\]/)
  assert.match(out, /<a href="https:\/\/exemplo\.invalid\/pr\/1" target="_blank" rel="noopener noreferrer">bom<\/a>/)
  assert.match(out, /<h2[^>]*>Plano<\/h2>/)
})

test('sem marked, o Markdown aparece como texto escapado', async t => {
  const app = await loadApp(t, { withMarked: false })
  assert.equal(app.renderMarkdown('<b>x</b>'), '<pre class="raw">&lt;b&gt;x&lt;/b&gt;</pre>')
})

test('tela: colunas, selos, plano traduzido e linha do tempo do mais novo ao mais antigo', async t => {
  const app = await loadApp(t)
  assert.deepEqual(app.columns.map(c => c.label), ['Criada', 'Planejada', 'To-do', 'Fazendo', 'Concluída'])

  const a = demandIn('doing', {
    id: 'D-AAAAAA',
    history: [
      { at: '2026-11-28T10:00:00-03:00', from: null, to: 'created', by: 'voce', machine: 'mac-a', approved: null },
      { at: '2026-11-28T12:00:00-03:00', from: 'todo', to: 'doing', by: 'voce', machine: 'mac-a', approved: 'auto' }
    ]
  })
  const b = demandIn('created', {
    id: 'D-BBBBBB',
    awaiting: 'Aprovar o planejamento',
    planning: true,
    history: [{ at: '2026-11-28T11:00:00-03:00', from: null, to: 'created', by: 'voce', machine: 'mac-b', approved: null }]
  })
  app.apply({ project: 'p', branch: 'main', autoApprove: true, updatedAt: NOW_ISO, demands: [a, b], errors: [] })

  assert.deepEqual(app.byState('doing').map(d => d.id), ['D-AAAAAA'])
  assert.deepEqual(app.byState('created').map(d => d.id), ['D-BBBBBB'])
  assert.equal(app.doingText(a), 'em Fazendo por voce em mac-a')
  assert.deepEqual(app.timeline.map(e => `${e.id}:${e.to}`), ['D-AAAAAA:doing', 'D-BBBBBB:created', 'D-AAAAAA:created'])
  assert.equal(app.moveText(app.timeline[0]), 'To-do → Fazendo')
  assert.match(app.whoText(app.timeline[0]), /aprovado no modo automático/)

  const plan = app.sectionsOf(a).find(s => s.key === 'Plan')
  assert.equal(plan.label, 'Plano')
  assert.match(plan.text, /^### Visão geral$/m)
  assert.match(plan.text, /^### Prompt de execução$/m)
  assert.match(plan.text, /^#### Goal$/m) // o prompt de execução fica como está
  assert.deepEqual(app.sectionsOf(b).map(s => s.label), ['Ideia'])
})
