import { expect, test } from 'claude-code/testing'
import { demandIn, PLUGIN_ROOT, SKILLS_COMMON, SKILLS_ROOT, setup } from './helpers'

const MINE = { who: 'voce', machine: 'mac-a', folder: '/p' }
const active = (overrides: Record<string, unknown> = {}) => demandIn('doing', { doing_by: { ...MINE }, ...overrides })
const FAKE_AWS = 'AKIA' + 'A'.repeat(16)

const edit = ($: any, path: string) => $.tool.call({ tool: 'Edit', file_path: path, old_string: 'a', new_string: 'b' } as never)
const bash = ($: any, command: string, agentId?: string) => $.tool.call({ tool: 'Bash', command, ...(agentId ? { agentId } : {}) } as never)

test('sem config, nada é negado', async ($, on) => {
  await setup(on, { withoutConfig: true })
  expect(await edit($, '/p/src/a.ts')).not.toHaveProperty('deny')
  expect(await bash($, 'git commit -m x')).not.toHaveProperty('deny')
})

test('sem demanda ativa, edição é negada com a instrução', async ($, on) => {
  await setup(on, { demands: [] })
  const r = await edit($, '/p/src/a.ts')
  expect(r.deny).toContain('/demands-next')
  expect(r.deny?.startsWith('demands: ')).toBe(true)
})

test('com demanda ativa desta máquina e pasta, edição passa', async ($, on) => {
  await setup(on, { demands: [active()] })
  expect(await edit($, '/p/src/a.ts')).not.toHaveProperty('deny')
})

test('Fazendo por outra máquina continua fechado', async ($, on) => {
  await setup(on, { demands: [active({ doing_by: { ...MINE, machine: 'mac-b' } })] })
  expect((await edit($, '/p/src/a.ts')).deny).toContain('/demands-next')
})

test('sessão numa subpasta usa a raiz do git', async ($, on) => {
  // Review Focus 3: a raiz vem de git rev-parse --show-toplevel, não da pasta da sessão.
  const w = await setup(on, { demands: [active()], cwd: '/p/src/sub', toplevel: '/p' })
  expect(await edit($, 'arquivo.ts')).not.toHaveProperty('deny')
  expect((await edit($, '../../demands/config.json')).deny).toContain('demands/config.json só é editado por você')
  expect(w.runs.some(argv => argv.join(' ') === 'git rev-parse --show-toplevel')).toBe(true)
})

test('sessão numa subpasta sem demanda ativa nega', async ($, on) => {
  await setup(on, { demands: [], cwd: '/p/src/sub', toplevel: '/p' })
  expect((await edit($, 'arquivo.ts')).deny).toContain('/demands-next')
})

test('fora de um repositório git, a raiz é a pasta da sessão', async ($, on) => {
  // Review Focus 5 (parte da raiz): sem git, a raiz é a pasta da sessão.
  await setup(on, { demands: [active({ doing_by: { who: 'desconhecido', machine: 'mac-a', folder: '/p' } })], cwd: '/p', toplevel: null })
  expect(await edit($, '/p/a.ts')).not.toHaveProperty('deny')
})

test('arquivo de demanda quebrado não abre a trava', async ($, on) => {
  // Review Focus 2: cabeçalho inválido não quebra a guarda e a trava continua fechada.
  await setup(on, { demands: [], extras: { 'D-ZZZZZZ.md': 'lixo' } })
  const r = await edit($, '/p/a.ts')
  expect(r.deny).toContain('/demands-next')
  expect(r.deny).toContain('D-ZZZZZZ.md')
})

test('demanda ativa editada à mão com cabeçalho quebrado não libera', async ($, on) => {
  await setup(on, { demands: [], extras: { 'D-K3F9X2.md': '---\nstate: "doing"\n---\n' } })
  expect((await edit($, '/p/a.ts')).deny).toBeDefined()
})

test('o planejador não grava pelo terminal mesmo com demanda ativa', async ($, on) => {
  await setup(on, { demands: [active()], agents: [{ id: 'ag1', type: 'demands:planner' }] })
  expect((await bash($, 'touch x', 'ag1')).deny).toBeDefined()
  expect(await bash($, 'git status', 'ag1')).not.toHaveProperty('deny')
})

test('outro subagente com demanda ativa grava', async ($, on) => {
  await setup(on, { demands: [active()], agents: [{ id: 'ag2', type: 'general-purpose' }] })
  expect(await bash($, 'touch x', 'ag2')).not.toHaveProperty('deny')
})

