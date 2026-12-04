# Vitrine de sugestões na página do produto

Data: 2026-12-04
Repositórios afetados: `Sistema-Delivery-backend`, `purple-delivery-dashboard`, `delivery-hub-multitenant`

---

## 1. Intenção

Na página do lanche, enquanto o cliente escolhe ponto da carne e adicionais,
mostrar **sugestões de outros produtos** — bebida, batata — com foto grande e
em destaque, para aumentar o valor do pedido. O lojista escolhe no painel
quais grupos viram vitrine.

O cliente aceita a sugestão e ela **vai junto com o lanche**, na mesma linha
do carrinho e da comanda. Isso foi decidido explicitamente: não é um item
separado.

"Junto" aqui **descreve o que o sistema já faz**, não um texto a
implementar: o nome do item vira `X-Tudo (com adicionais)` e os complementos
aparecem numa sub-linha `+ Coca 350ml`. Nenhum rótulo novo, nenhuma mudança
no caminho do pedido nem na impressão.

### Por que isso cabe nos complementos

Este sistema já tem o mecanismo inteiro. Um grupo de complementos
(`Complements`) aponta para **produtos de verdade** (`Complement.productId`
→ `Product`): foto, descrição, preço próprio ou sobrescrito pelo grupo
(`Complement.preco`), e o consumo de estoque já acontece — `explodirFicha`
percorre `item.product.selectedComplements`.

O que falta não é dado. É **aparência**: hoje todo grupo é renderizado como
uma lista compacta de linhas com miniatura de 64px e checkbox. Uma bebida
vendida assim não se parece com uma oferta.

Portanto a feature é: **um grupo pode ser marcado como "em destaque", e a
loja o renderiza como vitrine em vez de lista.**

---

## 2. Metas

1. O lojista liga/desliga o destaque **por grupo**, no painel, sem ajuda.
2. O grupo em destaque aparece **no topo** da página do produto, antes dos
   grupos normais.
3. Os cartões têm foto grande, nome, preço e um controle de adicionar, em
   carrossel horizontal.
4. O cliente não tropeça no botão "Adicionar ao carrinho" por ter deixado
   para trás uma opção obrigatória que a vitrine empurrou para baixo.
5. A vitrine nunca anuncia o que a loja tirou do ar — grupo desligado ou
   produto inativo/sem estoque não aparece.
6. Nada muda para quem não ligar o destaque, **com duas exceções acordadas**
   (ver 8.7): o filtro de disponibilidade na página do produto, que hoje é um
   bug, e a frase que explica o botão bloqueado, que hoje é código morto.

## 3. Não-metas

- **Sugestão como item separado do carrinho.** Decidido contra.
- **Sugestão automática / "quem comprou isto levou aquilo".** O lojista
  escolhe à mão. Nenhuma inteligência.
- **Mudar preço, estoque, ficha técnica ou comanda.** O caminho do
  complemento já existe e não se toca nele.
- **Levar o destaque para o iFood.** `ifoodOptionGroupId` continua como está;
  o iFood tem o layout dele e não lê este campo.
- **Vitrine no carrinho, no checkout ou na home.** Só a página do produto.

## 4. Anti-metas (o que seria fracasso mesmo funcionando)

- O cliente adicionar uma Coca sem perceber. A vitrine convida; não empurra.
  Nada é pré-marcado, nada entra sozinho no carrinho.
- A página ficar tão longa que o botão de finalizar suma — por isso carrossel
  e não grade.
- Um grupo obrigatório ficar escondido abaixo da vitrine e o cliente travar
  no botão sem entender por quê. É exatamente o que o aviso da A2 evita.
- O lojista precisar cadastrar a Coca duas vezes (uma como produto, outra
  como sugestão).

## 5. Restrições

- **O backend sobe à mão.** Os dois frontends fazem deploy sozinhos na Vercel
  ao empurrar para `main`; o backend exige SSH na VPS, backup do banco e
  `docker compose up -d --build`. Coluna nova = migration = deploy manual.
- **A ordem de deploy pode inverter.** Se os frontends subirem antes do
  backend, `destaque` chega `undefined`, que é falso — e tudo renderiza como
  hoje. Seguro nos dois sentidos, sem guarda extra.
- **`strictNullChecks` está desligado** no painel; a linha-base de erros de
  tipo é 8. Não aumentar.
- Painel typecheck: `tsc --noEmit -p tsconfig.app.json` (a raiz não confere
  nada).
- Multi-tenant: tudo passa por `tenantSlug`; nenhuma consulta nova pode
  escapar do filtro de tenant.

---

## 6. Abordagens consideradas

### A. Coluna `destaque` no grupo de complementos — **ESCOLHIDA**

