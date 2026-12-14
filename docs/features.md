# Features do Bevon Delivery

Lista viva do que ainda queremos construir. Cada item diz **o que é**, **por que
vale a pena** e **o que ainda não foi decidido** — porque o que não foi decidido
é justamente o que uma conversa precisa resolver antes de virar plano.

Quem implementa um item daqui deve passar antes por brainstorming → design →
plano. Esta lista não é especificação: é a fila.

Status possíveis: `fila` · `em implementação` · `feito`

---

## Em implementação

### Promoções com preço cortado

**Status:** em implementação (pedido em 2026-12-04)

O produto passa a poder ter um preço promocional. No cardápio e na página do
produto o preço antigo aparece **riscado** e o preço novo ao lado, **em verde e
num tamanho maior** — ex.: ~~R$ 59,90~~ **R$ 39,90**.

**Por que vale a pena:** o desconto só funciona como desconto se o cliente
enxergar o que ele está economizando. Um preço menor sozinho não comunica nada;
o preço cortado é a oferta.

**O que ainda não foi decidido:**
- o preço promocional vale por produto, por categoria, ou por campanha com data
  de início e fim?
- a promoção precisa ligar e desligar sozinha em data/hora, ou o lojista liga e
  desliga na mão?
- entra também no carrinho, no checkout e na comanda, ou só na vitrine?
- o que acontece com um produto em promoção que é opção de um grupo de
  complementos (onde já existe o `precoNoGrupo`)?
- o iFood tem campo próprio de preço promocional — espelhamos?

---

## Fila

### Entrada de estoque pelo QR Code da nota fiscal (SEFAZ)

**Status:** fila (anotado em 2026-12-04)

Hoje a compra de insumos é digitada à mão no painel. A ideia é ler o **QR Code
da nota fiscal** (o código que vem impresso na NFC-e), buscar os dados na SEFAZ
e lançar a compra automaticamente: fornecedor, itens, quantidades, valores e
data, já entrando no estoque.

**Por que vale a pena:** é o trabalho mais chato e mais errado do balcão.
Digitar nota é lento, e todo erro de digitação vira custo de produto errado,
que vira margem errada. A nota já tem tudo que o sistema pede.

**O que ainda não foi decidido:**
- a leitura é pela câmera do celular, por colar a URL do QR Code, ou por upload
  do XML? (o XML é o caminho mais confiável; o QR Code leva à página da SEFAZ,
  que varia por estado)
- de onde vêm os dados: raspagem da página da SEFAZ, webservice oficial
  (precisa de certificado digital A1), ou um serviço de terceiros?
- a nota é de um estado só (Ceará) ou precisa funcionar em qualquer UF?
- como casar o item da nota com o insumo cadastrado? O nome na nota raramente
  bate com o nome interno. Precisa de uma tela de "de-para" que aprende.
- unidade de medida: a nota vem em caixa/fardo e o estoque é em grama/unidade.
  Quem converte?
- o que acontece com uma nota lançada duas vezes?

---

## Pendências conhecidas que não são features

Coisas quebradas ou incompletas que já sabemos, para não virarem "feature" por
engano. Detalhe e diagnóstico ficam onde o trabalho acontece, não aqui.

> **Consertado na branch não é consertado no servidor.** Os itens marcados
> abaixo já têm conserto escrito e testado, mas o backend da Ilma's **ainda não
> foi atualizado** — em produção eles continuam todos abertos. Enquanto o
> deploy não acontecer, trate esta lista inteira como aberta.

### CRÍTICO — cadastro público virava super-admin

**Conserto escrito (`b9a4bbd`), não aplicado no servidor.**

`POST /signup` é público (`src/routes/auth.ts:11`). O `signupSchema`
(`src/schema/signup.ts`) aceitava `admin: z.boolean().optional()` **vindo do
corpo**, e `src/controllers/auth.ts` criava um `UserRole` com
`codigo: process.env.SUPER_ADMIN_ROLE` quando ele vinha `true` — o mesmo código
que o login de super-admin confere (`authTenant.ts:98`, `seed.ts:21,59`).

Qualquer pessoa, com um `curl`, virava super-admin da plataforma.

