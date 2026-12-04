# Pedido confiável: quantidade, regras e preço decididos pelo servidor

**Data:** 2026-12-04
**Repos:** `Sistema-Delivery-backend`, `delivery-hub-multitenant` (loja), `purple-delivery-dashboard` (painel)

---

## 1. Intenção e o porquê

O lojista da Ilma's montou um grupo "Combo casa - Burguers" com mínimo 2,
máximo 2 e até 2 da mesma opção, e o cliente conseguiu colocar **4 lanches**
no combo. Ele pediu duas coisas: que o limite valha, e que valha **no
servidor**, mesmo que o front mande errado.

Investigando o caminho do pedido para consertar isso, apareceram três
problemas encadeados, todos na mesma função. O pedido do lojista é o menor
deles.

### 1.1 O que está errado hoje

**(a) O servidor não valida regra nenhuma de escolha.**
`min_escolha`, `max_escolha` e `max_por_opcao` existem apenas na tela. No
backend inteiro esses campos só aparecem no CRUD de complementos, no payload
do iFood e no seed de teste. `createOrder` não olha para eles. O front é o
único portão, e um portão que o cliente controla não é portão.

**(b) O preço base do produto vem do navegador.**
`orderController.ts:387`: `let itemPrice = item.product.preco`. O produto é
lido do banco em `:377`, mas só para checar existência e tenant — o preço
dessa linha nunca é usado. `Order_Product.preco_produto` também grava o valor
que veio do corpo. A rota `POST /:tenantSlug/orders` (`orderRouter.ts:25`) é
pública, sem `verifyJWT`.

O comentário em `:416-425` afirma que a conta é "a AUTORIDADE" e que "o total
do carrinho nunca é aceito como veio". Isso é verdade para os complementos,
cujos preços são relidos do banco — e falso para o preço do produto, que é a
maior parcela da conta. O comentário é mais perigoso que a ausência dele,
porque convence quem lê que o lugar já está protegido.

O balcão faz certo: `balcaoController.ts:69` lê `preco` do banco, `:108` usa
esse valor, e `:234-236` tem um comentário explicando que grava "os preços que
o servidor decidiu — nao o que a tela mandou". O caminho que só a loja usa
está trancado; o exposto na internet, não.

**(c) Quantidade de opção não existe no pedido, e a repetição quebra o
checkout.**
`Order_Product.complements` é uma relação muitos-para-muitos implícita
(`schema.prisma`), sem coluna de quantidade. "2x Cremosinho" não tem onde ser
guardado.

A loja contorna isso repetindo o id: `ProductDetail.tsx:182-190` empurra o
mesmo item `quantity` vezes, então 2x Cremosinho viaja como `[7, 7]`. O
backend faz `findMany({ where: { id: { in: [7,7] } } })`, recebe **1** linha,
compara `complements.length (1) !== selectedComplements.length (2)` e devolve
**400 "Um ou mais complementos selecionados são inválidos"**
(`orderController.ts:392-410`).

**Consequência que está acontecendo agora:** na loja da Ilma's, qualquer
pedido com 2 unidades da mesma opção é recusado no checkout. O cliente monta o
combo, clica em finalizar e leva um erro que não explica nada.

E a repetição é **load-bearing** para o estoque: `explodirFicha.ts:13` conta
uma baixa por entrada do array. É por isso que o estoque hoje acerta as
repetições — por acidente de formato, não por desenho.

### 1.2 A regra que o lojista quer

O `schema.prisma` documenta `max_escolha` como "quantas OPÇÕES DIFERENTES".
Por essa leitura, 2 distintas × 2 cada = 4 é permitido **de propósito**.

Mas o resumo que o próprio painel mostra ao lojista diz: *"Precisa escolher ao
menos 2, até 2 opções, podendo levar até 2 vezes a mesma."* Para um combo de 2
burguers, isso só pode significar 2 unidades no total. O código e o painel
discordam, e o lojista leu o painel.

**Decisão do lojista (2026-12-04): `min_escolha` e `max_escolha` contam
UNIDADES NO TOTAL.** `max_por_opcao` continua sendo o sub-limite de quantas
podem ser iguais.

---

## 2. Objetivos

1. `min_escolha`, `max_escolha` e `max_por_opcao` passam a contar **unidades**,
   e são validados **no servidor**, em todo caminho que cria pedido.
2. Um pedido que fura qualquer regra é recusado com erro que **nomeia o grupo
   e diz o que furou** — não um 400 genérico.
