import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'

import { ID_REGEX, generateId } from '../lib/ids.mjs'
import { sha256Hex } from '../lib/hash.mjs'
import {
  SECTIONS, PLAN_SECTIONS, FormatError,
  newDemand, parseDemand, serializeDemand, readPlan, withPlan
} from '../lib/demand.mjs'
import { fullPlan, NOW } from './helpers.mjs'

const BODY = '---\n\n## Idea\n\nx\n\n## Questions and answers\n\n## Plan\n\n## Execution\n'

/** Completa um cabeçalho que termina em "..." com history e corpo. */
function fullText (text) {
  return text.replace(/\.\.\.$/, 'history:\n' + BODY)
}

/** Demanda válida serializada, com o id trocado. */
function withId (id) {
  return serializeDemand(base()).replace('"D-K3F9X2"', JSON.stringify(id))
}

function base () {
  return newDemand({ id: 'D-K3F9X2', title: 'Base', idea: 'Ideia', now: NOW, by: 'voce', machine: 'mac-a' })
}

test('generateId segue o formato e não repete em 10.000', () => {
  const ids = new Set(Array.from({ length: 10000 }, () => generateId()))
  assert.equal(ids.size, 10000)
  for (const id of ids) assert.match(id, ID_REGEX)
})

test('generateId usa o gerador recebido', () => {
  assert.equal(generateId(() => 0), 'D-000000')
  assert.equal(generateId(() => 0.999), 'D-ZZZZZZ')
})

test('ID_REGEX recusa letras fora do alfabeto Crockford', () => {
  assert.doesNotMatch('D-K3F9XI', ID_REGEX)
  assert.doesNotMatch('D-K3F9XU', ID_REGEX)
  assert.doesNotMatch('D-k3f9x2', ID_REGEX)
  assert.doesNotMatch('D-K3F9X', ID_REGEX)
})

test('sha256Hex bate com os vetores conhecidos', () => {
  assert.equal(sha256Hex('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
  assert.equal(sha256Hex(''), 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855')
  assert.equal(sha256Hex('ação'), sha256Hex('ação'))
})

test('sha256Hex cobre mais de um bloco e UTF-8', () => {
  assert.equal(
    sha256Hex('abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq'),
    '248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1'
  )
  const samples = ['a'.repeat(55), 'a'.repeat(56), 'a'.repeat(64), 'a'.repeat(1000), 'ação 🚀 日本']
  for (const s of samples) {
    assert.equal(sha256Hex(s), createHash('sha256').update(s, 'utf8').digest('hex'))
  }
})

test('escrever e ler devolve a mesma demanda', () => {
  const d = newDemand({ id: 'D-K3F9X2', title: 'Exportar "CSV"', idea: 'Linha 1\nLinha 2', now: NOW, by: 'voce', machine: 'mac-a' })
  assert.deepEqual(parseDemand(serializeDemand(d)), d)
  assert.equal(d.state, 'created')
  assert.equal(d.history[0].to, 'created')
  assert.equal(d.sections.Idea, 'Linha 1\nLinha 2')
  assert.deepEqual(Object.keys(d.sections), SECTIONS)
})

test('serializeDemand grava as chaves na ordem do desenho e as 4 seções', () => {
  const text = serializeDemand(base())
  const keys = text.split('\n---\n')[0].split('\n').slice(1)
    .filter(l => /^\w+:/.test(l)).map(l => l.split(':')[0])
  assert.deepEqual(keys, ['version', 'id', 'title', 'state', 'planning', 'awaiting', 'doing_by', 'approved_prompt', 'branch', 'pr', 'history'])
  for (const s of SECTIONS) assert.match(text, new RegExp(`^## ${s}$`, 'm'))
})

test('aceita valor sem aspas e comentário no fim da linha', () => {
  const text = '---\nversion: 1\nid: D-K3F9X2\ntitle: Exportar relatório\nstate: created   # comentário\n...'
  const d = parseDemand(fullText(text))
  assert.equal(d.title, 'Exportar relatório')
  assert.equal(d.id, 'D-K3F9X2')
  assert.equal(d.state, 'created')
  assert.equal(d.doing_by, null)
  assert.deepEqual(d.history, [])
})

test('cabeçalho ausente ou id inválido lança FormatError', () => {
  assert.throws(() => parseDemand('sem cabeçalho'), FormatError)
  assert.throws(() => parseDemand(withId('D-123')), FormatError)
})

test('estado desconhecido ou history quebrado lança FormatError', () => {
  assert.throws(() => parseDemand(serializeDemand(base()).replace('"created"', '"started"')), FormatError)
  assert.throws(() => parseDemand(serializeDemand(base()).replace(/\n {2}- \{.*\}/, '\n  - nao e json')), FormatError)
})

test('títulos de seção dentro de bloco de código não quebram o corpo', () => {
  const idea = 'Exemplo:\n```\n## Plan\n```\nfim'
  const d = newDemand({ id: 'D-K3F9X2', title: 'T', idea, now: NOW, by: 'voce', machine: 'mac-a' })
  assert.deepEqual(parseDemand(serializeDemand(d)), d)
})

test('withPlan e readPlan preservam as 8 partes', () => {
  const plan = fullPlan()
  assert.deepEqual(Object.keys(plan), Object.keys(PLAN_SECTIONS))
  assert.deepEqual(readPlan(withPlan(base(), plan)), plan)
  assert.equal(readPlan(base()), null)
})

test('o plano sobrevive a gravar e ler o arquivo', () => {
  const d = withPlan(base(), fullPlan())
  const back = parseDemand(serializeDemand(d))
  assert.deepEqual(back, d)
  assert.deepEqual(readPlan(back), fullPlan())
})

test('withPlan não altera a demanda recebida', () => {
  const d = base()
  withPlan(d, fullPlan())
  assert.equal(d.sections.Plan, '')
})
