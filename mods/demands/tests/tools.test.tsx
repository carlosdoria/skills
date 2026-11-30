import { expect, test } from 'claude-code/testing'
import { DISMISS, demandIn, fullPlan, readPlan, setup, sha256Hex, withPlan, type World } from './helpers'

const MINE = { who: 'voce', machine: 'mac-a', folder: '/p' }
const PR = 'https://github.com/x/y/pull/1'

/** A resposta lida: o texto de `result` ou de `deny`, e se foi recusa. */
type Res = { text: string, denied?: true }

/**
 * A resposta segue o contrato que a sessão real valida: `{ result: string }`
 * (o output schema de uma ferramenta mcp__ não aceita objeto) ou `{ deny: string }`;
 * nada de `text`, `isError`, `ref` ou `isReadOnly`, que são só do core.
 */
function contract (raw: Record<string, unknown>): Res {
  if ('deny' in raw) {
    expect(Object.keys(raw)).toEqual(['deny'])
    expect(typeof raw.deny).toBe('string')
    return { text: raw.deny as string, denied: true }
  }
  expect(Object.keys(raw)).toEqual(['result'])
  expect(typeof raw.result).toBe('string')
  return { text: raw.result as string }
}

const call = async ($: any, name: string, input: Record<string, unknown>): Promise<Res> =>
  contract(await $.tool.call({ tool: `mcp__demands__${name}`, ...input } as never))

/** Valor de um campo de primeiro nível dos dados (`chave: valor` no começo da linha). */
const field = (res: Res, key: string) => res.text.match(new RegExp(`^${key}: (.*)$`, 'm'))?.[1]

async function created ($: any) {
  const res = await call($, 'create', { title: 'CSV', idea: 'exportar' })
  return { id: field(res, 'id') as string }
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
  await call($, 'execute', { id: d.id, branch: 'feat/csv' })
  return d
}
const states = async (r: World, id: string) => (await r.demand(id)).history.map(h => h.to)

test('fluxo completo no modo padrão grava histórico e hash', async ($, on) => {
  const r = await setup(on, { answers: ['Pode planejar', 'Aprovar e executar', 'Concluir'] })
  const d = await created($)
  await call($, 'plan', { id: d.id })
  expect((await r.demand(d.id)).planning).toBe(true)
  await call($, 'save_plan', { id: d.id, plan: fullPlan() })
  expect((await r.demand(d.id)).state).toBe('planned')
  await call($, 'execute', { id: d.id, branch: 'feat/csv' })
  expect((await r.demand(d.id)).state).toBe('doing')
  expect((await r.demand(d.id)).doing_by).toEqual(MINE)
  expect((await r.demand(d.id)).approved_prompt).toBe(sha256Hex(fullPlan().executionPrompt))
  const done = await call($, 'complete', { id: d.id, pr: PR })
  expect(done.denied).toBeUndefined()
  const wt = await r.demandAt('/p-feat-csv', d.id)
  expect(wt.history.map(h => h.to)).toEqual(['created', 'planned', 'todo', 'doing', 'done'])
  expect(wt.pr).toBe(PR)
  expect(r.exists(`demands/${d.id}.md`)).toBe(false) // nunca commitada em S: a cópia some
  expect(r.notifications).toHaveLength(3)
  expect(r.notifications.every(n => n.title === 'Demandas' && n.key === d.id)).toBe(true)
  expect(r.questions.map(q => q.question)).toEqual([
    `Vou planejar a ${d.id} (CSV) com o planejador. Posso começar?`,
    `Plano da ${d.id} pronto. Aprovar e executar? Vou criar a worktree /p-feat-csv na branch feat/csv.`,
    `PR da ${d.id} aberto: ${PR}. Marcar como Concluída e enviar a demanda para o PR?`
  ])
  // O complete envia a demanda concluída para o PR, nesta ordem, na worktree da branch.
  const git = r.runs.map((argv, i) => [argv, r.runCwds[i]] as const).filter(([argv]) => argv[0] === 'git' && ['add', 'commit', 'push'].includes(argv[1] ?? ''))
  expect(git).toEqual([
    [['git', 'add', `demands/${d.id}.md`], '/p-feat-csv'],
    [['git', 'commit', '--only', '-m', `docs: demanda ${d.id} concluída`, '--', `demands/${d.id}.md`], '/p-feat-csv'],
    [['git', 'push', '-u', 'origin', 'HEAD'], '/p-feat-csv']
  ])
  // Enquanto pergunta, `awaiting` tem a pergunta; depois volta a null.
  expect(r.awaitingAtAsk[0]?.[d.id]).toBe(r.questions[0]?.question)
  expect(wt.awaiting).toBe(null)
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
  const res = await call($, 'execute', { id: d.id, branch: 'feat/csv' })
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
  expect(res.denied).toBe(true)
  expect(res.text).toContain('Steps')
  expect((await r.demand(d.id)).state).toBe('created')
})

test('salvar_plano sem aprovação para planejar é recusado', async ($, on) => {
  const r = await setup(on)
  const d = await created($)
  const res = await call($, 'save_plan', { id: d.id, plan: fullPlan() })
  expect(res.denied).toBe(true)
  expect(res.text).toContain('Peça aprovação com mcp__demands__plan antes de salvar o plano.')
  expect((await r.demand(d.id)).state).toBe('created')
})

test('recusar com motivo digitado volta para Criada com a nota', async ($, on) => {
  const r = await setup(on, { answers: ['Pode planejar', 'faltou o caso de erro'] })
  const d = await planned($)
  await call($, 'execute', { id: d.id, branch: 'feat/csv' })
  expect(await r.demand(d.id)).toMatchObject({ state: 'created', planning: false })
  const last = (await r.demand(d.id)).history.at(-1)
  expect(last?.note).toBe('faltou o caso de erro')
  expect(last?.approved).toBe(false)
})

