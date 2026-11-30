import { test, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { ID_REGEX } from '../lib/ids.mjs'
import { FormatError, newDemand, serializeDemand } from '../lib/demand.mjs'
import { CONFIG_DEFAULTS, createStorage } from '../lib/storage.mjs'
import { fsNode } from '../lib/fs-node.mjs'
import { memoryFs, NOW } from './helpers.mjs'

const AGORA = NOW
let tmp

beforeEach(async () => { tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'demands-')) })
afterEach(async () => { await fs.rm(tmp, { recursive: true, force: true }) })

const store = () => createStorage({ root: tmp, fs: fsNode })

async function writeConfig (root, config) {
  await fs.mkdir(path.join(root, 'demands'), { recursive: true })
  await fs.writeFile(path.join(root, 'demands', 'config.json'), JSON.stringify(config))
}

function demandFile (id, at, title = 'T') {
  return serializeDemand(newDemand({ id, title, idea: 'x', now: at, by: 'voce', machine: 'mac-a' }))
}

test('sem config, isEnabled é false; init cria o padrão uma vez', async () => {
  const a = createStorage({ root: tmp, fs: fsNode })
  assert.equal(await a.isEnabled(), false)
  assert.equal(await a.init(), true)
  assert.equal(await a.init(), false)
  assert.equal(await a.isEnabled(), true)
  assert.deepEqual(await a.readConfig(), CONFIG_DEFAULTS)
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(tmp, 'demands', 'config.json'), 'utf8')), CONFIG_DEFAULTS)
})

test('CONFIG_DEFAULTS em inglês', () => {
  assert.deepEqual(CONFIG_DEFAULTS, { version: 1, autoApprove: false, dashboard: { port: 4777 } })
})

test('config parcial é mesclado sobre o padrão', async () => {
  await writeConfig(tmp, { autoApprove: true })
  assert.deepEqual(await store().readConfig(), { ...CONFIG_DEFAULTS, autoApprove: true })
  await writeConfig(tmp, { dashboard: { port: 5000 } })
  assert.deepEqual(await store().readConfig(), { ...CONFIG_DEFAULTS, dashboard: { port: 5000 } })
})

test('readConfig sem arquivo devolve o padrão; JSON quebrado lança', async () => {
  assert.deepEqual(await store().readConfig(), CONFIG_DEFAULTS)
  await fs.mkdir(path.join(tmp, 'demands'), { recursive: true })
  await fs.writeFile(path.join(tmp, 'demands', 'config.json'), '{ quebrado')
  await assert.rejects(store().readConfig(), /config\.json/)
})

test('criar, listar e ler', async () => {
  const d = await store().create({ title: 'A', idea: 'x', by: 'voce', machine: 'mac-a', now: AGORA })
  assert.match(d.id, ID_REGEX)
  assert.deepEqual((await store().list()).demands.map(x => x.id), [d.id])
  assert.deepEqual(await store().read(d.id), d)
})

test('list sem a pasta demands devolve listas vazias', async () => {
  assert.deepEqual(await store().list(), { demands: [], errors: [] })
})

test('list ordena pela data do primeiro evento do histórico', async () => {
  await store().init()
  const dir = path.join(tmp, 'demands')
  await fs.writeFile(path.join(dir, 'D-BBBBBB.md'), demandFile('D-BBBBBB', '2026-11-28T12:00:00-03:00'))
  await fs.writeFile(path.join(dir, 'D-AAAAAA.md'), demandFile('D-AAAAAA', '2026-11-28T11:00:00-03:00'))
  await fs.writeFile(path.join(dir, 'D-CCCCCC.md'), demandFile('D-CCCCCC', '2026-11-27T09:00:00-03:00'))
  await fs.writeFile(path.join(dir, 'notas.md'), 'não é demanda')
  const { demands, errors } = await store().list()
  assert.deepEqual(demands.map(d => d.id), ['D-CCCCCC', 'D-AAAAAA', 'D-BBBBBB'])
  assert.deepEqual(errors, [])
})

