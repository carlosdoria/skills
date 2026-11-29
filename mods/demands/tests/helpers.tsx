// Mundo simulado para os testes do mod (claude plugin test): os hooks daqui
// ficam abaixo do plugin e fazem o papel do engine (arquivos, processos,
// ambiente, agentes, diálogos e notificações).
import type { On } from 'claude-code'
import { createStorage, readPlan, withPlan, type Demand, type Plan } from '../hooks/lib'
export { readPlan, withPlan }
// @ts-expect-error tests/helpers.mjs não tem .d.ts; tipos declarados abaixo
import * as shared from './helpers.mjs'

type MemoryFs = {
  files: Map<string, string>
  read(path: string): Promise<string>
  write(path: string, text: string): Promise<void>
  list(dir: string): Promise<string[]>
  exists(path: string): Promise<boolean>
}
const memoryFs: (initial?: Record<string, string>) => MemoryFs = shared.memoryFs
export const fullPlan: () => Plan = shared.fullPlan
export const demandIn: (state: Demand['state'], overrides?: Partial<Demand>) => Demand = shared.demandIn
export const NOW: string = shared.NOW
// @ts-expect-error lib/hash.mjs não tem .d.ts
import * as hash from '../lib/hash.mjs'
export const sha256Hex: (text: string) => string = hash.sha256Hex

/** Pasta do plugin, como $.plugin.root a vê (o $ do teste é o do engine). */
export const PLUGIN_ROOT: string = (import.meta as unknown as { dir: string }).dir.replace(/\/tests$/, '')
/** Raiz do repositório do plugin (público). */
export const SKILLS_ROOT: string = PLUGIN_ROOT.replace(/\/mods\/demands$/, '')
/** git common dir fictício do repositório do plugin (padrão bare + worktrees). */
export const SKILLS_COMMON = '/repos/skills/.bare'

export const DISMISS = Symbol('dismiss')
export const HOME = '/home/u'

type Answer = string | typeof DISMISS
type Options = {
  /** Pasta atual do shell ($.session.cwd), que acompanha o cd. */
  cwd?: string
  /** Raiz da sessão ($.session.root); padrão: cwd. */
  sessionRoot?: string
  /** Repositórios aninhados: pasta -> toplevel. */
  repos?: Record<string, string>
  /** Saída de `git rev-parse --show-toplevel`; null = fora de um repositório git. */
  toplevel?: string | null
  withoutConfig?: boolean
  config?: Record<string, unknown>
  demands?: Demand[]
  /** Arquivos extras em <raiz>/demands/, por nome. */
  extras?: Record<string, string>
  /** Arquivos com caminho absoluto. */
  files?: Record<string, string>
  agents?: Array<{ id: string, type: string }>
  answers?: Answer[]
  autoApprove?: boolean
  userName?: string | null
  hostname?: string
  /** Faz fs.* falhar, para testar a negação por falha. */
  brokenFs?: boolean
  /** git common dir por pasta (padrão: o repositório do plugin em SKILLS_COMMON). */
  commonDirs?: Record<string, string>
  /** Links simbólicos: caminho do link -> destino. */
  links?: Record<string, string>
  /** demands/config.json com mudança fora do HEAD: alterado ou não rastreado. */
  configChange?: 'modified' | 'untracked'
  /** Mudança no config só numa raiz (S ou W): raiz -> tipo. Vale sobre configChange. */
  configChangeAt?: Record<string, 'modified' | 'untracked'>
  /** Roda enquanto o diálogo de aprovação está aberto (simula mudanças nesse meio-tempo). */
  onAsk?: (w: { store: ReturnType<typeof createStorage>, worktrees: Record<string, string> }) => void | Promise<void>
  /** Arquivos já staged na worktree antes do complete (o commit não deve levá-los). */
  staged?: string[]
  /** Força a lista de arquivos que `git show --name-only HEAD` devolve. */
  commitFiles?: string[]
  /** Qual comando git do complete falha (add, commit ou push). */
  gitFails?: 'add' | 'commit' | 'push'
  /** Quantas vezes o comando de gitFails falha (padrão: sempre). */
  gitFailsTimes?: number
  /** Gravações dentro desta pasta falham (simula disco com problema numa cópia). */
  failWritesUnder?: string
  /** Quantas gravações em failWritesUnder falham (padrão: todas). */
  failWritesTimes?: number
  /** Nesta pasta, as gravações falham depois que uma de failWritesUnder falhou (simula falha no desfazer). */
  failUndoUnder?: string
  /** Repositório no padrão bare + worktree (git common dir bare). */
  bare?: boolean
  /** Branch atual da raiz do repositório principal. */
  rootBranch?: string
  /** Worktrees que já existem: pasta -> branch. */
  worktrees?: Record<string, string>
  /** Branches que já existem, além das das worktrees. */
  branches?: readonly string[]
  /** Branch para onde aponta origin/HEAD. */
  originHead?: string
  /** Conteúdo de demands/<arquivo> no HEAD da raiz (arquivos rastreados). */
  tracked?: Record<string, string>
  /** Demandas gravadas em outras raízes (ex.: na worktree): raiz -> demandas. */
  demandsAt?: Record<string, Demand[]>
  /** Simula o processo do dashboard: 'alive' fica rodando, 'exits' termina logo. */
  spawn?: 'alive' | 'exits'
}

