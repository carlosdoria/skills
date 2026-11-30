# demands

Mod do Claude Code que só deixa o agente alterar um projeto a partir de uma
demanda registrada, com o plano pronto antes de qualquer alteração e a sua
aprovação em cada etapa. As demandas ficam em arquivos Markdown dentro do
próprio projeto, versionados no git junto com o código, e um dashboard local
mostra o quadro ao vivo.

O desenho completo está em
[`docs/demands/2026-11-28-demands-plugin-design.md`](../../docs/demands/2026-11-28-demands-plugin-design.md).

## Instalação

Uma vez por Mac:

1. Acrescente `~/repos/labs/skills/main/mods/demands` ao
   `CLAUDE_CODE_PLUGIN_DIRS` no `~/.claude/settings.json` (ver o
   [README da raiz](../../README.md#instalação)) e abra uma nova sessão.
2. No clone do `skills`, ligue o pre-commit: `git config core.hooksPath .githooks`.
3. Crie `~/.config/skills/forbidden-terms.txt` com os termos que nunca podem
   ir para o repositório público (um por linha; `#` começa comentário).

Em cada projeto: `/demands-init`. O plugin só age em projetos com
`demands/config.json`; nos outros, não faz nada.

## Ciclo

**Criada → Planejada → To-do → Fazendo → Concluída**, movido só pelas
ferramentas do plugin. Cada mudança de estado valida, notifica o Mac, pede a
sua aprovação num diálogo que o agente não consegue responder e grava uma
linha no histórico da demanda.

| Passo | Quem dispara | Aprovação |
|---|---|---|
| Criar (→ Criada) | Você (`/demands-new`) ou o agente | Não pede |
| Começar a planejar | Agente (`plan`) | "Vou planejar a D-… com o planejador" |
| Criada → Planejada | Planejador, ao salvar o plano | Coberto pela anterior |
| Planejada → To-do → Fazendo | Agente (`execute`) | "Aprovar e executar", "Só aprovar (To-do)" ou "Recusar" (volta para Criada, com comentário) |
| Fazendo → Concluída | Agente (`complete`), com o PR aberto | Você aprova |
| Pausar (Fazendo → To-do) | Agente (`pause`) | Você aprova |

Ao aprovar, o plugin guarda o hash do **Prompt de execução**. Se o texto mudar
depois, a execução é recusada até nova aprovação. O resto da demanda é dado,
não instrução.

### Execução numa worktree

`execute` recebe a branch da entrega e cria uma worktree nova a partir do HEAD
da pasta da sessão, irmã dela: no padrão bare + worktree,
`<pai da sessão>/<branch>`; num repositório comum,
`<pai da sessão>/<nome da sessão>-<branch>` (com `/` trocado por `-`). A
demanda fica em Fazendo nas duas cópias, e o agente trabalha na worktree.

`complete` grava a demanda Concluída na worktree, commita só o arquivo da
demanda, envia para o PR e devolve a cópia da pasta da sessão ao HEAD: a
branch padrão continua mostrando To-do até o merge, e o merge leva a demanda
concluída sem outro commit. Se o envio falhar, chamar `complete` de novo
retoma a conclusão. Uma demanda pausada retoma na worktree e na branch que já
tem.

## Travas

Valem no agente principal e nos subagentes. Se a trava falhar, ela nega.
"Demanda ativa" é uma demanda em Fazendo por esta máquina, nesta pasta ou na
worktree da branch dela.

| Situação | O agente tenta | Resultado |
|---|---|---|
| Sem demanda ativa | Editar ou criar arquivo (Edit, Write, MultiEdit, NotebookEdit) | Negado, com a instrução de seguir por `/demands-next` |
| Sem demanda ativa | Comando de terminal | Só passa se for de leitura (`ls`, `cat`, `grep`, `git status`, `git diff`...) |
| Sem demanda ativa | `git commit` ou `git push` | Negado |
| Sempre | Gravar em `demands/` por editor ou terminal | Negado: só pelas ferramentas |
| Sempre | Mudar `demands/config.json` | Negado: só você edita, e as ferramentas recusam um config que não esteja commitado |
| Sempre | Mexer na pasta do plugin ou no `~/.claude/settings.json` | Negado |
| Sempre | Gravar segredo ou termo proibido no repositório do `skills` | Negado, em qualquer projeto |
| Com demanda ativa | Editar, rodar comandos, commitar e fazer push | Liberado; as permissões normais do Claude Code continuam valendo |

O planejador (`demands:planner`) é sempre só leitura. Caminhos com link
simbólico são seguidos até o destino real; se não der para saber onde caem, a
trava nega. Suas edições manuais continuam livres.

## Comandos

O engine de mods não aceita `:` no nome, por isso os comandos usam hífen.

| Comando | O que faz |
|---|---|
| `/demands-init` | Liga o plugin no projeto atual: cria `demands/config.json`, depois de confirmar com você. Commite o arquivo antes de usar as ferramentas. |
| `/demands-new <ideia>` | Cria uma demanda em Criada; a primeira linha vira o título. |
| `/demands-next` | O agente pega a próxima: continua a que está em Fazendo aqui, senão executa a primeira em To-do, senão planeja a Criada mais antiga. |
| `/demands-status` | Resumo por estado, a demanda em Fazendo aqui, o modo de aprovação e o link do dashboard. |
| `/demands-dashboard` | Sobe o dashboard e abre o navegador. |

## Ferramentas do agente

Aparecem como `mcp__demands__<nome>`.

| Ferramenta | O que faz |
|---|---|
| `list` | Lista as demandas com estado, branch e o Prompt de execução, e os arquivos com erro. |
| `create` | Cria uma demanda em Criada, sem aprovação. |
| `plan` | Pede aprovação para planejar e marca `planning: true`. |
| `ask` | Notifica o Mac, pergunta no chat (2 a 4 opções, ou resposta livre) e grava pergunta e resposta na demanda. |
| `save_plan` | Valida as 8 partes do plano, inclusive o Prompt de execução, e move para Planejada. |
| `execute` | Pede aprovação do plano e da execução, guarda o hash do prompt, move para To-do e Fazendo e cria a worktree. |
| `complete` | Com o PR aberto e a verificação passando, pede aprovação, move para Concluída e envia a demanda para o PR. |
| `pause` | Pede aprovação e volta de Fazendo para To-do; a worktree fica. |

O plano segue `templates/execution-prompt.md`: objetivo, contexto, passos,
critérios de aceite, verificação, o que não fazer e a entrega (branch,
commits, PR).

## Configuração

`demands/config.json`, criado pelo `/demands-init` e editado só por você:

```json
{ "version": 1, "autoApprove": false, "dashboard": { "port": 4777 } }
```

Com `"autoApprove": true`, as transições acontecem sem perguntar, mas as
validações continuam. As ferramentas que mudam estado só aceitam o config
commitado: com ele fora do git ou diferente do HEAD, elas recusam até você
commitar a mudança. Assim um agente não liga o modo automático à sua revelia.

## Dashboard

`dashboard/server.mjs`, Node 18 ou mais novo, sem dependências npm, ouvindo só
em `127.0.0.1`. Lê `demands/*.md` do checkout atual e atualiza a página ao vivo
por Server-Sent Events. Mostra o quadro com as 5 colunas, os selos "aguardando
você", "planejando" e "modo automático", o detalhe de cada demanda (plano,
perguntas, histórico, PR), a linha do tempo dos eventos e os arquivos com
erro. Só visualiza: nada se responde por ele.

As bibliotecas (Shoelace, Alpine.js, marked) ficam em `dashboard/public/vendor/`,
com versão, licença e integrity em
[`vendor/VERSIONS.md`](dashboard/public/vendor/VERSIONS.md). A página não chama
nenhum CDN.

O `/demands-dashboard` sobe o servidor pela sessão. Se ele parar junto com a
sessão, rode à mão num terminal:

```bash
node ~/repos/labs/skills/main/mods/demands/dashboard/server.mjs --project <pasta do projeto> [--port N]
```

## Limites da V1

- O estado acompanha a branch: enquanto a branch da demanda mostra Fazendo, a
  branch padrão mostra To-do até o merge. O dashboard mostra o checkout atual.
- Conflito de merge num arquivo de demanda se resolve à mão.
- Duas máquinas podem pegar a mesma demanda: nada central impede.
- Uma operação que muda demandas por vez em cada sessão; entre processos
  diferentes não há fila.
- Ferramentas de terceiros que gravam arquivos (MCPs sem `command`) ficam fora
  da trava.
- O reconhecimento de comandos só de leitura é conservador e pode negar um
  comando legítimo; a mensagem diz como seguir.
- Se o projeto for público, as demandas (ideias, perguntas, planos) também são.

## Pendências

Ficaram de fora da V1, para resolver depois:

- **`/demands-next` não põe o agente para trabalhar sozinho.** O comando mostra a
  próxima demanda, mas é preciso mandar uma mensagem (como "siga") para o
  agente começar. O engine recusa `$.prompt.submit` dentro do `command.run`.
  Caminho possível: transformar o `/demands-next` num comando de prompt (`.md`),
  o que muda a estrutura do plugin.
- **O dashboard para junto com a sessão.** O `/demands-dashboard` sobe o
  servidor pela sessão e ele morre quando ela fecha. Hoje o comando mostra a
  linha para rodar à mão.
- **Comandos de leitura negados ao planejador.** No teste real, `git remote` e
  `node --version` foram negados pela trava. A lista de comandos só de leitura
  (`lib/shell-readonly.mjs`) pode crescer.
- **Cópias da demanda sem conferência de divergência.** `complete` e `pause`
  regravam a cópia da worktree a partir da pasta da sessão sem conferir se ela
  divergiu. Correção sugerida: recusar (ou mesclar) quando divergir, ou tratar a
  worktree como fonte da verdade durante Fazendo.
- **Fila entre processos.** Só há uma operação por vez dentro de cada sessão;
  duas sessões no mesmo projeto podem mudar demandas ao mesmo tempo.
- **Teste de integração com git real.** Os testes do módulo usam um git
  simulado; o fluxo completo só foi conferido à mão, num projeto de teste.
- **Ícone do plugin.** `claude plugin validate` avisa `ICON_MISSING`.

## Testes

```bash
node --test "mods/demands/tests/*.test.mjs"   # lib/, planejador e dashboard; roda no CI
claude plugin test mods/demands               # módulo do mod; precisa do Claude Code, fora do CI
claude plugin validate mods/demands           # manifesto; roda no CI
```
