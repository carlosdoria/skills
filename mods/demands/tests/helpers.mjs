// Helpers compartilhados pelos testes do plugin de demandas.
// Dono: frente lib-core. Nas outras frentes, só leitura.

import { newDemand, withPlan } from '../lib/demand.mjs'
import { sha256Hex } from '../lib/hash.mjs'

/** Identidade padrão dos testes: esta máquina e esta pasta. */
export const ME = Object.freeze({ who: 'voce', machine: 'mac-a', folder: '/tmp/project' })

/** Data fixa usada como "agora" nos testes. */
export const NOW = '2026-11-28T10:00:00-03:00'

/** Plano com as 8 partes preenchidas e válido para `validatePlan`. */
export function fullPlan () {
  return {
    overview: 'Exportar o relatório mensal em CSV.',
    requirements: '- O botão Exportar gera um arquivo CSV.\n- As colunas seguem a tabela da tela.',
    acceptanceCriteria: '- [ ] O CSV abre numa planilha com as mesmas colunas da tela.\n- [ ] Datas saem no formato ISO.',
    architectureChanges: 'Novo módulo `export/csv` usado pela tela de relatório.',
    steps: '1. Escrever os testes do formato.\n2. Implementar o módulo.\n3. Ligar o botão.',
    testingStrategy: 'Testes unitários do formato e um teste de ponta a ponta do botão.',
    risks: 'Vírgulas no texto: escapar com aspas, coberto por teste.',
    executionPrompt: [
      '#### Goal',
      'Exportar o relatório mensal em CSV.',
      '',
      '#### Context and files',
      'Tela de relatório e o novo módulo `export/csv`.',
      '',
      '#### Steps',
      'Testes primeiro, depois o módulo e o botão.',
      '',
      '#### Acceptance criteria',
      'Os dois critérios de aceite do plano.',
      '',
      '#### How to verify',
      'Rodar a suíte de testes e abrir o CSV gerado.',
      '',
      '#### Do not',
      'Não mudar o layout da tela.',
      '',
      '#### Delivery',
      'Branch própria, commits pequenos e PR.'
    ].join('\n')
  }
}

/**
 * Demanda coerente com o estado pedido, montada campo a campo (sem passar por
 * `transition`): `planned` já tem o plano completo; `todo` também tem o hash do
 * prompt aprovado; `doing` está com `doing_by = ME`; `done` tem PR e `doing_by` nulo.
 * @param {'created' | 'planned' | 'todo' | 'doing' | 'done'} state
 * @param {object} [overrides] campos que substituem os do resultado
 */
export function demandIn (state, overrides = {}) {
  let d = newDemand({ id: 'D-K3F9X2', title: 'Exportar relatório', idea: 'Exportar o relatório em CSV.', now: NOW, by: ME.who, machine: ME.machine })
  if (state !== 'created') d = withPlan(d, fullPlan())
  if (['todo', 'doing', 'done'].includes(state)) d.approved_prompt = sha256Hex(fullPlan().executionPrompt)
  if (state === 'doing') d.doing_by = { ...ME }
  if (state === 'done') d.pr = 'https://example.com/pr/1'
  return { ...d, state, ...overrides }
}

/**
 * Porta de arquivos (FsPort) em memória, com caminhos absolutos como chave.
 * `files` expõe o Map para o teste conferir ou preparar o conteúdo.
 * @param {Record<string, string>} [initial]
 */
export function memoryFs (initial = {}) {
  const files = new Map(Object.entries(initial))
  const dirOf = p => p.slice(0, p.lastIndexOf('/'))
  return {
    files,
    async read (p) {
      if (!files.has(p)) throw Object.assign(new Error(`ENOENT: ${p}`), { code: 'ENOENT' })
      return files.get(p)
    },
    async write (p, text) { files.set(p, String(text)) },
    async list (dir) {
      const prefix = dir.replace(/\/+$/, '') + '/'
      return [...files.keys()].filter(p => p.startsWith(prefix) && !p.slice(prefix.length).includes('/')).map(p => p.slice(prefix.length))
    },
    async exists (p) {
      const clean = p.replace(/\/+$/, '')
      return files.has(clean) || [...files.keys()].some(k => dirOf(k) === clean || k.startsWith(clean + '/'))
    }
  }
}