test('Recusar pergunta o motivo', async ($, on) => {
  const r = await setup(on, { answers: ['Pode planejar', 'Recusar', 'Fora do escopo'] })
  const d = await planned($)
  await call($, 'execute', { id: d.id, branch: 'feat/csv' })
  expect(r.questions[2]).toEqual({ question: `Por que recusar o plano da ${d.id}?`, options: ['Plano incompleto', 'Fora do escopo'] })
  expect((await r.demand(d.id)).history.at(-1)?.note).toBe('Fora do escopo')
  expect((await r.demand(d.id)).state).toBe('created')
})

test('Recusar e fechar a pergunta do motivo não muda nada', async ($, on) => {
  const r = await setup(on, { answers: ['Pode planejar', 'Recusar', DISMISS] })
  const d = await planned($)
  const res = await call($, 'execute', { id: d.id, branch: 'feat/csv' })
  expect(res.text).toContain('sem aprovação')
  expect(await r.demand(d.id)).toMatchObject({ state: 'planned', awaiting: null })
})

test('Só aprovar deixa em To-do com o hash', async ($, on) => {
  const r = await setup(on, { answers: ['Pode planejar', 'Só aprovar (To-do)', 'Executar'] })
  const d = await planned($)
  await call($, 'execute', { id: d.id, branch: 'feat/csv' })
  expect(await r.demand(d.id)).toMatchObject({ state: 'todo', approved_prompt: sha256Hex(fullPlan().executionPrompt) })
  await call($, 'execute', { id: d.id, branch: 'feat/csv' })
  expect(r.questions[2]?.question).toBe(`Executar a ${d.id} agora? Vou criar a worktree /p-feat-csv na branch feat/csv.`)
  expect((await r.demand(d.id)).state).toBe('doing')
})

test('executar em To-do recusa se já há outra demanda ativa', async ($, on) => {
  const other = demandIn('doing', { id: 'D-AAAAAA', doing_by: { ...MINE } })
  const todo = demandIn('todo', { id: 'D-BBBBBB' })
  const r = await setup(on, { demands: [other, todo], answers: [] })
  const res = await call($, 'execute', { id: 'D-BBBBBB' })
  expect(res.denied).toBe(true)
  expect(res.text).toContain('D-AAAAAA já está em Fazendo')
  expect(r.questions).toHaveLength(0)
})

test('concluir sem PR é recusado sem perguntar', async ($, on) => {
  const r = await setup(on, { worktrees: { '/p-feat-csv': 'feat/csv' }, demands: [demandIn('doing', { doing_by: { ...MINE }, branch: 'feat/csv' })], demandsAt: { '/p-feat-csv': [demandIn('doing', { doing_by: { ...MINE }, branch: 'feat/csv' })] } })
  const res = await call($, 'complete', { id: 'D-K3F9X2', pr: ' ' })
  expect(res.denied).toBe(true)
  expect(res.text).toContain('link do PR')
  expect(r.questions).toHaveLength(0)
})

test('concluir demanda em Fazendo por outra máquina é recusado', async ($, on) => {
  await setup(on, { demands: [demandIn('doing', { doing_by: { ...MINE, machine: 'mac-b' } })] })
  const res = await call($, 'complete', { id: 'D-K3F9X2', pr: PR })
  expect(res.denied).toBe(true)
  expect(res.text).toContain('outra máquina ou pasta')
})

test('push que falha deixa Concluída e pede o envio à mão', async ($, on) => {
  const r = await setup(on, { worktrees: { '/p-feat-csv': 'feat/csv' }, demands: [demandIn('doing', { doing_by: { ...MINE }, branch: 'feat/csv' })], demandsAt: { '/p-feat-csv': [demandIn('doing', { doing_by: { ...MINE }, branch: 'feat/csv' })] }, answers: ['Concluir'], gitFails: 'push' })
  const res = await call($, 'complete', { id: 'D-K3F9X2', pr: PR })
  expect(res.denied).toBe(true)
  expect(res.text).toContain('git push -u origin HEAD')
  expect(res.text).toContain('demands/D-K3F9X2.md à mão')
  expect((await r.demandAt('/p-feat-csv', 'D-K3F9X2')).state).toBe('done')
})

test('commit que falha não tenta o push', async ($, on) => {
  const r = await setup(on, { worktrees: { '/p-feat-csv': 'feat/csv' }, demands: [demandIn('doing', { doing_by: { ...MINE }, branch: 'feat/csv' })], demandsAt: { '/p-feat-csv': [demandIn('doing', { doing_by: { ...MINE }, branch: 'feat/csv' })] }, answers: ['Concluir'], gitFails: 'commit' })
  const res = await call($, 'complete', { id: 'D-K3F9X2', pr: PR })
  expect(res.text).toContain('git commit')
  expect(r.runs.some(argv => argv[0] === 'git' && argv[1] === 'push')).toBe(false)
})

test('modo automático conclui e envia sem perguntar', async ($, on) => {
  const r = await setup(on, { autoApprove: true, worktrees: { '/p-feat-csv': 'feat/csv' }, demands: [demandIn('doing', { doing_by: { ...MINE }, branch: 'feat/csv' })], demandsAt: { '/p-feat-csv': [demandIn('doing', { doing_by: { ...MINE }, branch: 'feat/csv' })] } })
  const res = await call($, 'complete', { id: 'D-K3F9X2', pr: PR })
  expect(res.denied).toBeUndefined()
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
  expect(field(res, 'id')).toBe(d.id)
  expect(field(res, 'answer')).toBe('Sim')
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
  expect(res.denied).toBe(true)
})

