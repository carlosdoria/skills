// Reconhecimento de comandos de terminal só de leitura.
//
// Adaptado de scripts/lib/gateguard-readonly-shell.js do ECC
// (https://github.com/affaan-m/ECC, commit 4adeee6), sob a licença MIT abaixo.
// Mudanças: porte para ESM, só o dialeto Bash (sem PowerShell) e um divisor de
// segmentos próprio no lugar do quoteAwareSegments injetado no original. A
// triagem de caracteres e as regras por comando seguem as do original.
//
// MIT License
//
// Copyright (c) 2026 Affaan Mustafa
//
// Permission is hereby granted, free of charge, to any person obtaining a copy
// of this software and associated documentation files (the "Software"), to deal
// in the Software without restriction, including without limitation the rights
// to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
// copies of the Software, and to permit persons to whom the Software is
// furnished to do so, subject to the following conditions:
//
// The above copyright notice and this permission notice shall be included in all
// copies or substantial portions of the Software.
//
// THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
// IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
// FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
// AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
// LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
// OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
// SOFTWARE.

const MAX_COMMAND_CHARS = 4096

// --- triagem de caracteres ---

const UNQUOTED_REJECT = new Set(['\\', '`', '$', '<', '>', '(', ')', '{', '}'])
const DOUBLE_QUOTED_REJECT = new Set(['\\', '`', '$'])
const SINGLE_QUOTED_REJECT = new Set(['\\'])

function isPlainAscii(code) {
  return code === 0x09 || (code >= 0x20 && code < 0x7f)
}

function passesCharacterScreen(command) {
  let quote = null
  for (let index = 0; index < command.length; index++) {
    const ch = command[index]
    if (!isPlainAscii(ch.charCodeAt(0))) return false
    if (quote === "'") {
      if (SINGLE_QUOTED_REJECT.has(ch)) return false
      if (ch === "'") quote = null
      continue
    }
    if (quote === '"') {
      if (DOUBLE_QUOTED_REJECT.has(ch)) return false
      if (ch === '"') quote = null
      continue
    }
    if (ch === "'" || ch === '"') {
      quote = ch
      continue
    }
    if (UNQUOTED_REJECT.has(ch)) return false
    if (ch === '&') {
      if (command[index + 1] !== '&') return false
      index++
    }
  }
  return quote === null
}

// --- divisão em segmentos ---

// Divide em segmentos nos operadores fora de aspas (`&&`, `||`, `|`, `;`) e cada
// segmento em palavras, já sem as aspas. Só roda depois da triagem, que garante
// aspas fechadas, nenhuma barra invertida e `&` apenas em `&&`.
function quoteAwareSegments(command) {
  const segments = []
  let words = []
  let word = ''
  let inWord = false
  let quote = null

  const endWord = () => {
    if (inWord) words.push(word)
    word = ''
    inWord = false
  }
  const endSegment = () => {
    endWord()
    if (words.length > 0) segments.push(words)
    words = []
  }

  for (let index = 0; index < command.length; index++) {
    const ch = command[index]
    if (quote) {
      if (ch === quote) quote = null
      else word += ch
      continue
    }
    if (ch === "'" || ch === '"') {
      quote = ch
      inWord = true
      continue
    }
    if (ch === ' ' || ch === '\t') {
      endWord()
      continue
    }
    if (ch === ';' || ch === '|' || ch === '&') {
      if ((ch === '|' || ch === '&') && command[index + 1] === ch) index++
      endSegment()
      continue
    }
    word += ch
    inWord = true
  }
  endSegment()
  return segments
}

// --- regras por comando ---

const anyArgs = () => true
const noArg = pattern => args => !args.some(arg => pattern.test(arg))

const FIND_ACTIONS = /^-(exec|ok|delete|fprint|fls)/
const FD_EXEC = /^(--exec|-[^-]*[xX])/
const RG_EXEC = /^(--(pre|hostname-bin|search-zip)|-[^-]*z)/
const TREE_WRITE = /^(-[^-]*[oR]|--o)/

// --- git ---

