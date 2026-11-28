// IDs das demandas: "D-" mais 6 caracteres do alfabeto Crockford maiúsculo.
// Sem dependências e sem API do Node: usa crypto.getRandomValues global quando existe.

const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'
const LENGTH = 6
const MAX_ATTEMPTS = 100

export const ID_REGEX = /^D-[0-9A-HJKMNP-TV-Z]{6}$/

// IDs já devolvidos neste processo. Com 32^6 combinações, 10.000 IDs sorteados
// têm cerca de 4,7% de chance de repetir algum; guardar os emitidos garante que
// o mesmo processo nunca devolva um ID duas vezes. A checagem contra os arquivos
// existentes continua sendo do armazenamento.
const issued = new Set()

/** @returns {number[]} índices de 0 a 31 */
function randomIndexes (random) {
  if (typeof random === 'function') {
    return Array.from({ length: LENGTH }, () => Math.min(ALPHABET.length - 1, Math.floor(random() * ALPHABET.length)))
  }
  const cryptoObj = globalThis.crypto
  if (cryptoObj && typeof cryptoObj.getRandomValues === 'function') {
    // 256 é múltiplo de 32: o "& 31" não introduz viés.
    return Array.from(cryptoObj.getRandomValues(new Uint8Array(LENGTH)), b => b & 31)
  }
  return randomIndexes(Math.random)
}

/**
 * Gera um id de demanda. Com `random` (que devolve um número em [0, 1)), usa esse
 * gerador; sem ele, usa crypto.getRandomValues e, na falta dele, Math.random.
 * @param {() => number} [random]
 * @returns {string}
 */
export function generateId (random) {
  let id = ''
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    id = 'D-' + randomIndexes(random).map(i => ALPHABET[i]).join('')
    if (!issued.has(id)) break
  }
  issued.add(id)
  return id
}
