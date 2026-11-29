#!/usr/bin/env node
// Servidor do dashboard de demandas: Node 18+, sem dependências npm, ouvindo só
// em 127.0.0.1. Lê as demandas pelo armazenamento (lib/storage.mjs), observa a
// pasta demands/ e manda cada mudança para a página por Server-Sent Events.
//
// Uso: node server.mjs --project <pasta> [--port N]

import http from 'node:http'
import { realpathSync, watch } from 'node:fs'
import { readFile, realpath, stat } from 'node:fs/promises'
import { execFile } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { createStorage } from '../lib/storage.mjs'
import { fsNode } from '../lib/fs-node.mjs'

const HOST = '127.0.0.1'
const DEBOUNCE_MS = 200
const PING_MS = 15000
const PUBLIC_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'public')

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.md': 'text/plain; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8'
}

// A página só fala com este servidor. Alpine.js (build padrão) avalia as
// expressões com new Function, por isso 'unsafe-eval'. O sl-icon do Shoelace lê
// os ícones "system" (embutidos como data: URL) com fetch, por isso data: em
// connect-src; nada disso sai da máquina.
const CSP = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-eval'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self'",
  "connect-src 'self' data:",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'"
].join('; ')

/** Arquivos que não disparam evento: temporários do fsNode.write e ocultos. */
const ignored = name => name.startsWith('.') || name.endsWith('.tmp')

function gitBranch (cwd) {
  return new Promise(resolve => {
    execFile('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd, timeout: 5000 }, (err, stdout) => {
      resolve(err ? null : stdout.trim() || null)
    })
  })
}

/**
 * Caminho em public/ para o pathname pedido, ou null se não pode ser servido.
 * O pathname chega codificado: decodifica uma vez e confere que o resultado,
 * já resolvido, continua dentro de public/ (também depois de seguir links).
 */
async function publicFile (pathname) {
  let decoded
  try {
    decoded = decodeURIComponent(pathname)
  } catch {
    return null
  }
  if (decoded.includes('\0') || decoded.includes('\\')) return null
  if (decoded === '/') decoded = '/index.html'
  const file = path.resolve(PUBLIC_DIR, '.' + decoded)
  if (!file.startsWith(PUBLIC_DIR + path.sep)) return null
  try {
    const [realFile, realBase] = await Promise.all([realpath(file), realpath(PUBLIC_DIR)])
    if (!realFile.startsWith(realBase + path.sep)) return null
    if (!(await stat(realFile)).isFile()) return null
    return realFile
  } catch {
    return null
  }
}

/**
 * @param {{ project: string, port?: number, host?: '127.0.0.1' }} options
 * @returns {Promise<{ url: string, close(): Promise<void> }>}
 */