`Complements.destaque Boolean @default(false)`. Switch no formulário do
grupo, no painel. A loja separa os grupos em destaque dos normais e usa um
componente diferente para cada um.

- **A favor:** controle explícito, grupo a grupo. "Ponto da carne" continua
  lista; "Que tal uma bebida?" vira vitrine. Reaproveita todo o caminho de
  preço, estoque e comanda que já funciona.
- **Contra:** migration e deploy manual do backend.

### B. Regra implícita, sem coluna nova

Todo grupo **opcional** (`min_escolha` 0) cujos itens tenham foto vira
destaque automaticamente.

- **A favor:** sobe só na Vercel, hoje, sem tocar no servidor.
- **Contra:** não é configuração, é adivinhação. Para tirar um grupo do
  destaque o lojista teria de torná-lo obrigatório — que é outra coisa. Com
  dois grupos opcionais, não há como destacar só um.
- **Descartada:** o pedido foi "que eu pudesse configurar no painel", e esta
  não configura.

### C. Entidade nova `Sugestao`, separada dos complementos

Tabela própria ligando produto → produtos sugeridos.

- **Descartada** pela decisão de que a sugestão vai junto com o lanche. Sendo
  junto, ela seria uma cópia do grupo de complementos, com dois lugares no
  painel para cadastrar a mesma Coca e dois caminhos de estoque para manter.

---

## 7. O layout, decidido com mockups

O lojista viu três layouts e a página inteira desenhada em tela de celular.

**Escolhido: carrossel horizontal, no topo, com aviso do obrigatório.**

```
┌─────────────────────────────┐
│   foto do lanche            │
├─────────────────────────────┤
│ X-Tudo da Ilma's            │
│ Blend 180g, queijo, bacon…  │
│ R$ 32,00                    │
├─────────────────────────────┤
│ ⚠ Role para baixo para      │  ← só se houver grupo obrigatório
│   escolher o ponto da carne │     ainda não atendido
├─────────────────────────────┤
│ Que tal uma bebida?         │
│ Deslize para ver tudo →     │
│ ┌──────┐ ┌──────┐ ┌───     │
│ │ foto │ │ foto │ │ fo     │  ← carrossel, cartões ~118px
│ │      │ │      │ │        │
│ └──────┘ └──────┘ └───     │
│ Coca 350ml  Batata 400g     │
│ + R$ 8,00   + R$ 24,00      │
│ [Adicionar] [Adicionar]     │
├ ─ ─ ─ fim da tela ─ ─ ─ ─ ─ ┤
│ ┌─ Ponto da carne ─┬──────┐ │  ← borda vermelha enquanto
│ │                  │OBRIG.│ │     não atendido
│ │ ○ Ao ponto       │      │ │
│ │ ○ Bem passado    │      │ │
│ └──────────────────┴──────┘ │
│ ┌─ Adicionais ──┬─ até 5 ─┐ │
│ └───────────────┴─────────┘ │
├─────────────────────────────┤
│ Total: R$ 32,00             │
│ [ Adicionar ao carrinho ]   │
└─────────────────────────────┘
```

Rejeitados: grade de dois (página fica longa demais, botão de finalizar some)
e faixa larga um-por-linha (só aguenta 2 ou 3 produtos).

### Regras do aviso

- Aparece **somente** quando existe pelo menos um grupo obrigatório
  (`min_escolha ≥ 1`) ainda **não atendido** e que **não está em destaque**.
  Um grupo obrigatório que o lojista pôs em destaque já está visível no topo
  — avisar sobre ele seria apontar para o que a pessoa está olhando.
- Some assim que a escolha é feita.
- Nomeia o grupo pelo texto que o cliente lê (`titulo` ou, na falta,`nome`).
- Com mais de um pendente, nomeia o primeiro e diz quantos faltam.

---

## 8. As decisões já tomadas

### 8.1 Banco

```prisma
model Complements {
  // …
  /// Grupo que a loja mostra como VITRINE em vez de lista.
  ///
  /// E so aparencia: preco, estoque, comanda e regras de escolha
  /// continuam identicos aos de qualquer grupo. O que muda e o cliente
  /// ver cartoes grandes com foto no topo da pagina, em vez de linhas
  /// com miniatura no meio dela.
  destaque Boolean @default(false)
}
```

Migration **aditiva** (`ADD COLUMN ... NOT NULL DEFAULT false`): nenhum grupo
existente muda de comportamento, e a versão antiga do código convive com a
coluna. Mesmo assim o deploy faz backup antes — "aditiva" é afirmação sobre o
texto da migration, não sobre o que o Postgres fará num banco que ninguém
inspecionou hoje.