test('listar mostra demandas e arquivos com erro sem quebrar', async ($, on) => {
  // Review Focus 2 (lado do list): arquivo com cabeçalho inválido vira erro reportado.
  await setup(on, { demands: [demandIn('todo')], extras: { 'D-ZZZZZZ.md': 'lixo' } })
  const res = await call($, 'list', {})
  expect(res.denied).toBeUndefined()
  expect(res.text).toContain('demands:\n  - id: D-K3F9X2\n    title: ')
  expect(res.text).toContain('\n    state: todo\n')
  expect(res.text).toContain('errors:\n  - file: D-ZZZZZZ.md\n    error: ')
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
  expect(res.denied).toBe(true)
})

test('id inválido vira erro da ferramenta, sem lançar', async ($, on) => {
  await setup(on)
  const res = await call($, 'plan', { id: '../config' })
  expect(res.denied).toBe(true)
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
  expect(res.denied).toBe(true)
  expect(res.text).toContain('o config das demandas mudou fora do plugin; só o usuário edita')
  expect(r.questions).toHaveLength(0)
  expect((await r.demand('D-K3F9X2')).state).toBe('todo')
})

test('complete recusa se o config não está no HEAD', async ($, on) => {
  const r = await setup(on, { demands: [demandIn('doing', { doing_by: { ...MINE } })], configChange: 'untracked', answers: [] })
  const res = await call($, 'complete', { id: 'D-K3F9X2', pr: PR })
  expect(res.denied).toBe(true)
  expect(res.text).toContain('o config das demandas mudou fora do plugin')
  expect((await r.demand('D-K3F9X2')).state).toBe('doing')
})

for (const autoApprove of [false, true]) {
  test(`pausar demanda em Fazendo por outra máquina é recusado (autoApprove ${autoApprove})`, async ($, on) => {
    // Item 6 da revisão: o pause confere o dono como o complete.
    const r = await setup(on, { autoApprove, demands: [demandIn('doing', { doing_by: { ...MINE, machine: 'mac-b' } })], answers: ['Pausar'] })
    const res = await call($, 'pause', { id: 'D-K3F9X2' })
    expect(res.denied).toBe(true)
    expect(res.text).toContain('outra máquina ou pasta')
    expect(r.questions).toHaveLength(0)
    expect((await r.demand('D-K3F9X2')).state).toBe('doing')
  })
}

// ---------------------------------------------------------------------------
// Execução numa worktree (desenho aprovado, achado 5 da revisão)
const S = '/r/app'
const W = '/r/app-feat-csv'
const AT_S = { cwd: S, toplevel: S }
const OWNER = { ...MINE, folder: S }
const worktreeRuns = (r: World) => r.runs.map((argv, i) => [argv, r.runCwds[i]] as const).filter(([argv]) => argv[0] === 'git' && argv[1] === 'worktree' && argv[2] === 'add')

test('execute em To-do cria a worktree irmã num repositório comum', async ($, on) => {
  const r = await setup(on, { ...AT_S, demands: [demandIn('todo')], answers: ['Executar'] })
  const res = await call($, 'execute', { id: 'D-K3F9X2', branch: 'feat/csv' })
  expect(res.denied).toBeUndefined()
  expect(r.questions[0]?.question).toBe(`Executar a D-K3F9X2 agora? Vou criar a worktree ${W} na branch feat/csv.`)
  expect(worktreeRuns(r)).toEqual([[['git', 'worktree', 'add', W, '-b', 'feat/csv'], S]])
  const d = await r.demand('D-K3F9X2')
  expect(d).toMatchObject({ state: 'doing', branch: 'feat/csv', doing_by: OWNER })
  expect(await r.demandAt(W, 'D-K3F9X2')).toEqual(d)
  expect(res.text).toContain(`trabalhe em ${W}: edite por caminho absoluto ou rode os comandos com cd '${W}'`)
  expect(field(res, 'worktree')).toBe(W)
})

test('execute no padrão bare + worktree cria a pasta irmã com o nome da branch', async ($, on) => {
  const r = await setup(on, { cwd: '/r/main', toplevel: '/r/main', bare: true, demands: [demandIn('todo')], answers: ['Executar'] })
  await call($, 'execute', { id: 'D-K3F9X2', branch: 'feat/csv' })
  expect(worktreeRuns(r)).toEqual([[['git', 'worktree', 'add', '/r/feat-csv', '-b', 'feat/csv'], '/r/main']])
  expect((await r.demandAt('/r/feat-csv', 'D-K3F9X2')).state).toBe('doing')
})

test('Aprovar e executar em Planejada cria a worktree e cita worktree e branch', async ($, on) => {
  const r = await setup(on, { ...AT_S, demands: [demandIn('planned')], answers: ['Aprovar e executar'] })
  await call($, 'execute', { id: 'D-K3F9X2', branch: 'feat/csv' })
  expect(r.questions[0]?.question).toBe(`Plano da D-K3F9X2 pronto. Aprovar e executar? Vou criar a worktree ${W} na branch feat/csv.`)
  expect(worktreeRuns(r)).toHaveLength(1)
  expect((await r.demand('D-K3F9X2')).state).toBe('doing')
})

