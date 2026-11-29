// A trava: em projetos com demands/config.json, nega edição e comandos que
// gravam sem demanda em Fazendo desta máquina e pasta. Se falhar, nega.
import type { EngineInterface, On } from 'claude-code'
import { commandGlobs, commandPaths, decideLock, detectSensitive, expandHome, globVerdict, parseTerms, pathVerdict, resolvePath } from './lib'
import { localIdentity, projectStore, realOf, sessionWork } from './adapters'

const PREFIX = 'demands: '
const FAILED = 'demands: a trava falhou e negou por segurança.'
const PLANNER_TYPE = 'demands:planner'

type Input = Record<string, unknown> & { tool: string, agentId?: string }

const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit'])

const str = (v: unknown) => (typeof v === 'string' ? v : undefined)

/** Texto novo que a edição grava, para o detector de sensíveis. */
function newText (e: Input): string {
  const parts = [str(e.new_string), str(e.content), str(e.new_source)]
  if (Array.isArray(e.edits)) for (const edit of e.edits) parts.push(str((edit as Record<string, unknown>)?.new_string))
  return parts.filter((p): p is string => p !== undefined).join('\n')
}

async function forbiddenTerms ($: EngineInterface, home: string): Promise<string[]> {
  const path = `${home}/.config/skills/forbidden-terms.txt`
  return (await $.fs.exists(path)) ? parseTerms(await $.fs.read(path)) : []
}

/** git common dir de uma pasta, absoluto; null fora de um repositório git. */
async function commonDir ($: EngineInterface, dir: string): Promise<string | null> {
  try {
    const { exitCode, stdout } = await $.process.run(['git', 'rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd: dir, timeoutMs: 10_000 })
    const out = stdout.trim()
    return exitCode === 0 && out !== '' ? resolvePath('/', out) : null
  } catch {
    return null
  }
}

/**
 * Se o arquivo fica no repositório do plugin: dentro da pasta do plugin e seus
 * pais até a raiz do repositório, ou em qualquer worktree com o mesmo git
 * common dir (sem diferenciar maiúsculas).
 */
async function isPluginRepo ($: EngineInterface, file: string, pluginDir: string): Promise<boolean> {
  const repo = resolvePath(pluginDir, '../..')
  if (file === repo || file.startsWith(repo + '/')) return true
  let dir = file.slice(0, file.lastIndexOf('/')) || '/'
  while (dir !== '/' && !(await $.fs.exists(dir))) dir = dir.slice(0, dir.lastIndexOf('/')) || '/'
  const [mine, plugin] = [await commonDir($, dir), await commonDir($, pluginDir)]
  return mine !== null && plugin !== null && mine.toLowerCase() === plugin.toLowerCase()
}

async function isPlanner ($: EngineInterface, agentId: string | undefined): Promise<boolean> {
  if (!agentId) return false
  const agents = await $.agent.list()
  return agents.some(a => a.id === agentId && a.type === PLANNER_TYPE)
}

/** Decide a chamada; `null` = deixa seguir. */
async function judge ($: EngineInterface, e: Input): Promise<string | null> {
  const rawHome = await $.env.get('HOME')
  if (!rawHome) throw new Error('HOME indefinido')
  // Tudo comparado pelo caminho real (links seguidos) e também como escrito.
  const home = (await realOf($, rawHome)) ?? rawHome
  const cwd = (await realOf($, await $.session.cwd())) ?? (await $.session.cwd())
  const pluginDir = (await realOf($, $.plugin.root)) ?? $.plugin.root
  const rawPath = str(e.file_path) ?? str(e.notebook_path)
  const path = rawPath ? resolvePath(cwd, expandHome(rawPath, rawHome)) : undefined
  const real = path ? await realOf($, path) : undefined
  if (path && real === null) return `não deu para saber onde ${path} cai (link simbólico?); a trava negou.`
  const paths = path ? [...new Set([path, real as string])] : []

  // Repositório do plugin (público), em qualquer worktree: o texto novo passa
  // pelo detector, em qualquer projeto.
  if (EDIT_TOOLS.has(String(e.tool)) && path && await isPluginRepo($, real ?? path, pluginDir)) {
    const findings = detectSensitive(newText(e), await forbiddenTerms($, home))
    if (findings.length) {
      const list = findings.map(f => `${f.type === 'secret' ? 'segredo' : 'termo proibido'} ${f.rule} (${f.excerpt})`).join('; ')
      return `informação sensível no repositório público do plugin: ${list}.`
    }
  }

  const { root: rawRoot, store } = await projectStore($)
  if (!(await store.isEnabled())) return null
  const root = (await realOf($, rawRoot)) ?? rawRoot

  const { demands, errors } = await store.list()
  const identity = await localIdentity($, rawRoot)
  const work = await sessionWork($, rawRoot, demands, identity)
  const base = {
    isEnabled: true,
    tool: e.tool,
    command: str(e.command),
    root,
    cwd,
    home,
    demands,
    identity,
    hasActive: work.active !== null,
    workAreas: work.workAreas,
    protectedRoots: work.protectedRoots,
    pluginDir,
    settings: `${home}/.claude/settings.json`,
    readOnly: await isPlanner($, e.agentId)
  }
  const broken = errors.length ? ` Arquivos de demanda com erro (corrija à mão): ${errors.map(x => x.file).join(', ')}.` : ''
  for (const p of paths.length ? paths : [undefined]) {
    const decision = decideLock({ ...base, path: p })
    if ('deny' in decision) return decision.deny + broken
  }
  // Terminal: cada caminho citado é seguido até onde cai (links simbólicos).
  for (const p of commandPaths(base)) {
    const target = await realOf($, p)
    if (target === null) return `não deu para saber onde ${p} cai (link simbólico?); a trava negou.`
    if (target !== p) {
      const message = pathVerdict(target, base)
      if (message) return `${message} (${p} aponta para ${target})`
    }
  }
  // Curinga: a pasta literal antes dele é seguida até o destino real, e o padrão é testado lá.
  for (const g of commandGlobs(base)) {
    const target = await realOf($, g.dir)
    if (target === null) return `não deu para saber onde ${g.dir} cai (link simbólico?); a trava negou.`
    if (target !== g.dir) {
      const message = globVerdict(target, g.rest, base)
      if (message) return `${message} (${g.dir} aponta para ${target})`
    }
  }
  return null
}

/** Edição de arquivo, ou qualquer ferramenta que rode shell: com `command` em texto (Bash, Monitor, MCP). */
export function isGuarded (e: Input): boolean {
  return EDIT_TOOLS.has(String(e.tool)) || typeof e.command === 'string' || String(e.tool) === 'Bash'
}

export function registerGuard (on: On) {
  // Sem matcher: o Monitor e ferramentas MCP também rodam shell. O que não é
  // edição nem tem `command` segue direto, sem nenhuma chamada a $.
  on('tool.call', async ($, e, next) => {
    const input = e as unknown as Input
    if (!isGuarded(input)) return next(e)
    const deny = await judge($, input)
    return deny === null ? next(e) : { deny: PREFIX + deny }
  }).catch(($, e, next) => (next.called ? next(e) : { deny: FAILED }))
}