3. A quantidade de cada opção é **guardada no pedido**, e aparece certa na
   comanda da cozinha e na tela do pedido.
4. O preço de venda — produto e opções — é **sempre lido do banco**. Nada que
   venha do corpo da requisição entra na conta.
5. "2 do mesmo" volta a funcionar: passa no checkout, cobra o dobro, baixa 2
   do estoque.
6. O estoque continua dando baixa exatamente como hoje, nem a mais nem a
   menos, depois da mudança de formato.

## 3. Não-objetivos

- Reescrever o caminho do balcão, que já decide preço no servidor.
- Mexer no iFood além do necessário para não quebrar.
- Trocar `Float` por `Decimal` no pedido de delivery. É um problema real e
  separado; o balcão já usa `Decimal` e a ilha ficaria pela metade.
- Recalcular ou corrigir pedidos antigos.

## 4. Anti-objetivos

Coisas que, se acontecerem, tornam isto um fracasso mesmo que "funcione":

1. **Recusar um pedido legítimo.** Toda recusa nova precisa ser uma regra que
   o lojista configurou de verdade. Um falso positivo aqui é venda perdida no
   horário de pico, e o cliente não volta para tentar de novo.
2. **Baixar estoque errado.** Mudar o formato do payload sem mudar
   `explodirFicha` faz o estoque parar de contar repetições, e ninguém nota
   até a contagem do mês.
3. **Mudar o preço de pedidos em andamento** durante o deploy.
4. **Deixar o buraco de preço aberto** enquanto se conserta o limite. O limite
   é o que o lojista viu; o preço é o que dói.

---

## 5. Restrições

- A rota pública de pedido **continua pública** — pedido de visitante é parte
  do produto. A proteção é não confiar no corpo, não exigir login.
- Backend sobe **manualmente por SSH**; as duas frentes sobem **sozinhas pela
  Vercel ao mergear `main`**. Logo, o front pode chegar na produção antes do
  backend. Toda mudança de contrato precisa aguentar as duas ordens.
