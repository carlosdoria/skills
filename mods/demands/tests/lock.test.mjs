import { test } from 'node:test'
import assert from 'node:assert/strict'
import { commandPaths, decideLock, isInsideWorkArea, resolvePath, MESSAGES } from '../lib/lock.mjs'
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

// Revisão cruzada (Codex), achados altos da trava.
const O = MESSAGES.opaque
shellCases.push(
  // 1. redirecionamento é analisado à parte, também na exceção do git
  ['achado 1: git add . > demands/config.json', withActive('git add . > demands/config.json'), MESSAGES.configUserOnly],
  ['achado 1: git commit 2> settings.local.json do usuário', withActive('git commit -m x 2> ~/.claude/settings.local.json'), MESSAGES.plugin],
  ['achado 1: &> para demands/', withActive('git push &> demands/D-K3F9X2.md'), D],
  ['achado 1: redirecionamento opaco', withActive('git add . > "$OUT"'), O],
  ['achado 1: 2>&1 e /dev/null passam', withActive('git status 2>&1 > /dev/null'), true],
  // 2. cd dentro da chamada muda a base
  ['achado 2: cd src && rm -rf ../demands', withActive('cd src && rm -rf ../demands'), D],
  ['achado 2: cd .claude && printf > settings.local.json', withActive('cd .claude && printf "{}" > settings.local.json'), MESSAGES.plugin],
  ['achado 2: cd /tmp && touch x', withActive('cd /tmp && touch x'), `${MESSAGES.outsideProject} Pasta atual: /tmp; projeto: /p.`],
  ['achado 2: subshell com cd não engana', withActive('(cd /tmp); rm -rf demands'), D],
  ['achado 2: cd para destino opaco', withActive('cd "$X" && touch y'), O],
  ['achado 2: cd - é indeterminado', withActive('cd - && touch y'), O],
  ['achado 2: cd src && touch x passa', withActive('cd src && touch x'), true],
  // 4. expansões desconhecidas
  ['achado 4: variáveis montadas', withActive('a=dem; b=ands; rm -rf "$a$b"'), O],
  ['achado 4: expansão de chaves', withActive('rm -rf {dem,foo}ands'), D],
  ['achado 4: chaves aninhadas', withActive('rm -rf {x,{dem,y}}ands'), D],
  ['achado 4: sequência de chaves é opaca', withActive('touch f{1..3}'), O],
  // N4 (segunda revisão): variável fora de comando que grava em caminho passa.
  ['N4: variável como argumento de echo passa', withActive('echo $X > out.txt'), true],
  ['N4: npm test com padrão em variável passa', withActive('npm test -- --grep "$PAT"'), true],
  ['N4: laço com variável passa', withActive('for f in a b; do node x.js "$f"; done'), true],
  ['N4: atribuição com substituição passa', withActive('PR=$(gh pr view --json number -q .number)'), true],
  ['N4: sequência de chaves fora de comando que grava passa', withActive('echo f{1..3}'), true],
  ['N4: rm com variáveis continua negado', withActive('rm -rf "$a$b"'), O],
  ['N4: redirecionamento para variável continua negado', withActive('x > "$f"'), O],
  ['N4: cp para variável é negado', withActive('cp a "$DEST"'), O],
  ['N4: sed -i em variável é negado', withActive('sed -i s/a/b/ "$f"'), O],
  ['N4: sed sem -i com variável passa', withActive('sed s/a/b/ "$f"'), true],
  ['N4: tee em variável é negado', withActive('echo x | tee "$f"'), O],
  ['N4: dd com of= em variável é negado', withActive('dd if=a of="$f"'), O],
  ['N4: chmod em variável é negado', withActive('chmod +x "$f"'), O],
  ['N4: variável com trecho de demands/ continua negada', withActive('node x.js $PWD/demands/config.json'), D],
  ['achado 4: chaves fora de demands passam', withActive('touch {a,b}.txt'), true],
  ['achado 4: corpo de heredoc com cat é texto conhecido', withActive("gh pr create --title x --body \"$(cat <<'EOF'\ncita demands/config.json\nEOF\n)\""), true],
  // 5. formas equivalentes do git
  ['achado 5: git -Csrc restore ../demands/config.json', withActive('git -Csrc restore ../demands/config.json'), MESSAGES.configUserOnly],
  ["achado 5: pathspec mágico :(top)", withActive("git restore --source=HEAD -- ':(top)demands/config.json'"), D],
  ['achado 5: pathspec :/', withActive('git restore --source=HEAD -- :/'), D],
  ['achado 5: git switch --discard-changes', withActive('git switch --discard-changes other'), D],
  ['achado 5: git switch -f', withActive('git switch -f other'), D],
  ['achado 5: alias do git', withActive('git -c alias.x=checkout x -- .'), D],
  ['achado 5: git rm de demands/', withActive('git rm -r demands'), D],
  ['achado 5: --work-tree em operação que reescreve', withActive('git --work-tree=/x checkout -- a'), D],
  ['achado 5: git read-tree -u', withActive('git read-tree -u HEAD'), D],
  ['achado 5: git apply', withActive('git apply x.patch'), D],
  ['achado 5: git switch -c passa', withActive('git switch -c feat/y'), true],
  ['achado 5: git rm de outro arquivo passa', withActive('git rm src/a.ts'), true],
  // 6. pais de qualquer área protegida
  ['achado 6: rm -rf .claude', withActive('rm -rf .claude'), MESSAGES.plugin],
  ['achado 6: rm -rf pai do plugin', withActive('rm -rf /skills/mods'), MESSAGES.plugin],
  ['achado 6: rm -rf ~/.claude', withActive('rm -rf ~/.claude'), MESSAGES.plugin],
  ['achado 6: mv ~/.claude', withActive('mv ~/.claude /tmp/x'), MESSAGES.plugin],
  ['achado 6: git checkout -- .claude', withActive('git checkout -- .claude'), MESSAGES.plugin],
  ['achado 6: rm de outra pasta de .claude passa', withActive('rm -rf .claude/agents'), true]
)

