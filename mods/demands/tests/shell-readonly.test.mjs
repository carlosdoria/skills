import { test } from 'node:test'
import assert from 'node:assert/strict'
import { isReadOnly } from '../lib/shell-readonly.mjs'

const READS = [
  'ls -la',
  'cat README.md',
  'git status',
  'git diff --stat',
  'git log --oneline -5',
  'grep -rn foo src',
  'pwd',
  'cat a.txt | grep x | wc -l',
  'git status && git diff --cached',
  'grep "a && rm b" src',
  "grep 'x > y' f",
  'find . -name "*.md"',
  'git rev-parse --show-toplevel',
]

const WRITES = [
  'echo x > a.txt',
  'sed -i s/a/b/ f',
  'rm -rf dist',
  'git commit -m x',
  'git push',
  'find . -delete',
  'npm install',
  'node -e "1"',
  'cat a && rm b',
  'ls $(rm x)',
  'cat a; rm b',
  'cat a || rm b',
  'cat a | sh',
  'ls & rm x',
  'ls `rm x`',
  'FOO=1 ls',
  '/bin/rm x',
  'find . -exec rm {} ;',
  'git -C outra status',
  'git log --output=x',
  'git branch novo',
  'rg --pre sh foo',
  'tree -o saida.txt',
  'cat "aberto',
  'cat a\nrm b',
  '',
]

for (const c of READS)
  test(`lê: ${c}`, () => assert.equal(isReadOnly(c), true))

for (const c of WRITES)
  test(`grava ou executa: ${JSON.stringify(c)}`, () => assert.equal(isReadOnly(c), false))

test('comando que não é texto ou é longo demais não é só de leitura', () => {
  assert.equal(isReadOnly(undefined), false)
  assert.equal(isReadOnly(42), false)
  assert.equal(isReadOnly('ls ' + 'a'.repeat(5000)), false)
})
