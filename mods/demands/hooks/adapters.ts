// Adaptadores entre a API $ do Claude Code e a lib pura: porta de arquivos,
// raiz do projeto e identidade desta máquina. O mod não tem Node: tudo por $.
import type { EngineInterface } from 'claude-code'
import { createStorage, resolvePath, type FsPort, type Identity, type Storage } from './lib'

export const UNKNOWN_WHO = 'desconhecido'

/** Porta de arquivos do armazenamento sobre $.fs (caminhos absolutos). */
export function fsFromMod ($: EngineInterface): FsPort {
  return {
    read: path => $.fs.read(path),
    write: (path, text) => $.fs.write(path, text),
    list: async dir => (await $.fs.list(dir)).filter(entry => entry.kind === 'file').map(entry => entry.name),
    exists: path => $.fs.exists(path)
  }
}

async function run ($: EngineInterface, argv: string[], cwd: string): Promise<string | null> {
  try {
    const { exitCode, stdout } = await $.process.run(argv, { cwd, timeoutMs: 10_000 })
    const out = stdout.trim()
    return exitCode === 0 && out !== '' ? out : null
  } catch {
    return null
  }
}

/**
 * Raiz do projeto: o toplevel do git da raiz da sessão ($.session.root), que
 * não acompanha o cd do shell; fora do git, a própria raiz da sessão.
 */
export async function projectRoot ($: EngineInterface): Promise<string> {
  const base = await $.session.root()
  return (await run($, ['git', 'rev-parse', '--show-toplevel'], base)) ?? base
}

/**
 * Quem, máquina e pasta. `who` vem de `git config user.name`, e é "desconhecido"
 * fora de um repositório git ou sem nome configurado. Sem `hostname`, lança:
 * sem máquina não dá para saber se a demanda em Fazendo é desta máquina.
 */
export async function localIdentity ($: EngineInterface, root: string): Promise<Identity> {
  const inRepo = (await run($, ['git', 'rev-parse', '--show-toplevel'], root)) !== null
  const who = inRepo ? (await run($, ['git', 'config', 'user.name'], root)) ?? UNKNOWN_WHO : UNKNOWN_WHO
  const machine = await run($, ['hostname', '-s'], root)
  if (machine === null) throw new Error('não foi possível ler o nome desta máquina (hostname -s)')
  return { who, machine, folder: root }
}

/**
 * Se demands/config.json tem mudança fora do HEAD (alterado ou não rastreado).
 * Fora de um repositório git não há com o que comparar: devolve false.
 */
export async function configChangedOutsidePlugin ($: EngineInterface, root: string): Promise<boolean> {
  const file = 'demands/config.json'
  const tracked = await $.process.run(['git', 'ls-files', '--error-unmatch', file], { cwd: root, timeoutMs: 10_000 })
  if (tracked.exitCode !== 0) return !/not a git repository/i.test(tracked.stderr)
  const diff = await $.process.run(['git', 'diff', '--quiet', 'HEAD', '--', file], { cwd: root, timeoutMs: 10_000 })
  return diff.exitCode !== 0
}

/**
 * Caminho real: segue os links simbólicos da parte que já existe (o arquivo
 * ou a pasta mais funda que existe) e acrescenta o resto. Null quando o
 * engine não diz onde o caminho cai: quem chama nega.
 */
export async function realOf ($: EngineInterface, path: string): Promise<string | null> {
  let existing = resolvePath('/', path)
  const rest: string[] = []
  while (existing !== '/' && !(await $.fs.exists(existing))) {
    rest.unshift(existing.slice(existing.lastIndexOf('/') + 1))
    existing = existing.slice(0, existing.lastIndexOf('/')) || '/'
  }
  const { realPath } = await $.fs.stat(existing, { resolve: true })
  if (!realPath) return null
  return resolvePath(realPath, rest.join('/'))
}

/** Armazenamento das demandas na raiz do projeto atual. */
export async function projectStore ($: EngineInterface): Promise<{ root: string, store: Storage }> {
  const root = await projectRoot($)
  return { root, store: createStorage({ root, fs: fsFromMod($) }) }
}