export type World = ReturnType<typeof world>

/**
 * Liga o mundo simulado. Chame dentro do teste, antes de agir.
 * As demandas recebidas são gravadas pelo armazenamento real, em memória.
 */
export async function setup (on: On, options: Options = {}) {
  const w = world(on, options)
  if (!options.withoutConfig) {
    await w.store.init()
    if (options.config || options.autoApprove !== undefined) {
      await w.fs.write(`${w.root}/demands/config.json`, JSON.stringify({ version: 1, autoApprove: options.autoApprove ?? false, ...options.config }))
    }
  }
  for (const d of options.demands ?? []) await w.store.write(d)
  for (const [name, text] of Object.entries(options.extras ?? {})) await w.fs.write(`${w.root}/demands/${name}`, text)
  for (const [at, list] of Object.entries(options.demandsAt ?? {})) {
    const other = createStorage({ root: at, fs: w.fs })
    if (!options.withoutConfig) await other.init()
    for (const d of list) await other.write(d)
  }
  return w
}

function world (on: On, options: Options) {
  const cwd = options.cwd ?? '/p'
  const sessionRoot = options.sessionRoot ?? cwd
  const toplevel = options.toplevel === undefined ? '/p' : options.toplevel
  const under = (dir: string, base: string) => dir === base || dir.startsWith(base.replace(/\/+$/, '') + '/')
  /** Toplevel do git para uma pasta: repositório aninhado mais fundo, senão o principal. */
  /** Worktrees: pasta -> branch (a do repositório principal incluída). */
  const worktrees: Record<string, string> = { ...(toplevel !== null ? { [toplevel]: options.rootBranch ?? 'main' } : {}), ...(options.worktrees ?? {}) }
  const branches = new Set([...(options.branches ?? []), ...Object.values(worktrees)])
  const toplevelOf = (dir: string): string | null => {
    const repos = { ...Object.fromEntries(Object.keys(worktrees).map(k => [k, k])), ...(options.repos ?? {}) }
    const nested = Object.keys(repos).filter(k => k !== toplevel && under(dir, k)).sort((a, b) => b.length - a.length)[0]
    if (nested) return repos[nested]!
    return toplevel !== null && under(dir, toplevel) ? toplevel : null
  }
  const root = toplevelOf(sessionRoot) ?? sessionRoot
  const links = options.links ?? {}
  /** Caminho com todos os links seguidos, como realpath. */
  const realOf = (path: string): string => {
    let p = path
    for (let n = 0; n < 10; n++) {
      const link = Object.keys(links).filter(k => under(p, k)).sort((a, b) => b.length - a.length)[0]
      if (!link) return p
      p = links[link]! + p.slice(link.length)
    }
    return p
  }
  const fs = memoryFs(options.files ?? {})
  const store = createStorage({ root, fs })
  const answers = [...(options.answers ?? [])]
  const questions: Array<{ question: string, options: string[] }> = []
  /** `awaiting` de cada demanda no momento em que a pergunta abriu. */
  const awaitingAtAsk: Array<Record<string, string | null>> = []
  const notifications: Array<{ text: string, title?: string, key?: string }> = []
  const runs: string[][] = []
  /** Índice do git simulado (arquivos staged) e arquivos do último commit. */
  const index = new Set<string>(options.staged ?? [])
  let lastCommit: string[] = []
  /** Arquivos (caminho absoluto) sem mudança desde o último commit. */
  const committed = new Set<string>()
  let gitFailures = 0
  let writeFailures = 0
  const configChanges: Record<string, 'modified' | 'untracked'> = { ...(options.configChangeAt ?? {}) }
  const changeAt = (dir: string | null) => (dir !== null ? configChanges[dir] : undefined) ?? options.configChange
  /** Pasta (cwd) de cada processo rodado, na mesma ordem de `runs`. */
  const runCwds: Array<string | undefined> = []
  const spawns: string[][] = []
  const commands: string[] = []
  const tools: Array<{ name: string, isDeferred?: unknown, inputSchema?: unknown }> = []
  const failFs = () => { if (options.brokenFs) throw new Error('disco indisponível') }

  on('session.cwd', () => ({ value: cwd }))
  on('session.root', () => ({ value: sessionRoot }))
  on('env.get', (_, e) => ({ value: e.name === 'HOME' ? HOME : undefined }))
  on('agent.list', () => ({ value: (options.agents ?? []).map(a => ({ ...a, description: 'agente', status: 'running' })) as never }))

  on('fs.read', async (_, e) => { failFs(); return { value: await fs.read(e.path) } })
  on('fs.write', async (_, e) => {
    failFs()
    if (options.failWritesUnder && under(e.path, options.failWritesUnder) && writeFailures < (options.failWritesTimes ?? Infinity)) {
      writeFailures++
      throw new Error(`EIO: ${e.path}`)
    }
    if (options.failUndoUnder && under(e.path, options.failUndoUnder) && writeFailures > 0) throw new Error(`EIO no desfazer: ${e.path}`)
    await fs.write(e.path, e.text)
    committed.delete(e.path)
    return { value: undefined }
  })
  const existsReal = async (path: string) => path === '/' || await fs.exists(path)
  on('fs.exists', async (_, e) => { failFs(); return { value: e.path in links || await existsReal(realOf(e.path)) } })
  on('fs.stat', async (_, e) => {
    failFs()
    const real = realOf(e.path)
    if (!(e.path in links) && !(await existsReal(real))) throw new Error(`ENOENT: ${e.path}`)
    const kind = fs.files.has(real) ? 'file' as const : 'dir' as const
    return { value: { kind, size: 0, mtimeMs: 0, isLink: e.path in links, ...(e.resolve ? { realPath: real } : {}) } }
  })
  on('fs.list', async (_, e) => {
    failFs()
    const names = await fs.list(e.path)
    return { value: names.map((name: string) => ({ name, kind: 'file' as const, size: 0, mtimeMs: 0, isLink: false })) }
  })

  on('process.run', (_, e) => simulate(e))
  /** O simulador dos processos (git, hostname, open, rm); o teste também chama direto. */
  function simulate (e: { argv: readonly string[], init?: { cwd?: string } }) {
    const argv = [...e.argv]
    runs.push(argv)
    runCwds.push(e.init?.cwd)
    const ok = (stdout: string) => ({ value: { exitCode: 0, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } })
    const fail = (stderr: string, exitCode = 128) => ({ value: { exitCode, stdout: '', stderr, isStdoutTruncated: false, isStderrTruncated: false } })
    const line = argv.join(' ')
    const dir = e.init?.cwd ?? cwd
    const here = toplevelOf(dir)
    if (argv[0] === 'git' && argv[1] === 'check-ref-format' && argv[2] === '--branch') {
      return /\.\.|\s|^-|~|\^|:|\\|@\{|\/$|\.lock$/.test(argv[3] ?? '') || !argv[3] ? fail('fatal: not a valid branch name', 1) : ok(argv[3] + '\n')
    }
    if (line === 'git symbolic-ref --short refs/remotes/origin/HEAD') return options.originHead ? ok(`origin/${options.originHead}\n`) : fail('fatal: ref refs/remotes/origin/HEAD is not a symbolic ref')
    if (argv[0] === 'git' && argv[1] === 'rev-parse' && argv[2] === '--verify' && argv[3] === '--quiet') {
      return branches.has((argv[4] ?? '').replace(/^refs\/heads\//, '')) ? ok('abc\n') : fail('', 1)
    }
    if (line === 'git rev-parse --is-bare-repository') return ok(options.bare && !dir.endsWith('/.git') ? 'true\n' : 'false\n')
    if (line === 'git rev-parse --abbrev-ref HEAD') return here !== null && worktrees[here] ? ok(worktrees[here] + '\n') : fail('fatal: not a git repository')
    if (line === 'git worktree list --porcelain') {
      if (here === null) return fail('fatal: not a git repository')
      return ok(Object.entries(worktrees).map(([path, branch]) => `worktree ${path}\nHEAD abc\nbranch refs/heads/${branch}\n`).join('\n'))
    }
    if (argv[0] === 'git' && argv[1] === 'worktree' && argv[2] === 'add' && argv[4] === '-b') {
      const [path, branch] = [argv[3]!, argv[5]!]
      if (branches.has(branch)) return fail(`fatal: a branch named '${branch}' already exists`)
      if ([...fs.files.keys()].some(k => under(k, path))) return fail(`fatal: '${path}' already exists`)
      worktrees[path] = branch
      branches.add(branch)
      // A worktree nasce do HEAD: config e demandas rastreadas.
      const config = fs.files.get(`${here}/demands/config.json`)
      if (config !== undefined) fs.files.set(`${path}/demands/config.json`, config)
      for (const [name, text] of Object.entries(options.tracked ?? {})) fs.files.set(`${path}/demands/${name}`, text)
      return ok('')
    }
    if (argv[0] === 'git' && argv[1] === 'cat-file' && argv[2] === '-e') {
      const name = (argv[3] ?? '').replace(/^HEAD:demands\//, '')
      return name in (options.tracked ?? {}) ? ok('') : fail('fatal: path does not exist in HEAD', 1)
    }
    if (argv[0] === 'git' && argv[1] === 'checkout' && argv[2] === 'HEAD' && argv[3] === '--') {
      const name = (argv[4] ?? '').replace(/^demands\//, '')
      const text = (options.tracked ?? {})[name]
      if (text === undefined || here === null) return fail(`error: pathspec '${argv[4]}' did not match`, 1)
      fs.files.set(`${here}/demands/${name}`, text)
      return ok('')
    }
    if (argv[0] === 'rm' && argv[1] === '-f' && argv[2] === '--') {
      for (const path of argv.slice(3)) fs.files.delete(path)
      return ok('')
    }
    if (line === 'git rev-parse --show-toplevel') return here === null ? fail('fatal: not a git repository') : ok(here + '\n')
    if (line === 'git config user.name') return options.userName === null || here === null ? fail('') : ok((options.userName ?? 'voce') + '\n')
    if (line === 'hostname -s') return ok((options.hostname ?? 'mac-a') + '\n')
    if (argv[0] === 'open') return ok('')
    if (line === 'git rev-parse --path-format=absolute --git-common-dir') {
      const commons = { [SKILLS_ROOT]: SKILLS_COMMON, ...(options.commonDirs ?? {}) }
      const key = Object.keys(commons).filter(k => under(dir, k)).sort((a, b) => b.length - a.length)[0]
      if (key) return ok(commons[key] + '\n')
      if (here === null) return fail('fatal: not a git repository')
      if (options.bare) return ok(`${toplevel!.replace(/\/[^/]+$/, '')}/.bare\n`)
      return ok(`${toplevel}/.git\n`)
    }
    if (line === 'git ls-files --error-unmatch demands/config.json') {
      if (here === null) return fail('fatal: not a git repository (or any of the parent directories): .git')
      return changeAt(here) === 'untracked' ? { value: { ...fail("error: pathspec 'demands/config.json' did not match").value, exitCode: 1 } } : ok('demands/config.json\n')
    }
    if (line === 'git diff --quiet HEAD -- demands/config.json') {
      return changeAt(here) === 'modified' ? { value: { ...fail('').value, exitCode: 1 } } : ok('')
    }
    if (argv[0] === 'git' && ['add', 'commit', 'push'].includes(argv[1] ?? '')) {
      if (options.gitFails === argv[1] && gitFailures < (options.gitFailsTimes ?? Infinity)) {
        gitFailures++
        return fail(`error: ${argv[1]} recusado`)
      }
      if (argv[1] === 'add') argv.slice(2).filter(a => !a.startsWith('-')).forEach(f => index.add(f))
      if (argv[1] === 'commit') {
        const dd = argv.indexOf('--')
        lastCommit = argv.includes('--only') && dd >= 0 ? argv.slice(dd + 1) : [...index]
        lastCommit.forEach(f => { index.delete(f); committed.add(`${dir}/${f}`) })
      }
      return ok('')
    }
    if (argv[0] === 'git' && argv[1] === 'status' && argv[2] === '--porcelain' && argv[3] === '--') {
      const f = argv[4] ?? ''
      const path = `${here ?? dir}/${f}`
      const head = (options.tracked ?? {})[f.replace(/^demands\//, '')]
      const clean = committed.has(path) || !fs.files.has(path) || (head !== undefined && fs.files.get(path) === head)
      return ok(clean ? '' : ` M ${f}\n`)
    }
    if (line === 'git show --name-only --format= HEAD') return ok((options.commitFiles ?? lastCommit).join('\n') + '\n')
    return fail(`comando não simulado: ${line}`)
  }

  on('process.spawn', (async function * (_: unknown, e: { argv: readonly string[] }) {
    spawns.push([...e.argv])
    if (options.spawn === 'exits') return { value: { code: 1, signal: null } }
    yield { stream: 'stdout' as const, text: 'ouvindo\n' }
    await new Promise(() => {}) // o servidor fica rodando
    return { value: { code: 0, signal: null } }
  }) as never)

  on('tool.call', async (_, e) => {
    if (e.tool === 'AskUserQuestion') {
      const { demands } = await store.list()
      awaitingAtAsk.push(Object.fromEntries(demands.map(d => [d.id, d.awaiting])))
      const q = (e as unknown as { questions: Array<{ question: string, options: Array<{ label: string }> }> }).questions[0]!
      questions.push({ question: q.question, options: q.options.map(o => o.label) })
      const answer = answers.shift()
      if (answer === undefined) throw new Error(`pergunta sem resposta preparada: ${q.question}`)
      await options.onAsk?.(self)
      if (answer === DISMISS) return { deny: 'diálogo fechado' }
      return { result: { questions: [q], answers: { [q.question]: answer } } } as never
    }
    return { result: { ok: true } } as never
  })

  on('ui.notify', (_, e) => {
    notifications.push({ text: e.text, title: e.title, key: e.key })
    return { value: { isSent: true as const, channel: 'terminal_bell' } } as never
  })
  on('ui.toast', () => ({ value: undefined }))
  on('command.register', (_, e) => { commands.push(e.name); return { value: { command: e.name } } })
  on('tool.register', (_, e) => { tools.push(e); return { value: { tool: `mcp__demands__${e.name}` } } })
  on('session.start', (_, e) => ({ cwd: e.cwd }))

  const self = {
    root,
    fs,
    store,
    questions,
    awaitingAtAsk,
    notifications,
    runs,
    runCwds,
    worktrees,
    spawns,
    commands,
    tools,
    /** Lê a demanda direto do arquivo em memória. */
    async demand (id: string) { return store.read(id) },
    /** Lê a demanda gravada em outra raiz (ex.: a worktree). */
    async demandAt (at: string, id: string) { return createStorage({ root: at, fs }).read(id) },
    /** Roda um comando no simulador, como o engine faria para $.process.run. */
    run (argv: string[], cwd: string) { return simulate({ argv, init: { cwd } }).value },
    /** Índice do git simulado: o que está staged agora. */
    staged () { return [...index] },
    /** Arquivos que entraram no último commit simulado. */
    lastCommitFiles () { return [...lastCommit] },
    /** Muda o config de uma raiz fora do plugin, no meio do teste. */
    changeConfig (root: string, kind: 'modified' | 'untracked') { configChanges[root] = kind },
    /** Marca um arquivo como igual ao HEAD (sem mudança para o git status). */
    markCommitted (path: string) { committed.add(path) },
    exists (rel: string) { return fs.files.has(`${root}/${rel}`) }
  }
  return self
}
