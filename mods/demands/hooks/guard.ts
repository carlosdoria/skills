// A trava: em projetos com demands/config.json, nega edição e comandos que
// gravam sem demanda em Fazendo desta máquina e pasta. Se falhar, nega.
import type { EngineInterface, On } from 'claude-code'
import { decideLock, detectSensitive, parseTerms, resolvePath } from './lib'
import { localIdentity, projectStore } from './adapters'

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

async function isPlanner ($: EngineInterface, agentId: string | undefined): Promise<boolean> {
  if (!agentId) return false
  const agents = await $.agent.list()
  return agents.some(a => a.id === agentId && a.type === PLANNER_TYPE)
}

/** Decide a chamada; `null` = deixa seguir. */
async function judge ($: EngineInterface, e: Input): Promise<string | null> {
  const cwd = await $.session.cwd()
  const home = await $.env.get('HOME')
  if (!home) throw new Error('HOME indefinido')
  const pluginDir = $.plugin.root
  const rawPath = str(e.file_path) ?? str(e.notebook_path)
  const path = rawPath ? resolvePath(cwd, rawPath) : undefined

  // Repositório do plugin (público): o texto novo passa pelo detector, em qualquer projeto.
  const pluginRepo = resolvePath(pluginDir, '../..')
  if (path && EDIT_TOOLS.has(String(e.tool)) && (path === pluginRepo || path.startsWith(pluginRepo + '/'))) {
    const findings = detectSensitive(newText(e), await forbiddenTerms($, home))
    if (findings.length) {
      const list = findings.map(f => `${f.type === 'secret' ? 'segredo' : 'termo proibido'} ${f.rule} (${f.excerpt})`).join('; ')
      return `informação sensível no repositório público do plugin: ${list}.`
    }
  }

  const { root, store } = await projectStore($)
  if (!(await store.isEnabled())) return null

  const { demands, errors } = await store.list()
  const decision = decideLock({
    isEnabled: true,
    tool: e.tool,
    path,
    command: str(e.command),
    root,
    cwd,
    demands,
    identity: await localIdentity($, root),
    pluginDir,
    settings: `${home}/.claude/settings.json`,
    readOnly: await isPlanner($, e.agentId)
  })
  if ('allow' in decision) return null
  const broken = errors.length ? ` Arquivos de demanda com erro (corrija à mão): ${errors.map(x => x.file).join(', ')}.` : ''
  return decision.deny + broken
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
