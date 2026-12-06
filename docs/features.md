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

### CRÍTICO — cadastro público virava super-admin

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
- Botões de exportar sem `onClick` em `Reports.tsx` (painel).
- Categoria "Destaques" vazia no cardápio da Ilma's.
- Migração de `strictNullChecks` (loja e painel).