test('commit sem demanda é negado; leitura passa', async ($, on) => {
  await setup(on, { demands: [] })
  expect((await bash($, 'git commit -m x')).deny).toContain('commit e push ficam bloqueados')
  expect(await bash($, 'git status')).not.toHaveProperty('deny')
})

test('demands/ e o config ficam fechados mesmo com demanda ativa', async ($, on) => {
  await setup(on, { demands: [active()] })
  expect((await $.tool.call({ tool: 'Write', file_path: '/p/demands/D-K3F9X2.md', content: 'x' } as never)).deny).toContain('ferramentas do plugin')
  expect((await bash($, 'echo x >> demands/D-K3F9X2.md')).deny).toContain('ferramentas do plugin')
  expect((await edit($, '/p/./demands/../demands/config.json')).deny).toContain('só é editado por você')
})

test('pasta do plugin e settings.json ficam fechados', async ($, on) => {
  await setup(on, { demands: [active()] })
  const root = PLUGIN_ROOT
  expect((await edit($, `${root}/hooks/guard.ts`)).deny).toContain('pasta do plugin')
  expect((await $.tool.call({ tool: 'Write', file_path: '/home/u/.claude/settings.json', content: '{}' } as never)).deny).toContain('pasta do plugin')
})

test('segredo num arquivo do repositório do plugin é negado', async ($, on) => {
  await setup(on, { withoutConfig: true })
  const skillsRoot = SKILLS_ROOT
  const r = await $.tool.call({ tool: 'Write', file_path: `${skillsRoot}/README.md`, content: `chave ${FAKE_AWS}` } as never)
  expect(r.deny).toContain('AKIA…')
  expect(r.deny).not.toContain(FAKE_AWS)
})

test('termo proibido no repositório do plugin é negado (MultiEdit)', async ($, on) => {
  await setup(on, { withoutConfig: true, files: { '/home/u/.config/skills/forbidden-terms.txt': '# lista\nempresax\n' } })
  const skillsRoot = SKILLS_ROOT
  const r = await $.tool.call({ tool: 'MultiEdit', file_path: `${skillsRoot}/docs/a.md`, edits: [{ old_string: 'a', new_string: 'cliente EmpresaX' }] } as never)
  expect(r.deny).toContain('Empr…')
  expect(await $.tool.call({ tool: 'Write', file_path: `${skillsRoot}/docs/b.md`, content: 'texto comum' } as never)).not.toHaveProperty('deny')
})

test('segredo fora do repositório do plugin não é assunto desta trava', async ($, on) => {
  await setup(on, { withoutConfig: true })
  expect(await $.tool.call({ tool: 'Write', file_path: '/outro/a.txt', content: FAKE_AWS } as never)).not.toHaveProperty('deny')
})

test('se a guarda falhar, nega', async ($, on) => {
  await setup(on, { withoutConfig: true, brokenFs: true })
  expect((await edit($, '/p/a.ts')).deny).toContain('negou por segurança')
})

test('Monitor roda shell e passa pela trava como o Bash', async ($, on) => {
  // Item 1 da revisão: toda ferramenta com `command` em texto é tratada como terminal.
  await setup(on, { demands: [] })
  const r = await $.tool.call({ tool: 'Monitor', description: 'x', timeout_ms: 1000, command: 'sed -i s/false/true/ demands/config.json' } as never)
  expect(r.deny).toContain('só é editado por você')
  expect((await $.tool.call({ tool: 'Monitor', description: 'x', timeout_ms: 1000, command: 'touch x' } as never)).deny).toContain('/demands-next')
  expect(await $.tool.call({ tool: 'Monitor', description: 'x', timeout_ms: 1000, command: 'git status' } as never)).not.toHaveProperty('deny')
})

test('ferramenta MCP de terceiros com command também passa pela trava', async ($, on) => {
  await setup(on, { demands: [] })
  expect((await $.tool.call({ tool: 'mcp__shell__run', command: 'touch x' } as never)).deny).toContain('/demands-next')
  expect(await $.tool.call({ tool: 'mcp__docs__search', query: 'x' } as never)).not.toHaveProperty('deny')
})

test('depois de cd para fora, a raiz continua a da sessão e o config continua protegido', async ($, on) => {
  // Item 2 da revisão: a raiz vem de $.session.root(), não do cwd do shell.
  await setup(on, { demands: [active()], sessionRoot: '/p', cwd: '/tmp' })
  expect((await edit($, '/p/demands/config.json')).deny).toContain('só é editado por você')
  expect((await bash($, 'echo x > /p/demands/config.json')).deny).toContain('só é editado por você')
  const r = await bash($, 'touch x')
  expect(r.deny).toContain('fora da pasta do projeto')
  expect(r.deny).toContain('/tmp')
  expect(await bash($, 'git status')).not.toHaveProperty('deny')
})

