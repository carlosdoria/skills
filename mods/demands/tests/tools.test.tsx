import { expect, test } from 'claude-code/testing'
import { DISMISS, demandIn, fullPlan, setup, sha256Hex, type World } from './helpers'

const MINE = { who: 'voce', machine: 'mac-a', folder: '/p' }
const PR = 'https://github.com/x/y/pull/1'

type Res = { result: any, text: string, isError?: boolean }
const call = async ($: any, name: string, input: Record<string, unknown>): Promise<Res> =>
  $.tool.call({ tool: `mcp__demands__${name}`, ...input } as never)

async function created ($: any) {
  const { result } = await call($, 'create', { title: 'CSV', idea: 'exportar' })
  return result as { id: string }
}
async function planning ($: any) {
  const d = await created($)
  await call($, 'plan', { id: d.id })
  return d
}
async function planned ($: any) {
  const d = await planning($)
  await call($, 'save_plan', { id: d.id, plan: fullPlan() })
  return d
}
async function reachDoing ($: any) {
  const d = await planned($)
  await call($, 'execute', { id: d.id })
  return d
}
const states = async (r: World, id: string) => (await r.demand(id)).history.map(h => h.to)

test('fluxo completo no modo padrão grava histórico e hash', async ($, on) => {
  const r = await setup(on, { answers: ['Pode planejar', 'Aprovar e executar', 'Concluir'] })
  const { result: d } = await call($, 'create', { title: 'CSV', idea: 'exportar' })
  await call($, 'plan', { id: d.id })
  expect((await r.demand(d.id)).planning).toBe(true)
  await call($, 'save_plan', { id: d.id, plan: fullPlan() })
  expect((await r.demand(d.id)).state).toBe('planned')
  await call($, 'execute', { id: d.id })
  expect((await r.demand(d.id)).state).toBe('doing')
  expect((await r.demand(d.id)).doing_by).toEqual(MINE)
  expect((await r.demand(d.id)).approved_prompt).toBe(sha256Hex(fullPlan().executionPrompt))
  const done = await call($, 'complete', { id: d.id, pr: PR })
  expect(done.isError).toBeUndefined()
  expect(await states(r, d.id)).toEqual(['created', 'planned', 'todo', 'doing', 'done'])
  expect((await r.demand(d.id)).pr).toBe(PR)
  expect(r.notifications).toHaveLength(3)
  expect(r.notifications.every(n => n.title === 'Demandas' && n.key === d.id)).toBe(true)
  expect(r.questions.map(q => q.question)).toEqual([
    `Vou planejar a ${d.id} (CSV) com o planejador. Posso começar?`,
    `Plano da ${d.id} pronto. Aprovar e executar?`,
    `PR da ${d.id} aberto: ${PR}. Marcar como Concluída e enviar a demanda para o PR?`
  ])
  // O complete envia a demanda concluída para o PR, nesta ordem, na raiz do projeto.
  const git = r.runs.map((argv, i) => [argv, r.runCwds[i]] as const).filter(([argv]) => argv[0] === 'git' && ['add', 'commit', 'push'].includes(argv[1] ?? ''))
  expect(git).toEqual([
    [['git', 'add', `demands/${d.id}.md`], '/p'],
    [['git', 'commit', '-m', `docs: demanda ${d.id} concluída`], '/p'],
    [['git', 'push', '-u', 'origin', 'HEAD'], '/p']
  ])
  // Enquanto pergunta, `awaiting` tem a pergunta; depois volta a null.
  expect(r.awaitingAtAsk[0]?.[d.id]).toBe(r.questions[0]?.question)
  expect((await r.demand(d.id)).awaiting).toBe(null)
})

test('diálogo fechado não muda nada e limpa aguardando', async ($, on) => {
  // Review Focus 1: $.ui.ask rejeita, nada muda, awaiting volta a null, a ferramenta diz que não houve aprovação.
  const r = await setup(on, { answers: [DISMISS] })
  const d = await created($)
  const before = await r.demand(d.id)
  const res = await call($, 'plan', { id: d.id })
  expect(res.text).toContain('sem aprovação')
  expect(r.awaitingAtAsk[0]?.[d.id]).toBe(r.questions[0]?.question)
  expect(await r.demand(d.id)).toEqual(before)
  expect(await r.demand(d.id)).toMatchObject({ planning: false, awaiting: null })
})

