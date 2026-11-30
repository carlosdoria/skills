// Detector de informação sensível: segredos e termos proibidos.
// Usado pelo pre-commit (bin/check-sensitive.mjs) e pela trava do mod.
// JavaScript puro, sem API do Node.

/**
 * @typedef {{ type: 'secret' | 'term', rule: string, excerpt: string }} Finding
 * `excerpt` vem mascarado: os 4 primeiros caracteres e `…`.
 */

const BEFORE = '(?<![A-Za-z0-9_-])'

/** Regras de segredo, na ordem em que aparecem no relatório quando começam no mesmo ponto. */
const SECRET_RULES = [
  { rule: 'aws-access-key', re: new RegExp(`${BEFORE}AKIA[0-9A-Z]{16}(?![0-9A-Z])`, 'g') },
  { rule: 'github-token', re: new RegExp(`${BEFORE}gh[pousr]_[A-Za-z0-9]{36,}`, 'g') },
  { rule: 'github-pat', re: new RegExp(`${BEFORE}github_pat_[A-Za-z0-9_]{22,}`, 'g') },
  { rule: 'anthropic-key', re: new RegExp(`${BEFORE}sk-ant-[A-Za-z0-9_-]{20,}`, 'g') },
  { rule: 'openai-key', re: new RegExp(`${BEFORE}sk-(?!ant-)[A-Za-z0-9_-]{20,}`, 'g') },
  { rule: 'slack-token', re: new RegExp(`${BEFORE}xox[baprs]-[A-Za-z0-9-]{10,}`, 'g') },
  { rule: 'google-api-key', re: new RegExp(`${BEFORE}AIza[0-9A-Za-z_-]{35}`, 'g') },
  { rule: 'private-key', re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/g },
  { rule: 'generic-secret', re: /(api[_-]?key|secret|token|password)\s*[:=]\s*['"][^'"\s]{12,}['"]/gi },
]

function mask(text) {
  return text.slice(0, 4) + '…'
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * Procura segredos e, se vierem, termos proibidos (sem diferenciar maiúsculas,
 * por palavra inteira). Devolve os achados na ordem em que aparecem no texto.
 * @param {string} text
 * @param {string[]} [terms]
 * @returns {Finding[]}
 */
export function detectSensitive(text, terms = []) {
  if (typeof text !== 'string' || text === '') return []
  /** @type {{ index: number, order: number, finding: Finding }[]} */
  const hits = []
  SECRET_RULES.forEach(({ rule, re }, order) => {
    for (const m of text.matchAll(re))
      hits.push({ index: m.index, order, finding: { type: 'secret', rule, excerpt: mask(m[0]) } })
  })
  const cleanTerms = (terms || []).map(t => String(t).trim()).filter(Boolean)
  cleanTerms.forEach((term, i) => {
    const re = new RegExp(`(?<![\\p{L}\\p{N}_])${escapeRegExp(term)}(?![\\p{L}\\p{N}_])`, 'giu')
    for (const m of text.matchAll(re))
      hits.push({ index: m.index, order: SECRET_RULES.length + i, finding: { type: 'term', rule: 'forbidden-term', excerpt: mask(m[0]) } })
  })
  hits.sort((a, b) => a.index - b.index || a.order - b.order)
  return hits.map(h => h.finding)
}

/**
 * Lê a lista de termos proibidos: um por linha; ignora linhas vazias e as que
 * começam com `#`.
 * @param {string} text
 * @returns {string[]}
 */
export function parseTerms(text) {
  return String(text ?? '')
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(line => line !== '' && !line.startsWith('#'))
}
