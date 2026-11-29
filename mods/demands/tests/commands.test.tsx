import { expect, mock, test } from 'claude-code/testing'
import { DISMISS, PLUGIN_ROOT, demandIn, setup } from './helpers'

const MINE = { who: 'voce', machine: 'mac-a', folder: '/p' }
const at = (iso: string) => [{ at: iso, from: null, to: 'created' as const, by: 'voce', machine: 'mac-a', approved: null }]
const oldCreated = () => demandIn('created', { id: 'D-CCCCC1', history: at('2026-11-01T10:00:00-03:00') })
const newTodo = () => demandIn('todo', { id: 'D-TTTTT2', history: at('2026-11-20T10:00:00-03:00') })
const run = ($: any, command: string, args = '') => $.command.run({ command, args } as never) as Promise<{ text?: string, context?: string[] }>

test('os 5 comandos são registrados como demands-<name>', async ($, on) => {
  const r = await setup(on)
  await $.session.start({ cwd: '/p', surface: 'terminal', isInteractive: true } as never)
  expect([...r.commands].sort()).toEqual(['demands-dashboard', 'demands-init', 'demands-new', 'demands-next', 'demands-status'])
})

test('proxima prefere To-do e devolve contexto', async ($, on) => {
  await setup(on, { demands: [oldCreated(), newTodo()] })
  const r = await run($, 'demands-next')
  expect(r.context?.[0]).toBe(`Execute a demanda ${newTodo().id}: leia o Prompt de execução aprovado (seção Plan > Execution prompt da demanda, via mcp__demands__list) e siga-o; a etapa 2 chama mcp__demands__execute com o id e a branch de Delivery.`)
  expect(r.text).toContain(newTodo().id)
})

test('proxima sem To-do planeja a Criada mais antiga', async ($, on) => {
  const newer = demandIn('created', { id: 'D-CCCCC3', history: at('2026-11-25T10:00:00-03:00') })
  await setup(on, { demands: [newer, oldCreated()] })
  const r = await run($, 'demands-next')
  expect(r.context?.[0]).toBe(`Planeje a demanda ${oldCreated().id}: chame mcp__demands__plan e, aprovado, delegue ao agente demands:planner.`)
})

test('proxima sem nada para pegar', async ($, on) => {
  await setup(on, { demands: [demandIn('done')] })
  const r = await run($, 'demands-next')
  expect(r.text).toBe('Nenhuma demanda para pegar.')
  expect(r.context).toBeUndefined()
})

test('proxima com demanda já em Fazendo aqui manda continuar', async ($, on) => {
  await setup(on, { demands: [newTodo(), demandIn('doing', { id: 'D-DDDDD4', doing_by: { ...MINE } })] })
  const r = await run($, 'demands-next')
  expect(r.text).toContain('D-DDDDD4')
  expect(r.context?.[0]).toContain('D-DDDDD4')
})

test('iniciar cancelado não cria config', async ($, on) => {
  const r = await setup(on, { withoutConfig: true, answers: ['Cancelar'] })
  await run($, 'demands-init')
  expect(r.exists('demands/config.json')).toBe(false)
})

test('iniciar com o diálogo fechado não cria config', async ($, on) => {
  const r = await setup(on, { withoutConfig: true, answers: [DISMISS] })
  await run($, 'demands-init')
  expect(r.exists('demands/config.json')).toBe(false)
})

test('iniciar confirmado cria o config padrão na raiz do git', async ($, on) => {
  const r = await setup(on, { withoutConfig: true, cwd: '/p/src', toplevel: '/p', answers: ['Ligar'] })
  const res = await run($, 'demands-init')
  expect(r.questions[0]?.question).toBe('Ligar o plugin de demandas em /p? Isso cria demands/config.json.')
  expect(r.exists('demands/config.json')).toBe(true)
  expect(await r.store.readConfig()).toEqual({ version: 1, autoApprove: false, dashboard: { port: 4777 } })
  expect(res.text).toContain('/p')
  expect(res.text).toContain('próxima sessão')
})