test('diálogo fechado na execução deixa a demanda em Planejada', async ($, on) => {
  const r = await setup(on, { answers: ['Pode planejar', DISMISS] })
  const d = await planned($)
  const res = await call($, 'execute', { id: d.id })
  expect(res.text).toContain('sem aprovação')
  expect(await r.demand(d.id)).toMatchObject({ state: 'planned', awaiting: null, approved_prompt: null })
})

test('modo automático não pergunta e marca o histórico como auto', async ($, on) => {
  const r = await setup(on, { autoApprove: true })
  const d = await reachDoing($)
  expect(r.questions).toHaveLength(0)
  expect(r.notifications).toHaveLength(0)
  expect((await r.demand(d.id)).state).toBe('doing')
  expect((await r.demand(d.id)).history.slice(1).map(h => h.approved)).toEqual(['auto', 'auto', 'auto'])
})

test('salvar_plano incompleto devolve os problemas', async ($, on) => {
  const r = await setup(on, { answers: ['Pode planejar'] })
  const d = await planning($)
  const res = await call($, 'save_plan', { id: d.id, plan: { ...fullPlan(), steps: '' } })
  expect(res.isError).toBe(true)
  expect(res.text).toContain('Steps')
  expect((await r.demand(d.id)).state).toBe('created')
})

test('salvar_plano sem aprovação para planejar é recusado', async ($, on) => {
  const r = await setup(on)
  const d = await created($)
  const res = await call($, 'save_plan', { id: d.id, plan: fullPlan() })
  expect(res.isError).toBe(true)
  expect(res.text).toContain('Peça aprovação com mcp__demands__plan antes de salvar o plano.')
  expect((await r.demand(d.id)).state).toBe('created')
})

test('recusar com motivo digitado volta para Criada com a nota', async ($, on) => {
  const r = await setup(on, { answers: ['Pode planejar', 'faltou o caso de erro'] })
  const d = await planned($)
  await call($, 'execute', { id: d.id })
  expect(await r.demand(d.id)).toMatchObject({ state: 'created', planning: false })
  const last = (await r.demand(d.id)).history.at(-1)
  expect(last?.note).toBe('faltou o caso de erro')
  expect(last?.approved).toBe(false)
})

test('Recusar pergunta o motivo', async ($, on) => {
  const r = await setup(on, { answers: ['Pode planejar', 'Recusar', 'Fora do escopo'] })
  const d = await planned($)
  await call($, 'execute', { id: d.id })
  expect(r.questions[2]).toEqual({ question: `Por que recusar o plano da ${d.id}?`, options: ['Plano incompleto', 'Fora do escopo'] })
  expect((await r.demand(d.id)).history.at(-1)?.note).toBe('Fora do escopo')
  expect((await r.demand(d.id)).state).toBe('created')
})

test('Recusar e fechar a pergunta do motivo não muda nada', async ($, on) => {
  const r = await setup(on, { answers: ['Pode planejar', 'Recusar', DISMISS] })
  const d = await planned($)
  const res = await call($, 'execute', { id: d.id })
  expect(res.text).toContain('sem aprovação')
  expect(await r.demand(d.id)).toMatchObject({ state: 'planned', awaiting: null })
})

test('Só aprovar deixa em To-do com o hash', async ($, on) => {
  const r = await setup(on, { answers: ['Pode planejar', 'Só aprovar (To-do)', 'Executar'] })
  const d = await planned($)
  await call($, 'execute', { id: d.id })
  expect(await r.demand(d.id)).toMatchObject({ state: 'todo', approved_prompt: sha256Hex(fullPlan().executionPrompt) })
  await call($, 'execute', { id: d.id })
  expect(r.questions[2]?.question).toBe(`Executar a ${d.id} agora?`)
  expect((await r.demand(d.id)).state).toBe('doing')
})

test('executar em To-do recusa se já há outra demanda ativa', async ($, on) => {
  const other = demandIn('doing', { id: 'D-AAAAAA', doing_by: { ...MINE } })
  const todo = demandIn('todo', { id: 'D-BBBBBB' })
  const r = await setup(on, { demands: [other, todo], answers: [] })
  const res = await call($, 'execute', { id: 'D-BBBBBB' })
  expect(res.isError).toBe(true)
  expect(res.text).toContain('D-AAAAAA já está em Fazendo')
  expect(r.questions).toHaveLength(0)
})

test('concluir sem PR é recusado sem perguntar', async ($, on) => {
  const r = await setup(on, { demands: [demandIn('doing', { doing_by: { ...MINE } })] })
  const res = await call($, 'complete', { id: 'D-K3F9X2', pr: ' ' })
  expect(res.isError).toBe(true)
  expect(res.text).toContain('link do PR')
  expect(r.questions).toHaveLength(0)
})