### 8.2 Backend

- `createComplementsGroup` e `updateComplementsGroup` passam a aceitar
  `destaque`, no mesmo padrão dos campos vizinhos: no update, `if ("destaque"
  in req.body)`, convertendo para booleano de forma explícita (`=== true ||
  === "true"`), porque o corpo pode chegar de formulário.
- **A coluna nova viaja sozinha.** `productController` usa `include`, não
  `select` — nada a plumbar para `destaque` chegar na loja.
- **Mas a leitura tem um bug, e ele entra nesta entrega** (decidido pelo
  lojista). `getProductById` — a rota que serve exatamente a página onde a
  vitrine vai morar — monta os complementos **sem nenhum filtro**:

  ```ts
  complements: { include: { items: { include: { product: {…} } } } }
  ```

  O endpoint da lista (`getProductsByTenantActive`) tem os dois filtros, com
  comentários explicando por quê: `where: { ativo: true }` no grupo e
  `where: { product: { ativo: true, ...semEstoqueFicaDeFora } }` nos itens.
  A página do produto ficou de fora.

  Consequência hoje: grupo que o lojista desligou e opção esgotada **já
  aparecem** na página do produto. Passa despercebido porque é uma linha de
  64px. Virando cartão grande no topo, vira uma Coca esgotada em destaque.

  O conserto é espelhar o endpoint da lista: mesmo `filtroDeEstoque(
  tenant.estoqueFechaCardapio)`, mesmos dois `where`. Como `getProductById`
  busca por `tenant: { slug }` e não carrega o tenant, será preciso
  carregá-lo (ou fazer o `findUnique` do tenant antes) para ler
  `estoqueFechaCardapio` — a política é do tenant.

  **Isto muda o que o cliente vê em toda loja, com ou sem vitrine.** Foi
  aceito explicitamente: opção que a loja tirou do ar deixa de ser
  oferecida. Teste cobrindo os dois filtros é obrigatório aqui.
- Teste do controller no padrão do `complementsController.titulo.test.ts`
  (roda contra Postgres local em `localhost:5432/foxdelivery_test`).

### 8.3 Painel (`purple-delivery-dashboard`)

- No formulário do grupo (`src/pages/Complements.tsx`, componente de
  formulário por volta da linha 614), um `Switch`: **"Mostrar como vitrine no
  topo do produto"**, com uma linha de ajuda explicando que os itens aparecem
  em cartões grandes com foto e que **item sem foto fica com um quadro
  cinza** — é o aviso que evita uma vitrine feia por descuido.
- Na lista de grupos, um selo indicando quais estão em destaque, no mesmo
  lugar onde hoje aparece `No cardápio: "…"`.
- `destaque` entra no estado do formulário e no `payload` de salvar.

### 8.4 Loja (`delivery-hub-multitenant`)

- `src/types/ComplementGroup.ts` ganha `destaque?: boolean`. **Opcional de
  propósito:** se os frontends subirem antes do backend, o campo vem
  `undefined` e a página renderiza como hoje.
- Lógica pura, em arquivo próprio e testada (vitest), separando os grupos e
  decidindo o aviso. Nada de `.filter()` espalhado dentro do JSX — é o padrão
  que `filtrarAlvos.ts` já estabeleceu no painel.
- **A loja não tem vitest hoje** — nem dependência, nem script `test`, nem um
  único `*.test.*`. Este será o primeiro teste do repositório. Instalar como
  `devDependency` **com npm**: o `package-lock.json` é de 29/11 e o
  `bun.lockb` é de agosto, obsoleto. Dependência de desenvolvimento não entra
  no bundle nem muda o build da Vercel.
- O carrossel usa `embla-carousel-react`, que **já é dependência da loja** —
  nenhuma biblioteca nova.
- **A vitrine anuncia o limite antes de o cliente esbarrar nele.** O
  cabeçalho do carrossel leva o mesmo selo que o grupo normal já mostra
  (`Escolha de X a Y opções`). Sem isso, num grupo "até 2 bebidas" o terceiro
  clique dispara um toast vermelho de erro — contrariando a anti-meta de que
  a vitrine convida e não empurra.
- **Grupo obrigatório marcado como destaque** leva o selo de obrigatório no
  cabeçalho do carrossel, como qualquer outro grupo obrigatório. Ele fica
  fora do aviso (já está visível no topo), mas não fica sem marca nenhuma.
- Componente novo `VitrineDeSugestoes`, montado **antes** do bloco de grupos
  em `ProductDetail.tsx`.
- Os controles do cartão espelham as regras do grupo, sem inventar
  comportamento novo:
  - grupo sem repetição → botão que alterna "Adicionar" / "Adicionado",
    chamando o mesmo `handleComplementChange(group.id, item, 1 | 0)`;
  - grupo com repetição → contador `−  n  +`, igual ao de hoje.
