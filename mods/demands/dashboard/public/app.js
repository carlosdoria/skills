// Tela do dashboard de demandas. Fala só com o próprio servidor (127.0.0.1):
// GET /api/state e GET /api/events (SSE, evento "state").
// Alpine.js (vendor/alpine) cuida da reatividade, Shoelace (vendor/shoelace) dos
// componentes e marked (vendor/marked) do Markdown. Sem Shoelace ou marked a
// página continua funcionando, com elementos simples e o texto cru.

const COLUMNS = [
  { state: 'created', label: 'Criada' },
  { state: 'planned', label: 'Planejada' },
  { state: 'todo', label: 'To-do' },
  { state: 'doing', label: 'Fazendo' },
  { state: 'done', label: 'Concluída' }
]
const STATE_LABELS = Object.fromEntries(COLUMNS.map(c => [c.state, c.label]))

const SECTION_LABELS = [
  ['Idea', 'Ideia'],
  ['Questions and answers', 'Perguntas e respostas'],
  ['Plan', 'Plano'],
  ['Execution', 'Execução']
]
const PLAN_LABELS = {
  Overview: 'Visão geral',
  Requirements: 'Requisitos',
  'Acceptance criteria': 'Critérios de aceite',
  'Architecture changes': 'Mudanças de arquitetura',
  Steps: 'Passos',
  'Testing strategy': 'Estratégia de testes',
  'Risks and mitigations': 'Riscos e mitigações',
  'Execution prompt': 'Prompt de execução'
}

const EMPTY_STATE = { project: '', branch: null, autoApprove: false, updatedAt: null, demands: [], errors: [] }

// --- Shoelace ---------------------------------------------------------------
// Componentes carregados um a um (só os usados ficam em vendor/). O basePath
// aponta para a cópia local: nenhum asset é buscado fora deste servidor.
const SHOELACE = './vendor/shoelace'
async function loadShoelace () {
  try {
    const { setBasePath } = await import(`${SHOELACE}/utilities/base-path.js`)
    setBasePath(new URL(SHOELACE, import.meta.url).pathname)
    await Promise.all(['drawer', 'badge', 'alert'].map(name => import(`${SHOELACE}/components/${name}/${name}.js`)))
  } catch (err) {
    console.warn('Shoelace indisponível; usando elementos simples.', err)
  }
}
loadShoelace()

// Tema escuro do Shoelace acompanha o sistema.
const dark = window.matchMedia('(prefers-color-scheme: dark)')
const applyTheme = () => document.documentElement.classList.toggle('sl-theme-dark', dark.matches)
applyTheme()
dark.addEventListener('change', applyTheme)

// --- Markdown ---------------------------------------------------------------
const escapeHtml = text => String(text ?? '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#39;')

const isWebLink = href => /^https?:\/\//i.test(String(href ?? ''))

let markdownReady = false
function setupMarkdown () {
  if (markdownReady || !window.marked) return markdownReady
  window.marked.use({
    gfm: true,
    breaks: false,
    renderer: {
      // HTML escrito no Markdown aparece como texto, nunca como HTML.
      html ({ text }) { return escapeHtml(text) },
      // Links: só http(s) viram link (abrem em outra aba); o resto vira texto.
      link ({ href, text, tokens }) {
        const label = tokens ? this.parser.parseInline(tokens) : escapeHtml(text)
        if (!isWebLink(href)) return label
        return `<a href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer">${label}</a>`
      },
      // Imagens nunca são carregadas (seria uma requisição para fora).
      image ({ href, text }) {
        return `<span class="md-image">[imagem: ${escapeHtml(text || href)}]</span>`
      }
    }
  })
  markdownReady = true
  return true
}

function renderMarkdown (text) {
  const source = String(text ?? '')
  if (!setupMarkdown()) return `<pre class="raw">${escapeHtml(source)}</pre>`
  try {
    return window.marked.parse(source, { async: false })
  } catch {
    return `<pre class="raw">${escapeHtml(source)}</pre>`
  }
}

