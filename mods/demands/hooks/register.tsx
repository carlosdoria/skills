// Plugin de demandas: trava de edição, ferramentas do agente e comandos.
import type { Register } from 'claude-code'
import { registerGuard } from './guard'

export const register: Register = on => {
  registerGuard(on)
}
