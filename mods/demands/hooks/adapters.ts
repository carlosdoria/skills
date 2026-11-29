// Adaptadores entre a API $ do Claude Code e a lib pura: porta de arquivos,
// raiz do projeto e identidade desta máquina. O mod não tem Node: tudo por $.
import type { EngineInterface } from 'claude-code'
import { activeDemand, createStorage, resolvePath, type Demand, type FsPort, type Identity, type Storage } from './lib'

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

export type GitResult = { exitCode: number, stdout: string, stderr: string }

/** Roda um comando (git ou outro) numa pasta; falha ao iniciar vira exitCode -1. */
export async function git ($: EngineInterface, argv: string[], cwd: string): Promise<GitResult> {
  try {
    const { exitCode, stdout, stderr } = await $.process.run(argv, { cwd, timeoutMs: 120_000 })
    return { exitCode, stdout, stderr }
  } catch (err) {
    return { exitCode: -1, stdout: '', stderr: err instanceof Error ? err.message : String(err) }
  }
}

/** Branch atual da pasta; null fora do git ou com HEAD solto. */
export async function currentBranch ($: EngineInterface, dir: string): Promise<string | null> {
  const r = await git($, ['git', 'rev-parse', '--abbrev-ref', 'HEAD'], dir)
  const name = r.stdout.trim()
  return r.exitCode === 0 && name !== '' && name !== 'HEAD' ? name : null
}

/** Branches padrão: main, master e a do origin/HEAD. */
export async function defaultBranches ($: EngineInterface, dir: string): Promise<Set<string>> {
  const names = new Set(['main', 'master'])
  const r = await git($, ['git', 'symbolic-ref', '--short', 'refs/remotes/origin/HEAD'], dir)
  if (r.exitCode === 0 && r.stdout.trim() !== '') names.add(r.stdout.trim().replace(/^origin\//, ''))
  return names
}

/** Worktrees do repositório, por `git worktree list --porcelain`. */
export async function worktreeList ($: EngineInterface, dir: string): Promise<{ path: string, branch: string | null }[]> {
  const r = await git($, ['git', 'worktree', 'list', '--porcelain'], dir)
  if (r.exitCode !== 0) return []
  return r.stdout.split(/\n\s*\n/).map(block => ({
    path: (/^worktree (.+)$/m.exec(block)?.[1] ?? '').trim(),
    branch: /^branch refs\/heads\/(.+)$/m.exec(block)?.[1]?.trim() ?? null
  })).filter(w => w.path !== '')
}

/** Pasta da worktree com a branch; null se não há. */
export async function worktreeOf ($: EngineInterface, dir: string, branch: string): Promise<string | null> {
  return (await worktreeList($, dir)).find(w => w.branch === branch)?.path ?? null
}

/**
 * Pasta da worktree nova, irmã da pasta da sessão S: no padrão bare + worktree,
 * <pai de S>/<branch>; num repositório comum, <pai de S>/<nome de S>-<branch>
 * ("/" da branch trocada por "-").
 */
export async function worktreePathFor ($: EngineInterface, session: string, branch: string): Promise<string> {
  const slug = branch.replace(/\//g, '-')
  const parent = session.slice(0, session.lastIndexOf('/')) || '/'
  const common = (await git($, ['git', 'rev-parse', '--path-format=absolute', '--git-common-dir'], session)).stdout.trim()
  const bare = common !== '' && (await git($, ['git', 'rev-parse', '--is-bare-repository'], common)).stdout.trim() === 'true'
  const name = bare ? slug : `${session.slice(session.lastIndexOf('/') + 1)}-${slug}`
  return resolvePath(parent, name)
}

export type SessionWork = { active: Demand | null, workAreas: string[], protectedRoots: string[] }

/**
 * Demanda ativa desta sessão e onde ela pode trabalhar.
 * Sessão em S: Fazendo, mesma máquina e folder === raiz; área = S e a worktree
 * da branch da demanda. Sessão aberta em W: Fazendo, mesma máquina e branch da
 * demanda === branch atual da raiz; área = W, e demands/ de S também protegido.
 */
export async function sessionWork ($: EngineInterface, root: string, demands: Demand[], identity: Identity): Promise<SessionWork> {
  const inS = activeDemand(demands, identity)
  if (inS) {
    const w = inS.branch ? await worktreeOf($, root, inS.branch) : null
    return { active: inS, workAreas: w && w !== root ? [w] : [], protectedRoots: [] }
  }
  const branch = await currentBranch($, root)
  const inW = branch === null ? undefined : demands.find(d => d.state === 'doing' && d.doing_by?.machine === identity.machine && d.branch === branch)
  if (inW) return { active: inW, workAreas: [], protectedRoots: inW.doing_by ? [inW.doing_by.folder] : [] }
  return { active: null, workAreas: [], protectedRoots: [] }
}