test('concluir demanda em Fazendo por outra máquina é recusado', async ($, on) => {
  await setup(on, { demands: [demandIn('doing', { doing_by: { ...MINE, machine: 'mac-b' } })] })
  const res = await call($, 'complete', { id: 'D-K3F9X2', pr: PR })
  expect(res.isError).toBe(true)
  expect(res.text).toContain('outra máquina ou pasta')
})

test('push que falha deixa Concluída e pede o envio à mão', async ($, on) => {
  const r = await setup(on, { demands: [demandIn('doing', { doing_by: { ...MINE } })], answers: ['Concluir'], gitFails: 'push' })
  const res = await call($, 'complete', { id: 'D-K3F9X2', pr: PR })
  expect(res.isError).toBe(true)
  expect(res.text).toContain('git push -u origin HEAD')
  expect(res.text).toContain('demands/D-K3F9X2.md à mão')
  expect((await r.demand('D-K3F9X2')).state).toBe('done')
})

test('commit que falha não tenta o push', async ($, on) => {
  const r = await setup(on, { demands: [demandIn('doing', { doing_by: { ...MINE } })], answers: ['Concluir'], gitFails: 'commit' })
  const res = await call($, 'complete', { id: 'D-K3F9X2', pr: PR })
  expect(res.text).toContain('git commit')
  expect(r.runs.some(argv => argv[0] === 'git' && argv[1] === 'push')).toBe(false)
})

test('modo automático conclui e envia sem perguntar', async ($, on) => {
  const r = await setup(on, { autoApprove: true, demands: [demandIn('doing', { doing_by: { ...MINE } })] })
  const res = await call($, 'complete', { id: 'D-K3F9X2', pr: PR })
  expect(res.isError).toBeUndefined()
  expect(r.questions).toHaveLength(0)
  expect(r.runs.filter(argv => argv[0] === 'git' && ['add', 'commit', 'push'].includes(argv[1] ?? '')).map(argv => argv[1])).toEqual(['add', 'commit', 'push'])
})

test('pausar volta para To-do e limpa doing_by', async ($, on) => {
  const r = await setup(on, { demands: [demandIn('doing', { doing_by: { ...MINE } })], answers: ['Pausar'] })
  await call($, 'pause', { id: 'D-K3F9X2', reason: 'esperando API' })
  expect(r.questions[0]?.question).toBe('Pausar a D-K3F9X2 e voltar para To-do?')
  expect(await r.demand('D-K3F9X2')).toMatchObject({ state: 'todo', doing_by: null })
  expect((await r.demand('D-K3F9X2')).history.at(-1)?.note).toBe('esperando API')
})

test('Continuar não pausa', async ($, on) => {
  const r = await setup(on, { demands: [demandIn('doing', { doing_by: { ...MINE } })], answers: ['Continuar'] })
  const res = await call($, 'pause', { id: 'D-K3F9X2' })
  expect(res.text).toContain('sem aprovação')
  expect((await r.demand('D-K3F9X2')).state).toBe('doing')
})

test('perguntar grava P e R', async ($, on) => {
  const r = await setup(on, { answers: ['Sim'] })
  const d = await created($)
  const res = await call($, 'ask', { id: d.id, question: 'Incluir cabeçalho?', options: ['Sim', 'Não'] })
  expect(res.result).toMatchObject({ id: d.id, answer: 'Sim' })
  expect((await r.demand(d.id)).sections['Questions and answers']).toContain('- **P:** Incluir cabeçalho?\n  **R:** Sim')
  expect(r.notifications).toHaveLength(1)
  expect((await r.demand(d.id)).awaiting).toBe(null)
})

test('perguntar pergunta mesmo no modo automático', async ($, on) => {
  const r = await setup(on, { autoApprove: true, answers: ['Não'] })
  const d = await created($)
  await call($, 'ask', { id: d.id, question: 'Incluir cabeçalho?', options: ['Sim', 'Não'] })
  expect(r.questions).toHaveLength(1)
})

test('perguntar com uma opção só é recusado', async ($, on) => {
  await setup(on)
  const d = await created($)
  const res = await call($, 'ask', { id: d.id, question: 'Ok?', options: ['Sim'] })
  expect(res.isError).toBe(true)
})