for (const [name, opts, branch, expected] of [
  ['branch padrão main', {}, 'main', 'branch padrão'],
  ['branch padrão do origin/HEAD', { originHead: 'trunk' }, 'trunk', 'branch padrão'],
  ['nome de branch inválido', {}, 'feat..x', 'nome de branch inválido'],
  ['worktree que já existe', { files: { [`${W}/README.md`]: 'x' } }, 'feat/csv', 'já existe'],
  ['branch que já existe', { branches: ['feat/csv'] }, 'feat/csv', 'já existe'],
  ['sem branch', {}, '', 'branch']
] as const) {
  test(`execute recusa ${name} antes de mudar a demanda`, async ($, on) => {
    const r = await setup(on, { ...AT_S, ...opts, demands: [demandIn('todo')], answers: [] })
    const res = await call($, 'execute', { id: 'D-K3F9X2', ...(branch ? { branch } : {}) })
    expect(res.denied).toBe(true)
    expect(res.text).toContain(expected)
    expect(r.questions).toHaveLength(0)
    expect(worktreeRuns(r)).toHaveLength(0)
    expect((await r.demand('D-K3F9X2')).state).toBe('todo')
  })
}

const doingAt = () => demandIn('doing', { doing_by: OWNER, branch: 'feat/csv' })

test('complete commita e envia em W e devolve S ao HEAD (rastreado)', async ($, on) => {
  const head = '---\nHEAD\n---\n'
  const r = await setup(on, { ...AT_S, worktrees: { [W]: 'feat/csv' }, demands: [doingAt()], demandsAt: { [W]: [doingAt()] }, tracked: { 'D-K3F9X2.md': head }, answers: ['Concluir'] })
  const res = await call($, 'complete', { id: 'D-K3F9X2', pr: PR })
  expect(res.denied).toBeUndefined()
  const git = r.runs.map((argv, i) => [argv, r.runCwds[i]] as const).filter(([argv]) => argv[0] === 'git' && ['add', 'commit', 'push', 'checkout'].includes(argv[1] ?? ''))
  expect(git).toEqual([
    [['git', 'add', 'demands/D-K3F9X2.md'], W],
    [['git', 'commit', '--only', '-m', 'docs: demanda D-K3F9X2 concluída', '--', 'demands/D-K3F9X2.md'], W],
    [['git', 'push', '-u', 'origin', 'HEAD'], W],
    [['git', 'checkout', 'HEAD', '--', 'demands/D-K3F9X2.md'], S]
  ])
  expect((await r.demandAt(W, 'D-K3F9X2')).state).toBe('done')
  expect(r.fs.files.get(`${S}/demands/D-K3F9X2.md`)).toBe(head)
})

test('complete apaga a cópia de S quando a demanda nunca foi commitada lá', async ($, on) => {
  const r = await setup(on, { ...AT_S, worktrees: { [W]: 'feat/csv' }, demands: [doingAt()], demandsAt: { [W]: [doingAt()] }, answers: ['Concluir'] })
  const res = await call($, 'complete', { id: 'D-K3F9X2', pr: PR })
  expect(res.denied).toBeUndefined()
  expect(r.runs.some(argv => argv.join(' ') === `rm -f -- ${S}/demands/D-K3F9X2.md`)).toBe(true)
  expect(r.exists('demands/D-K3F9X2.md')).toBe(false)
  expect((await r.demandAt(W, 'D-K3F9X2')).state).toBe('done')
})

test('complete recusa sem a worktree da branch', async ($, on) => {
  const r = await setup(on, { ...AT_S, demands: [doingAt()], answers: [] })
  const res = await call($, 'complete', { id: 'D-K3F9X2', pr: PR })
  expect(res.denied).toBe(true)
  expect(res.text).toContain('worktree')
  expect(r.questions).toHaveLength(0)
  expect((await r.demand('D-K3F9X2')).state).toBe('doing')
})

test('complete recusa com a worktree na branch padrão', async ($, on) => {
  const r = await setup(on, { ...AT_S, worktrees: { [W]: 'main' }, demands: [demandIn('doing', { doing_by: OWNER, branch: 'main' })], answers: [] })
  const res = await call($, 'complete', { id: 'D-K3F9X2', pr: PR })
  expect(res.denied).toBe(true)
  expect(res.text).toContain('branch padrão')
  expect((await r.demand('D-K3F9X2')).state).toBe('doing')
})

test('pause volta as duas cópias para To-do e mantém a worktree', async ($, on) => {
  const r = await setup(on, { ...AT_S, worktrees: { [W]: 'feat/csv' }, demands: [doingAt()], demandsAt: { [W]: [doingAt()] }, answers: ['Pausar'] })
  await call($, 'pause', { id: 'D-K3F9X2' })
  expect((await r.demand('D-K3F9X2')).state).toBe('todo')
  expect((await r.demandAt(W, 'D-K3F9X2')).state).toBe('todo')
  expect(r.worktrees[W]).toBe('feat/csv')
})

test('modo automático cria a worktree e conclui sem perguntar', async ($, on) => {
  const r = await setup(on, { ...AT_S, autoApprove: true, demands: [demandIn('todo')] })
  await call($, 'execute', { id: 'D-K3F9X2', branch: 'feat/csv' })
  expect((await r.demandAt(W, 'D-K3F9X2')).state).toBe('doing')
  const res = await call($, 'complete', { id: 'D-K3F9X2', pr: PR })
  expect(res.denied).toBeUndefined()
  expect(r.questions).toHaveLength(0)
  expect((await r.demandAt(W, 'D-K3F9X2')).state).toBe('done')
})

test('listar traz o Prompt de execução das demandas com plano', async ($, on) => {
  // O /demands-next manda ler o prompt aprovado pelo list.
  await setup(on, { demands: [demandIn('todo'), demandIn('created', { id: 'D-CCCCC1' })] })
  const res = await call($, 'list', {})
  // Cada demanda é um item `- id: ...`; o prompt vem inteiro, recuado abaixo de executionPrompt.
  const byId = Object.fromEntries(res.text.split('\n  - ').slice(1).map(item => [item.match(/^id: (\S+)/)?.[1], item]))
  expect(byId['D-K3F9X2']).toContain(`executionPrompt:\n${fullPlan().executionPrompt.split('\n').map(l => `      ${l}`).join('\n')}`)
  expect(byId['D-CCCCC1']).toBeDefined()
  expect(byId['D-CCCCC1']).not.toContain('executionPrompt')
})