- Preço no cartão sai do `precoDaOpcao` que já existe, **respeitando a regra
  do zero que não se anuncia**: opção inclusa não mostra "+R$ 0,00". Se o
  preço efetivo for zero, o cartão diz "Incluso".
- Item sem foto recebe um quadro neutro com o nome, nunca some do grupo —
  sumir faria o cliente não conseguir escolher algo que o lojista cadastrou.
- Mais de um grupo em destaque: carrosséis empilhados, na ordem em que vêm.
- Grupo em destaque **inativo** não chega à loja — mas só depois do conserto
  de 8.2. Sem ele, chega. A loja não precisa filtrar de novo; o filtro mora
  no backend, onde já mora o do cardápio.

### 8.5 Acessibilidade e qualidade visual

O detector de design roda como hook na máquina de quem desenvolve, não é
configuração de nenhum dos três repositórios — então não dá para confiar que
ele rodou. Os limiares abaixo valem como regra escrita, e devem ser
conferidos à mão. Ele foi silenciado **apenas** nos arquivos de mockup
descartável deste brainstorming:

- texto funcional ≥ 11px, corpo ≥ 14px;
- contraste WCAG AA;
- ≥ 12px de respiro dentro de cartões com borda;
- o carrossel precisa funcionar no teclado (rolagem por `Tab` até o cartão,
  foco visível) e ter `aria-label` dizendo que é uma lista de sugestões;
- a cor do botão é a cor da loja (`currentTenant.main_color`), como no resto
  da página.

### 8.6 Ordem de deploy

1. Backend primeiro: migration + `docker compose -f docker-compose.prod.yml
   up -d --build`, com backup antes. A migration é aplicada pelo serviço
   `migracao` do compose, que termina antes de a api subir.
2. Depois os frontends (`main` → Vercel).
3. **Validar numa loja de teste descartável**, não na Ilma's. Não existe
   tenant de homologação hoje; criar um, com dois ou três produtos e um
   grupo em destaque, faz parte desta entrega. A Ilma's só recebe a vitrine
   quando o lojista ligar o switch, no momento que ele escolher.

Invertida a ordem, nada quebra — só não aparece até o backend subir.

**Atenção na hora do deploy:** o filtro de disponibilidade (8.2) começa a
valer para toda loja no instante em que o backend sobe, independente de
switch. Opções esgotadas ou de grupo desligado somem da página do produto
nesse momento. Isso é o conserto pedido, mas é visível — vale subir fora do
pico.

### 8.7 As duas exceções à meta 6

A meta 6 diz que nada muda para quem não ligar o destaque. Duas coisas
mudam, e as duas foram decididas de propósito:

1. **O filtro de disponibilidade na página do produto** (8.2). Decisão do
   lojista. Hoje é um bug: a página oferece o que a loja tirou do ar.

2. **A frase que explica o botão bloqueado.** Em `ProductDetail.tsx:396`:

   ```jsx
   {!isCartButtonDisabled && !areAllRulesMet && <p …>Por favor, verifique as opções obrigatórias.</p>}
   ```

   Como `isCartButtonDisabled = !product?.ativo || !areAllRulesMet`, a
   condição `!isCartButtonDisabled && !areAllRulesMet` **nunca é
   verdadeira**. A frase é código morto e nunca apareceu para ninguém. Hoje,
   com opção obrigatória faltando, o cliente tem botão apagado e nenhuma
   explicação — que é exatamente o problema que a meta 4 quer resolver.

   Conserto: a condição vira `!areAllRulesMet && product?.ativo`. É uma
   linha, e só acrescenta uma explicação onde não havia nenhuma.

**O que NÃO muda fora da vitrine:** a borda vermelha e o selo "Obrigatório"
no grupo normal, que apareceram no mockup aprovado, valem **somente nas
páginas que têm vitrine**. Numa página sem grupo em destaque, nada foi
empurrado para baixo da dobra e o grupo obrigatório continua com o selo
neutro de hoje. Esta é uma decisão minha, para manter a meta 6 de pé —
estava em aberto no mockup.

---

## 9. O que fica a cargo de quem constrói

- Largura exata do cartão, espaçamento e comportamento de `scroll-snap`.
- Se o carrossel ganha setas no desktop, onde a página é de duas colunas.
- Texto final do switch no painel e do aviso na loja (as frases aqui são
  ponto de partida, não contrato).
- Onde exatamente o arquivo de lógica pura mora na loja.
- Se vale um `aria-live` no aviso, ou se basta ele aparecer e sumir.
