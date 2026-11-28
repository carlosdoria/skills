#!/usr/bin/env node
// Procura segredos e termos proibidos nos arquivos staged. Usado por .githooks/pre-commit.
//
//   node mods/demands/bin/check-sensitive.mjs --staged
//
// Sai com 0 quando não acha nada, com 1 quando acha (lista arquivo e regra) e com 2
// em erro de uso ou do git. Os termos proibidos vêm de ~/.config/skills/forbidden-terms.txt,
// se existir; essa lista fica fora do repositório, porque ela própria seria o vazamento.

import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { detectSensitive, parseTerms } from '../lib/sensitive.mjs'

const TERMS_FILE = join(homedir(), '.config', 'skills', 'forbidden-terms.txt')

function git(args, cwd) {
  return execFileSync('git', args, { cwd, maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] })
}

function readTerms() {
  if (!existsSync(TERMS_FILE)) return []
  return parseTerms(readFileSync(TERMS_FILE, 'utf8'))
}

function main(argv) {
  if (argv.length !== 1 || argv[0] !== '--staged') {
    process.stderr.write('uso: node mods/demands/bin/check-sensitive.mjs --staged\n')
    return 2
  }

  let root
  let files
  try {
    root = git(['rev-parse', '--show-toplevel']).toString('utf8').trim()
    files = git(['diff', '--cached', '--name-only', '--diff-filter=ACM', '-z'], root)
      .toString('utf8')
      .split('\0')
      .filter(Boolean)
  } catch (e) {
    process.stderr.write(`check-sensitive: o git falhou: ${e.stderr?.toString().trim() || e.message}\n`)
    return 2
  }

  const terms = readTerms()
  const problems = []
  for (const file of files) {
    let content
    try {
      content = git(['show', `:${file}`], root)
    } catch (e) {
      process.stderr.write(`check-sensitive: não consegui ler ${file} do índice: ${e.stderr?.toString().trim() || e.message}\n`)
      return 2
    }
    if (content.includes(0)) continue // binário
    for (const f of detectSensitive(content.toString('utf8'), terms))
      problems.push(`  ${file}: ${f.type === 'secret' ? 'segredo' : 'termo proibido'} [${f.rule}] ${f.excerpt}`)
  }

  if (problems.length === 0) return 0

  process.stderr.write(
    [
      'check-sensitive: commit barrado, há informação sensível nos arquivos staged:',
      ...problems,
      '',
      'Tire o dado do arquivo (segredo vai para variável de ambiente ou cofre; nome de',
      'empresa ou cliente não entra no repositório público). Segredo falso em teste ou',
      "documento: monte por concatenação, ex.: 'AKIA' + 'A'.repeat(16).",
      '',
    ].join('\n'),
  )
  return 1
}

process.exitCode = main(process.argv.slice(2))