Nenhum front usava o campo: o único chamador de `/signup` é o cadastro de
cliente da loja (`delivery-hub-multitenant/src/pages/Login.tsx:88`), que manda
nome, e-mail, senha e telefone. Removido.

**Auditoria a rodar no servidor** — quem tem a role hoje:

```sql
SELECT u.id, u.nome, u.email, ur.codigo, vf.created_at
FROM "UserRole" ur
JOIN "User" u ON u.id = ur."userId"
LEFT JOIN "ValoresFaturamento" vf ON vf."userId" = u.id
ORDER BY vf.created_at NULLS FIRST;
```

Comparar `ur.codigo` com o `SUPER_ADMIN_ROLE` do `.env` do servidor. Esperado:
só a conta criada pelo `seed`. Qualquer outra linha, ainda mais com
`created_at` recente, é conta a investigar e remover.

**Fluxo que foi removido junto, e é decisão de produto reconstruir:** o mesmo
bloco criava um `ValoresFaturamento` (mensalidade 99,90 / implantação 499,90).
Tem cara de cadastro self-service de **lojista assinando a plataforma** — não de
cliente se registrando numa loja. Se esse fluxo for para existir, precisa de
rota própria e autorização própria; auto-atribuir a role mais alta pelo
formulário público não é o caminho.

### URGENTE — rotas de administração sem autenticação

**Conserto escrito (`34b2eb2`), não aplicado no servidor.**

Em `src/routes/painel-delivery/admin.ts`, cinco rotas registram o `verifyJWT`
como **último** argumento, depois do controller. O Express roda os handlers na
ordem em que aparecem: o controller responde primeiro e o `verifyJWT` nunca
chega a executar. Na prática são rotas abertas na internet:

- `:226` `PUT /:tenantSlug/infos/:tenantId` — dados da loja
- `:229` `PUT /:tenantSlug/zones/:tenantId` — zonas e preços de entrega
- `:232` `PUT /:tenantSlug/funcionamento/:tenantId` — horários
- `:235` `PUT /:tenantSlug/endereco/:tenantId` — endereço
- `:441` `POST /:tenantSlug/banners` — **upload de arquivo** sem autenticação

Conserto: mover `verifyJWT` para antes do controller e acrescentar
`exigirMembroDoTenant`.

### CRÍTICO — token do cadastro não tem `id`, e o Prisma some com o filtro

**Conserto escrito (`bfb67e4`), não aplicado no servidor.** O `createJWT`
citado abaixo já não existe na branch; o texto descreve o que ainda está
rodando em produção.

`createJWT` (`src/middlewares/jwt.ts:6-8`) assina `{ email }` sem `id`, e é o
que o cadastro público da loja entrega (`src/controllers/auth.ts:70`). Todo o
resto do sistema usa `gerarToken(email, id)`.

Doze pontos em cinco controllers reparseiam o header em vez de usar o
`req.user` que o `verifyJWT` já carregou do banco, e filtram por `decoded.id`.
Com o token do cadastro isso é `undefined`, e como o projeto usa Prisma 5.17
sem `strictUndefinedChecks`, **o filtro é descartado inteiro**.

O pior não precisa de ataque: um cliente recém-cadastrado na Ilma's abre "meus
pedidos" (`orderController.ts:243`) e recebe **os pedidos de todos os clientes
da loja**. Com intenção, `GET /admin/all/usersTenant`
(`userController.ts:152`) devolve a lista de usuários de todas as lojas da
plataforma, e `POST /admin/all/users` (`:231`) cria conta de painel em loja
alheia.

Conserto: `decoded.id` → `req.user.id` nos doze pontos, e o cadastro passa a
emitir `gerarToken`. Não recusar token sem `id` no `verifyJWT` — isso deslogaria
todo cliente com token antigo no navegador.

### Rotas de super-admin sem autenticação

**Aberto, e é a maior exposição que sobrou.** As quatro rotas de faturamento
continuam sem token nenhum — inclusive um `PUT /faturamento/:userId`, que
reescreve os valores de cobrança de qualquer usuário a partir do id na URL.
Estão presas num teste de allowlist como dívida conhecida, então acrescentar
uma quinta rota aberta falha o teste, mas essas quatro seguem abertas.
Próxima tarefa de segurança quando o plano do pedido terminar.