test('arquivo com cabeçalho quebrado vai para erros, sem lançar', async () => {
  await store().init()
  await fs.writeFile(path.join(tmp, 'demands', 'D-ZZZZZZ.md'), 'lixo')
  const { demands, errors } = await store().list()
  assert.equal(errors[0].file, 'D-ZZZZZZ.md')
  assert.equal(typeof errors[0].error, 'string')
  assert.ok(Array.isArray(demands))
})

test('id do cabeçalho diferente do nome do arquivo é erro', async () => {
  await store().init()
  await fs.writeFile(path.join(tmp, 'demands', 'D-AAAAAA.md'), demandFile('D-BBBBBB', AGORA))
  const { demands, errors } = await store().list()
  assert.deepEqual(demands, [])
  assert.equal(errors[0].file, 'D-AAAAAA.md')
  await assert.rejects(store().read('D-AAAAAA'), FormatError)
})

test('id inválido é recusado antes de montar caminho', async () => {
  await assert.rejects(store().read('../config'), /id inválido/)
  const d = newDemand({ id: 'D-K3F9X2', title: 'T', idea: 'x', now: AGORA, by: 'voce', machine: 'mac-a' })
  await assert.rejects(store().write({ ...d, id: '../../etc/x' }), /id inválido/)
})

test('read de demanda inexistente lança', async () => {
  await assert.rejects(store().read('D-AAAAAA'), /não encontrada/)
})

test('write grava e read devolve igual; demanda inválida não é gravada', async () => {
  const d = newDemand({ id: 'D-K3F9X2', title: 'T', idea: 'x', now: AGORA, by: 'voce', machine: 'mac-a' })
  await store().write(d)
  assert.deepEqual(await store().read('D-K3F9X2'), d)
  await assert.rejects(store().write({ ...d, state: 'started' }), FormatError)
  assert.equal((await store().read('D-K3F9X2')).state, 'created')
})

test('create não reaproveita id que já existe na pasta', async () => {
  const mem = memoryFs()
  const original = mem.exists.bind(mem)
  let collisions = 0
  mem.exists = async p => {
    if (/\/D-[^/]+\.md$/.test(p) && collisions < 3) { collisions++; return true }
    return original(p)
  }
  const s = createStorage({ root: '/projeto', fs: mem })
  const d = await s.create({ title: 'A', idea: 'x', by: 'voce', machine: 'mac-a', now: AGORA })
  assert.equal(collisions, 3)
  assert.ok(mem.files.has(`/projeto/demands/${d.id}.md`))
})

test('funciona com a porta em memória e raiz com barra no fim', async () => {
  const mem = memoryFs()
  const s = createStorage({ root: '/projeto/', fs: mem })
  assert.equal(await s.init(), true)
  assert.ok(mem.files.has('/projeto/demands/config.json'))
  const d = await s.create({ title: 'A', idea: 'x', by: 'voce', machine: 'mac-a', now: AGORA })
  assert.deepEqual((await s.list()).demands, [d])
})

test('fsNode: write cria pastas, list de pasta ausente é vazio, exists', async () => {
  const file = path.join(tmp, 'a', 'b', 'c.txt')
  assert.equal(await fsNode.exists(file), false)
  await fsNode.write(file, 'oi')
  assert.equal(await fsNode.read(file), 'oi')
  assert.equal(await fsNode.exists(file), true)
  assert.deepEqual(await fsNode.list(path.join(tmp, 'a', 'b')), ['c.txt'])
  assert.deepEqual(await fsNode.list(path.join(tmp, 'nada')), [])
  await fsNode.write(file, 'de novo')
  assert.equal(await fsNode.read(file), 'de novo')
  assert.deepEqual(await fsNode.list(path.join(tmp, 'a', 'b')), ['c.txt'])
})
