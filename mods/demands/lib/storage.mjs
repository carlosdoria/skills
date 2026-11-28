// Única porta de leitura e gravação das demandas. Recebe uma porta de arquivos
// (FsPort) do mod ou do Node e não usa API do Node diretamente.

import { ID_REGEX, generateId } from './ids.mjs'
import { FormatError, newDemand, parseDemand, serializeDemand } from './demand.mjs'

/** @typedef {import('./demand.mjs').Demand} Demand */
/**
 * Porta de arquivos, sempre com caminhos absolutos. `list` devolve nomes de
 * arquivo (sem a pasta) e lista vazia quando a pasta não existe.
 * @typedef {{
 *   read(path: string): Promise<string>,
 *   write(path: string, text: string): Promise<void>,
 *   list(dir: string): Promise<string[]>,
 *   exists(path: string): Promise<boolean>
 * }} FsPort
 */
/** @typedef {{ version: number, autoApprove: boolean, dashboard: { port: number } } & Record<string, unknown>} Config */
/**
 * @typedef {{
 *   isEnabled(): Promise<boolean>,
 *   readConfig(): Promise<Config>,
 *   init(): Promise<boolean>,
 *   list(): Promise<{ demands: Demand[], errors: { file: string, error: string }[] }>,
 *   read(id: string): Promise<Demand>,
 *   write(d: Demand): Promise<void>,
 *   create(input: { title: string, idea: string, by: string, machine: string, now: string }): Promise<Demand>
 * }} Storage
 */

export const CONFIG_DEFAULTS = Object.freeze({
  version: 1,
  autoApprove: false,
  dashboard: Object.freeze({ port: 4777 })
})

const FILE_REGEX = /^D-.*\.md$/
const MAX_ID_ATTEMPTS = 100

const isObject = v => v !== null && typeof v === 'object' && !Array.isArray(v)

function checkId (id) {
  if (typeof id !== 'string' || !ID_REGEX.test(id)) throw new Error(`id inválido: ${JSON.stringify(id ?? null)}`)
}

function startedAt (d) {
  const t = Date.parse(d.history?.[0]?.at)
  return Number.isNaN(t) ? Infinity : t
}

/**
 * @param {{ root: string, fs: FsPort }} options
 * @returns {Storage}
 */
export function createStorage ({ root, fs }) {
  const base = String(root).replace(/\/+$/, '')
  const dir = `${base}/demands`
  const configPath = `${dir}/config.json`
  const demandPath = id => `${dir}/${id}.md`

  async function readFile (file, id) {
    const d = parseDemand(await fs.read(`${dir}/${file}`))
    if (d.id !== id) throw new FormatError(`o arquivo ${file} tem o id ${d.id}`)
    return d
  }

  const storage = {
    async isEnabled () {
      return fs.exists(configPath)
    },

    async readConfig () {
      let file = {}
      if (await fs.exists(configPath)) {
        try {
          file = JSON.parse(await fs.read(configPath))
        } catch (err) {
          throw new Error(`demands/config.json inválido: ${err.message}`)
        }
        if (!isObject(file)) throw new Error('demands/config.json inválido: deve ser um objeto')
      }
      return {
        ...CONFIG_DEFAULTS,
        ...file,
        dashboard: { ...CONFIG_DEFAULTS.dashboard, ...(isObject(file.dashboard) ? file.dashboard : {}) }
      }
    },

    async init () {
      if (await fs.exists(configPath)) return false
      await fs.write(configPath, JSON.stringify(CONFIG_DEFAULTS, null, 2) + '\n')
      return true
    },

    async list () {
      const demands = []
      const errors = []
      if (!(await fs.exists(dir))) return { demands, errors }
      const files = (await fs.list(dir)).filter(f => FILE_REGEX.test(f)).sort()
      for (const file of files) {
        const id = file.slice(0, -3)
        try {
          if (!ID_REGEX.test(id)) throw new FormatError(`nome de arquivo inválido: ${file}`)
          demands.push(await readFile(file, id))
        } catch (err) {
          if (!(err instanceof FormatError)) throw err
          errors.push({ file, error: err.message })
        }
      }
      demands.sort((a, b) => startedAt(a) - startedAt(b) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
      return { demands, errors }
    },

    async read (id) {
      checkId(id)
      if (!(await fs.exists(demandPath(id)))) throw new Error(`demanda ${id} não encontrada`)
      return readFile(`${id}.md`, id)
    },

    async write (d) {
      checkId(d?.id)
      const text = serializeDemand(d)
      parseDemand(text) // não grava o que não conseguiria ler de volta
      await fs.write(demandPath(d.id), text)
    },

    async create ({ title, idea, by, machine, now }) {
      for (let attempt = 0; attempt < MAX_ID_ATTEMPTS; attempt++) {
        const id = generateId()
        if (await fs.exists(demandPath(id))) continue
        const d = newDemand({ id, title, idea, now, by, machine })
        await storage.write(d)
        return d
      }
      throw new Error('não foi possível gerar um id livre para a demanda')
    }
  }
  return storage
}
