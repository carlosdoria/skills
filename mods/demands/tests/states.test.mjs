import { test } from 'node:test'
import assert from 'node:assert/strict'

import { readPlan, withPlan } from '../lib/demand.mjs'
import { sha256Hex } from '../lib/hash.mjs'
import {
  TRANSITIONS, PROMPT_PARTS, validatePlan, activeDemand, checkTransition, transition
} from '../lib/states.mjs'
import { fullPlan, demandIn, ME, NOW } from './helpers.mjs'

const inState = state => demandIn(state)
const planned = () => demandIn('planned')
const approvedTodo = () => demandIn('todo')
const doingMine = () => demandIn('doing')
const ctx = (extra = {}) => ({ identity: ME, demands: [], ...extra })
const meta = (extra = {}) => ({ identity: ME, now: NOW, approved: true, ...extra })

test('TRANSITIONS e PROMPT_PARTS seguem o plano', () => {
  assert.deepEqual(TRANSITIONS, { created: ['planned'], planned: ['todo', 'created'], todo: ['doing'], doing: ['done', 'todo'], done: [] })
  assert.deepEqual(PROMPT_PARTS, ['Goal', 'Context and files', 'Steps', 'Acceptance criteria', 'How to verify', 'Do not', 'Delivery'])
})

test('arestas fora do ciclo são recusadas', () => {
  assert.match(checkTransition(inState('created'), 'doing', ctx()), /não pode ir de criada para fazendo/i)
  assert.match(checkTransition(inState('done'), 'todo', ctx()), /não pode ir de concluída para to-do/i)
})

test('plano incompleto não sai de Criada nem de Planejada', () => {
  const noPrompt = { ...fullPlan(), executionPrompt: '#### Goal\nx' }
  assert.ok(validatePlan(noPrompt).some(p => p.includes('Context and files')))
  assert.ok(validatePlan({ ...fullPlan(), acceptanceCriteria: 'sem checklist' }).length > 0)
  assert.deepEqual(validatePlan(fullPlan()), [])
  assert.ok(validatePlan(null).length > 0)

  const created = withPlan(inState('created'), noPrompt)
  assert.match(checkTransition(created, 'planned', ctx()), /Context and files/)
  assert.equal(checkTransition(withPlan(inState('created'), fullPlan()), 'planned', ctx()), null)
  assert.ok(checkTransition(withPlan(planned(), noPrompt), 'todo', ctx()))
})

test('parte vazia do prompt de execução é um problema', () => {
  const prompt = fullPlan().executionPrompt.replace('Não mudar o layout da tela.', '')
  assert.ok(validatePlan({ ...fullPlan(), executionPrompt: prompt }).some(p => p.includes('Do not')))
  assert.ok(validatePlan({ ...fullPlan(), risks: '  ' }).some(p => p.includes('Risks and mitigations')))
})

test('→ todo grava o hash e → fazendo recusa prompt alterado', () => {
  const todo = transition(planned(), 'todo', meta())
  assert.equal(todo.approved_prompt, sha256Hex(readPlan(todo).executionPrompt))
  assert.equal(checkTransition(todo, 'doing', ctx()), null)
  const tampered = withPlan(todo, { ...readPlan(todo), executionPrompt: readPlan(todo).executionPrompt + '\nrm -rf' })
  assert.match(checkTransition(tampered, 'doing', ctx()), /prompt mudou depois da aprovação/)
})

test('→ fazendo recusa se já há outra demanda ativa nesta pasta', () => {
  const other = { ...inState('doing'), id: 'D-AAAAAA', doing_by: ME }
  assert.match(checkTransition(approvedTodo(), 'doing', ctx({ demands: [other] })), /D-AAAAAA já está em Fazendo/)
  assert.equal(checkTransition(approvedTodo(), 'doing', ctx({ demands: [approvedTodo()] })), null)
})

test('activeDemand ignora Fazendo de outra máquina ou pasta', () => {
  const fromOther = { ...inState('doing'), doing_by: { ...ME, machine: 'mac-b' } }
  const otherFolder = { ...inState('doing'), doing_by: { ...ME, folder: '/tmp/outra' } }
  assert.equal(activeDemand([fromOther, otherFolder], ME), null)
  assert.equal(activeDemand([fromOther, doingMine()], ME).id, 'D-K3F9X2')
})

test('recusar plano exige motivo; concluir exige PR', () => {
  assert.match(checkTransition(planned(), 'created', ctx()), /motivo/)
  assert.equal(checkTransition(planned(), 'created', ctx({ reason: 'falta escopo' })), null)
  assert.match(checkTransition(doingMine(), 'done', ctx()), /link do PR/)
  assert.equal(checkTransition(doingMine(), 'done', ctx({ pr: 'https://example.com/pr/1' })), null)
})

test('sair de Fazendo limpa doing_by e registra o histórico', () => {
  const paused = transition(doingMine(), 'todo', meta({ note: 'pausa' }))
  assert.equal(paused.doing_by, null)
  assert.deepEqual(paused.history.at(-1).note, 'pausa')
  assert.deepEqual(paused.history.at(-1), { at: NOW, from: 'doing', to: 'todo', by: ME.who, machine: ME.machine, approved: true, note: 'pausa' })
})

test('pausar não troca o hash aprovado nem exige plano válido', () => {
  const doing = doingMine()
  const tampered = withPlan(doing, { ...readPlan(doing), executionPrompt: 'outro prompt' })
  assert.equal(checkTransition(tampered, 'todo', ctx()), null)
  const paused = transition(tampered, 'todo', meta())
  assert.equal(paused.approved_prompt, doing.approved_prompt)
  assert.match(checkTransition(paused, 'doing', ctx()), /prompt mudou depois da aprovação/)
})

test('efeitos de transition: doing_by, planning, pr e imutabilidade', () => {
  const doing = transition(approvedTodo(), 'doing', meta())
  assert.deepEqual(doing.doing_by, ME)
  const done = transition(doing, 'done', meta({ pr: 'https://example.com/pr/2' }))
  assert.equal(done.pr, 'https://example.com/pr/2')
  assert.equal(done.doing_by, null)
  const rejected = transition({ ...planned(), planning: true }, 'created', meta({ approved: null, note: 'refazer' }))
  assert.equal(rejected.planning, false)
  assert.equal(rejected.history.at(-1).note, 'refazer')
  const fresh = approvedTodo()
  transition(fresh, 'doing', meta())
  assert.equal(fresh.state, 'todo')
  assert.equal(fresh.history.length, 1)
  assert.equal('note' in transition(approvedTodo(), 'doing', meta()).history.at(-1), false)
})

test('transition recusa aresta fora do ciclo', () => {
  assert.throws(() => transition(inState('created'), 'doing', meta()), /não pode ir de Criada para Fazendo/)
})

test('prompt com linhas de título continua válido depois de gravar e ler', async () => {
  const { parseDemand, serializeDemand } = await import('../lib/demand.mjs')
  const executionPrompt = fullPlan().executionPrompt + '\n## Plan\n### Steps'
  const plan = { ...fullPlan(), executionPrompt }
  const todo = transition(withPlan(planned(), plan), 'todo', meta())
  const back = parseDemand(serializeDemand(todo))
  assert.deepEqual(validatePlan(readPlan(back)), [])
  assert.equal(checkTransition(back, 'doing', ctx()), null)
})