`src/server.ts:81` monta `superAdminRoutes` fora dos onze routers de raiz que o
invariante de tabela de rotas enumera, então rota aberta nova ali não dispara
nada. `src/routes/painel-adm/superAdmin.ts:45-48` tem quatro rotas sem
autenticação nenhuma, incluindo `PUT /faturamento/:userId`. As de `:34-44` têm
`verifyJWT` mas nenhuma conferência de papel — qualquer token válido serve.

### `POST /:tenantSlug/vendas` grava dinheiro sem token

`createVenda` (`vendasController.ts:7-98`) aceita `orderId`, um `valor`
arbitrário e um `operadorId` arbitrário, e conecta o operador sem conferir que
ele é da loja. Dá para injetar venda falsa no caixa e nos relatórios de uma
loja viva, atribuída a um operador real, queimando número de venda.

Fica aberta por ora porque não se sabe quem chama, mas a allowlist do teste de
rotas agora **afirma** que ela é aberta — fechar depois significa editar um
teste que se lê como invariante. Caminho: exigir o `guestToken` do pedido,
derivar o `valor` do pedido e ignorar o `operadorId` do corpo.

### Rotas autenticadas sem vínculo com a loja

Cerca de 25 rotas de escrita sob `/admin/:tenantSlug` têm só `verifyJWT`, que
valida o token mas não amarra quem chama ao slug da URL — categorias, produtos,
pedidos, complementos, banners. É a mesma classe de furo que foi corrigida nas
sete rotas de `/groups`; o resto da varredura não foi feito.

- **Regras de escolha de complemento não são validadas no servidor.**
  `min_escolha`, `max_escolha` e `max_por_opcao` só existem na tela. O backend
  aceita o que o front mandar.
- **Quantidade de uma opção não é guardada no pedido.** A ligação
  `OrderProduct ↔ Complement` é muitos-para-muitos sem quantidade, então "2x
  Cremosinho" não tem como ser representado.
