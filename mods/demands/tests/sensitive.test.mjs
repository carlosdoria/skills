import { test } from 'node:test'
import assert from 'node:assert/strict'
import { detectSensitive, parseTerms } from '../lib/sensitive.mjs'

// Segredos falsos montados por concatenação, para não dispararem o gitleaks nem o pre-commit.
const FAKE_AWS = 'AKIA' + 'A'.repeat(16)
const FAKE_SECRETS = {
  'aws-access-key': FAKE_AWS,
  'github-token': 'ghp_' + 'a'.repeat(36),
  'github-pat': 'github_' + 'pat_' + 'B'.repeat(30),
  'anthropic-key': 'sk-ant-' + 'b'.repeat(24),
  'openai-key': 'sk-' + 'c'.repeat(24),
  'slack-token': 'xox' + 'b-' + '1234567890',
  'google-api-key': 'AIza' + 'd'.repeat(35),
  'private-key': '-----BEGIN RSA ' + 'PRIVATE KEY-----',
  'generic-secret': 'api_key = "' + 'abcdefghijklmnop' + '"',
}

test('acha cada tipo de segredo', () => {
  for (const [rule, s] of Object.entries(FAKE_SECRETS)) {
    const found = detectSensitive(`x ${s} y`)
    assert.equal(found[0]?.type, 'secret', s)
    assert.equal(found[0]?.rule, rule, s)
  }
})

test('chave sk-ant- não é contada também como sk-', () => {
  assert.deepEqual(detectSensitive(FAKE_SECRETS['anthropic-key']).map(f => f.rule), ['anthropic-key'])
})

test('termo proibido por palavra inteira, sem diferenciar maiúsculas', () => {
  assert.equal(detectSensitive('Projeto da ACME', ['acme'])[0].type, 'term')
  assert.deepEqual(detectSensitive('acmeville', ['acme']), [])
  assert.deepEqual(detectSensitive('acme_x', ['acme']), [])
})

test('termo com acento e com ponto também é palavra inteira', () => {
  assert.equal(detectSensitive('fala com a Ação hoje', ['ação']).length, 1)
  assert.deepEqual(detectSensitive('reação', ['ação']), [])
  assert.equal(detectSensitive('ver acme.com.br', ['acme.com']).length, 1)
  assert.deepEqual(detectSensitive('acmexcom', ['acme.com']), [])
})

test('texto comum não acusa nada', () => {
  assert.deepEqual(detectSensitive('const token = obterToken()'), [])
  assert.deepEqual(detectSensitive('password: ""'), [])
  assert.deepEqual(detectSensitive(''), [])
})

test('sem lista de termos, só procura segredos', () => {
  assert.deepEqual(detectSensitive('Projeto da ACME'), [])
  assert.deepEqual(detectSensitive('Projeto da ACME', []), [])
})

test('parseTerms ignora vazias e comentários', () => {
  assert.deepEqual(parseTerms('# x\nacme\n\n beta \n'), ['acme', 'beta'])
  assert.deepEqual(parseTerms('acme\r\n  # comentário\r\ngama'), ['acme', 'gama'])
})

test('trecho vem mascarado', () => {
  assert.equal(detectSensitive(FAKE_AWS)[0].excerpt, 'AKIA…')
  assert.equal(detectSensitive('Projeto da ACME', ['acme'])[0].excerpt, 'ACME…')
})

test('acha todas as ocorrências', () => {
  const found = detectSensitive(`${FAKE_AWS}\n${FAKE_SECRETS['github-token']}\nACME`, ['acme'])
  assert.deepEqual(found.map(f => [f.type, f.rule]), [
    ['secret', 'aws-access-key'],
    ['secret', 'github-token'],
    ['term', 'forbidden-term'],
  ])
})
