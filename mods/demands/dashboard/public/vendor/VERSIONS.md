# Bibliotecas guardadas em vendor/

Cópias locais para o dashboard funcionar sem internet e sem CDN. Baixadas em
2026-11-28 com `npm pack <pacote>@<versão>` numa pasta temporária fora do
repositório; o sha512 de cada .tgz foi conferido contra
`npm view <pacote>@<versão> dist.integrity` antes de copiar os arquivos.
Só os arquivos listados abaixo foram copiados, sem alteração.

| Pacote | Versão | Licença | integrity (.tgz) |
|---|---|---|---|
| @shoelace-style/shoelace | 2.20.1 | MIT | sha512-FSghU95jZPGbwr/mybVvk66qRZYpx5FkXL+vLNpy1Vp8UsdwSxXjIHE3fsvMbKWTKi9UFfewHTkc5e7jAqRYoQ== |
| alpinejs | 3.17.5 | MIT | sha512-XewMqRC6zjy8iaUPn86dxjvooAsNai3hUtQbdn0A5H2w7Jt10xHGZ1SczN5+Dvp3UKkuSEt9moy/UaUWOwKdnQ== |
| marked | 18.2.0 | MIT | sha512-KaeL+tAbtvI930q7HE2PN5lYXYdT8EiSmxHlN6F3rsfb57wd5mp5W5TLazpdj4inTQBJdgjYwbs40W/0VUGU+Q== |

## Arquivos

### shoelace/ (152.9 KB)

De `cdn/` do pacote, com a mesma estrutura de pastas:

- `components/{drawer,badge,alert}/*.js` e `utilities/base-path.js`: os
  pontos de entrada usados por `app.js`.
- `chunks/chunk.*.js`: só os módulos importados por esses pontos de entrada
  (fechamento dos imports estáticos; não há imports dinâmicos).
- `themes/light.css` e `themes/dark.css`.
- `LICENSE.md` (do pacote).

Sem `assets/`: só aparecem ícones do conjunto "system" (o botão de fechar do
drawer), que vêm embutidos no JS como `data:` URL. `app.js` chama
`setBasePath` com o caminho local, então nenhum asset é buscado fora deste
servidor. A única URL nos arquivos é o namespace `http://www.w3.org/2000/svg`
dos SVGs embutidos, que é um identificador e não gera requisição.

### alpine/ (55.7 KB)

- `cdn.min.js` (de `dist/cdn.min.js`).
- `LICENSE.md`: o pacote npm não traz o texto da licença (MIT, pelo campo
  `license` do `package.json`). Copiado sem alteração de `LICENSE.md` do
  repositório oficial (github.com/alpinejs/alpine), na tag `v3.17.5`, a mesma
  versão do `cdn.min.js`, em 2026-11-28 (sha256
  `08b7502da6e7aa1d0bbdc97d220fbf669b9366c61bd0f072238283c89bc4773a`).

### marked/ (53.1 KB)

- `marked.umd.js` (de `lib/marked.umd.js`).
- `LICENSE.md` (do arquivo `LICENSE` do pacote).

Total de vendor/: 261.7 KB (sem contar este arquivo).

## Atualizar

1. `npm view <pacote> version` e `npm view <pacote>@<versão> dist.integrity`.
2. `npm pack <pacote>@<versão>` numa pasta temporária fora do repositório e
   conferir o sha512 do .tgz.
3. Para o Shoelace, recalcular o fechamento dos imports a partir dos
   componentes usados em `app.js` e copiar só esses arquivos.
4. Atualizar esta tabela e rodar `node --test "mods/demands/tests/dashboard.test.mjs"`.
