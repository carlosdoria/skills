// Decisão da trava de demandas. Lógica pura, sem I/O: quem chama (a guarda do
// mod) lê demandas, identidade e caminhos e passa tudo pronto.

import { activeDemand } from './states.mjs'
import { isReadOnly } from './shell-readonly.mjs'

/** @typedef {import('./demand.mjs').Demand} Demand */
/** @typedef {import('./demand.mjs').Identity} Identity */

const NEXT = '`/demands-next`'

export const MESSAGES = Object.freeze({
  noDemand: `Sem demanda em Fazendo nesta pasta: crie ou inicie uma demanda: ${NEXT}.`,
  demandsViaPluginOnly: 'Arquivos em demands/ só mudam pelas ferramentas do plugin (mcp__demands__*).',
  configUserOnly: 'demands/config.json só é editado por você, não pelo agente.',
  plugin: 'A pasta do plugin de demandas e o ~/.claude/settings.json não podem ser alterados pelo agente em projetos com demandas.',
  commitWithoutDemand: `Sem demanda em Fazendo nesta pasta, commit e push ficam bloqueados: crie ou inicie uma demanda: ${NEXT}.`,
  outsideProject: 'O terminal está fora da pasta do projeto: volte para ela (cd) antes de rodar comandos que gravam.'
})

const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit'])

/**
 * Caminho POSIX absoluto, sem "." nem "..", sem barras repetidas ou no fim.
 * @param {string} base pasta usada quando `path` é relativo
 * @param {string} path
 * @returns {string}
 */
export function resolvePath (base, path) {
  const p = String(path ?? '')
  const full = p.startsWith('/') ? p : `${base ?? '/'}/${p}`
  const parts = []
  for (const part of full.split('/')) {
    if (part === '' || part === '.') continue
    if (part === '..') parts.pop()
    else parts.push(part)
  }
  return '/' + parts.join('/')
}

// Comparação sem diferenciar maiúsculas: no macOS, /p/Demands é a mesma pasta
// que /p/demands. Em disco que diferencia, só nega um pouco a mais.
const same = (a, b) => a.toLowerCase() === b.toLowerCase()
const inside = (path, dir) => same(path, dir) || path.toLowerCase().startsWith(dir.toLowerCase().replace(/\/+$/, '') + '/')

/**
 * Se o caminho está dentro da área em que o agente pode trabalhar: a raiz do
 * projeto e as pastas extras de `workAreas` (ex.: a worktree da demanda).
 * @param {string} path absoluto
 * @param {{ root: string, workAreas?: string[] }} e
 */
export function isInsideWorkArea (path, e) {
  return [e.root, ...(e.workAreas ?? [])].some(area => inside(path, resolvePath('/', area)))
}

/** Qual mensagem vale para um caminho protegido, ou null. */
function protectedPath (path, { root, pluginDir, settings }) {
  if (same(path, resolvePath(root, 'demands/config.json'))) return MESSAGES.configUserOnly
  if (inside(path, resolvePath(root, 'demands'))) return MESSAGES.demandsViaPluginOnly
  if ((pluginDir && inside(path, resolvePath('/', pluginDir))) || (settings && same(path, resolvePath('/', settings)))) return MESSAGES.plugin
  return null
}

// Divide nos operadores de controle. É grosseiro de propósito: se uma aspa
// confundir a divisão, sobra um pedaço que não parece `git add` e a regra nega.
const segmentsOf = command => command.split(/&&|\|\||[;|&\n]/).map(s => s.trim()).filter(Boolean)

// `git add`, `git commit` e `git push` não mudam o conteúdo do arquivo citado:
// o agente commita a demanda junto com o código. Sem substituição nem redirecionamento.
const isPlainGitRecord = segment => /^git\s+(add|commit|push)(\s|$)/.test(segment) && !/[`<>]|\$\(/.test(segment)

const isCommitOrPush = command => segmentsOf(command).some(s => /^(\S+=\S*\s+)*git\s+(-\S+\s+(\S+\s+)?)*?(commit|push)(\s|$)/.test(s))

function homeOf (settings) {
  const s = String(settings ?? '')
  return s.endsWith('/.claude/settings.json') ? s.slice(0, -'/.claude/settings.json'.length) || '/' : null
}

/** Palavras do comando que parecem caminhos, já resolvidas a partir de `cwd`. */
function pathsIn (segment, cwd, home) {
  const words = segment.split(/[\s'"<>()=`]+/).filter(Boolean)
  const paths = []
  for (let word of words) {
    if (home) word = word.replace(/^(~|\$HOME|\$\{HOME\})(?=\/|$)/, home)
    if (/^[~$]/.test(word)) continue
    paths.push(resolvePath(cwd, word))
  }
  return paths
}

/** Mensagem para um comando que cita caminho protegido, ou null. */
function citedProtected (command, ctx) {
  const home = homeOf(ctx.settings)
  for (const segment of segmentsOf(command)) {
    if (isPlainGitRecord(segment)) continue
    for (const path of pathsIn(segment, ctx.cwd, home)) {
      const message = protectedPath(path, ctx)
      if (message) return message
    }
    if (/(^|[\s'"=/])\.claude\/settings\.json\b/.test(segment)) return MESSAGES.plugin
  }
  return null
}

/**
 * Decide se a chamada de ferramenta passa.
 * @param {{
 *   isEnabled: boolean, tool: string, path?: string, command?: string,
 *   root: string, cwd?: string, demands: Demand[], identity: Identity,
 *   pluginDir: string, settings: string, readOnly?: boolean, workAreas?: string[]
 * }} e `path` relativo é resolvido a partir de `cwd` (padrão: `root`); comandos
 *   que gravam com `cwd` fora da área de trabalho (isInsideWorkArea) são negados
 * @returns {{ allow: true } | { deny: string }}
 */
export function decideLock (e) {
  if (!e.isEnabled) return { allow: true }
  const ctx = { root: e.root, cwd: e.cwd ?? e.root, pluginDir: e.pluginDir, settings: e.settings }
  const hasActive = !e.readOnly && activeDemand(e.demands ?? [], e.identity) !== null

  if (EDIT_TOOLS.has(e.tool)) {
    if (e.path !== undefined && e.path !== null && e.path !== '') {
      const message = protectedPath(resolvePath(ctx.cwd, e.path), ctx)
      if (message) return { deny: message }
    }
    return hasActive ? { allow: true } : { deny: MESSAGES.noDemand }
  }

  // Terminal: o Bash e qualquer ferramenta que rode shell por `command` (Monitor, MCP).
  if (e.tool === 'Bash' || typeof e.command === 'string') {
    const command = typeof e.command === 'string' ? e.command : ''
    const readOnly = command !== '' && isReadOnly(command)
    if (!readOnly && command !== '') {
      const message = citedProtected(command, ctx)
      if (message) return { deny: message }
    }
    if (!readOnly && !isInsideWorkArea(ctx.cwd, e)) {
      return { deny: `${MESSAGES.outsideProject} Pasta atual: ${ctx.cwd}; projeto: ${e.root}.` }
    }
    if (hasActive || readOnly) return { allow: true }
    return { deny: isCommitOrPush(command) ? MESSAGES.commitWithoutDemand : MESSAGES.noDemand }
  }

  return { allow: true }
}
