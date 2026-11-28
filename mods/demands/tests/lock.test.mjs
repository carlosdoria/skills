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

const D = MESSAGES.demandsViaPluginOnly
const withActive = (command, extra = {}) => ({ tool: 'Bash', command, demands: [ACTIVE], ...extra })
// Item 3 da revisão: o filtro léxico do terminal era contornável.
const shellCases = [
  // a) palavra com expansão, curinga ou aspas no meio pode apontar para algo protegido
  ['$PWD/demands/config.json', withActive('cat x > $PWD/demands/config.json'), D],
  ['"$(pwd)/demands/..."', withActive('echo x > "$(pwd)/demands/D-K3F9X2.md"'), D],
  ["dem''ands/config.json", withActive("rm dem''ands/config.json"), D],
  ['dem*/config.json', withActive('rm dem*/config.json'), D],
  ['tee ~/.claude/settings.jso?', withActive('echo {} | tee ~/.claude/settings.jso?'), D],
  ['rm -rf * na raiz', withActive('rm -rf *'), D],
  ['substituição que grava em demands/', withActive('touch x $(echo x > demands/b)'), D],
  ['crase que grava em demands/', withActive('touch x `echo x > demands/b`'), D],
  ['sh -c com gravação no config', withActive('sh -c "echo x > demands/config.json"'), MESSAGES.configUserOnly],
  ['heredoc sem aspas com substituição', withActive('cat > x <<EOF\n$(rm demands/D-K3F9X2.md)\nEOF'), D],
  ['curinga fora de demands passa', withActive('prettier --write src/**/*.ts'), true],
  ['variável sozinha não decide', withActive('echo $HOME > out.txt'), true],
  ['commit com heredoc passa', withActive("git commit -m \"$(cat <<'EOF'\nfix: algo em demands/config.json\nEOF\n)\""), true],
  ['git commit com mensagem que cita demands/ passa', withActive('git commit -m "docs: atualiza demands/D-K3F9X2.md"'), true],
  // b) git add|commit|push só é "registro simples" sem opções que mudam repositório ou executam
  ['git -C outro checkout de arquivo do plugin', withActive('git -C /skills checkout x -- mods/demands/hooks/guard.ts'), MESSAGES.plugin],
  ['git push --receive-pack que executa', withActive(`git push --receive-pack='sh -c "touch demands/x"' origin`), D],
  ['git --git-dir add de demands/', withActive('git --git-dir=/p/.git add demands/D-K3F9X2.md'), D],
  ['git add -C não é registro simples', withActive('git add -C demands/D-K3F9X2.md'), D],
  ['git add simples da demanda passa', withActive('git add demands/D-K3F9X2.md'), true],
  // c) comandos git que desfazem ou apagam demands/, com ou sem demanda ativa
  ['git stash -u', withActive('git stash -u'), D],
  ['git stash -u sem demanda', { tool: 'Bash', command: 'git stash -u' }, D],
  ['git stash pop', withActive('git stash pop'), D],
  ['git checkout -- .', withActive('git checkout -- .'), D],
  ['git checkout -- . sem demanda', { tool: 'Bash', command: 'git checkout -- .' }, D],
  ['git clean -fd', withActive('git clean -fd'), D],
  ['git reset --hard', withActive('git reset --hard'), D],
  ['git restore de demands/', withActive('git restore demands/D-K3F9X2.md'), D],
  ['git checkout -b passa', withActive('git checkout -b feat/x'), true],
  ['git clean de outra pasta passa', withActive('git clean -fd dist'), true],
  ['git stash de outro caminho passa', withActive('git stash push -- src/a.ts'), true],
  ['git reset --soft passa', withActive('git reset --soft HEAD~1'), true],
  ['git restore de outro arquivo passa', withActive('git restore src/a.ts'), true],
  // Item 8: settings*.json do projeto e do usuário
  ['Edit settings.json do projeto', { tool: 'Edit', path: '/p/.claude/settings.json', demands: [ACTIVE] }, MESSAGES.plugin],
  ['Write settings.local.json do projeto', { tool: 'Write', path: '/p/.claude/settings.local.json', demands: [ACTIVE] }, MESSAGES.plugin],
  ['Write settings.local.json do usuário', { tool: 'Write', path: '/home/u/.claude/settings.local.json', demands: [ACTIVE] }, MESSAGES.plugin],
  ['terminal grava settings.local.json do projeto', withActive('echo {} > .claude/settings.local.json'), MESSAGES.plugin],
  ['terminal grava settings.local.json do usuário', withActive('cp x ~/.claude/settings.local.json'), MESSAGES.plugin],
  ['outro arquivo de .claude passa', { tool: 'Edit', path: '/p/.claude/agents/x.md', demands: [ACTIVE] }, true]
]
// Decisão do usuário: comandos destrutivos sobre a pasta que contém demands/.
for (const active of [true, false]) {
  const demands = active ? [ACTIVE] : []
  const extra = active ? ' (com demanda)' : ' (sem demanda)'
  shellCases.push(
    ['rm -rf .' + extra, { tool: 'Bash', command: 'rm -rf .', demands }, D],
    ['rm -r ../<raiz>' + extra, { tool: 'Bash', command: 'rm -r ../p', cwd: '/p', demands }, D],
    ['rm na worktree da demanda' + extra, { tool: 'Bash', command: 'rm -rf /w', workAreas: ['/w'], demands }, D],
    ['mv . x' + extra, { tool: 'Bash', command: 'mv . x', demands }, D],
    ['mv para cima da raiz' + extra, { tool: 'Bash', command: 'mv /tmp/x /p', demands }, D],
    ['find . -name x -delete' + extra, { tool: 'Bash', command: 'find . -name x -delete', demands }, D],
    ['find . -exec rm {} +' + extra, { tool: 'Bash', command: 'find . -exec rm {} +', demands }, D],
    ['rsync -a --delete a/ ./' + extra, { tool: 'Bash', command: 'rsync -a --delete a/ ./', demands }, D]
  )
}
shellCases.push(
  ['rm -rf dist passa', withActive('rm -rf dist'), true],
  ['find src -delete passa', withActive('find src -name x -delete'), true],
  ['prettier --write . passa', withActive('prettier --write .'), true],
  ['rsync sem --delete para a raiz passa', withActive('rsync -a a/ ./'), true]
)

for (const [name, input, expected] of shellCases) {
  test(`terminal: ${name}`, () => assert.deepEqual(decideLock({ ...DEFAULTS, ...input }), expected === true ? { allow: true } : { deny: expected }))
}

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
