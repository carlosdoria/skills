// Formato do arquivo de demanda: cabeçalho entre linhas "---" e corpo em Markdown.
//
// Cabeçalho: uma chave por linha, "chave: <valor JSON>" (YAML válido), e
// "history:" seguido de linhas "  - <objeto JSON>". Na leitura, um valor que não
// é JSON vira texto, sem o comentário "# ..." do fim da linha; valor vazio é null.
// Corpo: "## " para as seções e "### " para as partes do plano.
//
// Escape: o texto livre (ideia, perguntas, partes do plano) pode ter linhas que
// pareceriam estrutura. Na gravação, cada linha do conteúdo que começa com zero ou
// mais "\" seguidos de "## " ganha mais uma "\" na frente (o Markdown mostra
// "\## x" como texto); na leitura, uma "\" é retirada. Nas partes do plano vale o
// mesmo para "## " e "### ". Os títulos "#### " do prompt de execução nunca são
// escapados: validatePlan e o hash do prompt dependem deles.

import { ID_REGEX } from './ids.mjs'

/** @typedef {'created' | 'planned' | 'todo' | 'doing' | 'done'} State */
/** @typedef {{ who: string, machine: string, folder: string }} Identity */
/**
 * @typedef {{
 *   at: string, from: State | null, to: State, by: string, machine: string,
 *   approved: true | false | null | 'auto', note?: string
 * }} HistoryEvent
 */
/**
 * @typedef {{
 *   version: 1, id: string, title: string, state: State, planning: boolean,
 *   awaiting: string | null, doing_by: Identity | null, approved_prompt: string | null,
 *   branch: string | null, pr: string | null, history: HistoryEvent[],
 *   sections: Record<string, string>
 * }} Demand
 */
/**
 * @typedef {{
 *   overview: string, requirements: string, acceptanceCriteria: string,
 *   architectureChanges: string, steps: string, testingStrategy: string,
 *   risks: string, executionPrompt: string
 * }} Plan
 */

export const SECTIONS = Object.freeze(['Idea', 'Questions and answers', 'Plan', 'Execution'])

export const PLAN_SECTIONS = Object.freeze({
  overview: 'Overview',
  requirements: 'Requirements',
  acceptanceCriteria: 'Acceptance criteria',
  architectureChanges: 'Architecture changes',
  steps: 'Steps',
  testingStrategy: 'Testing strategy',
  risks: 'Risks and mitigations',
  executionPrompt: 'Execution prompt'
})

const STATES = ['created', 'planned', 'todo', 'doing', 'done']
const HEADER_KEYS = ['version', 'id', 'title', 'state', 'planning', 'awaiting', 'doing_by', 'approved_prompt', 'branch', 'pr', 'history']

export class FormatError extends Error {
  constructor (message) {
    super(message)
    this.name = 'FormatError'
  }
}

/** Normaliza quebras de linha, tira linhas vazias do começo e espaços do fim. */
function clean (text) {
  return String(text ?? '').replace(/\r\n?/g, '\n').replace(/^(?:[ \t]*\n)+/, '').replace(/\s+$/, '')
}