// Rodada dos médios: git que reescreve a árvore pela história fica com o usuário.
const H = MESSAGES.gitHistory
shellCases.push(
  ['git merge com demanda', withActive('git merge main'), H],
  ['git rebase com demanda', withActive('git rebase main'), H],
  ['git pull com demanda', withActive('git pull'), H],
  ['git pull --rebase com demanda', withActive('git pull --rebase origin main'), H],
  ['git am com demanda', withActive('git am x.patch'), H],
  ['git cherry-pick com demanda', withActive('git cherry-pick abc123'), H],
  ['git revert com demanda', withActive('git revert abc123'), H],
  ['git -C . merge com demanda', withActive('git -C . merge main'), H],
  ['git merge numa substituição', withActive('touch x; echo $(git merge main)'), H],
  ['git stash pop com demanda', withActive('git stash pop'), D],
  ['git stash apply com demanda', withActive('git stash apply'), D],
  ['git merge sem demanda', { tool: 'Bash', command: 'git merge main' }, H],
  ['git fetch passa', withActive('git fetch origin'), true],
  ['git merge-base passa', withActive('git merge-base main HEAD'), true]
)

// Regressão de cc1c7b5: corpo de heredoc com aspas, apóstrofo ou ")" no PR e no commit.
const heredoc = body => `"$(cat <<'EOF'\n${body}\nEOF\n)"`
const BODIES = [
  ['apóstrofo', "It's done."],
  ['aspas ímpares', 'Use a opção "--force'],
  ['parêntese de lista', '1) rodar testes\n2) abrir o PR'],
  ['parêntese sozinho na linha', 'antes\n)\ndepois']
]
for (const [name, body] of BODIES) {
  shellCases.push(
    [`heredoc no PR com ${name} passa`, withActive(`gh pr create --title x --body ${heredoc(body)}`), true],
    [`heredoc no commit com ${name} passa`, withActive(`git commit -m ${heredoc(body)}`), true],
    [`heredoc no commit com -C e ${name} passa`, withActive(`git -C /p commit -m ${heredoc(body)}`), true]
  )
}
shellCases.push(
  ['heredoc com aspas duplas na tag passa', withActive('gh pr create --body "$(cat <<"EOF"\nIt\'s done.\nEOF\n)"'), true],
  ['heredoc com <<- passa', withActive('gh pr create --body "$(cat <<-\'EOF\'\n\tIt\'s done.\n\tEOF\n)"'), true],
  ['heredoc seguido de redirecionamento para o config é negado', withActive(`gh pr create --body ${heredoc("It's done.")} > demands/config.json`), MESSAGES.configUserOnly],
  ['heredoc no commit seguido de redirecionamento é negado', withActive(`git commit -m ${heredoc('1) x')} > demands/D-K3F9X2.md`), D]
)

test('commandPaths ignora palavras com quebra de linha ou componente longo demais', () => {
  const long = 'x'.repeat(300)
  const paths = commandPaths({ ...DEFAULTS, tool: 'Bash', command: `gh pr create --body ${heredoc("It's done.\nsegunda linha")} --title ${long}`, demands: [ACTIVE] })
  assert.ok(paths.every(p => !p.includes('\n')))
  assert.ok(paths.every(p => p.split('/').every(part => part.length <= 255)))
  assert.ok(paths.includes('/p/gh'))
})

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
