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
  plugin: 'A pasta do plugin de demandas e os arquivos .claude/settings*.json (do projeto e do usuário) não podem ser alterados pelo agente em projetos com demandas.',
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

/**
 * Troca "~" e "~/..." do começo pela pasta do usuário.
 * @param {string} path
 * @param {string | null | undefined} home
 */
export function expandHome (path, home) {
  const p = String(path ?? '')
  if (!home) return p
  if (p === '~') return home
  return p.startsWith('~/') ? `${home}/${p.slice(2)}` : p
}

// Comparação sem diferenciar maiúsculas: no macOS, /p/Demands é a mesma pasta
// que /p/demands. Em disco que diferencia, só nega um pouco a mais.
const same = (a, b) => a.toLowerCase() === b.toLowerCase()
const inside = (path, dir) => same(path, dir) || path.toLowerCase().startsWith(dir.toLowerCase().replace(/\/+$/, '') + '/')
const dirOf = path => path.slice(0, path.lastIndexOf('/')) || '/'
const baseOf = path => path.slice(path.lastIndexOf('/') + 1)

/**
 * Se o caminho está dentro da área em que o agente pode trabalhar: a raiz do
 * projeto e as pastas extras de `workAreas` (ex.: a worktree da demanda).
 * @param {string} path absoluto
 * @param {{ root: string, workAreas?: string[] }} e
 */
export function isInsideWorkArea (path, e) {
  return [e.root, ...(e.workAreas ?? [])].some(area => inside(path, resolvePath('/', area)))
}

const isSettingsFile = (path, base) => !!base && same(dirOf(path), resolvePath(base, '.claude')) && /^settings[^/]*\.json$/i.test(baseOf(path))

/** Pastas com demands/ protegido: a raiz, as áreas extras (worktrees) e as raízes só protegidas. */
const demandRoots = ctx => [ctx.root, ...(ctx.workAreas ?? []), ...(ctx.protectedRoots ?? [])]

/** Qual mensagem vale para um caminho protegido, ou null. */
function protectedPath (path, ctx) {
  for (const root of demandRoots(ctx)) {
    if (same(path, resolvePath(root, 'demands/config.json'))) return MESSAGES.configUserOnly
    if (inside(path, resolvePath(root, 'demands'))) return MESSAGES.demandsViaPluginOnly
  }
  if (ctx.pluginDir && inside(path, resolvePath('/', ctx.pluginDir))) return MESSAGES.plugin
  if (ctx.settings && same(path, resolvePath('/', ctx.settings))) return MESSAGES.plugin
  if (demandRoots(ctx).some(root => isSettingsFile(path, root)) || isSettingsFile(path, ctx.home)) return MESSAGES.plugin
  return null
}

// ---------------------------------------------------------------------------
// Leitura do comando de terminal. Não é um parser completo de shell: entende
// aspas, escapes, $(...), crases, heredoc e os operadores de controle, o
// bastante para achar as palavras e os comandos escondidos em substituições.
// Na dúvida, a análise das palavras nega.

const MAX_DEPTH = 4
const WILD = '\u0001' // expansão ($VAR, $(...), crase): qualquer texto
const STAR = '\u0002' // curinga *
const QMARK = '\u0003' // curinga ? ou [...]

/** Índice logo depois do ")" que fecha o "(" em `start`. */
function balancedEnd (s, start) {
  let depth = 0
  let quote = null
  for (let j = start; j < s.length; j++) {
    const c = s[j]
    if (quote) {
      if (c === '\\' && quote === '"') j++
      else if (c === quote) quote = null
      continue
    }
    if (c === "'" || c === '"') quote = c
    else if (c === '\\') j++
    else if (c === '(') depth++
    else if (c === ')' && --depth === 0) return j + 1
  }
  return s.length
}

const backtickEnd = (s, start) => {
  for (let j = start + 1; j < s.length; j++) {
    if (s[j] === '\\') j++
    else if (s[j] === '`') return j + 1
  }
  return s.length
}

/** Comandos de $(...) e crases dentro de um texto (corpo de heredoc sem aspas). */
function substitutionsIn (text) {
  const found = []
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '$' && text[i + 1] === '(') {
      const end = balancedEnd(text, i + 1)
      found.push(text.slice(i + 2, end - 1))
      i = end - 1
    } else if (text[i] === '`') {
      const end = backtickEnd(text, i)
      found.push(text.slice(i + 1, end - 1))
      i = end - 1
    }
  }
  return found
}