// Conteúdo de seção: escapa "## ". Conteúdo de parte do plano: "## " e "### ".
const SECTION_LINE = /^(\\*## )/gm
const SECTION_ESCAPED = /^\\(\\*## )/gm
const PART_LINE = /^(\\*###? )/gm
const PART_ESCAPED = /^\\(\\*###? )/gm

const escapeSection = text => text.replace(SECTION_LINE, '\\$1')
const unescapeSection = text => text.replace(SECTION_ESCAPED, '$1')
const escapePart = text => text.replace(PART_LINE, '\\$1')
const unescapePart = text => text.replace(PART_ESCAPED, '$1')

/**
 * Divide o texto pelos títulos `prefix + título` conhecidos. Como o conteúdo é
 * gravado com escape, uma linha `prefix + título` é sempre estrutura.
 * @returns {Record<string, string> | null} null se nenhum título aparece
 */
function splitHeadings (text, prefix, titles) {
  const out = {}
  let current = null
  let buffer = []
  let found = false
  const flush = () => {
    if (current !== null) out[current] = clean(buffer.join('\n'))
  }
  for (const line of String(text ?? '').replace(/\r\n?/g, '\n').split('\n')) {
    const title = line.startsWith(prefix) ? line.slice(prefix.length).trimEnd() : null
    if (title !== null && titles.includes(title)) {
      flush()
      current = title
      buffer = []
      found = true
    } else if (current !== null) {
      buffer.push(line)
    }
  }
  flush()
  return found ? out : null
}

function parseValue (raw) {
  const value = raw.trim()
  if (value === '') return null
  try {
    return JSON.parse(value)
  } catch {}
  const withoutComment = value.replace(/(^|\s+)#.*$/, '').trim()
  if (withoutComment === '') return null
  try {
    return JSON.parse(withoutComment)
  } catch {
    return withoutComment
  }
}

const isObject = v => v !== null && typeof v === 'object' && !Array.isArray(v)

function asText (value, key, { nullable = true } = {}) {
  if (value === null || value === undefined) {
    if (nullable) return null
    throw new FormatError(`campo "${key}" vazio`)
  }
  if (typeof value === 'number' || typeof value === 'boolean') value = String(value)
  if (typeof value !== 'string') throw new FormatError(`campo "${key}" deve ser texto`)
  if (!nullable && value.trim() === '') throw new FormatError(`campo "${key}" vazio`)
  return value
}

/** Confere o cabeçalho lido e devolve os campos com os tipos certos. */
function checkHeader (h) {
  if (h.version !== 1) throw new FormatError(`versão do arquivo não suportada: ${JSON.stringify(h.version ?? null)}`)
  if (typeof h.id !== 'string' || !ID_REGEX.test(h.id)) throw new FormatError(`id inválido: ${JSON.stringify(h.id ?? null)}`)
  const title = asText(h.title, 'title', { nullable: false })
  if (!STATES.includes(h.state)) throw new FormatError(`estado desconhecido: ${JSON.stringify(h.state ?? null)}`)

  const planning = h.planning ?? false
  if (typeof planning !== 'boolean') throw new FormatError('campo "planning" deve ser true ou false')

  let doingBy = h.doing_by ?? null
  if (doingBy !== null) {
    if (!isObject(doingBy)) throw new FormatError('campo "doing_by" deve ser { who, machine, folder }')
    doingBy = {
      who: asText(doingBy.who, 'doing_by.who', { nullable: false }),
      machine: asText(doingBy.machine, 'doing_by.machine', { nullable: false }),
      folder: asText(doingBy.folder, 'doing_by.folder', { nullable: false })
    }
  }

  const history = h.history ?? []
  if (!Array.isArray(history) || !history.every(isObject)) throw new FormatError('campo "history" deve ser uma lista de objetos')

  return {
    version: 1,
    id: h.id,
    title,
    state: h.state,
    planning,
    awaiting: asText(h.awaiting, 'awaiting'),
    doing_by: doingBy,
    approved_prompt: asText(h.approved_prompt, 'approved_prompt'),
    branch: asText(h.branch, 'branch'),
    pr: asText(h.pr, 'pr'),
    history
  }
}

/**
 * @param {{ id: string, title: string, idea: string, now: string, by: string, machine: string }} input
 * @returns {Demand}
 */
export function newDemand ({ id, title, idea, now, by, machine }) {
  if (typeof id !== 'string' || !ID_REGEX.test(id)) throw new FormatError(`id inválido: ${JSON.stringify(id ?? null)}`)
  if (typeof title !== 'string' || title.trim() === '') throw new FormatError('título vazio')
  if (clean(idea) === '') throw new FormatError('ideia vazia')
  return {
    version: 1,
    id,
    title,
    state: 'created',
    planning: false,
    awaiting: null,
    doing_by: null,
    approved_prompt: null,
    branch: null,
    pr: null,
    history: [{ at: now, from: null, to: 'created', by, machine, approved: null }],
    sections: { Idea: clean(idea), 'Questions and answers': '', Plan: '', Execution: '' }
  }
}

/**
 * @param {string} text
 * @returns {Demand}
 * @throws {FormatError}
 */
export function parseDemand (text) {
  const lines = String(text ?? '').replace(/\r\n?/g, '\n').split('\n')
  if (lines[0].trimEnd() !== '---') throw new FormatError('cabeçalho ausente: o arquivo deve começar com "---"')
  const end = lines.findIndex((line, i) => i > 0 && line.trimEnd() === '---')
  if (end < 0) throw new FormatError('cabeçalho sem a linha "---" de fechamento')

  const header = {}
  let lastKey = null
  for (const line of lines.slice(1, end)) {
    if (line.trim() === '' || line.trim().startsWith('#')) continue
    const item = /^\s+-\s*(.*)$/.exec(line)
    if (item) {
      if (lastKey !== 'history') throw new FormatError(`item de lista fora de "history": ${line.trim()}`)
      let event
      try {
        event = JSON.parse(item[1].trim())
      } catch {
        throw new FormatError(`evento do histórico não é JSON: ${item[1].trim()}`)
      }
      if (!isObject(event)) throw new FormatError('evento do histórico deve ser um objeto')
      header.history.push(event)
      continue
    }
    const pair = /^([A-Za-z_]\w*):(.*)$/.exec(line)
    if (!pair) throw new FormatError(`linha inválida no cabeçalho: ${line.trim()}`)
    lastKey = pair[1]
    const value = parseValue(pair[2])
    header[lastKey] = lastKey === 'history' && value === null ? [] : value
  }

  const fields = checkHeader(header)
  const found = splitHeadings(lines.slice(end + 1).join('\n'), '## ', SECTIONS) ?? {}
  const sections = Object.fromEntries(SECTIONS.map(s => [s, unescapeSection(found[s] ?? '')]))
  return { ...fields, sections }
}

/**
 * @param {Demand} d
 * @returns {string}
 */
export function serializeDemand (d) {
  const header = ['---']
  for (const key of HEADER_KEYS) {
    if (key === 'history') {
      header.push('history:')
      for (const event of d.history ?? []) header.push('  - ' + JSON.stringify(event))
    } else {
      header.push(`${key}: ${JSON.stringify(d[key] ?? null)}`)
    }
  }
  header.push('---')
  const body = SECTIONS.map(s => {
    const content = escapeSection(clean(d.sections?.[s]))
    return content ? `## ${s}\n\n${content}\n` : `## ${s}\n`
  })
  return header.join('\n') + '\n\n' + body.join('\n')
}

/**
 * @param {Demand} d
 * @returns {Plan | null} null se a seção Plan não tem nenhuma parte
 */
export function readPlan (d) {
  const titles = Object.values(PLAN_SECTIONS)
  const found = splitHeadings(d?.sections?.Plan, '### ', titles)
  if (!found) return null
  return Object.fromEntries(Object.entries(PLAN_SECTIONS).map(([key, title]) => [key, unescapePart(found[title] ?? '')]))
}

/**
 * @param {Demand} d
 * @param {Plan} plan
 * @returns {Demand} nova demanda, sem alterar a recebida
 */
export function withPlan (d, plan) {
  const text = Object.entries(PLAN_SECTIONS).map(([key, title]) => {
    const content = escapePart(clean(plan?.[key]))
    return content ? `### ${title}\n\n${content}` : `### ${title}`
  }).join('\n\n')
  return { ...d, sections: { ...d.sections, Plan: text } }
}