test('listar mostra demandas e arquivos com erro sem quebrar', async ($, on) => {
  // Review Focus 2 (lado do list): arquivo com cabeçalho inválido vira erro reportado.
  await setup(on, { demands: [demandIn('todo')], extras: { 'D-ZZZZZZ.md': 'lixo' } })
  const res = await call($, 'list', {})
  expect(res.isError).toBeUndefined()
  expect(res.result.demands.map((d: any) => [d.id, d.state])).toEqual([['D-K3F9X2', 'todo']])
  expect(res.result.errors[0].file).toBe('D-ZZZZZZ.md')
  expect(res.text).toContain('D-ZZZZZZ.md')
})

test('fora de um repositório git, quem cria é desconhecido', async ($, on) => {
  // Review Focus 5 (parte do who): sem git, who = "desconhecido" e a raiz é a pasta da sessão.
  const r = await setup(on, { cwd: '/p', toplevel: null })
  const d = await created($)
  expect((await r.demand(d.id)).history[0]).toMatchObject({ by: 'desconhecido', machine: 'mac-a' })
  expect(r.exists(`demands/${d.id}.md`)).toBe(true)
})

test('ferramentas num projeto sem config avisam para iniciar', async ($, on) => {
  await setup(on, { withoutConfig: true })
  const res = await call($, 'list', {})
  expect(res.text).toContain('/demands-init')
  expect(res.isError).toBe(true)
})

test('id inválido vira erro da ferramenta, sem lançar', async ($, on) => {
  await setup(on)
  const res = await call($, 'plan', { id: '../config' })
  expect(res.isError).toBe(true)
  expect(res.text).toContain('id inválido')
})

test('as 8 ferramentas são registradas fora do ToolSearch num projeto ligado', async ($, on) => {
  const r = await setup(on)
  await $.session.start({ cwd: '/p', surface: 'terminal', isInteractive: true } as never)
  expect(r.tools.map(t => t.name).sort()).toEqual(['ask', 'complete', 'create', 'execute', 'list', 'pause', 'plan', 'save_plan'])
  expect(r.tools.every(t => t.isDeferred === false)).toBe(true)
})

test('num projeto sem config as 8 ferramentas ficam adiadas', async ($, on) => {
  const r = await setup(on, { withoutConfig: true })
  await $.session.start({ cwd: '/p', surface: 'terminal', isInteractive: true } as never)
  expect(r.tools.map(t => t.name).sort()).toEqual(['ask', 'complete', 'create', 'execute', 'list', 'pause', 'plan', 'save_plan'])
  expect(r.tools.every(t => t.isDeferred === true)).toBe(true)
  expect((await call($, 'list', {})).text).toContain('/demands-init')
})

test('se a checagem do config falhar, as ferramentas ficam adiadas', async ($, on) => {
  const r = await setup(on, { withoutConfig: true, brokenFs: true })
  await $.session.start({ cwd: '/p', surface: 'terminal', isInteractive: true } as never)
  expect(r.tools).toHaveLength(8)
  expect(r.tools.every(t => t.isDeferred === true)).toBe(true)
})

test('execute recusa se o config mudou fora do plugin', async ($, on) => {
  // Item 3d da revisão: defesa em profundidade contra config alterado à revelia.
  const r = await setup(on, { demands: [demandIn('todo')], configChange: 'modified', answers: [] })
  const res = await call($, 'execute', { id: 'D-K3F9X2' })
  expect(res.isError).toBe(true)
  expect(res.text).toContain('o config das demandas mudou fora do plugin; só o usuário edita')
  expect(r.questions).toHaveLength(0)
  expect((await r.demand('D-K3F9X2')).state).toBe('todo')
})

test('complete recusa se o config não está no HEAD', async ($, on) => {
  const r = await setup(on, { demands: [demandIn('doing', { doing_by: { ...MINE } })], configChange: 'untracked', answers: [] })
  const res = await call($, 'complete', { id: 'D-K3F9X2', pr: PR })
  expect(res.isError).toBe(true)
  expect(res.text).toContain('o config das demandas mudou fora do plugin')
  expect((await r.demand('D-K3F9X2')).state).toBe('doing')
})

for (const autoApprove of [false, true]) {
  test(`pausar demanda em Fazendo por outra máquina é recusado (autoApprove ${autoApprove})`, async ($, on) => {
    // Item 6 da revisão: o pause confere o dono como o complete.
    const r = await setup(on, { autoApprove, demands: [demandIn('doing', { doing_by: { ...MINE, machine: 'mac-b' } })], answers: ['Pausar'] })
    const res = await call($, 'pause', { id: 'D-K3F9X2' })
    expect(res.isError).toBe(true)
    expect(res.text).toContain('outra máquina ou pasta')
    expect(r.questions).toHaveLength(0)
    expect((await r.demand('D-K3F9X2')).state).toBe('doing')
  })
}
