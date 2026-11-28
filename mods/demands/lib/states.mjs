// Ciclo de estados da demanda e validação do plano. Lógica pura, sem I/O.

import { readPlan, PLAN_SECTIONS } from './demand.mjs'
import { sha256Hex } from './hash.mjs'

/** @typedef {import('./demand.mjs').Demand} Demand */
/** @typedef {import('./demand.mjs').Plan} Plan */
/** @typedef {import('./demand.mjs').State} State */
/** @typedef {import('./demand.mjs').Identity} Identity */

export const TRANSITIONS = Object.freeze({
  created: Object.freeze(['planned']),
  planned: Object.freeze(['todo', 'created']),
  todo: Object.freeze(['doing']),
  doing: Object.freeze(['done', 'todo']),
  done: Object.freeze([])
})

export const PROMPT_PARTS = Object.freeze(['Goal', 'Context and files', 'Steps', 'Acceptance criteria', 'How to verify', 'Do not', 'Delivery'])

const LABELS = { created: 'Criada', planned: 'Planejada', todo: 'To-do', doing: 'Fazendo', done: 'Concluída' }
const label = state => LABELS[state] ?? String(state)

/** Conteúdo de cada título "#### " do prompt, fora de blocos de código. */
function promptParts (text) {
  const parts = {}
  let current = null
  let inFence = false
  for (const line of String(text ?? '').replace(/\r\n?/g, '\n').split('\n')) {
    if (/^\s{0,3}(```|~~~)/.test(line)) inFence = !inFence
    const heading = !inFence && /^#### (.+)$/.exec(line)
    if (heading) {
      current = heading[1].trim()
      parts[current] = parts[current] ?? ''
    } else if (current !== null) {
      parts[current] += line + '\n'
    }
  }
  return parts
}

/**
 * @param {Plan | null} plan
 * @returns {string[]} problemas encontrados; lista vazia = plano válido
 */
export function validatePlan (plan) {
  if (!plan) return ['a demanda não tem plano']
  const problems = []
  for (const [key, title] of Object.entries(PLAN_SECTIONS)) {
    if (String(plan[key] ?? '').trim() === '') problems.push(`a parte "${title}" do plano está vazia`)
  }
  const criteria = String(plan.acceptanceCriteria ?? '')
  if (criteria.trim() !== '' && !/^\s*- \[ \] \S/m.test(criteria)) {
    problems.push('"Acceptance criteria" precisa de pelo menos um item "- [ ] "')
  }
  if (String(plan.executionPrompt ?? '').trim() !== '') {
    const parts = promptParts(plan.executionPrompt)
    for (const part of PROMPT_PARTS) {
      if (!(part in parts)) problems.push(`o prompt de execução não tem o título "#### ${part}"`)
      else if (parts[part].trim() === '') problems.push(`a parte "${part}" do prompt de execução está vazia`)
    }
  }
  return problems
}

/**
 * Demanda em Fazendo por esta máquina e esta pasta (o `who` não entra na conta).
 * @param {Demand[]} demands
 * @param {Identity} identity
 * @returns {Demand | null}
 */
export function activeDemand (demands, identity) {
  if (!identity) return null
  return (demands ?? []).find(d =>
    d?.state === 'doing' &&
    d.doing_by != null &&
    d.doing_by.machine === identity.machine &&
    d.doing_by.folder === identity.folder
  ) ?? null
}

/**
 * Confere se a demanda pode ir para `to`.
 * @param {Demand} d
 * @param {State} to
 * @param {{ identity: Identity, demands?: Demand[], reason?: string, pr?: string }} ctx
 * @returns {string | null} motivo da recusa, ou null se pode
 */
export function checkTransition (d, to, ctx = {}) {
  const from = d.state
  if (!(TRANSITIONS[from] ?? []).includes(to)) {
    return `${d.id} não pode ir de ${label(from)} para ${label(to)}`
  }

  // Só a aprovação do plano (Criada → Planejada, Planejada → To-do) exige plano
  // válido. Pausar (Fazendo → To-do) sempre pode.
  if ((from === 'created' && to === 'planned') || (from === 'planned' && to === 'todo')) {
    const problems = validatePlan(readPlan(d))
    if (problems.length) return `o plano de ${d.id} está incompleto: ${problems.join('; ')}`
  }

  if (to === 'doing') {
    const plan = readPlan(d)
    if (!d.approved_prompt) return `o prompt de execução de ${d.id} ainda não foi aprovado`
    if (!plan || sha256Hex(plan.executionPrompt) !== d.approved_prompt) {
      return `o prompt mudou depois da aprovação de ${d.id}; aprove o plano de novo`
    }
    if (!ctx.identity) return 'sem identidade (quem, máquina e pasta) para iniciar a demanda'
    const other = activeDemand((ctx.demands ?? []).filter(x => x?.id !== d.id), ctx.identity)
    if (other) return `${other.id} já está em Fazendo nesta pasta; pause ou conclua antes de iniciar ${d.id}`
  }

  if (to === 'done' && String(ctx.pr ?? '').trim() === '') {
    return `informe o link do PR para concluir ${d.id}`
  }

  if (from === 'planned' && to === 'created' && String(ctx.reason ?? '').trim() === '') {
    return `recusar o plano de ${d.id} exige um motivo`
  }

  return null
}

/**
 * Aplica a transição e acrescenta o evento ao histórico. Não confere as regras de
 * `checkTransition` (chame antes); só recusa aresta que não existe no ciclo.
 * @param {Demand} d
 * @param {State} to
 * @param {{ identity: Identity, now: string, approved: true | false | null | 'auto', note?: string, pr?: string }} meta
 * @returns {Demand} nova demanda, sem alterar a recebida
 */
export function transition (d, to, meta) {
  const from = d.state
  if (!(TRANSITIONS[from] ?? []).includes(to)) {
    throw new Error(`${d.id} não pode ir de ${label(from)} para ${label(to)}`)
  }
  const next = { ...d, state: to, history: [...(d.history ?? [])] }

  // O hash só é gravado na aprovação do plano. Pausar não troca o hash aprovado,
  // senão um prompt alterado durante a execução seria "aprovado" na volta.
  if (from === 'planned' && to === 'todo') {
    const plan = readPlan(d)
    if (!plan) throw new Error(`${d.id} não tem plano para aprovar`)
    next.approved_prompt = sha256Hex(plan.executionPrompt)
  }
  if (to === 'doing') {
    next.doing_by = { who: meta.identity.who, machine: meta.identity.machine, folder: meta.identity.folder }
  }
  if (from === 'doing') next.doing_by = null
  if (to === 'planned' || to === 'created') next.planning = false
  if (to === 'done') next.pr = meta.pr

  const event = { at: meta.now, from, to, by: meta.identity.who, machine: meta.identity.machine, approved: meta.approved }
  if (meta.note !== undefined && meta.note !== null && meta.note !== '') event.note = meta.note
  next.history.push(event)
  return next
}