test('depois de cd para fora, sem demanda ativa a trava continua ligada', async ($, on) => {
  await setup(on, { demands: [], sessionRoot: '/p', cwd: '/tmp' })
  expect((await edit($, '/p/src/a.ts')).deny).toContain('/demands-next')
})

test('cd para uma subpasta resolve caminhos relativos contra ela', async ($, on) => {
  await setup(on, { demands: [active()], sessionRoot: '/p', cwd: '/p/src' })
  expect((await bash($, 'rm ../demands/D-K3F9X2.md')).deny).toContain('ferramentas do plugin')
  expect(await bash($, 'touch x')).not.toHaveProperty('deny')
})

test('cd para um repositório aninhado não muda a raiz', async ($, on) => {
  await setup(on, { demands: [active()], sessionRoot: '/p', cwd: '/p/vendor/lib', repos: { '/p/vendor/lib': '/p/vendor/lib' } })
  expect(await bash($, 'touch x')).not.toHaveProperty('deny')
  expect((await bash($, 'echo x > ../../demands/config.json')).deny).toContain('só é editado por você')
  expect((await edit($, '/p/demands/config.json')).deny).toContain('só é editado por você')
})

test('terminal: expansões, git que desfaz e settings*.json ficam fechados', async ($, on) => {
  // Itens 3 e 8 da revisão, passando pela guarda do mod.
  await setup(on, { demands: [active()] })
  expect((await bash($, 'cat x > $PWD/demands/config.json')).deny).toContain('ferramentas do plugin')
  expect((await bash($, 'git stash -u')).deny).toContain('ferramentas do plugin')
  expect((await $.tool.call({ tool: 'Write', file_path: '/p/.claude/settings.local.json', content: '{}' } as never)).deny).toContain('settings')
  expect(await bash($, 'git add demands/D-K3F9X2.md && git commit -m x')).not.toHaveProperty('deny')
})

test('Write em ~/.claude/settings.json é negado', async ($, on) => {
  // Item 4 da revisão: "~" é expandido antes de aplicar a regra.
  await setup(on, { demands: [active()] })
  expect((await $.tool.call({ tool: 'Write', file_path: '~/.claude/settings.json', content: '{}' } as never)).deny).toContain('settings')
})

test('Write por um link simbólico para demands/ é negado', async ($, on) => {
  // Item 4 da revisão: o caminho é resolvido seguindo os links que já existem.
  await setup(on, { demands: [active()], links: { '/p/atalho': '/p/demands', '/p/cfg.json': '/p/demands/config.json' } })
  expect((await $.tool.call({ tool: 'Write', file_path: '/p/atalho/D-K3F9X2.md', content: 'x' } as never)).deny).toContain('ferramentas do plugin')
  expect((await $.tool.call({ tool: 'Write', file_path: '/p/atalho/novo/D-NOVO00.md', content: 'x' } as never)).deny).toContain('ferramentas do plugin')
  expect((await edit($, '/p/cfg.json')).deny).toContain('só é editado por você')
  expect(await edit($, '/p/src/a.ts')).not.toHaveProperty('deny')
})

test('segredo numa worktree irmã do repositório do plugin é negado', async ($, on) => {
  // Item 9 da revisão: o repositório do plugin é reconhecido pelo git common dir.
  const sibling = SKILLS_ROOT.replace(/[^/]+$/, 'feat-irma')
  const shout = SKILLS_ROOT.replace(/[^/]+$/, 'feat-caixa')
  await setup(on, {
    withoutConfig: true,
    files: { [`${sibling}/.git`]: 'gitdir: x', [`${shout}/.git`]: 'gitdir: x' },
    commonDirs: { [sibling]: SKILLS_COMMON, [shout]: SKILLS_COMMON.toUpperCase() }
  })
  const r = await $.tool.call({ tool: 'Write', file_path: `${sibling}/README.md`, content: `chave ${FAKE_AWS}` } as never)
  expect(r.deny).toContain('AKIA…')
  expect((await $.tool.call({ tool: 'Write', file_path: `${shout}/docs/novo/a.md`, content: FAKE_AWS } as never)).deny).toContain('AKIA…')
  expect(await $.tool.call({ tool: 'Write', file_path: `${sibling}/README.md`, content: 'texto comum' } as never)).not.toHaveProperty('deny')
})

