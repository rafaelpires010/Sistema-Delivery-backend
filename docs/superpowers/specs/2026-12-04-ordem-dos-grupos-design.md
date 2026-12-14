# Ordem dos grupos na página do lanche

**Data:** 2026-12-04 · **Tamanho:** mudança pequena
**Repos:** `Sistema-Delivery-backend`, `purple-delivery-dashboard`

---

## Intenção

Hoje os grupos de complementos saem na página do produto na ordem em que o
Postgres resolve devolver — na prática, ordem de id, que é a ordem de criação.
O lojista não tem como dizer que "Ponto da carne" vem antes de "Adicionais".

Isso importa porque a ordem é a conversa: perguntar o ponto da carne antes de
oferecer bacon extra é o atendente perguntando na ordem certa. A ordem errada
faz o cliente voltar para cima.

## Objetivos

1. O lojista arrasta os grupos numa lista e aquela ordem é a que o cliente vê.
2. A ordem é explícita no banco, não um efeito colateral do plano de consulta.
3. Nada muda para quem nunca arrastar nada.

## Não-objetivos

- Ordenar as opções **dentro** de um grupo. Outro pedido, outro dia.
- Ordem diferente por produto (ver abaixo).

## Anti-objetivo

Um grupo sumir do cardápio por causa da ordenação. Ordenar é rearranjar, nunca
filtrar.

---

## A decisão que precisava do lojista

Um grupo é compartilhado entre produtos: o painel tem "escolher em quais
produtos oferecer o grupo", e `Product ↔ Complements` é muitos-para-muitos.
Então "ordenar os grupos" tinha duas leituras:

- **uma ordem só, global ao grupo** — uma coluna `ordem` em `Complements`
- **ordem própria em cada lanche** — tabela de junção explícita com `ordem`,
  e a tela de ordenar dentro do cadastro de cada produto

**Decisão do lojista (2026-12-04): uma ordem só, vale em todo lanche.**
Com 54 produtos na Ilma's, ordenar lanche a lanche seria trabalho recorrente
para resolver um problema que na prática é consistente — "ponto da carne antes
de adicionais" vale para todo burger.

---

## Abordagens

### A — Espelhar o que `Category` já faz *(escolhida)*

O repo já resolveu exatamente este problema para as categorias do cardápio, e
resolveu bem: coluna `ordem Int @default(0)`, índice `[id_tenant, ordem]`,
`orderBy: [{ ordem: "asc" }, { id: "asc" }]` em toda listagem, e um endpoint de
reordenação que recebe **a lista inteira de ids** e recusa subconjunto.

O comentário em `categoriesController.ts:404-405` explica por que recusa o
subconjunto: se só parte vier, as de fora ficam com a ordem antiga e podem
colidir com as novas posições — o cardápio sai numa ordem que ninguém pediu.
A mesma armadilha vale aqui.

No painel, `Categories.tsx` já tem a interação pronta: rascunho local da ordem,
arrastar **ou setas** (acessível), indicador de "ordem não salva" e botão de
salvar explícito. `src/lib/moverItem.ts` (`moverItem`, `mesmaOrdem`) é genérico
e tem teste.

**Troca:** nenhuma relevante. É o padrão da casa.
**Ganha:** o lojista já sabe usar, porque é a mesma tela que ele usa para as
categorias.

### B — Ordenar pelo nome

Descartada: a ordem útil não é alfabética. "Adicionais" viria antes de "Ponto
da carne".

### C — Campo numérico digitado à mão

Descartada: o lojista teria que pensar em números e lidar com empates. O
arrastar já existe e é melhor.

---

## O desenho

**Banco:** `Complements.ordem Int @default(0)`, com índice `[id_tenant, ordem]`.
Default zero deixa todo grupo existente empatado, e o desempate por `id`
preserva exatamente a ordem de hoje — ninguém vê diferença até arrastar.

**Leitura:** `orderBy: [{ ordem: "asc" }, { id: "asc" }]` onde os grupos são
listados — o endpoint do painel e o `getProductById`/`getProductsByTenantActive`
da loja. O desempate por `id` não é decoração: sem ele, grupos de mesma ordem
voltariam a depender do plano do Postgres.

**Escrita:** endpoint de reordenação que recebe a lista completa de ids dos
grupos do tenant e grava a posição de cada um, numa transação. Recusa com 400
se vier subconjunto, e recusa id que não seja do tenant — esta segunda parte
importa porque é o mesmo tipo de rota que o review final acabou de pegar sem
amarra de tenant.

**Painel:** a lista de grupos em `Complements.tsx` ganha o mesmo mecanismo de
`Categories.tsx`, reusando `moverItem`/`mesmaOrdem`.

**Loja:** nada. Ela já renderiza `product.complements` na ordem que recebe; a
ordem passa a vir certa do servidor.

### Interação com a vitrine

Um grupo em destaque sai do fluxo normal e vai para o topo como carrossel
(`gruposEmDestaque`), então a ordem só governa os grupos normais. Se houver
mais de um grupo em destaque, a ordem governa entre eles também, porque
`gruposEmDestaque` preserva a ordem de entrada.

---

## O que fica a critério de quem implementa

- Nome do endpoint e do método no cliente de API.
- Se a lista de grupos no painel ordena sempre, ou só quando não há busca ativa
  (`Categories.tsx` já resolveu isso de um jeito — vale copiar).