// Títulos das partes do plano ("### Overview") em português para quem lê.
function translatePlan (text) {
  return String(text ?? '').replace(/^### (.+?)\s*$/gm, (line, title) => PLAN_LABELS[title] ? `### ${PLAN_LABELS[title]}` : line)
}

// --- Datas ------------------------------------------------------------------
const timeFmt = new Intl.DateTimeFormat('pt-BR', { hour: '2-digit', minute: '2-digit', second: '2-digit' })
const dateTimeFmt = new Intl.DateTimeFormat('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' })
const fmt = (f, at) => {
  const d = new Date(at)
  return Number.isNaN(d.getTime()) ? String(at ?? '') : f.format(d)
}

// --- Componente Alpine ------------------------------------------------------
document.addEventListener('alpine:init', () => {
  window.Alpine.data('dashboard', () => ({
    columns: COLUMNS,
    state: { ...EMPTY_STATE },
    loaded: false,
    loadError: '',
    connected: false,
    selectedId: null,
    source: null,
    retryMs: 1000,

    init () {
      this.connect()
    },

    // EventSource reconecta sozinho em queda de rede; se o servidor fechar de
    // vez (readyState CLOSED), reabrimos com espera crescente até 15 s.
    connect () {
      this.source?.close()
      const es = new EventSource('/api/events')
      this.source = es
      es.addEventListener('open', () => {
        this.connected = true
        this.retryMs = 1000
        this.refresh() // pega o que mudou enquanto estava desconectado
      })
      es.addEventListener('state', ev => {
        try {
          this.apply(JSON.parse(ev.data))
        } catch (err) {
          console.warn('evento state inválido', err)
        }
      })
      es.addEventListener('error', () => {
        this.connected = false
        if (es.readyState === EventSource.CLOSED) {
          es.close()
          setTimeout(() => this.connect(), this.retryMs)
          this.retryMs = Math.min(this.retryMs * 2, 15000)
        }
      })
    },

    async refresh () {
      try {
        const res = await fetch('/api/state', { cache: 'no-store' })
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        this.apply(await res.json())
      } catch (err) {
        if (!this.loaded) this.loadError = `Não foi possível ler o estado: ${err.message}`
      }
    },

    apply (next) {
      this.state = { ...EMPTY_STATE, ...next, demands: next.demands ?? [], errors: next.errors ?? [] }
      this.loaded = true
      this.loadError = ''
    },

    byState (state) {
      return this.state.demands.filter(d => d.state === state)
    },

    get selected () {
      return this.state.demands.find(d => d.id === this.selectedId) ?? null
    },

    get timeline () {
      const events = []
      for (const d of this.state.demands) {
        ;(d.history ?? []).forEach((ev, i) => events.push({ ...ev, id: d.id, title: d.title, key: `${d.id}:${i}`, t: Date.parse(ev.at) }))
      }
      return events.sort((a, b) => (Number.isNaN(b.t) ? -Infinity : b.t) - (Number.isNaN(a.t) ? -Infinity : a.t) || (a.key < b.key ? 1 : -1))
    },

    open (id) {
      this.selectedId = id
      const drawer = this.$refs.drawer
      if (typeof drawer.show === 'function') drawer.show()
      else drawer.setAttribute('open', '')
    },

    sectionsOf (d) {
      return SECTION_LABELS
        .map(([key, label]) => ({ key, label, text: key === 'Plan' ? translatePlan(d.sections?.[key]) : d.sections?.[key] }))
        .filter(s => String(s.text ?? '').trim() !== '')
    },

    stateLabel: state => STATE_LABELS[state] ?? state,
    doingText: d => d.doing_by ? `em Fazendo por ${d.doing_by.who} em ${d.doing_by.machine}` : '',
    moveText (ev) {
      const to = STATE_LABELS[ev.to] ?? ev.to
      return ev.from ? `${STATE_LABELS[ev.from] ?? ev.from} → ${to}` : `criada (${to})`
    },
    whoText (ev) {
      const approval = { true: 'aprovado por você', auto: 'aprovado no modo automático', false: 'recusado' }[String(ev.approved)]
      return [ev.by && `por ${ev.by}`, ev.machine && `em ${ev.machine}`, approval].filter(Boolean).join(' · ')
    },
    formatTime: at => fmt(timeFmt, at),
    formatDateTime: at => fmt(dateTimeFmt, at),
    isWebLink,
    renderMarkdown
  }))
})
