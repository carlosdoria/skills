// Os 5 comandos. O engine só aceita letras, dígitos, "_" e "-" no nome, por
// isso /demands-<name> e não /demands:<name>.
import type { EngineInterface, On } from 'claude-code'
import { localIdentity, projectStore, sessionWork } from './adapters'
import { type Demand, type State } from './lib'
import { DISABLED, LABELS } from './tools'

type Reply = { text: string, context?: string[] }

const STARTUP_MS = 2000
const STATES: State[] = ['created', 'planned', 'todo', 'doing', 'done']

export const COMMANDS = [
  { name: 'demands-init', description: 'Liga o plugin de demandas neste projeto (cria demands/config.json).' },
  { name: 'demands-new', description: 'Cria uma demanda: a primeira linha vira o título.', argumentHint: '<ideia>' },
  { name: 'demands-next', description: 'O agente pega a próxima demanda: To-do primeiro, depois a Criada mais antiga.' },
  { name: 'demands-status', description: 'Resumo das demandas e o link do dashboard.' },
  { name: 'demands-dashboard', description: 'Sobe o dashboard local das demandas e abre o navegador.' }
] as const

async function enabledStore ($: EngineInterface) {
  const { root, store } = await projectStore($)
  return { root, store, isEnabled: await store.isEnabled() }
}

async function init ($: EngineInterface): Promise<Reply> {
  const { root, store, isEnabled } = await enabledStore($)
  if (isEnabled) return { text: `O plugin de demandas já está ligado em ${root}.` }
  let answer: string | null
  try {
    answer = await $.ui.ask(`Ligar o plugin de demandas em ${root}? Isso cria demands/config.json.`, ['Ligar', 'Cancelar'])
  } catch {
    answer = null
  }
  if (answer !== 'Ligar') return { text: 'Cancelado: nada foi criado.' }
  await store.init()
  return { text: `Plugin de demandas ligado em ${root}: demands/config.json criado. Commite esse arquivo. As ferramentas do agente ficam no prompt a partir da próxima sessão; até lá, ele as carrega pela busca de ferramentas.` }
}

async function create ($: EngineInterface, args: string): Promise<Reply> {
  const { root, store, isEnabled } = await enabledStore($)
  if (!isEnabled) return { text: DISABLED }
  const idea = args.trim()
  if (idea === '') return { text: 'Uso: /demands-new <ideia>. A primeira linha vira o título.' }
  const title = (idea.split('\n')[0] ?? '').trim().slice(0, 80)
  const me = await localIdentity($, root)
  const d = await store.create({ title, idea, by: me.who, machine: me.machine, now: new Date().toISOString() })
  return { text: `Criada ${d.id}: ${d.title}.` }
}

async function next ($: EngineInterface): Promise<Reply> {
  const { root, store, isEnabled } = await enabledStore($)
  if (!isEnabled) return { text: DISABLED }
  const { demands } = await store.list() // já em ordem de criação
  const active = (await sessionWork($, root, demands, await localIdentity($, root))).active
  if (active) {
    return {
      text: `${active.id} (${active.title}) já está em Fazendo nesta pasta.`,
      context: [`Continue a demanda ${active.id}: siga o Prompt de execução aprovado e termine com mcp__demands__complete.`]
    }
  }
  const todo = demands.find(d => d.state === 'todo')
  if (todo) {
    return {
      text: `Próxima: ${todo.id} (${todo.title}), em To-do.`,
      context: [`Execute a demanda ${todo.id}: leia o Prompt de execução aprovado (seção Plan > Execution prompt da demanda, via mcp__demands__list) e siga-o; a etapa 2 chama mcp__demands__execute com o id e a branch de Delivery.`]
    }
  }
  const created = demands.find(d => d.state === 'created')
  if (created) {
    return {
      text: `Próxima: ${created.id} (${created.title}), em Criada.`,
      context: [`Planeje a demanda ${created.id}: chame mcp__demands__plan e, aprovado, delegue ao agente demands:planner.`]
    }
  }
  return { text: 'Nenhuma demanda para pegar.' }
}

async function status ($: EngineInterface): Promise<Reply> {
  const { root, store, isEnabled } = await enabledStore($)
  if (!isEnabled) return { text: DISABLED }
  const config = await store.readConfig()
  const { demands, errors } = await store.list()
  const count = (s: State) => demands.filter((d: Demand) => d.state === s).length
  const active = (await sessionWork($, root, demands, await localIdentity($, root))).active
  const lines = [
    `Demandas em ${root}`,
    STATES.map(s => `${LABELS[s]}: ${count(s)}`).join(' · '),
    active ? `Em Fazendo aqui: ${active.id} (${active.title})` : 'Nenhuma demanda em Fazendo nesta pasta.',
    `Aprovação automática: ${config.autoApprove ? 'ligada' : 'desligada'}`,
    `Dashboard: http://127.0.0.1:${config.dashboard.port} (/demands-dashboard)`
  ]
  if (errors.length) lines.push(`Arquivos com erro: ${errors.map(e => e.file).join(', ')}`)
  return { text: lines.join('\n') }
}

async function dashboard ($: EngineInterface): Promise<Reply> {
  const { root, store, isEnabled } = await enabledStore($)
  if (!isEnabled) return { text: DISABLED }
  const { dashboard: { port } } = await store.readConfig()
  const url = `http://127.0.0.1:${port}`
  const argv = ['node', `${$.plugin.root}/dashboard/server.mjs`, '--project', root]
  const manual = `Rode num terminal: ${argv.join(' ')}`

  // O laço é a vida do processo: segue depois que o comando responde.
  const server = $.process.spawn({ argv })
  const ended = (async () => {
    try {
      for await (const _ of server) { /* só mantém o processo vivo */ }
    } catch { /* não subiu */ }
    return true
  })()
  const stopped = await Promise.race([ended, $.clock.sleep(STARTUP_MS).then(() => false)])
  if (stopped) return { text: `O dashboard não ficou de pé. ${manual}` }
  try {
    await $.process.run(['open', url])
  } catch { /* abrir o navegador é cortesia */ }
  return { text: `Dashboard em ${url}. Se ele parar com a sessão, ${manual.charAt(0).toLowerCase()}${manual.slice(1)}` }
}

/** Declara os 5 comandos; chamado no session.start de register.tsx. */
export async function declareCommands ($: EngineInterface) {
  for (const command of COMMANDS) await $.command.register(command)
}

export function registerCommands (on: On) {
  on('command.run', { command: ['demands-init', 'demands-new', 'demands-next', 'demands-status', 'demands-dashboard'] }, async ($, e) => {
    try {
      switch (e.command) {
        case 'demands-init': return await init($)
        case 'demands-new': return await create($, e.args)
        case 'demands-next': return await next($)
        case 'demands-status': return await status($)
        default: return await dashboard($)
      }
    } catch (err) {
      return { text: `demands: ${err instanceof Error ? err.message : String(err)}` }
    }
  }).catch(() => ({ text: 'demands: o comando falhou.' }))
}