export async function startServer ({ project, port, host = HOST } = {}) {
  if (host !== HOST) throw new Error(`o dashboard só ouve em ${HOST} (recebido: ${host})`)
  if (typeof project !== 'string' || project === '') throw new Error('informe a pasta do projeto')
  const root = path.resolve(project)
  const demandsDir = path.join(root, 'demands')
  const storage = createStorage({ root, fs: fsNode })

  if (port === undefined || port === null) {
    port = (await storage.readConfig()).dashboard.port
  }
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error(`porta inválida: ${port}`)

  async function buildState () {
    const errors = []
    let autoApprove = false
    try {
      autoApprove = (await storage.readConfig()).autoApprove === true
    } catch (err) {
      errors.push({ file: 'config.json', error: err.message })
    }
    let demands = []
    try {
      const listed = await storage.list()
      demands = listed.demands
      errors.push(...listed.errors)
    } catch (err) {
      errors.push({ file: 'demands/', error: err.message })
    }
    return {
      project: path.basename(root),
      branch: await gitBranch(root),
      autoApprove,
      updatedAt: new Date().toISOString(),
      demands,
      errors
    }
  }

  // --- SSE ---------------------------------------------------------------
  const clients = new Set()
  const send = text => { for (const res of clients) res.write(text) }

  // Só manda evento quando o estado muda de fato. O fs.watch do macOS entrega,
  // logo ao ligar, eventos de gravações anteriores; sem esta comparação eles
  // virariam eventos falsos (e, num teste, um estado velho).
  const keyOf = state => JSON.stringify({ ...state, updatedAt: null })
  let lastKey = null
  let timer = null
  let closed = false
  function schedule () {
    if (closed) return
    clearTimeout(timer)
    timer = setTimeout(async () => {
      timer = null
      if (clients.size === 0) return
      const state = await buildState()
      const key = keyOf(state)
      if (closed || key === lastKey) return
      lastKey = key
      send(`event: state\ndata: ${JSON.stringify(state)}\n\n`)
    }, DEBOUNCE_MS)
  }

  const ping = setInterval(() => send(': ping\n\n'), PING_MS)
  ping.unref?.()

  // --- Observação da pasta ----------------------------------------------
  // demands/ pode não existir ainda, ou ser apagada e recriada (troca de
  // branch). A raiz do projeto é observada só para religar o observador de
  // demands/ quando isso acontece.
  let demandsWatcher = null
  let demandsIno = null
  async function inoOf (p) {
    try { return (await stat(p)).ino } catch { return null }
  }
  async function watchDemands () {
    const ino = await inoOf(demandsDir)
    if (closed || (demandsWatcher && ino === demandsIno)) return
    demandsWatcher?.close()
    demandsWatcher = null
    demandsIno = ino
    if (ino === null) return
    try {
      demandsWatcher = watch(demandsDir, (_type, name) => {
        if (name && ignored(String(name))) return
        schedule()
      })
      demandsWatcher.on('error', () => { demandsWatcher?.close(); demandsWatcher = null })
    } catch {
      demandsWatcher = null
    }
  }
  await watchDemands()
  let rootWatcher = null
  try {
    rootWatcher = watch(root, (_type, name) => {
      if (String(name) !== 'demands') return
      watchDemands().then(schedule, schedule)
    })
    rootWatcher.on('error', () => {})
  } catch {}

  // --- HTTP ----------------------------------------------------------------
  let allowedHosts = []

  const server = http.createServer(async (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Referrer-Policy', 'no-referrer')
    const fail = (status, text) => {
      res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8' })
      res.end(text + '\n')
    }

    // Defesa contra DNS rebinding: só atende quem chegou por 127.0.0.1 ou localhost.
    if (!allowedHosts.includes(String(req.headers.host ?? '').toLowerCase())) return fail(403, 'host não permitido')
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.setHeader('Allow', 'GET, HEAD')
      return fail(405, 'método não permitido')
    }

    let pathname
    try {
      pathname = new URL(req.url, 'http://127.0.0.1').pathname
    } catch {
      return fail(404, 'não encontrado')
    }

    try {
      if (pathname === '/api/state') {
        const body = JSON.stringify(await buildState())
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
        return res.end(req.method === 'HEAD' ? undefined : body)
      }

      if (pathname === '/api/events') {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-store',
          Connection: 'keep-alive'
        })
        if (req.method === 'HEAD') return res.end()
        res.write('retry: 2000\n\n')
        clients.add(res)
        req.on('close', () => clients.delete(res))
        return
      }

      const file = await publicFile(pathname)
      if (!file) return fail(404, 'não encontrado')
      const content = await readFile(file)
      const headers = {
        'Content-Type': TYPES[path.extname(file).toLowerCase()] ?? 'application/octet-stream',
        'Cache-Control': 'no-cache'
      }
      if (file.endsWith('.html')) headers['Content-Security-Policy'] = CSP
      res.writeHead(200, headers)
      res.end(req.method === 'HEAD' ? undefined : content)
    } catch (err) {
      if (!res.headersSent) fail(500, `erro: ${err.message}`)
      else res.end()
    }
  })

  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject)
      server.listen(port, HOST, () => { server.off('error', reject); resolve() })
    })
  } catch (err) {
    closed = true
    clearInterval(ping)
    demandsWatcher?.close()
    rootWatcher?.close()
    throw err
  }

  lastKey = keyOf(await buildState())
  const actualPort = server.address().port
  allowedHosts = [`${HOST}:${actualPort}`, `localhost:${actualPort}`]

  return {
    url: `http://${HOST}:${actualPort}`,
    async close () {
      if (closed) return
      closed = true
      clearTimeout(timer)
      clearInterval(ping)
      demandsWatcher?.close()
      rootWatcher?.close()
      for (const res of clients) res.end()
      clients.clear()
      await new Promise(resolve => {
        server.close(() => resolve())
        server.closeAllConnections?.()
      })
    }
  }
}

// --- CLI ---------------------------------------------------------------------

function parseArgs (argv) {
  const out = {}
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--project') out.project = argv[++i]
    else if (arg === '--port') out.port = argv[++i]
    else throw new Error(`argumento desconhecido: ${arg}`)
  }
  if (!out.project) throw new Error('falta --project <pasta>')
  if (out.port !== undefined) {
    if (!/^\d+$/.test(out.port)) throw new Error(`porta inválida: ${out.port}`)
    out.port = Number(out.port)
  }
  return out
}

async function main () {
  let args
  try {
    args = parseArgs(process.argv.slice(2))
  } catch (err) {
    console.error(`${err.message}\nuso: node server.mjs --project <pasta> [--port N]`)
    process.exit(2)
  }
  let s
  try {
    s = await startServer(args)
  } catch (err) {
    const msg = err.code === 'EADDRINUSE' ? `a porta ${args.port ?? 'do config'} já está em uso` : err.message
    console.error(`não foi possível subir o dashboard: ${msg}`)
    process.exit(1)
  }
  console.log(`Dashboard de demandas em ${s.url}`)
  const stop = () => { s.close().then(() => process.exit(0)) }
  process.on('SIGINT', stop)
  process.on('SIGTERM', stop)
}

// Roda o CLI só quando este arquivo é o script principal. O Node resolve links
// simbólicos no import.meta.url, mas não no argv[1]: compara os caminhos reais,
// para o dashboard subir mesmo quando o caminho do plugin passa por um link.
function isMain () {
  if (!process.argv[1]) return false
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))
  } catch {
    return false
  }
}

if (isMain()) main()