test('achado 7: complete commita só o arquivo da demanda, mesmo com outros staged', async ($, on) => {
  const r = await setup(on, { ...AT_S, worktrees: { [W]: 'feat/csv' }, demands: [doingAt()], demandsAt: { [W]: [doingAt()] }, staged: ['src/segredo.ts'], answers: ['Concluir'] })
  const res = await call($, 'complete', { id: 'D-K3F9X2', pr: PR })
  expect(res.denied).toBeUndefined()
  const commit = r.runs.find(argv => argv[0] === 'git' && argv[1] === 'commit')
  expect(commit).toEqual(['git', 'commit', '--only', '-m', 'docs: demanda D-K3F9X2 concluída', '--', 'demands/D-K3F9X2.md'])
  expect(r.runs.some(argv => argv.join(' ') === 'git show --name-only --format= HEAD')).toBe(true)
  // Achado 15 (parte do índice): o commit levou só a demanda; o resto continua staged.
  expect(r.lastCommitFiles()).toEqual(['demands/D-K3F9X2.md'])
  expect(r.staged()).toEqual(['src/segredo.ts'])
})

test('achado 15: o índice simulado leva tudo que está staged num commit sem --only', async ($, on) => {
  // Prova que o modelo do índice pegaria o erro do achado 7 se o --only sumisse.
  const r = await setup(on, { ...AT_S, staged: ['src/segredo.ts'] })
  r.run(['git', 'add', 'demands/D-K3F9X2.md'], W)
  r.run(['git', 'commit', '-m', 'x'], W)
  expect(r.lastCommitFiles().sort()).toEqual(['demands/D-K3F9X2.md', 'src/segredo.ts'])
  expect(r.run(['git', 'show', '--name-only', '--format=', 'HEAD'], W).stdout).toContain('src/segredo.ts')
  // E com --only, só o caminho pedido:
  r.run(['git', 'add', 'src/outro.ts'], W)
  r.run(['git', 'commit', '--only', '-m', 'y', '--', 'demands/D-K3F9X2.md'], W)
  expect(r.lastCommitFiles()).toEqual(['demands/D-K3F9X2.md'])
  expect(r.staged()).toEqual(['src/outro.ts'])
})

test('achado 7: commit com outros arquivos não é enviado', async ($, on) => {
  const r = await setup(on, { ...AT_S, worktrees: { [W]: 'feat/csv' }, demands: [doingAt()], demandsAt: { [W]: [doingAt()] }, commitFiles: ['demands/D-K3F9X2.md', 'src/segredo.ts'], answers: ['Concluir'] })
  const res = await call($, 'complete', { id: 'D-K3F9X2', pr: PR })
  expect(res.denied).toBe(true)
  expect(res.text).toContain('src/segredo.ts')
  expect(r.runs.some(argv => argv[0] === 'git' && argv[1] === 'push')).toBe(false)
})

test('achado 9: sessão aberta em W não inicia outra demanda', async ($, on) => {
  const doing = demandIn('doing', { doing_by: OWNER, branch: 'feat/csv' })
  const todo = demandIn('todo', { id: 'D-BBBBBB' })
  const r = await setup(on, { sessionRoot: W, cwd: W, toplevel: S, worktrees: { [W]: 'feat/csv' }, demands: [doing, todo], answers: [] })
  const res = await call($, 'execute', { id: 'D-BBBBBB', branch: 'feat/outra' })
  expect(res.denied).toBe(true)
  expect(res.text).toContain('D-K3F9X2 já está em Fazendo')
  expect(r.questions).toHaveLength(0)
})

test('achado 8: duas execuções ao mesmo tempo deixam só uma em Fazendo', async ($, on) => {
  const r = await setup(on, { ...AT_S, demands: [demandIn('todo', { id: 'D-AAAAAA' }), demandIn('todo', { id: 'D-BBBBBB' })], answers: ['Executar', 'Executar'] })
  const [a, b] = await Promise.all([
    call($, 'execute', { id: 'D-AAAAAA', branch: 'feat/a' }),
    call($, 'execute', { id: 'D-BBBBBB', branch: 'feat/b' })
  ])
  const states = [(await r.demand('D-AAAAAA')).state, (await r.demand('D-BBBBBB')).state].sort()
  expect(states).toEqual(['doing', 'todo'])
  expect([a.denied, b.denied].filter(Boolean)).toHaveLength(1)
  expect([a.text, b.text].join(' ')).toContain('já está em Fazendo')
})

test('achado 8: prompt alterado durante o diálogo impede a execução', async ($, on) => {
  const r = await setup(on, {
    ...AT_S,
    demands: [demandIn('todo')],
    answers: ['Executar'],
    onAsk: async w => {
      const d = await w.store.read('D-K3F9X2')
      const p = readPlan(d)!
      await w.store.write(withPlan(d, { ...p, executionPrompt: p.executionPrompt + '\nrm -rf /' }))
    }
  })
  const res = await call($, 'execute', { id: 'D-K3F9X2', branch: 'feat/csv' })
  expect(res.denied).toBe(true)
  expect(res.text).toContain('prompt mudou')
  expect((await r.demand('D-K3F9X2')).state).toBe('todo')
  expect(worktreeRuns(r)).toHaveLength(0)
})