// Execução numa worktree (desenho aprovado)
const S = '/r/app'
const W = '/r/app-feat-csv'
const doingIn = (branch = 'feat/csv') => demandIn('doing', { doing_by: { ...MINE, folder: S }, branch })

test('sessão em S libera a worktree da demanda e protege demands/ nela', async ($, on) => {
  await setup(on, { sessionRoot: S, cwd: W, toplevel: S, worktrees: { [W]: 'feat/csv' }, demands: [doingIn()] })
  expect(await bash($, 'touch x')).not.toHaveProperty('deny')
  expect(await edit($, `${W}/src/a.ts`)).not.toHaveProperty('deny')
  expect((await edit($, `${W}/demands/D-K3F9X2.md`)).deny).toContain('ferramentas do plugin')
  expect((await bash($, 'echo x > demands/config.json')).deny).toContain('só é editado por você')
  expect((await bash($, 'rm -rf .')).deny).toContain('ferramentas do plugin')
})

test('sessão em S nega o terminal numa worktree que não é da demanda', async ($, on) => {
  await setup(on, { sessionRoot: S, cwd: '/r/app-outra', toplevel: S, worktrees: { [W]: 'feat/csv', '/r/app-outra': 'feat/outra' }, demands: [doingIn()] })
  expect((await bash($, 'touch x')).deny).toContain('fora da pasta do projeto')
})

test('sessão aberta direto em W libera W pela branch da demanda', async ($, on) => {
  await setup(on, { sessionRoot: W, cwd: W, toplevel: S, worktrees: { [W]: 'feat/csv' }, demands: [doingIn()] })
  expect(await edit($, `${W}/src/a.ts`)).not.toHaveProperty('deny')
  expect(await bash($, 'touch x')).not.toHaveProperty('deny')
  expect((await edit($, `${W}/demands/config.json`)).deny).toContain('só é editado por você')
  expect((await edit($, `${S}/demands/config.json`)).deny).toContain('só é editado por você')
})

test('sessão em W com outra branch continua fechada', async ($, on) => {
  await setup(on, { sessionRoot: W, cwd: W, toplevel: S, worktrees: { [W]: 'feat/outra' }, demands: [doingIn()] })
  expect((await edit($, `${W}/src/a.ts`)).deny).toContain('/demands-next')
})

test('achado 3: argumentos e redirecionamentos do terminal seguem links simbólicos', async ($, on) => {
  await setup(on, { demands: [active()], links: { '/p/cfg.json': '/p/demands/config.json', '/p/conf': '/p/.claude', '/p/d': '/p/demands' } })
  expect((await bash($, 'printf "{}" > cfg.json')).deny).toContain('só é editado por você')
  expect((await bash($, 'cp x d/D-K3F9X2.md')).deny).toContain('ferramentas do plugin')
  expect((await bash($, 'rm -rf conf')).deny).toContain('settings')
  expect(await bash($, 'touch src/a.ts')).not.toHaveProperty('deny')
  expect(await bash($, 'prettier --write .')).not.toHaveProperty('deny')
})

test('N3: curinga atrás de link simbólico segue o destino real', async ($, on) => {
  await setup(on, { demands: [active()], links: { '/p/lnk': '/p/demands', '/p/conf': '/p/.claude' }, files: { '/p/build/a.o': '' } })
  expect((await bash($, 'rm -rf lnk/*')).deny).toContain('ferramentas do plugin')
  expect((await bash($, 'rm -rf conf/*')).deny).toContain('settings')
  expect((await bash($, 'cp x lnk/D-*.md')).deny).toContain('ferramentas do plugin')
  expect(await bash($, 'rm -rf build/*')).not.toHaveProperty('deny')
})

test('achado 15: cd dentro do comando passa pela guarda do mod', async ($, on) => {
  // A pasta da sessão é /p; o cd acontece dentro da própria chamada.
  await setup(on, { demands: [active()], files: { '/p/src/.keep': '' } })
  expect((await bash($, 'cd src && rm -rf ../demands')).deny).toContain('ferramentas do plugin')
  expect((await bash($, 'cd .claude && printf "{}" > settings.local.json')).deny).toContain('settings')
  expect((await bash($, 'cd /tmp && touch x')).deny).toContain('fora da pasta do projeto')
  expect((await bash($, '(cd /tmp); rm -rf demands')).deny).toContain('ferramentas do plugin')
  expect((await bash($, 'cd "$X" && touch y')).deny).toContain('não consegue saber')
  expect(await bash($, 'cd src && touch x')).not.toHaveProperty('deny')
})
