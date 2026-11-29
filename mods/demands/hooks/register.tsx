// Plugin de demandas: trava de edição, ferramentas do agente e comandos.
import type { Register } from 'claude-code'
import { declareCommands, registerCommands } from './commands'
import { registerGuard } from './guard'
import { declareTools, registerTools } from './tools'

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await declareTools($)
    await declareCommands($)
    return next(e)
  })
  registerGuard(on)
  registerTools(on)
  registerCommands(on)
}