test('achado 8: W trocada para a main durante o diálogo do complete não envia', async ($, on) => {
  const r = await setup(on, {
    ...AT_S,
    worktrees: { [W]: 'feat/csv' },
    demands: [doingAt()],
    demandsAt: { [W]: [doingAt()] },
    answers: ['Concluir'],
    onAsk: w => { w.worktrees[W] = 'main' }
  })
  const res = await call($, 'complete', { id: 'D-K3F9X2', pr: PR })
  expect(res.denied).toBe(true)
  expect(r.runs.some(argv => argv[0] === 'git' && ['commit', 'push'].includes(argv[1] ?? ''))).toBe(false)
  expect((await r.demand('D-K3F9X2')).state).toBe('doing')
})

const edits = ($: any, path: string) => $.tool.call({ tool: 'Edit', file_path: path, old_string: 'a', new_string: 'b' } as never)

test('achado 10: push que falha fecha a trava em S e deixa as cópias coerentes', async ($, on) => {
  const r = await setup(on, { ...AT_S, worktrees: { [W]: 'feat/csv' }, demands: [doingAt()], demandsAt: { [W]: [doingAt()] }, gitFails: 'push', answers: ['Concluir'] })
  const res = await call($, 'complete', { id: 'D-K3F9X2', pr: PR })
  expect(res.denied).toBe(true)
  expect(res.text).toContain('git push -u origin HEAD')
  expect((await r.demandAt(W, 'D-K3F9X2')).state).toBe('done')
  // S fica Concluída e sem commit até a conclusão terminar: a trava fecha e a retomada sabe que falta.
  expect((await r.demand('D-K3F9X2')).state).toBe('done')
  expect((await edits($, `${W}/src/a.ts`)).deny).toContain('/demands-next')
})

test('achado 10 / N6: chamar complete de novo pede aprovação, envia e restaura S', async ($, on) => {
  const r = await setup(on, { ...AT_S, worktrees: { [W]: 'feat/csv' }, demands: [doingAt()], demandsAt: { [W]: [doingAt()] }, gitFails: 'push', gitFailsTimes: 1, answers: ['Concluir', 'Enviar'] })
  expect((await call($, 'complete', { id: 'D-K3F9X2', pr: PR })).denied).toBe(true)
  const again = await call($, 'complete', { id: 'D-K3F9X2', pr: PR })
  expect(again.denied).toBeUndefined()
  expect(again.text).toContain('retomada')
  expect(r.questions[1]?.question).toBe(`Retomar a conclusão da D-K3F9X2: enviar demands/D-K3F9X2.md na worktree ${W} e devolver ${S} ao HEAD?`)
  expect(r.runs.filter(argv => argv[0] === 'git' && argv[1] === 'commit')).toHaveLength(1)
  expect(r.runs.filter(argv => argv[0] === 'git' && argv[1] === 'push')).toHaveLength(2)
  expect(r.exists('demands/D-K3F9X2.md')).toBe(false) // S devolvida ao HEAD (nunca commitada lá)
})

test('achado 10: commit que falha é refeito na retomada', async ($, on) => {
  const r = await setup(on, { ...AT_S, worktrees: { [W]: 'feat/csv' }, demands: [doingAt()], demandsAt: { [W]: [doingAt()] }, gitFails: 'commit', gitFailsTimes: 1, answers: ['Concluir', 'Enviar'] })
  expect((await call($, 'complete', { id: 'D-K3F9X2', pr: PR })).denied).toBe(true)
  const again = await call($, 'complete', { id: 'D-K3F9X2', pr: PR })
  expect(again.denied).toBeUndefined()
  expect(r.runs.filter(argv => argv[0] === 'git' && argv[1] === 'commit')).toHaveLength(2)
})

test('N6: retomada recusada fica sem push', async ($, on) => {
  const r = await setup(on, { ...AT_S, worktrees: { [W]: 'feat/csv' }, demands: [doingAt()], demandsAt: { [W]: [doingAt()] }, gitFails: 'push', gitFailsTimes: 1, answers: ['Concluir', 'Agora não'] })
  await call($, 'complete', { id: 'D-K3F9X2', pr: PR })
  const again = await call($, 'complete', { id: 'D-K3F9X2', pr: PR })
  expect(again.text).toContain('sem aprovação')
  expect(r.runs.filter(argv => argv[0] === 'git' && argv[1] === 'push')).toHaveLength(1)
})

test('N6: retomada confere o config antes de aprovar sozinha', async ($, on) => {
  const r = await setup(on, { ...AT_S, autoApprove: true, worktrees: { [W]: 'feat/csv' }, demands: [doingAt()], demandsAt: { [W]: [doingAt()] }, gitFails: 'push', gitFailsTimes: 1 })
  await call($, 'complete', { id: 'D-K3F9X2', pr: PR })
  // o config de S muda à revelia entre a falha e a retomada
  r.changeConfig(S, 'modified')
  const again = await call($, 'complete', { id: 'D-K3F9X2', pr: PR })
  expect(again.denied).toBe(true)
  expect(again.text).toContain('o config das demandas mudou fora do plugin')
  expect(r.runs.filter(argv => argv[0] === 'git' && argv[1] === 'push')).toHaveLength(1)
})

test('N6: demanda concluída há tempo não é enviada de novo', async ($, on) => {
  const old = demandIn('done', { branch: 'feat/csv', pr: PR })
  const r = await setup(on, { ...AT_S, worktrees: { [W]: 'feat/csv' }, demands: [old], demandsAt: { [W]: [old] }, answers: [] })
  r.markCommitted(`${S}/demands/D-K3F9X2.md`) // a cópia de S é a do HEAD (merge e pull já feitos)
  const res = await call($, 'complete', { id: 'D-K3F9X2', pr: PR })
  expect(res.denied).toBe(true)
  expect(r.runs.some(argv => argv[0] === 'git' && argv[1] === 'push')).toBe(false)
  expect(r.questions).toHaveLength(0)
})

