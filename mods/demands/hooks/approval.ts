// Pedidos de aprovação: notifica, pergunta num diálogo que o agente não
// responde, e marca a demanda como "aguardando você" enquanto espera.
import type { EngineInterface } from 'claude-code'
import type { Demand, Storage } from './lib'

export const TITLE = 'Demandas'

type Ctx = { store: Storage, demand: Demand, autoApprove: boolean }

/**
 * Pergunta ao usuário com `awaiting` gravado e notificação. Sempre volta
 * `awaiting` a null. Diálogo fechado (rejeição de $.ui.ask) devolve null.
 */
export async function askUser ($: EngineInterface, ctx: Omit<Ctx, 'autoApprove'>, question: string, options?: string[]): Promise<string | null> {
  const { store, demand } = ctx
  await store.write({ ...(await store.read(demand.id)), awaiting: question })
  try {
    // Notificação que não sai (desligada, sem terminal) não impede a pergunta.
    await $.ui.notify(question, { title: TITLE, key: demand.id }).catch(() => undefined)
    return await $.ui.ask(question, options)
  } catch {
    return null
  } finally {
    await store.write({ ...(await store.read(demand.id)), awaiting: null })
  }
}

/** Com `autoApprove`, devolve `options[0]` sem perguntar; senão, pergunta (askUser). */
export async function requestApproval ($: EngineInterface, ctx: Ctx, question: string, options: string[]): Promise<string | null> {
  if (ctx.autoApprove) return options[0] ?? null
  return askUser($, ctx, question, options)
}