- Loja real em operação (Ilma's Burguer). Migração com backup, fora do pico.
- Existe uma branch `vitrine-de-sugestoes` aberta nos três repos, tocando
  `ProductDetail.tsx` e `src/lib/vitrineDoProduto.ts`. **Ela mergeia antes.**
- Português nos comentários; comentário explica **por que**.

---

## 6. Abordagens consideradas

### A — Validar no servidor com a regra em unidades, e guardar a quantidade *(escolhida)*

Uma tabela de ligação explícita entre `Order_Product` e `Complement` com
`quantidade` e o preço unitário congelado. O payload passa a mandar
`{ id, quantidade }` em vez de ids repetidos. Um serviço único valida as
regras e é chamado pelos dois caminhos de criação de pedido. Preço sempre do
banco.

**Troca:** é o maior dos três. Mexe no schema, no caminho do pedido, no
estoque e na loja. Precisa de migração e de deploy ordenado.
**Ganha:** resolve os três problemas de uma vez e tira a muleta do id
repetido, que é a causa de (c).

### B — Só validar, sem guardar quantidade

O servidor recusa o que fura a regra, com mensagem clara. Mas "2 do mesmo"
continua recusado — só erra de um jeito compreensível.

**Descartada:** o lojista configurou "até 2 da mesma" justamente para vender
2 do mesmo. Entregar um erro bonito no lugar da venda não é conserto.

### C — Destravar a venda primeiro, validar depois

Fazer ids repetidos passarem e cobrarem certo, e deixar as regras para outra
rodada.

**Descartada:** deixa o servidor aberto, que é exatamente o que o lojista
pediu para fechar. E com o buraco de preço conhecido, adiar a validação é
adiar a parte que protege dinheiro.

**Escolha do lojista: A, com o alcance completo.**

---

## 7. O desenho

### 7.1 A tabela de ligação

A relação implícita vira explícita, com quantidade e preço congelado:

- chaves para `Order_Product` e `Complement`
- `quantidade: Int` — quantas unidades daquela opção naquela linha
- `preco_unitario: Float` — **o preço resolvido no momento do pedido**

O preço congelado é **decisão minha**, não pedida: hoje o pedido não guarda o
preço das opções em lugar nenhum — o valor delas existe só dentro do total.
Se o lojista reajustar uma Coca amanhã, reabrir um pedido de ontem mostra uma
conta que não fecha. Congelar custa uma coluna e torna o pedido um documento
do que foi vendido, que é o que um pedido é.

`@@unique` no par (linha do pedido, opção): a mesma opção aparece uma vez por
linha, com quantidade — nunca duas linhas.

**Migração:** as ligações existentes viram `quantidade: 1` e
`preco_unitario` resolvido pelo preço atual. Pedidos antigos nunca puderam
ter quantidade > 1 — a tabela de junção implícita não permitia — então o
backfill é exato, não uma aproximação.

### 7.2 O contrato do payload

`selectedComplements` passa de `{ id }[]` repetido para `{ id, quantidade }[]`.

**Compatibilidade nos dois sentidos**, porque front e backend sobem em ordens
diferentes:
- Backend novo + loja velha (ids repetidos): o servidor **agrupa os
  repetidos** e soma as quantidades. Mantém a venda de pé durante a janela de
  deploy.
- Loja nova + backend velho: não acontece, porque o backend sobe primeiro
  (§7.6). Mas o campo `quantidade` extra seria ignorado pelo backend velho,
  que degrada para 1 unidade — menos pior que erro.

### 7.3 O serviço de validação

Uma função pura, com testes próprios, que recebe os grupos do produto (com as
regras) e as opções escolhidas, e devolve a lista de violações. Chamada por
`createOrder` **e** pelo balcão, para que a regra exista num lugar só.

Verifica, por grupo:
- soma das unidades ≥ `min_escolha`
- soma das unidades ≤ `max_escolha`
- unidades de uma mesma opção ≤ `max_por_opcao` (nulo ou 1 = sem repetição)
- toda opção escolhida pertence mesmo a um grupo daquele produto
- toda opção está `ativa`

Esse último item merece atenção: hoje nada impede mandar o id de uma opção de
**outro produto**, ou de outra loja. A checagem atual só confere que o id
existe.

**Erro:** HTTP 400 com o nome do grupo e a regra violada, em português, no
formato que a loja já sabe mostrar. "Escolha ao menos 2 em Combo casa" serve
ao cliente; "complementos inválidos" não serve a ninguém.

### 7.4 O preço

`itemPrice` passa a começar em `product.preco` — a linha já lida do banco em
`:377`. O campo `preco` do corpo deixa de ser lido, e some da interface
`CartProduct` para que ninguém o use de novo por engano.

As opções continuam resolvidas por `precoDaOpcao`/`somaDasOpcoes`, agora
**multiplicadas pela quantidade**.

O comentário mentiroso de `:416-425` é reescrito para dizer o que passa a ser
verdade.

### 7.5 O estoque

`consumoDoCarrinho` (`explodirFicha.ts:13`) passa a multiplicar pela
quantidade da opção em vez de contar entradas do array. Precisa de teste que
falhe com o código antigo, senão a mudança de formato passa silenciosa — e
estoque errado é o anti-objetivo 2.

### 7.6 Ordem de deploy

1. Backend, com backup do banco, fora do pico. A tolerância a ids repetidos
   (§7.2) faz a loja atual continuar funcionando sem mudança.
2. Loja, mandando `{ id, quantidade }` e limitando o total na tela.
3. Painel, se o texto de ajuda mudar.

A validação começa a valer para **todas as lojas** no passo 1. Grupos mal
configurados em qualquer loja passam a recusar pedidos que antes passavam —
por isso o passo 1 é fora do pico, e por isso vale varrer os grupos existentes
antes.

### 7.7 Consequência sobre a vitrine

A branch `vitrine-de-sugestoes` acabou de fixar por teste que `min_escolha`
conta **opções distintas** (`marcarObrigatorio`, `areAllRulesMet`,
`pendenciaObrigatoria`). Com a decisão de contar unidades, esses três mudam
junto, e o teste de mutação que os prende muda com eles.

Isso corrige um ruling meu daquela branch: eu decidi "opções distintas"
porque era o que o código fazia, contra o plano original que dizia somar. O
código estava coerente consigo mesmo e errado quanto ao negócio.

---

## 8. O que fica a critério de quem implementa

- O nome da tabela de ligação e dos campos.
- Formato exato do corpo do erro 400, desde que nomeie grupo e regra.
- Se o limite na loja desabilita o `+` ao bater o teto ou deixa clicar e
  avisa — desde que o teto seja o mesmo que o servidor aplica.
- Onde fica a varredura de grupos mal configurados (script ou relatório).