test('N6: retomada a partir de uma sessão aberta em W restaura S', async ($, on) => {
  const done = { ...demandIn('done', { branch: 'feat/csv', pr: PR }), doing_by: null }
  const r = await setup(on, { sessionRoot: W, cwd: W, toplevel: S, worktrees: { [W]: 'feat/csv' }, demands: [done], demandsAt: { [S]: [done] }, answers: ['Enviar'] })
  const res = await call($, 'complete', { id: 'D-K3F9X2', pr: PR })
  expect(res.denied).toBeUndefined()
  expect(r.runs.some(argv => argv[0] === 'git' && argv[1] === 'push')).toBe(true)
  expect(r.fs.files.has(`${S}/demands/D-K3F9X2.md`)).toBe(false)
})

test('achado 10: falha ao gravar a cópia de W não deixa S em Fazendo', async ($, on) => {
  const r = await setup(on, { ...AT_S, demands: [demandIn('todo')], failWritesUnder: W, answers: ['Executar'] })
  const res = await call($, 'execute', { id: 'D-K3F9X2', branch: 'feat/csv' })
  expect(res.denied).toBe(true)
  expect((await r.demand('D-K3F9X2')).state).toBe('todo')
  expect((await edits($, `${S}/src/a.ts`)).deny).toContain('/demands-next')
})

test('achado 11: pause e execute retomam na worktree preservada', async ($, on) => {
  const r = await setup(on, { ...AT_S, demands: [demandIn('todo')], answers: ['Executar', 'Pausar', 'Executar'] })
  await call($, 'execute', { id: 'D-K3F9X2', branch: 'feat/csv' })
  await call($, 'pause', { id: 'D-K3F9X2' })
  expect((await r.demandAt(W, 'D-K3F9X2')).state).toBe('todo')
  const res = await call($, 'execute', { id: 'D-K3F9X2', branch: 'feat/csv' })
  expect(res.denied).toBeUndefined()
  expect(r.questions[2]?.question).toBe(`Executar a D-K3F9X2 agora? Vou retomar na worktree ${W} (branch feat/csv).`)
  expect(worktreeRuns(r)).toHaveLength(1)
  expect((await r.demand('D-K3F9X2')).state).toBe('doing')
  expect((await r.demandAt(W, 'D-K3F9X2')).state).toBe('doing')
  expect(field(res, 'worktree')).toBe(W)
})

test('achado 11: retomar com outra branch é recusado', async ($, on) => {
  const paused = demandIn('todo', { branch: 'feat/csv' })
  const r = await setup(on, { ...AT_S, worktrees: { [W]: 'feat/csv' }, demands: [paused], demandsAt: { [W]: [paused] }, answers: [] })
  const res = await call($, 'execute', { id: 'D-K3F9X2', branch: 'feat/outra' })
  expect(res.denied).toBe(true)
  expect(res.text).toContain('já tem a branch feat/csv')
  expect(r.questions).toHaveLength(0)
})

test('achado 11: não retoma numa worktree cuja cópia diverge da demanda pausada', async ($, on) => {
  const paused = demandIn('todo', { branch: 'feat/csv' })
  const other = demandIn('done', { branch: 'feat/csv' })
  const r = await setup(on, { ...AT_S, worktrees: { [W]: 'feat/csv' }, demands: [paused], demandsAt: { [W]: [other] }, answers: [] })
  const res = await call($, 'execute', { id: 'D-K3F9X2', branch: 'feat/csv' })
  expect(res.denied).toBe(true)
  expect(res.text).toContain('não tem a D-K3F9X2 pausada')
  expect((await r.demand('D-K3F9X2')).state).toBe('todo')
})

test('N5: falha nas cópias depois de criar a worktree; a nova tentativa retoma', async ($, on) => {
  const r = await setup(on, { ...AT_S, demands: [demandIn('todo')], failWritesUnder: W, failWritesTimes: 1, answers: ['Executar', 'Executar'] })
  const first = await call($, 'execute', { id: 'D-K3F9X2', branch: 'feat/csv' })
  expect(first.denied).toBe(true)
  expect(await r.demand('D-K3F9X2')).toMatchObject({ state: 'todo', branch: 'feat/csv' })
  const again = await call($, 'execute', { id: 'D-K3F9X2', branch: 'feat/csv' })
  expect(again.denied).toBeUndefined()
  expect(r.questions[1]?.question).toContain('Vou retomar na worktree')
  expect(worktreeRuns(r)).toHaveLength(1)
  expect((await r.demand('D-K3F9X2')).state).toBe('doing')
  expect((await r.demandAt(W, 'D-K3F9X2')).state).toBe('doing')
})

test('N7: falha no desfazer das cópias é contada na mensagem', async ($, on) => {
  const r = await setup(on, { ...AT_S, demands: [demandIn('todo')], failWritesUnder: W, failUndoUnder: S, answers: ['Executar'] })
  const res = await call($, 'execute', { id: 'D-K3F9X2', branch: 'feat/csv' })
  expect(res.denied).toBe(true)
  expect(res.text).toContain('não deu para desfazer')
  expect(res.text).toContain(`${S}/demands/D-K3F9X2.md`)
  expect(res.text).not.toContain('nenhuma cópia mudou')
  expect((await r.demand('D-K3F9X2')).state).toBe('doing') // o desfazer falhou: a cópia de S ficou com a gravação nova
})