test('iniciar onde já está ligado não pergunta', async ($, on) => {
  const r = await setup(on)
  const res = await run($, 'demands-init')
  expect(r.questions).toHaveLength(0)
  expect(res.text).toContain('já está ligado')
})

test('nova usa a primeira linha cortada em 80 como título', async ($, on) => {
  const r = await setup(on)
  const first = 'x'.repeat(100)
  const res = await run($, 'demands-new', `${first}\nmais detalhes`)
  const { demands } = await r.store.list()
  expect(demands).toHaveLength(1)
  expect(demands[0]?.title).toBe('x'.repeat(80))
  expect(demands[0]?.sections.Idea).toBe(`${first}\nmais detalhes`)
  expect(res.text).toContain(demands[0]?.id ?? '?')
})

test('nova sem texto explica o uso', async ($, on) => {
  const r = await setup(on)
  const res = await run($, 'demands-new', '   ')
  expect(res.text).toContain('/demands-new')
  expect((await r.store.list()).demands).toHaveLength(0)
})

test('comandos num projeto sem config avisam para iniciar', async ($, on) => {
  await setup(on, { withoutConfig: true })
  for (const command of ['demands-new', 'demands-next', 'demands-status', 'demands-dashboard']) {
    expect((await run($, command, 'ideia')).text).toContain('/demands-init')
  }
})

test('status conta por estado, mostra a ativa e o endereço', async ($, on) => {
  await setup(on, {
    config: { dashboard: { port: 4999 } },
    demands: [oldCreated(), newTodo(), demandIn('doing', { id: 'D-DDDDD4', doing_by: { ...MINE } })],
    extras: { 'D-ZZZZZZ.md': 'lixo' }
  })
  const res = await run($, 'demands-status')
  expect(res.text).toContain('Criada: 1')
  expect(res.text).toContain('To-do: 1')
  expect(res.text).toContain('Fazendo: 1')
  expect(res.text).toContain('D-DDDDD4')
  expect(res.text).toContain('http://127.0.0.1:4999')
  expect(res.text).toContain('D-ZZZZZZ.md')
})

test('dashboard sobe o servidor do contrato e abre o navegador', async ($, on) => {
  const clock = mock.clock(on)
  const r = await setup(on, { cwd: '/p/src', toplevel: '/p', spawn: 'alive' })
  const pending = run($, 'demands-dashboard')
  await clock.settle()
  await clock.advance(2000)
  const res = await pending
  expect(r.spawns[0]).toEqual(['node', `${PLUGIN_ROOT}/dashboard/server.mjs`, '--project', '/p'])
  expect(r.runs.some(argv => argv.join(' ') === 'open http://127.0.0.1:4777')).toBe(true)
  expect(res.text).toContain('http://127.0.0.1:4777')
})

test('dashboard que cai em menos de 2 s devolve a linha para o terminal', async ($, on) => {
  mock.clock(on)
  const r = await setup(on, { spawn: 'exits' })
  const res = await run($, 'demands-dashboard')
  expect(res.text).toContain(`node ${PLUGIN_ROOT}/dashboard/server.mjs --project /p`)
  expect(r.runs.some(argv => argv[0] === 'open')).toBe(false)
})

test('achado 9: sessão aberta em W reconhece a demanda ativa no next e no status', async ($, on) => {
  const S = '/r/app'
  const W = '/r/app-feat-csv'
  const doing = demandIn('doing', { doing_by: { ...MINE, folder: S }, branch: 'feat/csv' })
  await setup(on, { sessionRoot: W, cwd: W, toplevel: S, worktrees: { [W]: 'feat/csv' }, demands: [doing, newTodo()] })
  const next = await run($, 'demands-next')
  expect(next.context?.[0]).toContain('Continue a demanda D-K3F9X2')
  expect((await run($, 'demands-status')).text).toContain('Em Fazendo aqui: D-K3F9X2')
})
