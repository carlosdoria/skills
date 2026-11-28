// Porta de arquivos (FsPort) para Node: usada pelo dashboard e pelos testes.
// É o único módulo de lib/ que importa API do Node.

import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { randomBytes } from 'node:crypto'

/** @type {import('./storage.mjs').FsPort} */
export const fsNode = {
  async read (path) {
    return readFile(path, 'utf8')
  },

  // Grava num arquivo temporário da mesma pasta e renomeia: quem observa a pasta
  // (o dashboard) nunca lê um arquivo pela metade.
  async write (path, text) {
    const dir = dirname(path)
    await mkdir(dir, { recursive: true })
    const tmp = join(dir, `.${basename(path)}.${randomBytes(6).toString('hex')}.tmp`)
    try {
      await writeFile(tmp, String(text), 'utf8')
      await rename(tmp, path)
    } catch (err) {
      await rm(tmp, { force: true })
      throw err
    }
  },

  async list (dir) {
    try {
      return await readdir(dir)
    } catch (err) {
      if (err.code === 'ENOENT' || err.code === 'ENOTDIR') return []
      throw err
    }
  },

  async exists (path) {
    try {
      await stat(path)
      return true
    } catch (err) {
      if (err.code === 'ENOENT' || err.code === 'ENOTDIR') return false
      throw err
    }
  }
}
