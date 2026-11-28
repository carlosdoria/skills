import { test } from 'node:test'
import assert from 'node:assert/strict'
import { decideLock, isInsideWorkArea, resolvePath, MESSAGES } from '../lib/lock.mjs'
import { demandIn, ME } from './helpers.mjs'

const IDENTITY = { ...ME, folder: '/p' }
const ACTIVE = demandIn('doing', { doing_by: { ...IDENTITY } })
const DEFAULTS = {
  isEnabled: true,
  root: '/p',
  demands: [],
  identity: IDENTITY,
  pluginDir: '/skills/mods/demands',
  settings: '/home/u/.claude/settings.json',
  readOnly: false
}

const cases = [
  ['projeto sem config', { isEnabled: false, tool: 'Edit', path: '/p/src/a.ts' }, true],
  ['editar sem demanda', { tool: 'Edit', path: '/p/src/a.ts' }, MESSAGES.noDemand],
  ['editar com demanda', { tool: 'Edit', path: '/p/src/a.ts', demands: [ACTIVE] }, true],
  ['editar demanda com demanda ativa', { tool: 'Write', path: '/p/demands/D-K3F9X2.md', demands: [ACTIVE] }, MESSAGES.demandsViaPluginOnly],
  ['config por caminho torto', { tool: 'Edit', path: resolvePath('/p', './demands/../demands/config.json'), demands: [ACTIVE] }, MESSAGES.configUserOnly],
  ['pasta do plugin', { tool: 'Edit', path: '/skills/mods/demands/hooks/guard.ts', demands: [ACTIVE] }, MESSAGES.plugin],
  ['settings.json', { tool: 'Write', path: '/home/u/.claude/settings.json', demands: [ACTIVE] }, MESSAGES.plugin],
  ['ler no terminal sem demanda', { tool: 'Bash', command: 'git status' }, true],
  ['gravar no terminal sem demanda', { tool: 'Bash', command: 'echo x > a' }, MESSAGES.noDemand],
  ['commit sem demanda', { tool: 'Bash', command: 'git commit -m x' }, MESSAGES.commitWithoutDemand],
  ['push sem demanda', { tool: 'Bash', command: 'git push origin feat/x' }, MESSAGES.commitWithoutDemand],
  ['commit com demanda', { tool: 'Bash', command: 'git commit -m x', demands: [ACTIVE] }, true],
  ['terminal grava em demands/ com demanda', { tool: 'Bash', command: 'echo x >> demands/D-K3F9X2.md', demands: [ACTIVE] }, MESSAGES.demandsViaPluginOnly],
  ['planejador não grava mesmo com demanda', { tool: 'Bash', command: 'touch x', demands: [ACTIVE], readOnly: true }, MESSAGES.noDemand],
  ['Fazendo de outra máquina não libera', { tool: 'Edit', path: '/p/a', demands: [{ ...ACTIVE, doing_by: { ...IDENTITY, machine: 'mac-b' } }] }, MESSAGES.noDemand],
  ['ferramenta do plugin passa', { tool: 'mcp__demands__list' }, true],
  // Bordas além da tabela do plano
  ['config com caixa diferente (macOS)', { tool: 'Edit', path: '/p/Demands/Config.json', demands: [ACTIVE] }, MESSAGES.configUserOnly],
  ['planejador não edita arquivo', { tool: 'Edit', path: '/p/src/a.ts', demands: [ACTIVE], readOnly: true }, MESSAGES.noDemand],
  ['NotebookEdit sem demanda', { tool: 'NotebookEdit', path: '/p/n.ipynb' }, MESSAGES.noDemand],
  ['MultiEdit em demands/', { tool: 'MultiEdit', path: '/p/demands/D-K3F9X2.md', demands: [ACTIVE] }, MESSAGES.demandsViaPluginOnly],
  ['terminal muda o config com demanda', { tool: 'Bash', command: 'sed -i s/false/true/ demands/config.json', demands: [ACTIVE] }, MESSAGES.configUserOnly],
  ['terminal apaga demands com caminho absoluto', { tool: 'Bash', command: 'rm -rf /p/demands', demands: [ACTIVE] }, MESSAGES.demandsViaPluginOnly],
  ['terminal numa subpasta cita ../demands', { tool: 'Bash', command: 'rm ../demands/D-K3F9X2.md', cwd: '/p/src', demands: [ACTIVE] }, MESSAGES.demandsViaPluginOnly],
  ['terminal grava no settings por ~', { tool: 'Bash', command: 'echo {} > ~/.claude/settings.json', demands: [ACTIVE] }, MESSAGES.plugin],
  ['terminal grava no settings por $HOME', { tool: 'Bash', command: 'cp x "$HOME/.claude/settings.json"', demands: [ACTIVE] }, MESSAGES.plugin],
  ['terminal grava na pasta do plugin', { tool: 'Bash', command: 'rm -rf /skills/mods/demands/hooks', demands: [ACTIVE] }, MESSAGES.plugin],
  ['pasta com demands no meio do caminho não conta', { tool: 'Bash', command: 'node --test mods/demands/tests/x.test.mjs', demands: [ACTIVE] }, true],
  ['ler demands/ sem demanda passa', { tool: 'Bash', command: 'cat demands/D-K3F9X2.md' }, true],
  ['git add da demanda com demanda ativa', { tool: 'Bash', command: 'git add src/a.ts demands/D-K3F9X2.md && git commit -m x', demands: [ACTIVE] }, true],
  ['git add com substituição não escapa', { tool: 'Bash', command: 'git add demands/a $(echo x > demands/b)', demands: [ACTIVE] }, MESSAGES.demandsViaPluginOnly],
  ['git add seguido de gravação em demands/', { tool: 'Bash', command: 'git add a; echo x > demands/b', demands: [ACTIVE] }, MESSAGES.demandsViaPluginOnly],
  ['git checkout de arquivo da demanda', { tool: 'Bash', command: 'git checkout demands/D-K3F9X2.md', demands: [ACTIVE] }, MESSAGES.demandsViaPluginOnly],
  ['Bash sem comando sem demanda', { tool: 'Bash' }, MESSAGES.noDemand],
  ['Monitor com command grava no config', { tool: 'Monitor', command: 'sed -i s/false/true/ demands/config.json' }, MESSAGES.configUserOnly],
  ['Monitor só de leitura passa', { tool: 'Monitor', command: 'git status' }, true],
  ['terminal fora do projeto não grava, mesmo com demanda', { tool: 'Bash', command: 'touch x', cwd: '/tmp', demands: [ACTIVE] }, `${MESSAGES.outsideProject} Pasta atual: /tmp; projeto: /p.`],
  ['terminal fora do projeto lê', { tool: 'Bash', command: 'ls', cwd: '/tmp' }, true],
  ['terminal numa área extra grava com demanda', { tool: 'Bash', command: 'touch x', cwd: '/w', workAreas: ['/w'], demands: [ACTIVE] }, true]
]

for (const [name, input, expected] of cases) {
  test(name, () => assert.deepEqual(decideLock({ ...DEFAULTS, ...input }), expected === true ? { allow: true } : { deny: expected }))
}

test('resolvePath normaliza . e .. em caminho POSIX absoluto', () => {
  assert.equal(resolvePath('/p/sub', '../demands/x.md'), '/p/demands/x.md')
  assert.equal(resolvePath('/p', '/q/./r/../s'), '/q/s')
  assert.equal(resolvePath('/p', './demands/../demands/config.json'), '/p/demands/config.json')
  assert.equal(resolvePath('/p/', 'a//b/'), '/p/a/b')
  assert.equal(resolvePath('/', '../../x'), '/x')
})

test('a mensagem sem demanda diz como seguir', () => {
  assert.match(MESSAGES.noDemand, /crie ou inicie uma demanda: `\/demands-next`/)
})

test('isInsideWorkArea considera a raiz e as áreas extras', () => {
  assert.equal(isInsideWorkArea('/p/src', { root: '/p' }), true)
  assert.equal(isInsideWorkArea('/pp', { root: '/p' }), false)
  assert.equal(isInsideWorkArea('/w/a', { root: '/p', workAreas: ['/w'] }), true)
})