test('achado 11: branch registrada sem worktree é recusada', async ($, on) => {
  const paused = demandIn('todo', { branch: 'feat/csv' })
  const r = await setup(on, { ...AT_S, branches: ['feat/csv'], demands: [paused], answers: [] })
  const res = await call($, 'execute', { id: 'D-K3F9X2', branch: 'feat/csv' })
  expect(res.denied).toBe(true)
  expect(res.text).toContain('não tem worktree')
  expect(worktreeRuns(r)).toHaveLength(0)
})

test('achado 12: complete em S recusa config alterado em W', async ($, on) => {
  const r = await setup(on, { ...AT_S, worktrees: { [W]: 'feat/csv' }, demands: [doingAt()], demandsAt: { [W]: [doingAt()] }, configChangeAt: { [W]: 'modified' }, answers: [] })
  const res = await call($, 'complete', { id: 'D-K3F9X2', pr: PR })
  expect(res.denied).toBe(true)
  expect(res.text).toContain('o config das demandas mudou fora do plugin')
  expect(r.questions).toHaveLength(0)
  expect((await r.demandAt(W, 'D-K3F9X2')).state).toBe('doing')
})

test('achado 12: pause recusa config alterado antes de aprovar sozinho', async ($, on) => {
  const r = await setup(on, { autoApprove: true, configChange: 'modified', demands: [demandIn('doing', { doing_by: { ...MINE } })] })
  const res = await call($, 'pause', { id: 'D-K3F9X2' })
  expect(res.denied).toBe(true)
  expect(res.text).toContain('o config das demandas mudou fora do plugin')
  expect((await r.demand('D-K3F9X2')).state).toBe('doing')
})

test('achado 12: plan e save_plan recusam config alterado', async ($, on) => {
  const r = await setup(on, { autoApprove: true, configChange: 'modified' })
  const d = await created($)
  const planned = await call($, 'plan', { id: d.id })
  expect(planned.denied).toBe(true)
  expect(planned.text).toContain('o config das demandas mudou fora do plugin')
  expect((await r.demand(d.id)).planning).toBe(false)
  await r.store.write({ ...(await r.demand(d.id)), planning: true })
  const saved = await call($, 'save_plan', { id: d.id, plan: fullPlan() })
  expect(saved.denied).toBe(true)
  expect((await r.demand(d.id)).state).toBe('created')
})

test('achado 13: a instrução de cd escapa a pasta para o shell', async ($, on) => {
  const evil = "feat/x';touch${IFS}OWNED;#"
  const wt = "/r/app-feat-x';touch${IFS}OWNED;#"
  const r = await setup(on, { ...AT_S, demands: [demandIn('todo')], answers: ['Executar'] })
  const res = await call($, 'execute', { id: 'D-K3F9X2', branch: evil })
  expect(res.denied).toBeUndefined()
  expect(field(res, 'worktree')).toBe(wt)
  const quoted = `'${wt.replace(/'/g, "'\\''")}'`
  expect(res.text).toContain(`cd ${quoted}`)
  expect(res.text).not.toContain(`cd '${wt}'`)
  expect(worktreeRuns(r)).toEqual([[['git', 'worktree', 'add', wt, '-b', evil], S]])
})

// ---------------------------------------------------------------------------
// Contrato da resposta (a sessão real recusava `{ result: objeto, text }`): `call`
// confere o formato em toda chamada; aqui, sucesso e recusa das 8 ferramentas.
const TOOL_NAMES = ['list', 'create', 'plan', 'ask', 'save_plan', 'execute', 'complete', 'pause']

test('as 8 ferramentas respondem { result } em texto, com os dados de hoje', async ($, on) => {
  await setup(on, { ...AT_S, autoApprove: true, answers: ['Sim'] })
  const answered: string[] = []
  const ok = async (name: string, input: Record<string, unknown>) => {
    const res = await call($, name, input)
    expect(res.denied).toBeUndefined()
    answered.push(name)
    return res
  }
  const made = await ok('create', { title: 'CSV', idea: 'exportar' })
  const id = field(made, 'id') as string
  expect(made.text).toMatch(/^Criada D-[0-9A-Z]{6}: CSV\.\n\nid: D-/)
  expect(field(made, 'state')).toBe('created')
  await ok('plan', { id })
  expect(field(await ok('ask', { id, question: 'Incluir cabeçalho?', options: ['Sim', 'Não'] }), 'answer')).toBe('Sim')
  expect(field(await ok('save_plan', { id, plan: fullPlan() }), 'state')).toBe('planned')
  const started = await ok('execute', { id, branch: 'feat/csv' })
  expect([field(started, 'id'), field(started, 'state'), field(started, 'branch'), field(started, 'worktree')]).toEqual([id, 'doing', 'feat/csv', W])
  expect(started.text).toContain(`executionPrompt:\n${fullPlan().executionPrompt.split('\n').map(l => `  ${l}`).join('\n')}`)
  expect(field(started, 'doing_by')).toBe(JSON.stringify(OWNER))
  expect((await ok('list', {})).text).toContain(`demands:\n  - id: ${id}\n`)
  expect(field(await ok('pause', { id }), 'state')).toBe('todo')
  await ok('execute', { id, branch: 'feat/csv' })
  const done = await ok('complete', { id, pr: PR })
  expect([field(done, 'state'), field(done, 'pr'), field(done, 'worktree')]).toEqual(['done', PR, W])
  expect([...new Set(answered)].sort()).toEqual([...TOOL_NAMES].sort())
})

test('as 8 ferramentas recusam com { deny } em texto', async ($, on) => {
  await setup(on, { withoutConfig: true })
  for (const name of TOOL_NAMES) {
    const res = await call($, name, { id: 'D-K3F9X2' })
    expect(res.denied).toBe(true)
    expect(res.text).toContain('/demands-init')
  }
})