/**
 * Divide o comando em segmentos de palavras cruas (com aspas e expansões como
 * estão) e junta em `inner` os comandos de cada substituição.
 * @param {string} s
 * @returns {{ segments: string[][], inner: string[] }}
 */
function parseShell (s) {
  const segments = []
  const inner = []
  const heredocs = []
  let words = []
  let word = ''
  let has = false
  let quote = null
  const endWord = () => { if (has) words.push(word); word = ''; has = false }
  const endSegment = () => { endWord(); if (words.length) segments.push(words); words = [] }
  const readHeredocs = pos => {
    let i = pos
    for (const doc of heredocs.splice(0)) {
      const body = []
      while (i < s.length) {
        const nl = s.indexOf('\n', i)
        const line = s.slice(i, nl < 0 ? s.length : nl)
        i = nl < 0 ? s.length : nl + 1
        if ((doc.dash ? line.replace(/^\t+/, '') : line) === doc.tag) break
        body.push(line)
      }
      if (!doc.quoted) inner.push(...substitutionsIn(body.join('\n')))
    }
    return i
  }

  let i = 0
  while (i < s.length) {
    const c = s[i]
    if (quote === "'") { word += c; if (c === "'") quote = null; i++; continue }
    if (c === '$' && s[i + 1] === '(') {
      const end = balancedEnd(s, i + 1)
      inner.push(s.slice(i + 2, end - 1))
      word += s.slice(i, end); has = true; i = end; continue
    }
    if (c === '`') {
      const end = backtickEnd(s, i)
      inner.push(s.slice(i + 1, end - 1))
      word += s.slice(i, end); has = true; i = end; continue
    }
    if (quote === '"') {
      if (c === '\\') { word += s.slice(i, i + 2); i += 2; continue }
      word += c; if (c === '"') quote = null; i++; continue
    }
    if (c === '\\') {
      if (s[i + 1] === '\n') { i += 2; continue }
      word += s.slice(i, i + 2); has = true; i += 2; continue
    }
    if (c === "'" || c === '"') { quote = c; word += c; has = true; i++; continue }
    if (c === ' ' || c === '\t' || c === '\r') { endWord(); i++; continue }
    if (c === '\n') { endSegment(); i = readHeredocs(i + 1); continue }
    if (c === ';' || c === '&' || c === '|' || c === '(' || c === ')' || c === '{' || c === '}') {
      if ((c === '{' || c === '}') && has) { word += c; i++; continue }
      endSegment(); i++; continue
    }
    if (c === '#' && !has) { while (i < s.length && s[i] !== '\n') i++; continue }
    if (c === '<' || c === '>') {
      endWord()
      if (s.startsWith('<<<', i)) { i += 3; continue }
      if (s.startsWith('<<', i)) {
        const dash = s[i + 2] === '-'
        let j = i + (dash ? 3 : 2)
        while (s[j] === ' ' || s[j] === '\t') j++
        const m = /^(['"]?)([A-Za-z0-9_.-]+)\1/.exec(s.slice(j))
        if (m) { heredocs.push({ tag: m[2], quoted: m[1] !== '', dash }); i = j + m[0].length; continue }
        i += 2; continue
      }
      while (s[i] === '<' || s[i] === '>' || s[i] === '&') i++
      continue
    }
    word += c; has = true; i++
  }
  endSegment()
  return { segments, inner }
}

/**
 * Texto da palavra sem aspas, com marcadores no lugar de expansões e curingas.
 * `opaque` = a palavra pode virar outro caminho no shell.
 */
function wordPattern (raw, home) {
  let out = ''
  let opaque = false
  let quote = null
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i]
    if (quote === "'") { if (c === "'") quote = null; else out += c; continue }
    if (c === '$') {
      const rest = raw.slice(i + 1)
      const home$ = /^(HOME\b|\{HOME\})/.exec(rest)
      if (home$ && home) { out += home; i += home$[0].length; continue }
      if (rest.startsWith('(')) { out += WILD; opaque = true; i = balancedEnd(raw, i + 1) - 1; continue }
      if (rest.startsWith('{')) { const end = raw.indexOf('}', i); out += WILD; opaque = true; i = end < 0 ? raw.length : end; continue }
      const name = /^([A-Za-z_][A-Za-z0-9_]*|[0-9@*#?$!-])/.exec(rest)
      if (name) { out += WILD; opaque = true; i += name[0].length; continue }
    }
    if (c === '`') { out += WILD; opaque = true; i = backtickEnd(raw, i) - 1; continue }
    if (quote === '"') {
      if (c === '"') quote = null
      else if (c === '\\') out += raw[++i] ?? ''
      else out += c
      continue
    }
    if (c === "'" || c === '"') { quote = c; continue }
    if (c === '\\') { out += raw[++i] ?? ''; continue }
    if (c === '*') { out += STAR; opaque = true; continue }
    if (c === '?') { out += QMARK; opaque = true; continue }
    if (c === '[') {
      const end = raw.indexOf(']', i + 1)
      if (end > i) { out += QMARK; opaque = true; i = end; continue }
    }
    out += c
  }
  // Aspas no meio da palavra (dem''ands) também mudam o que o shell lê.
  if (/['"]/.test(raw) && !/^'[^']*'$/.test(raw) && !/^"[^"]*"$/.test(raw)) opaque = true
  if (home && out.startsWith('~') && (out.length === 1 || out[1] === '/')) out = home + out.slice(1)
  return { text: out, opaque }
}

const literal = (raw, home) => wordPattern(raw, home).text
const hasMarker = text => /[\u0001-\u0003]/.test(text)

function markerRegex (text) {
  let source = ''
  for (const c of text) {
    if (c === WILD || c === STAR) source += '.*'
    else if (c === QMARK) source += '.'
    else source += c.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')
  }
  return new RegExp(`^${source}$`, 'i')
}

/** Caminhos que representam o que é protegido, para testar um padrão com curingas. */
function protectedSamples (ctx, candidate) {
  const sample = baseOf(candidate).replace(/[\u0001-\u0003]/g, 'x') || 'x'
  const dirs = [
    ...demandRoots(ctx).map(root => resolvePath(root, 'demands')),
    ...(ctx.pluginDir ? [resolvePath('/', ctx.pluginDir)] : []),
    ...[...demandRoots(ctx), ctx.home].filter(Boolean).map(base => resolvePath(base, '.claude'))
  ]
  return dirs.flatMap(dir => [dir, `${dir}/${sample}`, `${dir}/config.json`, `${dir}/settings.json`, `${dir}/settings.local.json`])
}

/** Mensagem para uma palavra do comando que aponta para algo protegido, ou null. */
function wordProtected (raw, bases, ctx) {
  const { text, opaque } = wordPattern(raw, ctx.home)
  const candidates = [text]
  const eq = text.indexOf('=')
  if (eq > 0) candidates.push(text.slice(eq + 1))
  for (const candidate of candidates) {
    if (candidate === '') continue
    if (!opaque || !hasMarker(candidate)) {
      for (const base of bases) {
        const message = protectedPath(resolvePath(base, candidate), ctx)
        if (message) return opaque ? MESSAGES.demandsViaPluginOnly : message
      }
      continue
    }
    // Começa por expansão: o começo do caminho é desconhecido. Só decide se
    // sobra algum texto literal depois dela.
    if (candidate.startsWith(WILD)) {
      if (!/[^\u0001-\u0003/]/.test(candidate)) continue
      const tail = candidate.replace(/^\u0001+/, '').replace(/^\/+/, '')
      const starts = [...bases, ...demandRoots(ctx), ctx.home, ctx.pluginDir, '/'].filter(Boolean)
      for (const start of starts) {
        if (patternHits(resolvePath(start, tail), ctx)) return MESSAGES.demandsViaPluginOnly
      }
      continue
    }
    for (const base of bases) {
      if (patternHits(resolvePath(base, candidate), ctx)) return MESSAGES.demandsViaPluginOnly
    }
  }
  return null
}

/** Se um caminho absoluto, talvez com curingas, pode cair em algo protegido. */
function patternHits (full, ctx) {
  if (!hasMarker(full)) return protectedPath(full, ctx) !== null
  const re = markerRegex(full)
  return protectedSamples(ctx, full).some(p => re.test(p))
}

/** Comando git do segmento: pasta base (-C), opções globais, subcomando e argumentos. */
function gitInfo (words, cwd, home) {
  let k = 0
  while (k < words.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(literal(words[k], home))) k++
  if (literal(words[k] ?? '', home) !== 'git') return null
  let base = cwd
  const globals = []
  k++
  while (k < words.length && literal(words[k], home).startsWith('-')) {
    const w = literal(words[k], home)
    globals.push(w)
    if (w === '-C') { base = resolvePath(base, literal(words[k + 1] ?? '', home)); k += 2; continue }
    if (w === '-c') { k += 2; continue }
    k++
  }
  return { base, globals, prefixed: words[0] !== undefined && literal(words[0], home) !== 'git', sub: literal(words[k] ?? '', home), args: words.slice(k + 1) }
}

// Opções que mudam de repositório ou executam outro programa.
const GIT_RISKY = /^(-c|-C|--exec|--receive-pack|--upload-pack|--template|--git-dir|--work-tree)/

/**
 * `git add`, `git commit` e `git push` sem opções de risco não mudam o conteúdo
 * do arquivo citado: o agente commita a demanda junto com o código.
 */
function isPlainGitRecord (g, home) {
  return g !== null && !g.prefixed && g.globals.length === 0 && ['add', 'commit', 'push'].includes(g.sub) &&
    !g.args.some(a => GIT_RISKY.test(literal(a, home)))
}

/** Valores que não são opções, pulando o valor das opções em `withValue`. */
function operands (args, withValue, home) {
  const out = []
  for (let k = 0; k < args.length; k++) {
    const w = literal(args[k], home)
    if (w.startsWith('-')) { if (withValue.includes(w)) k++; continue }
    out.push(args[k])
  }
  return out
}

/** Se o comando git pode desfazer ou apagar arquivos de demands/. */
function gitHitsDemands (g, ctx) {
  const hits = raw => {
    const { text, opaque } = wordPattern(raw, ctx.home)
    if (opaque) return true
    const path = resolvePath(g.base, text)
    return demandRoots(ctx).some(root => {
      const d = resolvePath(root, 'demands')
      return inside(path, d) || inside(d, path)
    })
  }
  const args = g.args
  const dd = args.findIndex(a => literal(a, ctx.home) === '--')
  const after = dd >= 0 ? args.slice(dd + 1) : null
  switch (g.sub) {
    case 'stash': {
      if (['list', 'show', 'drop', 'clear'].includes(literal(args[0] ?? '', ctx.home))) return false
      return after === null || after.length === 0 || after.some(hits)
    }
    case 'checkout': {
      if (after !== null) return after.length === 0 || after.some(hits)
      if (args.some(a => ['-f', '--force'].includes(literal(a, ctx.home)))) return true
      return operands(args, ['-b', '-B', '--orphan'], ctx.home).some(hits)
    }
    case 'restore': {
      const paths = after ?? operands(args, ['-s', '--source'], ctx.home)
      return paths.length === 0 || paths.some(hits)
    }
    case 'clean': {
      const paths = after ?? operands(args, ['-e', '--exclude'], ctx.home)
      return paths.length === 0 || paths.some(hits)
    }
    case 'reset': {
      if (args.some(a => /^--(hard|merge|keep)$/.test(literal(a, ctx.home)))) return true
      return (after ?? operands(args, [], ctx.home)).some(hits)
    }
    default:
      return false
  }
}

/** Se o caminho é uma pasta que contém demands/ (a raiz, a worktree ou acima delas). */
function containsDemands (raw, base, ctx) {
  const { text, opaque } = wordPattern(raw, ctx.home)
  if (opaque) return false // curingas e expansões já passam por wordProtected
  const path = resolvePath(base, text)
  return demandRoots(ctx).some(root => inside(resolvePath(root, 'demands'), path))
}

/**
 * Comando destrutivo cujo alvo contém demands/: rm, mv (origem ou destino),
 * find com -delete ou -exec rm, rsync com --delete (destino).
 */
function destroysDemands (words, ctx) {
  let k = 0
  while (k < words.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(literal(words[k], ctx.home))) k++
  const name = baseOf(literal(words[k] ?? '', ctx.home))
  const args = words.slice(k + 1)
  const lits = args.map(a => literal(a, ctx.home))
  const hit = raw => containsDemands(raw, ctx.cwd, ctx)
  if (name === 'rm' || name === 'mv') return operands(args, ['-t', '--target-directory', '-S', '--suffix'], ctx.home).some(hit)
  if (name === 'find') {
    const deletes = lits.includes('-delete') || lits.some((w, i) => ['-exec', '-execdir', '-ok', '-okdir'].includes(w) && /(^|\/)rm$/.test(lits[i + 1] ?? ''))
    if (!deletes) return false
    const roots = []
    for (const raw of args) {
      const w = literal(raw, ctx.home)
      if (w.startsWith('-') || w === '(' || w === '!') break
      roots.push(raw)
    }
    return (roots.length ? roots : ['.']).some(hit)
  }
  if (name === 'rsync') {
    if (!lits.some(w => w.startsWith('--delete') || w === '--remove-source-files')) return false
    const targets = operands(args, ['-e', '--rsh', '--exclude', '--include', '--filter', '-f'], ctx.home)
    return targets.length > 0 && hit(targets[targets.length - 1])
  }
  return false
}

/** Mensagem para um comando que cita ou atinge algo protegido, ou null. */
function citedProtected (command, ctx, depth = 0) {
  if (depth > MAX_DEPTH) return MESSAGES.demandsViaPluginOnly
  const { segments, inner } = parseShell(command)
  for (const words of segments) {
    if (destroysDemands(words, ctx)) return MESSAGES.demandsViaPluginOnly
    const g = gitInfo(words, ctx.cwd, ctx.home)
    if (g && gitHitsDemands(g, ctx)) return MESSAGES.demandsViaPluginOnly
    if (isPlainGitRecord(g, ctx.home)) continue
    const bases = g && g.base !== ctx.cwd ? [ctx.cwd, g.base] : [ctx.cwd]
    for (const raw of words) {
      const message = wordProtected(raw, bases, ctx)
      if (message) return message
      // Texto entre aspas com cara de comando (sh -c "...", --receive-pack='...').
      const text = literal(raw, ctx.home)
      if (/[\s;|&<>`]|\$\(/.test(text) && text !== command) {
        const nested = citedProtected(text, ctx, depth + 1)
        if (nested) return nested
      }
    }
  }
  for (const cmd of inner) {
    const message = citedProtected(cmd, ctx, depth + 1)
    if (message) return message
  }
  return null
}

function isCommitOrPush (command, ctx) {
  return parseShell(command).segments.some(words => {
    const g = gitInfo(words, ctx.cwd, ctx.home)
    return g !== null && (g.sub === 'commit' || g.sub === 'push')
  })
}

function homeOf (settings) {
  const s = String(settings ?? '')
  return s.endsWith('/.claude/settings.json') ? s.slice(0, -'/.claude/settings.json'.length) || '/' : null
}

/**
 * Decide se a chamada de ferramenta passa.
 * @param {{
 *   isEnabled: boolean, tool: string, path?: string, command?: string,
 *   root: string, cwd?: string, home?: string, demands: Demand[], identity: Identity,
 *   pluginDir: string, settings: string, readOnly?: boolean, workAreas?: string[],
 *   protectedRoots?: string[], hasActive?: boolean
 * }} e `path` relativo é resolvido a partir de `cwd` (padrão: `root`); comandos
 *   que gravam com `cwd` fora da área de trabalho (isInsideWorkArea) são negados
 * @returns {{ allow: true } | { deny: string }}
 */
export function decideLock (e) {
  if (!e.isEnabled) return { allow: true }
  const ctx = {
    root: e.root,
    cwd: e.cwd ?? e.root,
    home: e.home ?? homeOf(e.settings),
    pluginDir: e.pluginDir,
    settings: e.settings,
    workAreas: e.workAreas ?? [],
    protectedRoots: e.protectedRoots ?? []
  }
  // `hasActive` vem pronto quando quem chama decide a demanda ativa (worktree).
  const hasActive = !e.readOnly && (e.hasActive ?? activeDemand(e.demands ?? [], e.identity) !== null)

  if (EDIT_TOOLS.has(e.tool)) {
    if (e.path !== undefined && e.path !== null && e.path !== '') {
      const message = protectedPath(resolvePath(ctx.cwd, expandHome(e.path, ctx.home)), ctx)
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
    return { deny: isCommitOrPush(command, ctx) ? MESSAGES.commitWithoutDemand : MESSAGES.noDemand }
  }

  return { allow: true }
}
