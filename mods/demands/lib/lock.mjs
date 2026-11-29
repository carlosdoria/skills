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
  outsideProject: 'O terminal está fora da pasta do projeto: volte para ela (cd) antes de rodar comandos que gravam.',
  gitHistory: 'git merge, rebase, pull, am, cherry-pick e revert reescrevem a árvore (inclusive demands/): rode você, no terminal.',
  opaque: 'A trava não consegue saber o que este comando atinge (variável, substituição, sequência de chaves ou cd para destino desconhecido): reescreva com caminhos literais.'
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
// aspas, escapes, $(...), crases, heredoc, chaves, redirecionamentos, cd e os
// operadores de controle. O que não entende, nega (MESSAGES.opaque).

const MAX_DEPTH = 4
const MAX_BRACE = 64
const WILD = '\u0001' // expansão ($VAR, $(...), crase): qualquer texto
const STAR = '\u0002' // curinga *
const QMARK = '\u0003' // curinga ? ou [...]

const HEREDOC_START = /^<<(-?)[ \t]*(['"]?)([A-Za-z0-9_.-]+)\2/

/**
 * Índice logo depois do ")" que fecha o "(" em `start`. O corpo de um heredoc
 * (<<TAG, <<'TAG', <<"TAG", <<-TAG) é pulado até a linha que o fecha: aspas e
 * parênteses dentro dele são texto e não contam.
 */
function balancedEnd (s, start) {
  let depth = 0
  let quote = null
  const pending = []
  for (let j = start; j < s.length; j++) {
    const c = s[j]
    if (quote) {
      if (c === '\\' && quote === '"') j++
      else if (c === quote) quote = null
      continue
    }
    if (c === '<' && s[j + 1] === '<' && s[j + 2] !== '<') {
      const m = HEREDOC_START.exec(s.slice(j))
      if (m) { pending.push({ tag: m[3], dash: m[1] === '-' }); j += m[0].length - 1; continue }
    }
    if (c === '\n' && pending.length) {
      // pula cada corpo pendente até a linha da sua TAG
      let k = j + 1
      for (const doc of pending.splice(0)) {
        while (k < s.length) {
          const nl = s.indexOf('\n', k)
          const line = s.slice(k, nl < 0 ? s.length : nl)
          k = nl < 0 ? s.length : nl + 1
          if ((doc.dash ? line.replace(/^\t+/, '') : line) === doc.tag) break
        }
      }
      j = k - 1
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
 * Divide o comando em segmentos: as palavras cruas (com aspas e expansões como
 * estão) e os alvos de redirecionamento de escrita (>, >>, &>, 2>, >|), à parte.
 * Junta em `inner` os comandos de cada substituição.
 * @param {string} s
 * @returns {{ segments: { words: string[], redirs: string[] }[], inner: string[] }}
 */
function parseShell (s) {
  const segments = []
  const inner = []
  const heredocs = []
  let words = []
  let redirs = []
  let word = ''
  let has = false
  let quote = null
  let target = false // a próxima palavra é alvo de redirecionamento de escrita
  const endWord = () => {
    if (has) (target ? redirs : words).push(word)
    if (has) target = false
    word = ''
    has = false
  }
  const endSegment = () => {
    endWord()
    if (words.length || redirs.length) segments.push({ words, redirs })
    words = []
    redirs = []
    target = false
  }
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
    // Redirecionamento: [n]>, >>, >|, &>, &>>, [n]>&m, <, <&m.
    if (c === '>' || c === '<' || (c === '&' && s[i + 1] === '>')) {
      const fd = /^[0-9]+$/.test(word) && has ? word : null
      if (fd !== null) { word = ''; has = false } else endWord()
      if (s.startsWith('<<<', i)) { i += 3; continue }
      if (s.startsWith('<<', i)) {
        const dash = s[i + 2] === '-'
        let j = i + (dash ? 3 : 2)
        while (s[j] === ' ' || s[j] === '\t') j++
        const m = /^(['"]?)([A-Za-z0-9_.-]+)\1/.exec(s.slice(j))
        if (m) { heredocs.push({ tag: m[2], quoted: m[1] !== '', dash }); i = j + m[0].length; continue }
        i += 2; continue
      }
      let op = ''
      while (s[i] === '<' || s[i] === '>' || s[i] === '&' || s[i] === '|') {
        if (s[i] === '|' && !op.endsWith('>')) break
        op += s[i]; i++
      }
      // Duplicação de descritor (2>&1, >&-): não grava arquivo.
      if (/[<>]&$/.test(op) && /^[0-9-]/.test(s[i] ?? '')) { while (/[0-9-]/.test(s[i] ?? '')) i++; continue }
      target = op.includes('>')
      continue
    }
    if (c === ';' || c === '&' || c === '|' || c === '(' || c === ')') { endSegment(); i++; continue }
    // Grupo { ...; }: "{" seguido de espaço, "}" no começo de palavra. Senão é chave de expansão.
    if (c === '{' && !has && /[\s]/.test(s[i + 1] ?? ' ')) { endSegment(); i++; continue }
    if (c === '}' && !has) { endSegment(); i++; continue }
    if (c === '#' && !has) { while (i < s.length && s[i] !== '\n') i++; continue }
    word += c; has = true; i++
  }
  endSegment()
  return { segments, inner }
}

/** Corpo de `$(cat <<'TAG' ... TAG)`: texto conhecido, sem expansão. */
function quotedHeredocBody (inner) {
  const m = /^\s*cat\s*<<-?\s*(['"])([A-Za-z0-9_.-]+)\1[ \t]*\n([\s\S]*?)\n[ \t]*\2\s*$/.exec(inner)
  return m ? m[3] : null
}

/**
 * Expansão de chaves do shell ({a,b} e aninhadas), fora de aspas. Sequências
 * ({1..3}) e excesso de alternativas viram expansão desconhecida.
 * @returns {string[] | null} as palavras resultantes, ou null se opaca
 */
function expandBraces (raw) {
  const out = []
  const walk = (text, depth) => {
    if (out.length > MAX_BRACE || depth > 8) return false
    let quote = null
    for (let i = 0; i < text.length; i++) {
      const c = text[i]
      if (quote) { if (c === quote) quote = null; else if (c === '\\' && quote === '"') i++; continue }
      if (c === "'" || c === '"') { quote = c; continue }
      if (c === '\\') { i++; continue }
      if (c === '$' && text[i + 1] === '{') { const end = text.indexOf('}', i); if (end < 0) return true; i = end; continue }
      if (c !== '{') continue
      // acha o "}" correspondente e as vírgulas do primeiro nível
      let level = 0
      let q = null
      const commas = []
      let end = -1
      for (let j = i; j < text.length; j++) {
        const d = text[j]
        if (q) { if (d === q) q = null; else if (d === '\\' && q === '"') j++; continue }
        if (d === "'" || d === '"') { q = d; continue }
        if (d === '\\') { j++; continue }
        if (d === '{') level++
        else if (d === '}' && --level === 0) { end = j; break } else if (d === ',' && level === 1) commas.push(j)
      }
      if (end < 0) continue
      const body = text.slice(i + 1, end)
      if (commas.length === 0) {
        if (/^[^,]*\.\.[^,]*$/.test(body) && !/[\s'"]/.test(body)) return false // {1..3}
        continue
      }
      const parts = []
      let from = i + 1
      for (const k of [...commas, end]) { parts.push(text.slice(from, k)); from = k + 1 }
      for (const part of parts) if (!walk(text.slice(0, i) + part + text.slice(end + 1), depth + 1)) return false
      return true
    }
    out.push(text)
    return true
  }
  return walk(raw, 0) && out.length <= MAX_BRACE ? out : null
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
      if (rest.startsWith('(')) {
        const end = balancedEnd(raw, i + 1)
        const body = quotedHeredocBody(raw.slice(i + 2, end - 1))
        if (body !== null) out += body
        else { out += WILD; opaque = true }
        i = end - 1
        continue
      }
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
const hasWild = text => text.includes(WILD)

function markerRegex (text) {
  let source = ''
  for (const c of text) {
    if (c === WILD || c === STAR) source += '.*'
    else if (c === QMARK) source += '.'
    else source += c.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')
  }
  return new RegExp(`^${source}$`, 'i')
}

/** Arquivos de settings que a trava protege (do projeto, das áreas e do usuário). */
function settingsFiles (ctx) {
  return [...demandRoots(ctx), ctx.home].filter(Boolean)
    .flatMap(base => ['settings.json', 'settings.local.json'].map(name => resolvePath(base, `.claude/${name}`)))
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

/** Se um caminho absoluto, talvez com curingas, pode cair em algo protegido. */
function patternHits (full, ctx) {
  if (!hasMarker(full)) return protectedPath(full, ctx) !== null
  const re = markerRegex(full)
  return protectedSamples(ctx, full).some(p => re.test(p))
}

/**
 * Mensagem quando o caminho contém algo protegido ou está dentro dele: pasta
 * de demands/ (ou acima dela), pasta do plugin (ou acima), settings*.json (ou
 * a pasta .claude e acima). Para comandos que apagam, movem ou reescrevem.
 */
export function containsProtected (path, ctx) {
  const inner = protectedPath(path, ctx)
  if (inner) return inner
  for (const root of demandRoots(ctx)) if (inside(resolvePath(root, 'demands'), path)) return MESSAGES.demandsViaPluginOnly
  if (ctx.pluginDir && inside(resolvePath('/', ctx.pluginDir), path)) return MESSAGES.plugin
  if (settingsFiles(ctx).some(file => inside(file, path))) return MESSAGES.plugin
  return null
}

/**
 * Mensagem para uma palavra do comando que aponta para algo protegido, ou
 * que a trava não consegue avaliar (expansão desconhecida), ou null.
 * @param {(path: string, ctx: object) => string | null} judge protectedPath ou containsProtected
 * @param {boolean} opaqueDenies se uma expansão desconhecida nega (operando de
 *   comando que grava em caminho, alvo de redirecionamento) ou passa
 */
function wordProtected (raw, bases, ctx, judge = protectedPath, opaqueDenies = true) {
  const alternatives = expandBraces(raw)
  if (alternatives === null) return opaqueDenies ? MESSAGES.opaque : null
  for (const alt of alternatives) {
    const message = alternativeProtected(alt, bases, ctx, judge, alternatives.length > 1, opaqueDenies)
    if (message) return message
  }
  return null
}

function alternativeProtected (raw, bases, ctx, judge, fromBraces, opaqueDenies) {
  const { text, opaque } = wordPattern(raw, ctx.home)
  const candidates = [text]
  const eq = text.indexOf('=')
  if (eq > 0) candidates.push(text.slice(eq + 1))
  for (const candidate of candidates) {
    if (candidate === '') continue
    if (!hasMarker(candidate)) {
      for (const base of bases) {
        const message = judge(resolvePath(base, candidate), ctx)
        if (message) return opaque || fromBraces ? MESSAGES.demandsViaPluginOnly : message
      }
      continue
    }
    // Começa por expansão: o começo do caminho é desconhecido.
    if (candidate.startsWith(WILD)) {
      const tail = candidate.replace(/^\u0001+/, '').replace(/^\/+/, '')
      const starts = [...bases, ...demandRoots(ctx), ctx.home, ctx.pluginDir, '/'].filter(Boolean)
      if (tail !== '' && starts.some(start => patternHits(resolvePath(start, tail), ctx))) return MESSAGES.demandsViaPluginOnly
      if (opaqueDenies) return MESSAGES.opaque
      continue
    }
    for (const base of bases) {
      if (patternHits(resolvePath(base, candidate), ctx)) return MESSAGES.demandsViaPluginOnly
    }
    // Curinga sozinho é avaliado pelo padrão; variável e substituição, não dá.
    if (hasWild(candidate) && opaqueDenies) return MESSAGES.opaque
  }
  return null
}

// Comandos cujos operandos são caminhos que eles gravam, movem ou apagam.
const WRITE_COMMANDS = new Set(['rm', 'mv', 'cp', 'ln', 'chmod', 'chown', 'chgrp', 'tee', 'truncate', 'dd', 'touch', 'mkdir', 'rmdir', 'unlink', 'shred', 'install', 'rsync', 'git'])
// Prefixos que só rodam o comando seguinte.
const WRAPPERS = new Set(['env', 'sudo', 'command', 'nice', 'nohup', 'time', 'exec', 'xargs', 'builtin'])

/**
 * Se o segmento roda um comando que grava nos caminhos dos operandos: rm, mv,
 * cp, ln, chmod, tee, dd, touch...; sed e perl só com -i; git só nos
 * subcomandos que reescrevem a árvore. Nesses, expansão desconhecida nega.
 */
function writesToPaths (words, home) {
  let k = commandStart(words, home)
  while (k < words.length && WRAPPERS.has(baseOf(literal(words[k], home)))) {
    k++
    while (k < words.length && /^-|^[A-Za-z_][A-Za-z0-9_]*=/.test(literal(words[k], home))) k++
  }
  const name = baseOf(literal(words[k] ?? '', home))
  const rest = words.slice(k + 1).map(w => literal(w, home))
  if (name === 'sed' || name === 'perl') return rest.some(w => /^-[a-zA-Z]*i/.test(w) || w.startsWith('--in-place'))
  if (name === 'git') {
    const g = gitInfo(words.slice(k), '/', home)
    return g !== null && (GIT_REWRITES.has(g.sub) || GIT_HISTORY.has(g.sub))
  }
  return WRITE_COMMANDS.has(name)
}

/** Pula atribuições de variável no começo do segmento (A=1 B=2 cmd). */
function commandStart (words, home) {
  let k = 0
  while (k < words.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(literal(words[k], home))) k++
  return k
}

/** Comando git do segmento: pasta base (-C), opções globais, subcomando e argumentos. */
function gitInfo (words, cwd, home) {
  const k0 = commandStart(words, home)
  if (literal(words[k0] ?? '', home) !== 'git') return null
  let base = cwd
  let unknownBase = false
  let alias = false
  const globals = []
  let k = k0 + 1
  while (k < words.length && literal(words[k], home).startsWith('-')) {
    const { text: w, opaque } = wordPattern(words[k], home)
    globals.push(w)
    if (w === '-C' || /^-C./.test(w)) {
      const value = w === '-C' ? wordPattern(words[k + 1] ?? '', home) : { text: w.slice(2), opaque }
      if (value.opaque || hasMarker(value.text)) unknownBase = true
      else base = resolvePath(base, value.text)
      k += w === '-C' ? 2 : 1
      continue
    }
    if (w === '-c' || /^-c./.test(w)) {
      const value = w === '-c' ? literal(words[k + 1] ?? '', home) : w.slice(2)
      if (/^alias\./i.test(value)) alias = true
      k += w === '-c' ? 2 : 1
      continue
    }
    if (/^--(git-dir|work-tree|namespace|exec-path)\b/.test(w)) unknownBase = true
    if (/^--(git-dir|work-tree|namespace)$/.test(w)) k++
    k++
  }
  return { base, unknownBase, alias, globals, prefixed: k0 > 0, sub: literal(words[k] ?? '', home), args: words.slice(k + 1) }
}

// Opções que mudam de repositório ou executam outro programa.
const GIT_RISKY = /^(-c|-C|--exec|--receive-pack|--upload-pack|--template|--git-dir|--work-tree)/

/**
 * `git add`, `git commit` e `git push` sem opções de risco não mudam o conteúdo
 * do arquivo citado: o agente commita a demanda junto com o código. Os
 * redirecionamentos do segmento são analisados à parte, sempre.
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

// Subcomandos que reescrevem ou apagam arquivos da árvore de trabalho.
const GIT_REWRITES = new Set(['stash', 'checkout', 'restore', 'switch', 'clean', 'reset', 'rm', 'mv', 'read-tree', 'checkout-index', 'apply'])

// Subcomandos que reescrevem a árvore pela história (inclusive demands/).
const GIT_HISTORY = new Set(['merge', 'rebase', 'pull', 'am', 'cherry-pick', 'revert'])

/** Mensagem se o comando git pode desfazer ou apagar algo protegido, ou null. */
function gitHitsProtected (g, ctx) {
  if (g.alias) return MESSAGES.demandsViaPluginOnly // subcomando desconhecido
  if (GIT_HISTORY.has(g.sub)) return MESSAGES.gitHistory
  if (!GIT_REWRITES.has(g.sub)) return null
  if (g.unknownBase) return MESSAGES.demandsViaPluginOnly
  const home = ctx.home
  const hit = raw => {
    const { text, opaque } = wordPattern(raw, home)
    // Pathspec mágico (:/, :(top), :!x) e expansões: não dá para saber o alvo.
    if (opaque || hasMarker(text) || text.startsWith(':') || expandBraces(raw)?.length !== 1) return MESSAGES.demandsViaPluginOnly
    return containsProtected(resolvePath(g.base, text), ctx)
  }
  const first = list => { for (const raw of list) { const m = hit(raw); if (m) return m } return null }
  const args = g.args
  const lits = args.map(a => literal(a, home))
  if (lits.some(w => w.startsWith('--pathspec-from-file'))) return MESSAGES.demandsViaPluginOnly
  const dd = lits.indexOf('--')
  const after = dd >= 0 ? args.slice(dd + 1) : null
  const all = MESSAGES.demandsViaPluginOnly
  switch (g.sub) {
    case 'stash':
      if (['list', 'show', 'drop', 'clear'].includes(lits[0] ?? '')) return null
      return after === null || after.length === 0 ? all : first(after)
    case 'checkout':
      if (after !== null) return after.length === 0 ? all : first(after)
      if (lits.some(w => ['-f', '--force', '--merge', '-m'].includes(w))) return all
      return first(operands(args, ['-b', '-B', '--orphan'], home))
    case 'switch':
      return lits.some(w => ['-f', '--force', '--discard-changes', '--merge', '-m'].includes(w)) ? all : null
    case 'restore': {
      const paths = after ?? operands(args, ['-s', '--source'], home)
      return paths.length === 0 ? all : first(paths)
    }
    case 'clean': {
      const paths = after ?? operands(args, ['-e', '--exclude'], home)
      return paths.length === 0 ? all : first(paths)
    }
    case 'reset':
      if (lits.some(w => /^--(hard|merge|keep)$/.test(w))) return all
      return first(after ?? operands(args, [], home))
    case 'rm':
    case 'mv':
      return first(after ?? operands(args, [], home))
    case 'read-tree':
      return lits.some(w => w === '-u' || w === '--reset') ? all : null
    case 'checkout-index':
      return lits.some(w => ['-a', '--all', '-f', '--force'].includes(w)) ? all : first(operands(args, ['--prefix'], home))
    case 'apply':
      return all // o patch diz o que muda; a trava não lê o patch
    default:
      return null
  }
}

/**
 * Comando destrutivo cujo alvo contém algo protegido: rm, mv (origem ou
 * destino), find com -delete ou -exec rm, rsync com --delete (destino).
 */
function destroysProtected (words, bases, ctx) {
  const k = commandStart(words, ctx.home)
  const name = baseOf(literal(words[k] ?? '', ctx.home))
  const args = words.slice(k + 1)
  const lits = args.map(a => literal(a, ctx.home))
  const hit = list => { for (const raw of list) { const m = wordProtected(raw, bases, ctx, containsProtected); if (m) return m } return null }
  if (name === 'rm' || name === 'mv') return hit(operands(args, ['-t', '--target-directory', '-S', '--suffix'], ctx.home))
  if (name === 'find') {
    const deletes = lits.includes('-delete') || lits.some((w, i) => ['-exec', '-execdir', '-ok', '-okdir'].includes(w) && /(^|\/)rm$/.test(lits[i + 1] ?? ''))
    if (!deletes) return null
    const roots = []
    for (const raw of args) {
      const w = literal(raw, ctx.home)
      if (w.startsWith('-') || w === '(' || w === '!') break
      roots.push(raw)
    }
    return hit(roots.length ? roots : ['.'])
  }
  if (name === 'rsync') {
    if (!lits.some(w => w.startsWith('--delete') || w === '--remove-source-files')) return null
    const targets = operands(args, ['-e', '--rsh', '--exclude', '--include', '--filter', '-f'], ctx.home)
    return targets.length ? hit([targets[targets.length - 1]]) : null
  }
  return null
}

/**
 * Pastas em que o segmento pode rodar depois de um cd: a análise acompanha
 * cada cd somando a nova pasta às possíveis (subshells e grupos incluídos, por
 * excesso). Destino que não dá para saber (variável, cd -) é negado.
 * @returns {string | null} mensagem de negação, ou null
 */
function followCd (words, bases, ctx) {
  const k = commandStart(words, ctx.home)
  const name = literal(words[k] ?? '', ctx.home)
  if (name !== 'cd' && name !== 'pushd') return null
  const args = words.slice(k + 1).filter(raw => !/^-[LPe@]+$/.test(literal(raw, ctx.home)))
  if (args.length === 0) {
    if (!ctx.home) return MESSAGES.opaque
    bases.add(ctx.home)
    return null
  }
  const { text, opaque } = wordPattern(args[0], ctx.home)
  if (opaque || hasMarker(text) || text === '-' || /^[+-][0-9]+$/.test(text) || expandBraces(args[0])?.length !== 1) return MESSAGES.opaque
  for (const base of [...bases]) bases.add(resolvePath(base, text))
  return null
}

/**
 * Analisa o comando: devolve a mensagem de negação (ou null) e as pastas em
 * que ele pode rodar (para a regra da área de trabalho).
 */
function analyzeCommand (command, ctx, bases = new Set([ctx.cwd]), depth = 0) {
  if (depth > MAX_DEPTH) return MESSAGES.opaque
  const { segments, inner } = parseShell(command)
  // Comandos escondidos em substituições primeiro: a mensagem fica mais específica.
  for (const cmd of inner) {
    const message = analyzeCommand(cmd, ctx, bases, depth + 1)
    if (message) return message
  }
  for (const { words, redirs } of segments) {
    const list = [...bases]
    // Redirecionamento de escrita: sempre, também na exceção do git.
    for (const raw of redirs) {
      const { text } = wordPattern(raw, ctx.home)
      if (text === '/dev/null' || text === '/dev/stdout' || text === '/dev/stderr') continue
      const message = wordProtected(raw, list, ctx)
      if (message) return message
    }
    const cd = followCd(words, bases, ctx)
    if (cd) return cd
    const destroyed = destroysProtected(words, list, ctx)
    if (destroyed) return destroyed
    const g = gitInfo(words, ctx.cwd, ctx.home)
    if (g) {
      for (const base of list) {
        const gb = gitInfo(words, base, ctx.home)
        const message = gitHitsProtected(gb, ctx)
        if (message) return message
      }
    }
    if (isPlainGitRecord(g, ctx.home)) continue
    const wordBases = g && !g.unknownBase ? [...new Set([...list, ...list.map(b => gitInfo(words, b, ctx.home).base)])] : list
    const writes = writesToPaths(words, ctx.home)
    for (const raw of words) {
      const message = wordProtected(raw, wordBases, ctx, protectedPath, writes)
      if (message) return message
      // Texto entre aspas com cara de comando (sh -c "...", --receive-pack='...').
      // O corpo de um heredoc com aspas é texto, não comando.
      const text = literal(raw, ctx.home)
      if (/[\s;|&<>`]|\$\(/.test(text) && text !== command && !/\$\(\s*cat\s*<<-?\s*['"]/.test(raw)) {
        const nested = analyzeCommand(text, ctx, bases, depth + 1)
        if (nested) return nested
      }
    }
  }
  return null
}

function isCommitOrPush (command, ctx) {
  return parseShell(command).segments.some(({ words }) => {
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
function contextOf (e) {
  return {
    root: e.root,
    cwd: e.cwd ?? e.root,
    home: e.home ?? homeOf(e.settings),
    pluginDir: e.pluginDir,
    settings: e.settings,
    workAreas: e.workAreas ?? [],
    protectedRoots: e.protectedRoots ?? []
  }
}

const MAX_PATHS = 200

/**
 * Caminhos literais que um comando que grava cita (palavras e alvos de
 * redirecionamento), já resolvidos em cada pasta possível depois dos cd, para
 * quem chama conferir onde eles caem seguindo links simbólicos. Comando só de
 * leitura: nenhum.
 * @returns {string[]}
 */
export function commandPaths (e) {
  return collectCommandWords(e).paths
}

/**
 * Palavras com curinga (*, ?, [...]) de um comando que grava, sem variável: a
 * pasta literal antes do primeiro curinga (absoluta) e o resto do padrão, para
 * quem chama seguir a pasta até o destino real (links) e testar o padrão lá.
 * @returns {{ dir: string, rest: string }[]}
 */
export function commandGlobs (e) {
  return collectCommandWords(e).globs
}

function collectCommandWords (e) {
  const command = typeof e.command === 'string' ? e.command : ''
  if (command === '' || isReadOnly(command)) return { paths: [], globs: [] }
  const ctx = contextOf(e)
  const bases = new Set([ctx.cwd])
  const paths = new Set()
  const globs = new Map()
  const collect = (text, depth) => {
    if (depth > MAX_DEPTH) return
    const { segments, inner } = parseShell(text)
    for (const cmd of inner) collect(cmd, depth + 1)
    for (const { words, redirs } of segments) {
      if (followCd(words, bases, ctx) !== null) continue
      const g = gitInfo(words, ctx.cwd, ctx.home)
      const raws = isPlainGitRecord(g, ctx.home) ? redirs : [...words, ...redirs]
      for (const raw of raws) {
        for (const alt of expandBraces(raw) ?? []) {
          const { text: lit } = wordPattern(alt, ctx.home)
          const eq = lit.indexOf('=')
          for (const cand of eq > 0 ? [lit, lit.slice(eq + 1)] : [lit]) {
            // Texto com quebra de linha ou parte longa demais não é caminho (ex.: corpo do PR).
            if (cand === '' || cand.includes('\n') || cand.split('/').some(part => part.length > 255)) continue
            if (hasWild(cand)) continue // variável: a análise do comando já decidiu
            for (const base of bases) {
              const full = resolvePath(base, cand)
              if (!hasMarker(full)) { paths.add(full); continue }
              const first = full.search(/[\u0002\u0003]/)
              const cut = full.lastIndexOf('/', first)
              const dir = full.slice(0, cut) || '/'
              const rest = full.slice(cut + 1)
              globs.set(`${dir}\u0000${rest}`, { dir, rest })
            }
          }
        }
      }
    }
  }
  collect(command, 0)
  return { paths: [...paths].slice(0, MAX_PATHS), globs: [...globs.values()].slice(0, MAX_PATHS) }
}

/**
 * Mensagem se o padrão `rest`, aplicado na pasta `dir` (ex.: o destino real de
 * um link), pode cair em algo protegido, ou null.
 */
export function globVerdict (dir, rest, e) {
  const ctx = contextOf(e)
  const full = resolvePath(resolvePath('/', dir), rest)
  const re = markerRegex(full)
  const sample = baseOf(full).replace(/[\u0001-\u0003]/g, 'x') || 'x'
  const hits = dirs => dirs.some(d => [d, `${d}/${sample}`, `${d}/config.json`, `${d}/settings.json`, `${d}/settings.local.json`].some(p => re.test(p)))
  if (hits(demandRoots(ctx).map(root => resolvePath(root, 'demands')))) return MESSAGES.demandsViaPluginOnly
  const others = [...(ctx.pluginDir ? [resolvePath('/', ctx.pluginDir)] : []), ...[...demandRoots(ctx), ctx.home].filter(Boolean).map(base => resolvePath(base, '.claude'))]
  return hits(others) ? MESSAGES.plugin : null
}

/**
 * Mensagem se um caminho (ex.: o destino real de um link) contém ou está
 * dentro de algo protegido, ou null.
 */
export function pathVerdict (path, e) {
  return containsProtected(resolvePath('/', path), contextOf(e))
}

export function decideLock (e) {
  if (!e.isEnabled) return { allow: true }
  const ctx = contextOf(e)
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
    const bases = new Set([ctx.cwd])
    if (!readOnly && command !== '') {
      const message = analyzeCommand(command, ctx, bases)
      if (message) return { deny: message }
    }
    const outside = [...bases].find(base => !isInsideWorkArea(base, e))
    if (!readOnly && outside !== undefined) {
      return { deny: `${MESSAGES.outsideProject} Pasta atual: ${outside}; projeto: ${e.root}.` }
    }
    if (hasActive || readOnly) return { allow: true }
    return { deny: isCommitOrPush(command, ctx) ? MESSAGES.commitWithoutDemand : MESSAGES.noDemand }
  }

  return { allow: true }
}