- **Contraste do botão "Adicionar ao carrinho".** Ele pinta
  `--primary-foreground` (#fafafa) por cima do `main_color` que o lojista
  escolheu, então uma cor de marca média-clara cai abaixo de 4.5:1 (medido
  3.1:1). Vale para toda loja em toda página de produto. O conserto já existe
  pronto e testado: `corDoTextoSobre()` em `VitrineDeSugestoes.tsx` escolhe
  texto claro ou escuro pelo contraste. Aplicá-lo muda a aparência de todas
  as lojas, então é decisão de produto, não de código.
- **Preços com ponto em vez de vírgula.** Os totais da loja renderizam
  `R$ 30.00` em ~45 pontos de 10 arquivos. Os preços de opção já foram
  padronizados em `R$ 8,00`, então hoje a mesma tela mistura as duas formas.
  Conserto é um formatador único; o tamanho é o que fez adiar.
- **Loja com coluna nula não consegue salvar as Informações.**
  `updateTenantInfos` (`tenantController.ts:342-354`) faz
  `whatsapp ?? tenantInfo.whatsapp`; se a coluna no banco é `null`, o valor
  chega `null` no `z.string().optional()` e o save devolve 400. Os testes de
  caminho feliz passam porque a fixture preenche `img`, `whatsapp`,
  `instagram` e `tempoMaxEntre` — ou seja, eles provam que uma loja
  **totalmente preenchida** salva, não que uma loja real salva.
- **Catálogo de roles e claims aberto a qualquer JWT válido.**
  `admin.ts:577,578` passaram de membro-da-loja para qualquer token, então um
  cliente da vitrine consegue enumerar todos os códigos de papel, inclusive o
  do super-admin. Não é explorável agora que o cadastro não concede papel, mas
  uma conferência de `UserTenant` custaria uma consulta.
- **A ordem publicada no iFood não é a ordem da loja.**
  `src/services/ifood/lerCatalogoLocal.ts` ordena tudo por `id` — categoria,
  produto, grupo e item. O cardápio próprio já não: `Category.ordem` existe há
  tempos e `Complements.ordem` entrou agora. A divergência portanto é
  anterior, não veio da ordenação dos grupos; ela só fica mais visível no dia
  em que o lojista arrastar um grupo. Fazer o iFood seguir a loja significa
  republicar o catálogo inteiro numa ordem nova, então é decisão de quem cuida
  da integração — e tem que ser nos quatro níveis de uma vez, senão a
  divergência só muda de lugar.
- **Três middlewares de papel com o mesmo bug do `decoded.id`, dormentes.**
  `hasRole.ts:28,79` e `hasClaim.ts:27`. `authorizeRole` e `authorizeClaim`
  estão importados em `admin.ts:39-40` e presos a **zero rotas**;
  `authorizeUserRole` não é importado em lugar nenhum. Com o filtro descartado,
  o `findFirst` devolve um membro qualquer da loja e o middleware passa a
  conferir o papel **de outra pessoa**. Não é furo hoje porque ninguém os usa —
  é mina armada para quem for pendurá-los numa rota. A pergunta de fundo é se
  devem existir: o `exigirMembroDoTenant` já faz o que eles fariam.
- **`POST /super-admin/create-tenant` sobe imagem antes de autenticar.**
  `superAdmin.ts:27-31` põe o `upload.single("img")` antes do `verifyJWT`, então
  o arquivo vai para o S3 antes de o servidor saber quem está chamando. O
  `admin.ts` já corrigiu esse mesmo padrão; o `superAdmin.ts` ficou para trás.
  O teste de invariante não pega: ele exige que o `verifyJWT` esteja na rota,
  não que seja o primeiro.
- **`rolesClaimsController.ts:12-27,67-82` e `addressController.ts:5,12`.**
  Resquícios de `jwt.verify` na mão atrás de rotas que já rodam o `verifyJWT`,
  e um `req.user?.id` sem guarda dentro de um `where` — mesma forma do bug,
  seguro só pela rota. Limpeza barata, para ir junto da faxina dos três
  middlewares acima.
- **Setas de reordenar abaixo do alvo de toque, nas duas telas.**
  `Categories.tsx` e `Complements.tsx` usam setas de 28px; o mínimo
  recomendado para toque é 44px. Mantidas iguais de propósito — subir só uma
  trocaria um problema de acessibilidade por uma incoerência visível. Se for
  para subir, as duas juntas. O anel de foco de teclado
  (`focus-visible:ring`) existe só na de grupos; a de categorias deveria ter
  também.
- **Categoria nova também nasce no topo do cardápio.** Mesmo defeito que foi
  consertado nos grupos: `ordem` nasce 0 e a reordenação grava 1..n, então
  categoria recém-criada pula na frente de tudo que o lojista ordenou. Não foi
  consertado junto porque é outra tela e mudaria o cardápio de quem não pediu
  nada.
- **Dois defeitos de estado na barra de alterações, nas duas telas de ordenar.**
  (a) O estado de erro sobrevive ao rascunho descartado: depois de um erro de
  lista desatualizada, ou de um Descartar que veio depois de um salvamento
  falho, o **próximo arrasto** reabre a barra já vermelha dizendo "Não foi
  possível salvar", antes de o lojista ter tentado salvar. (b) Ao salvar com
  sucesso, a lista volta para a ordem antiga e só depois corrige, porque o
  `onSuccess` descarta a resposta do PUT — que já traz a lista ordenada — e só
  invalida a query. Em conexão lenta parece que o salvamento falhou.
  Consertado em `Complements.tsx`; `Categories.tsx` tem os dois iguais.
- **Apagar uma opção no painel apaga ela dos pedidos antigos.** A ligação
  pedido↔opção cascateia: excluir um complemento remove a linha dos pedidos
  que já aconteceram, junto com o preço que foi cobrado. Isso **já é o
  comportamento de hoje** — a nova tabela com quantidade e preço manteve o
  mesmo cascade de propósito, para não mudar nada de lado. Mas contradiz a
  ideia de pedido como documento: um pedido fechado deveria continuar dizendo
  o que foi vendido e por quanto, mesmo que o item saia do cardápio depois.
  **É decisão do lojista**, não técnica: a alternativa é guardar o nome da
  opção junto e deixar a linha sobreviver à exclusão — o que custa uma coluna
  e muda o que a tela de complementos permite apagar. Enquanto não for
  decidido, fica como está.
- **Runbook da migration `20261206120000_quantidade_na_opcao_do_pedido`**
  (tabela `Order_Product_Complement`, com backfill).
  - *Se falhar no meio:* o Postgres volta atrás inteira, mas sobra uma linha em
    `_prisma_migrations` com `finished_at` NULL, e a partir daí **todo
    `prisma migrate deploy` falha com P3009 e recusa aplicar QUALQUER
    migration**. Recuperação:
    `npx prisma migrate resolve --rolled-back "20261206120000_quantidade_na_opcao_do_pedido"`.
    A falha mais provável é o `lock_timeout` de 5s (transação lenta em
    `Order_Product`): é deliberado, tente de novo fora do pico.
  - *Reverter:* role o **código** para trás, não o schema. Uma tabela a mais
    não quebra um Prisma Client que não a conhece. `DROP TABLE` é último
    recurso, e depois que a Task 6 subir ele apaga linhas de pedidos novos.
  - *O arquivo NÃO é re-executável à mão.* Um `psql -f` falha no `CREATE
    TABLE`, e quem tirar essa linha duplica o backfill contra o índice único.
  - *Ler histórico:* linha backfillada guarda o preço de HOJE da opção; linha
    nova guarda o que o cliente pagou. Use `Order.preco` e
    `Order_Product.preco_produto` como autoridade do total; não recalcule total
    antigo a partir desta tabela.
  - *O que a migration NÃO cobre, e a instrução que vem disso:* o backfill roda
    **uma vez**. Num deploy rolante, as instâncias que ainda não reiniciaram
    continuam gravando só na junção antiga — é justamente por isso que ela fica
    no ar. Esses pedidos **nunca** entram em `Order_Product_Complement`, e a
    migration de contração que derruba a junção antiga os deixaria sem opção
    nenhuma. **Portanto: a migration que der o `DROP` na junção antiga tem de
    reexecutar o backfill com `ON CONFLICT DO NOTHING` logo antes do `DROP`**,
    na mesma transação. É barato (no-op quando não há o que copiar) e é a única
    janela em que a lacuna ainda dá para fechar.
  - *Ordem no dia:* backup → migration → código novo. Confirmar sucesso: a
    tabela `Order_Product_Complement` existe e carrega as duas constraints
    (`opcao_do_pedido_quantidade_minima`, `opcao_do_pedido_preco_nao_negativo`)
    e o índice `Order_Product_Complement_id_complement_idx`.
  - *Se o `lock_timeout` disparar*, o erro é `canceling statement due to lock
    timeout` (SQLSTATE 55P03). Ele é deliberado, não é defeito: significa que
    havia transação segurando `Order_Product`. A migration volta atrás inteira,
    **mas deixa a linha de falha em `_prisma_migrations`** — rode o
    `migrate resolve --rolled-back` acima ANTES de tentar de novo, fora do pico.
  - *Se algum banco já aplicou a versão de `438a56c`* (antes do índice, dos
    CHECKs e do `lock_timeout`), ele fica **sem nada disso, para sempre e em
    silêncio**: medi, e o `prisma migrate deploy` num arquivo já aplicado que
    mudou **não reclama de checksum e não reaplica** — só diz "No pending
    migrations". Produção e o banco de dev nunca aplicaram; o `foxdelivery_test`
    aplicou e foi resetado. Quem tiver outro banco nessa situação precisa
    dropar `Order_Product_Complement` e apagar a linha dessa migration em
    `_prisma_migrations` antes de rodar o deploy de novo.
- **`createOrder` busca complemento sem filtrar por tenant.** O `findMany` de
  `Complement` em `orderController.ts` filtra só por `id`, nunca por
  `id_tenant`. Um id de outra loja, se chegar, é encontrado e cobrado. Hoje
  nenhum caminho conhecido manda id de outra loja — a `agruparEscolhas` passou
  a recusar entrada malformada justamente para que nada invente id — mas a
  defesa em profundidade está faltando. Achado pela review da Task 7; não é
  dela consertar.
- Botões de exportar sem `onClick` em `Reports.tsx` (painel).
- Categoria "Destaques" vazia no cardápio da Ilma's.
- Migração de `strictNullChecks` (loja e painel).

### Por que o backend sobe ANTES da loja (conferido contra `main`, nao deduzido)

A ordem backend → loja → painel nao e arbitraria. Conferi o codigo que esta em
producao hoje (`git show main:src/controllers/orderController.ts`):

- `:438` — `connect: selectedComplements.map((sc) => ({ id: sc.id }))`
- `:403` — `if (complements.length !== selectedComplements.length)`

**Se a loja subisse primeiro**, ela mandaria `{id, quantidade}` para o servidor
antigo. Esse servidor le so `sc.id`, ignora `quantidade`, e a checagem de `:403`
**passa** (uma entrada enviada, uma encontrada). Resultado: "2x Coca" entra como
**1x Coca**, e o cliente e **cobrado por 1**. Perda de dinheiro silenciosa, em
todo pedido com opcao repetida, durante toda a janela.

**Com o backend primeiro**, a loja antiga continua mandando ids repetidos e o
servidor novo agrupa (Tasks 5 e 7). O unico custo da janela: a loja antiga nao
sabe mostrar bem a mensagem de 400 (isso e da Task 10), entao um cliente que
monte um pedido que viole a regra nova ve um erro generico em vez do texto do
servidor. A Vercel sobe a loja em minutos apos o merge.

**Erro generico por alguns minutos e muito mais barato que cobrar a menos.**
Nao inverta a ordem.

### Armadilha: `npx tsc --noEmit` no painel checa ZERO arquivos

No `purple-delivery-dashboard`, o `tsconfig.json` da raiz so tem `references`.
Rodar `npx tsc --noEmit` ali **nao checa nada** e sai limpo — um verde que nao
prova coisa nenhuma. O baseline de **8 erros pre-existentes** so aparece com:

```
npx tsc --noEmit -p tsconfig.app.json
```

Quem conferir typecheck nesse repo sem o `-p` vai achar que esta tudo certo.
Medido nesta sessao, com e sem a mudanca.

### Regra de commit quando ha trabalho concorrente no repo

`git add <caminho> && git commit -m "..."` **nao** commita so o que voce
adicionou: commita o **indice inteiro**. Se outro processo tiver arquivos
staged — e um implementador costuma deixar staged justamente para poder
restaurar com `git checkout` depois de medir mutacoes — eles entram no seu
commit, com a sua mensagem.

Aconteceu nesta sessao: um commit rotulado `docs:` levou junto 435 linhas de
codigo de outra tarefa.

**Use sempre a forma limitada por caminho:**

```
git commit -m "mensagem" -- caminho/do/arquivo outro/caminho
```

Essa forma ignora o resto do indice. A ordem importa: `-m` antes do `--`.

Isto soma-se a regra que ja existia (nunca `git add -A` nem `git add .`, por
causa do `dist/` versionado aqui e do `.env` versionado no painel).

### Como restaurar o codigo depois de medir uma mutacao

Medir mutacao (aplicar, ver vermelho, restaurar) e a unica prova de que um
teste discrimina. O passo que da errado e a **restauracao**.

- **Arvore limpa, tudo commitado:** `git checkout -- <arquivo>` e o certo.
- **Ha trabalho nao commitado no arquivo:** `git checkout` volta ao HEAD e
  **apaga o trabalho junto**. Use copia de backup e confirme com `cmp` que o
  arquivo voltou identico. Nunca confie na memoria do que foi mudado.

Aconteceu nesta sessao: a instrucao padrao dizia `git checkout --`, e o
implementador percebeu que no caso dele isso destruiria a rodada inteira ainda
nao commitada. Fez backup + `cmp` e avisou. Estava certo.

**Antes de mandar alguem medir mutacao, diga qual dos dois casos e o dele.**

### Backlog acrescentado em 2026-12-12 (achados da Task 11)

- **`getAllOrders` nao tem paginacao.** O fatiamento em lotes tirou o erro 500,
  mas a listagem do painel continua carregando **todos** os pedidos da loja de
  uma vez. E o proximo gargalo conforme o historico cresce.
- **`createOrder` imprime o pedido inteiro no log** (`console.log` do payload do
  socket, via `JSON.stringify`), **com dados do cliente** — nome, telefone,
  endereco. Higiene de log.
- **O `catch` externo do `createOrder` devolve `details: error` ao cliente**,
  expondo interno de servidor na resposta.
- **O campo `quantidade` tem dois significados em respostas diferentes:**
  **total da linha** na resposta do balcao, **por unidade do produto** na
  resposta de pedido do delivery. Conferido na review: **nenhum consumidor le o
  errado hoje**, e os dois lugares estao comentados. Mas e a mesma classe de
  armadilha que originou o plano de 2026-12-04. Renomear um dos dois e mudanca
  de API; fazer antes que o painel passe a ler esse campo.
- **O `catch` da leitura pos-commit so faz `console.error`.** A falha e
  silenciosa em producao: a comanda sai sem quantidade e ninguem e avisado.

### A armadilha central de medir mutacao: a mutacao que NAO aplicou

Uma mutacao que **falhou em aplicar** produz exatamente o mesmo resultado que
uma mutacao que **sobreviveu**: a suite verde. As duas conclusoes sao opostas e
o observador nao tem como distinguir sem conferir.

Aconteceu nesta sessao: um `sed` para trocar `i += TAM` por `i += TAM - 1` nao
casou, porque o `for` nao tinha `;` logo depois da expressao. Seis testes verdes
pareciam dizer "o teste nao discrimina" — e a conclusao certa era "o arquivo
nunca foi alterado". Refeito com o padrao certo, a mutacao morre.

**Antes de concluir qualquer coisa de uma suite verde sob mutacao, prove que a
mutacao entrou:**

```
git diff --stat <arquivo>        # tem de mostrar a linha alterada
grep -n "<o texto novo>" <arquivo>   # tem de achar
```

Verde sem essa conferencia nao e evidencia de nada.

### O enfeite nunca pode impedir o essencial (pos-commit)

Depois que o pedido ja esta gravado, tudo o que vem depois e enfeite: enriquecer
a resposta, logar, diagnosticar. **Nada disso pode virar erro para o cliente** —
um 500 ali faz o cliente repetir e **duplicar o pedido**, com segunda baixa de
estoque.

Mas envolver o bloco inteiro num `try/catch` **nao basta, e pode piorar.**
Aconteceu nesta sessao: o `fetchSockets()` (que so alimenta um `console.log`)
rodava **antes** do `emit("new_order")`. Com o `catch` em volta dos dois, uma
falha no diagnostico engolia o erro **e o `emit` nunca acontecia**: o pedido
gravava, o cliente recebia 201, e **a tela da cozinha nao mostrava nada**.
Trocou-se um erro visivel por um invisivel, que e pior.

**A ordem certa:**

1. o que o produto precisa (o `emit`), primeiro;
2. o diagnostico e o log, depois, cada um protegido;
3. a resposta ao cliente, que nunca depende de 1 nem de 2.

E **teste que o essencial aconteceu** mesmo com o enfeite falhando. Um teste que
declara o espiao e nunca o confere deixa passar a remocao da linha inteira —
medido: apagar o `emit` passava com a suite verde.

#### Corolario: `sed -i` neste repo reescreve o arquivo inteiro

Windows, arquivos com CRLF: um `sed -i` para mutar **uma** linha fez o `diff`
contra o backup listar o arquivo **inteiro** como diferente, porque o `sed`
normalizou os fins de linha. O mesmo vale para a restauracao: `cmp` acusa
diferenca que nao e a sua mutacao.

Use python (ou o editor de arquivos) para mutar uma linha, e confira com
`grep -c` antes e depois — a contagem muda de 1 para 0, ou de 0 para 1. E uma
prova que nao depende de fim de linha.

### O `dist/` versionado NAO vai para producao (conferido)

O repo versiona `dist/`, e esta branch nao o atualizou. Isso levantou a duvida
de se o deploy subiria codigo compilado velho. **Nao sobe.** Conferido na
cadeia inteira:

1. `.dockerignore` linha 2 exclui `dist` — o compilado versionado **nao entra**
   no contexto de build.
2. O estagio `compilacao` do Dockerfile roda `npx prisma generate && npm run
   build`, gerando `dist/` do zero a partir do `src/`.
3. O estagio `execucao` faz `COPY --from=compilacao /app/dist ./dist` e sobe com
   `CMD ["node", "dist/server.js"]`.

Ou seja, o `dist/` do git e **peso morto**: nunca chega ao servidor. O que roda
em producao e sempre compilado na hora, do `src/` daquele commit.

**Duas consequencias praticas:**
- Nao e preciso rodar build antes de subir a branch. O `docker compose build`
  faz.
- `npx prisma generate` roda **no build**, entao em producao o cliente Prisma
  **conhece** `Order_Product_Complement`. O SQL cru foi escrito porque o
  `generate` falha com EPERM **nesta maquina Windows**, nao porque a tabela
  seja invisivel em producao. O SQL cru funciona nos dois casos; so nao
  confunda o motivo.

**Fica no backlog:** tirar `dist/` do versionamento. Ele so gera ruido em
`git status` e sustos como este.

### PERIGO: mergear a loja NAO e a mesma coisa que mergear o backend

Esta e a armadilha operacional mais cara desta branch, e nao esta no codigo.

- **Mergear a loja ou o painel E o deploy.** A Vercel sobe sozinha, em minutos,
  sem ninguem pedir.
- **Mergear o backend NAO e o deploy.** O backend sobe por SSH manual na VPS,
  um passo separado que **nunca foi executado nesta maquina** (a chave tem
  passphrase).

Se as tres PRs forem fechadas na mesma sessao, a loja nova sobe em minutos e o
backend antigo continua servindo por **horas ou dias**. Nessa janela:

> a loja manda `{id, quantidade}`, o servidor antigo le so `sc.id` e ignora a
> quantidade, e a checagem de integridade **passa**. "2x Coca" entra como
> **1x Coca** e o cliente e **cobrado por 1**. Em todo pedido com opcao
> repetida. Em silencio.

#### Ordem no dia, com a amarra explicita

1. Backup do banco.
2. Rodar as **consultas 5 e 6** da varredura (ver o documento da varredura).
3. `docker compose build` e a migration, **fora do pico**.
4. Subir o backend e **confirmar o restart**: bater num endpoint e ver
   comportamento novo (por exemplo, um pedido que viole a regra tem de voltar
   400 com a mensagem do grupo).

   **A confirmacao mais barata, sem montar payload a mao:** fazer um pedido
   normal pela loja que esta no ar (a antiga) e conferir que a tabela nova
   recebeu linha:

   ```sql
   SELECT o.id AS pedido, op.id AS linha, op.quantidade AS qt_produto,
          opc.id_complement, opc.quantidade AS qt_opcao,
          opc.preco_unitario
     FROM "Order" o
     JOIN "Order_Product" op  ON op.id_order = o.id
     LEFT JOIN "Order_Product_Complement" opc
            ON opc.id_order_product = op.id
    WHERE o.id = (SELECT MAX(id) FROM "Order")
    ORDER BY op.id;
   ```

   **ARMADILHA, e eu cai nela:** a propria migration faz BACKFILL da tabela
   nova a partir da legada, para TODOS os pedidos antigos. Entao achar linha
   no ultimo pedido nao prova nada se esse pedido for anterior ao deploy —
   ele foi backfillado. A consulta acima so vale se o pedido for NOVO.

   Confirme a idade antes de concluir qualquer coisa:

   ```sql
   SELECT o.id, o."dataHora_order", now() AS agora,
          now() - o."dataHora_order" AS idade
     FROM "Order" o
    WHERE o.id = (SELECT MAX(id) FROM "Order");
   ```

   Idade em minutos = pedido feito depois do deploy, e ai linha na tabela
   nova prova que o codigo novo esta rodando (a escrita e dupla, na tabela
   nova e na legada). Idade em horas ou dias = ninguem fez pedido novo, a
   linha e backfill, e **nao ha confirmacao nenhuma**: faca um pedido com
   complemento e repita. Zero linha num pedido novo = o container subiu com
   o codigo antigo, e **nao** se pode mergear as frentes.
5. **So depois do passo 4 confirmado**, mergear a loja e o painel.

**Nunca feche as tres PRs juntas.** A ordem inversa (loja primeiro) cobra a
menos; a ordem certa custa, no maximo, alguns minutos de mensagem de erro
generica para quem montar um pedido invalido.