const GIT_LOG_VALUE_FLAGS = /^--(max-count=\d+|since=.*|until=.*|author=.*|grep=.*|format=.*|pretty=.*|date=.*)$/
const GIT_DIFF_VALUE_FLAGS = /^(-U\d+|--unified=\d+)$/

const GIT_SUBCOMMANDS = new Map([
  ['status', { positional: true, flags: ['--short', '-s', '--branch', '-b', '--porcelain', '--porcelain=v1', '--porcelain=v2', '-uno', '-unormal', '-uall'] }],
  [
    'log',
    {
      positional: true,
      flags: ['--oneline', '--stat', '--name-only', '--name-status', '--graph', '--decorate', '--all', '-p', '--patch', '--no-color', '--reverse', '--first-parent', '--no-merges', '--merges', '--follow', '--abbrev-commit', '-n'],
      pattern: value => /^-\d+$/.test(value) || GIT_LOG_VALUE_FLAGS.test(value),
    },
  ],
  [
    'diff',
    {
      positional: true,
      flags: ['--name-only', '--name-status', '--cached', '--staged', '--stat', '--numstat', '--shortstat', '--no-color', '-w', '--ignore-all-space', '--word-diff', '--merge-base', '--check'],
      pattern: value => GIT_DIFF_VALUE_FLAGS.test(value),
    },
  ],
  [
    'show',
    {
      positional: true,
      flags: ['--stat', '--name-only', '--name-status', '--oneline', '--no-color', '-p', '--patch', '--no-patch', '-s'],
      pattern: value => /^--(format|pretty)=/.test(value),
    },
  ],
  ['ls-files', { positional: true, flags: ['--others', '-o', '--exclude-standard', '--cached', '-c', '--modified', '-m', '--deleted', '-d', '--stage', '-s'] }],
  ['rev-parse', { positional: true, flags: ['--abbrev-ref', '--show-toplevel', '--git-dir', '--short', '--verify', '--is-inside-work-tree', '--show-prefix', '--symbolic-full-name'] }],
  ['branch', { positional: false, flags: ['--show-current', '-a', '--all', '-r', '--remotes', '--list', '-v', '-vv', '--no-color'] }],
])

function isReadOnlyGit(args) {
  if (args.length === 0) return false
  const rule = GIT_SUBCOMMANDS.get(args[0])
  if (!rule) return false
  let pathspec = false
  for (const arg of args.slice(1)) {
    if (pathspec) continue
    if (arg === '--') {
      if (!rule.positional) return false
      pathspec = true
      continue
    }
    if (arg.startsWith('-')) {
      if (rule.flags.includes(arg) || (rule.pattern && rule.pattern(arg))) continue
      return false
    }
    if (!rule.positional) return false
  }
  return true
}

const COMMANDS = new Map([
  ['ls', anyArgs],
  ['pwd', anyArgs],
  ['cat', anyArgs],
  ['head', anyArgs],
  ['tail', anyArgs],
  ['wc', anyArgs],
  ['grep', anyArgs],
  ['rg', noArg(RG_EXEC)],
  ['find', noArg(FIND_ACTIONS)],
  ['fd', noArg(FD_EXEC)],
  ['tree', noArg(TREE_WRITE)],
  ['git', isReadOnlyGit],
])

// --- entrada ---

function isReadOnlySegment(words) {
  const [name, ...args] = words
  if (!name || /[=/\\*?[]/.test(name)) return false
  const rule = COMMANDS.get(name)
  if (!rule) return false
  return rule(args)
}

/**
 * Verdadeiro só quando todos os segmentos do comando Bash são leitura da lista
 * permitida. Na dúvida, falso.
 * @param {string} command
 * @returns {boolean}
 */
export function isReadOnly(command) {
  try {
    if (typeof command !== 'string' || command.length > MAX_COMMAND_CHARS) return false
    if (!passesCharacterScreen(command)) return false
    const segments = quoteAwareSegments(command)
    return segments.length > 0 && segments.every(isReadOnlySegment)
  } catch {
    return false
  }
}
