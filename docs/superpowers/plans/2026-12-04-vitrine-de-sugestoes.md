# Vitrine de sugestões — plano de implementação

> **Para quem executa com agentes:** SUB-SKILL OBRIGATÓRIA: use
> `superpowers:subagent-driven-development` (recomendado) ou
> `superpowers:executing-plans` para implementar tarefa a tarefa. Os passos
> usam caixas (`- [ ]`) para acompanhamento.

**Objetivo:** permitir que o lojista marque um grupo de complementos como
"em destaque", e a loja o mostre como carrossel de cartões grandes no topo
da página do produto, em vez de lista compacta no meio dela.

**Arquitetura:** uma coluna booleana no grupo (`Complements.destaque`) decide
a aparência; nada do caminho de preço, estoque, carrinho ou comanda muda. A
loja separa os grupos em dois conjuntos por lógica pura testada e renderiza
cada conjunto com um componente diferente. Junto vai o conserto de dois bugs
que a vitrine tornaria visíveis: a rota da página do produto não filtra
indisponíveis, e a frase que explica o botão bloqueado é código morto.

**Stack:** Node/Express/Prisma/Postgres (backend, vitest contra Postgres
local); React + Vite + shadcn/ui + Tailwind (painel e loja, vitest).

**Spec:** `docs/superpowers/specs/2026-12-04-vitrine-de-sugestoes-design.md`
(neste mesmo repositório). Leia antes de começar.

## Restrições globais

- Os três repositórios ficam lado a lado em
  `c:\Users\ja no cabeção\Desktop\Projetos\Delivery\`:
  `Sistema-Delivery-backend`, `purple-delivery-dashboard`,
  `delivery-hub-multitenant`.
- **Nunca dar `git add` no `.env` do painel** (está versionado e contém
  `NEXTAUTH_SECRET`) nem no `dist/` do backend (também versionado). Os dois
  aparecem como modificados em todo `git status`. Adicione arquivo por
  arquivo, nunca `git add -A`.
- O backend sobe **à mão** na VPS; os dois frontends sobem sozinhos na Vercel
  ao empurrar para `main`. Nenhuma tarefa aqui faz deploy.
- Painel: typecheck é `npm run typecheck` (usa `-p tsconfig.app.json`; a raiz
  não confere nada). **A linha-base é 8 erros pré-existentes** — não
  aumentar.
- Loja: `npm run typecheck`. Gerenciador é **npm** (`package-lock.json` é de
  29/11; o `bun.lockb` é de agosto e está obsoleto).
- `strictNullChecks` está desligado nos dois frontends.
- Comentários e identificadores novos em português, como o resto do código.
  Comentário explica **por quê**, não o quê.
- Texto funcional ≥ 11px, corpo ≥ 14px, contraste WCAG AA, ≥ 12px de respiro
  dentro de cartão com borda.
- Nada de `.filter()` espalhado dentro do JSX: decisão vai para arquivo de
  lógica pura com teste.

## Foco de revisão

Casos que a spec implica e que precisam de teste próprio. Cada um já está
atribuído à tarefa dona do código.

1. **`destaque` ausente** (frontends no ar antes do backend): campo chega
   `undefined`, e a página precisa renderizar exatamente como hoje. — Tarefa 4
2. **Grupo em destaque sem nenhum item** (todos filtrados por inativo ou
   esgotado): não pode virar carrossel vazio com título. — Tarefa 4
3. **Opção com preço efetivo zero** (inclusa no combo): o cartão diz
   "Incluso", nunca "+ R$ 0,00". — Tarefa 5
4. **Opção sem foto** dentro de um grupo em destaque: quadro neutro com o
   nome; nunca sumir, ou o cliente não consegue escolher o que o lojista
   cadastrou. — Tarefa 5 (render), conferido **à mão** no Passo 6 da Tarefa 6
   e plantado de propósito pelo script da Tarefa 7. Não tem teste
   automatizado: a loja não tem ambiente de teste de componente React, e
   montar um só para isto é desproporcional.
5. **Grupo obrigatório marcado como destaque**: fica fora do aviso (já está
   no topo), mas leva o selo de obrigatório no cabeçalho do carrossel. —
   Tarefas 4 e 5

---

### Task 1: Backend — coluna `destaque` e sua gravação

Repositório: `Sistema-Delivery-backend`

**Arquivos:**
- Modificar: `prisma/schema.prisma` (model `Complements`, ~linha 280)
- Criar: `prisma/migrations/20261204120000_grupo_em_destaque/migration.sql`
- Modificar: `src/controllers/complementsController.ts`
  (`createComplementsGroup` ~linha 38, `updateComplementsGroup` ~linha 158)
- Teste: `src/controllers/complementsController.destaque.test.ts`

**Interfaces:**
- Consome: nada.
- Produz: `Complements.destaque: Boolean @default(false)`, aceito no corpo de
  `POST /:tenantSlug/complements` e `PUT /:tenantSlug/complements/:groupId`
  sob a chave `destaque`.

- [ ] **Passo 1: Escrever o teste que falha**

Em `src/controllers/complementsController.destaque.test.ts`, no padrão de
`complementsController.titulo.test.ts` (mesmo `mockRes`, mesmo helper
`tenant()`, mesmo `req()`; use `SLUG = "test-destaque-compl"`):

```ts
describe("destaque do grupo de complementos", () => {
  it("nasce false quando ninguem manda nada", /* create sem `destaque` → res.body.destaque === false */);
  it("grava true quando mandado", /* create com destaque: true */);
  it("aceita a string 'true' do formulario", /* create com destaque: "true" → true */);
  it("desliga no update", /* update com destaque: false → false */);
  it("update sem a chave nao mexe no valor", /* grupo com true, update { nome } → segue true */);
});
```

- [ ] **Passo 2: Rodar e ver falhar**

`npm test -- complementsController.destaque`
Esperado: FALHA (a coluna não existe / `destaque` indefinido).

- [ ] **Passo 3: Adicionar a coluna ao schema**

Em `model Complements`, campo `destaque Boolean @default(false)`, com
comentário `///` explicando que é **só aparência** — preço, estoque, comanda
e regras de escolha continuam idênticos aos de qualquer grupo.

- [ ] **Passo 4: Escrever a migration à mão**

`ALTER TABLE "Complements" ADD COLUMN "destaque" BOOLEAN NOT NULL DEFAULT false;`

Aditiva de propósito: nenhum grupo existente muda de comportamento, e a
versão antiga do código convive com a coluna.

- [ ] **Passo 5: Aplicar localmente e gerar o client**

`npx prisma migrate dev` e `npx prisma generate`.

- [ ] **Passo 6: Aceitar `destaque` nos dois controllers**

- `createComplementsGroup`: tirar `destaque` do `req.body` e gravar.
- `updateComplementsGroup`: `if ("destaque" in req.body)`, seguindo o padrão
  já usado para `titulo` e `max_por_opcao`.
- A conversão é explícita — `destaque === true || destaque === "true"` —
  porque o corpo pode chegar de formulário, onde booleano vira string.

- [ ] **Passo 7: Rodar e ver passar**

`npm test -- complementsController.destaque` → PASSA.
`npm test` inteiro → sem regressão.

- [ ] **Passo 8: Commit**

```bash
git add prisma/schema.prisma prisma/migrations/20261204120000_grupo_em_destaque src/controllers/complementsController.ts src/controllers/complementsController.destaque.test.ts
git commit -m "feat: grupo de complementos pode ser marcado como destaque"
```

---

### Task 2: Backend — a página do produto para de oferecer o indisponível

Repositório: `Sistema-Delivery-backend`

Bug que já existe, independente da vitrine: `getProductById` monta os
complementos sem nenhum `where`, enquanto `getProductsByTenantActive` filtra
grupo inativo e opção inativa/esgotada. Hoje passa despercebido porque é uma
linha de 64px; virando cartão grande, vira uma Coca esgotada em destaque.

**Arquivos:**
- Modificar: `src/controllers/productController.ts`, `getProductById`
  (~linha 108-150)
- Teste: `src/controllers/productController.disponibilidade.test.ts`

**Interfaces:**
- Consome: `filtroDeEstoque(fecha: boolean): { disponivel?: true }` e
  `estoqueFechaCardapio(prisma, tenantId): Promise<boolean>`, de
  `src/services/estoque/estoqueFechaCardapio.ts`.
- Produz: nada de novo; a resposta de
  `GET /:tenantSlug/products/:productId` passa a omitir grupo inativo e
  opção indisponível.

- [ ] **Passo 1: Escrever o teste que falha**

```ts
describe("getProductById só oferece o que está no ar", () => {
  it("omite grupo inativo", /* grupo ativo:false → nao aparece em complements */);
  it("omite opcao cujo produto esta inativo", /* item.product.ativo false → fora */);
  it("com estoqueFechaCardapio=true, omite opcao sem estoque", /* disponivel:false → fora */);
  it("com estoqueFechaCardapio=false, mantem a opcao sem estoque", /* disponivel:false → DENTRO */);
  it("mantem grupo e opcao normais", /* o caso feliz nao pode ser filtrado junto */);
});
```

O quarto teste é o que impede o conserto de virar bloqueio: a política é do
lojista, e quem usa estoque como custo e não como semáforo não pode perder
venda.

- [ ] **Passo 2: Rodar e ver falhar**

`npm test -- productController.disponibilidade` → FALHA nos quatro primeiros.

- [ ] **Passo 3: Espelhar o filtro do endpoint da lista**

Em `getProductById`, antes do `findFirst`: carregar o tenant pelo slug para
ler `estoqueFechaCardapio` (a política é do tenant, e o `findFirst` atual só
navega por `tenant: { slug }` sem trazê-lo), e montar
`const semEstoqueFicaDeFora = filtroDeEstoque(fecha);`.

No `include`, aplicar os mesmos dois `where` de `getProductsByTenantActive`:
`where: { ativo: true }` no grupo e
`where: { product: { ativo: true, ...semEstoqueFicaDeFora } }` nos itens.

Tenant inexistente continua 404, como hoje.

- [ ] **Passo 4: Rodar e ver passar**

`npm test -- productController` → PASSA. `npm test` inteiro → sem regressão.

- [ ] **Passo 5: Commit**

```bash
git add src/controllers/productController.ts src/controllers/productController.disponibilidade.test.ts
git commit -m "fix: pagina do produto nao oferece grupo desligado nem opcao esgotada"
```

---

### Task 3: Painel — o interruptor do destaque

Repositório: `purple-delivery-dashboard`

**Arquivos:**
- Modificar: `src/types/Complements.ts`
- Modificar: `src/pages/Complements.tsx` (tipo de `onSalvar` ~linha 612,
  estado do formulário ~linha 620, `payload` do submit ~linha 689, lista de
  grupos ~linha 410)

**Interfaces:**
- Consome: `destaque` da Tarefa 1.
- Produz: o formulário manda `destaque: boolean` no corpo de salvar.

- [ ] **Passo 1: Tipo**

`src/types/Complements.ts`: `destaque?: boolean;` — **opcional**, porque o
painel pode estar no ar antes do backend.

- [ ] **Passo 2: Estado e payload do formulário**

- `const [destaque, setDestaque] = useState(grupo?.destaque ?? false);`
- `destaque: boolean` entra no tipo do `onSalvar` e no objeto do submit.
- O chamador (`onSalvar`, ~linha 828) repassa `destaque` no corpo da
  requisição.

- [ ] **Passo 3: O controle na tela**

Um `Switch` (já importado no arquivo) rotulado **"Mostrar como vitrine no
topo do produto"**, com uma linha de ajuda em `text-muted-foreground`:
que os itens aparecem em cartões grandes com foto, e que **item sem foto
fica com um quadro cinza** — é o aviso que evita uma vitrine feia por
descuido.

- [ ] **Passo 4: Selo na lista de grupos**

Na célula do nome (~linha 410), abaixo da linha `No cardápio: "…"`, um
`Badge` discreto quando `grupo.destaque` for verdadeiro, para a lista dizer
quais grupos estão em vitrine sem precisar abrir cada um.

- [ ] **Passo 5: Conferir**

`npm run typecheck` → **8 erros, os mesmos de antes**. `npm test` → passa.
`npm run build` → passa.

- [ ] **Passo 6: Commit**

```bash
git add src/types/Complements.ts src/pages/Complements.tsx
git commit -m "feat: interruptor de vitrine no grupo de complementos"
```

---

### Task 4: Loja — vitest, tipo e a lógica que decide a tela

Repositório: `delivery-hub-multitenant`. **Este repositório não tem teste
nenhum hoje** — nem dependência, nem script, nem um `*.test.*`. Esta tarefa
monta o runner junto com o primeiro teste.

**Arquivos:**
- Modificar: `package.json` (devDependency `vitest`, scripts `test` e
  `test:watch`)
- Criar: `vitest.config.ts` (copiar o do painel: `environment: "node"`,
  `include: ["src/**/*.test.ts"]`, alias `@` → `./src`)
- Modificar: `src/types/ComplementGroup.ts`
- Criar: `src/lib/vitrineDoProduto.ts`
- Teste: `src/lib/vitrineDoProduto.test.ts`

**Interfaces:**
- Consome: `ComplementGroup` e `ComplementItem` de `src/types/`.
- Produz, em `src/lib/vitrineDoProduto.ts`:

```ts
export type SelectedComplements = {
  [groupId: number]: { itemId: number; quantity: number }[];
};
export function tituloDoGrupo(grupo: ComplementGroup): string;
export function grupoEhObrigatorio(grupo: ComplementGroup): boolean;
export function gruposEmDestaque(grupos: ComplementGroup[] | undefined): ComplementGroup[];
export function gruposNormais(grupos: ComplementGroup[] | undefined): ComplementGroup[];
export type PendenciaObrigatoria = { titulo: string; quantosFaltam: number } | null;
export function pendenciaObrigatoria(
  grupos: ComplementGroup[] | undefined,
  selecionados: SelectedComplements,
): PendenciaObrigatoria;
```

`SelectedComplements` sai de dentro de `ProductDetail.tsx` (onde hoje é tipo
local, ~linha 20) para cá, porque a vitrine precisa do mesmo tipo.

- [ ] **Passo 1: Instalar o runner**

```bash
npm install --save-dev vitest
```

Scripts `"test": "vitest run"` e `"test:watch": "vitest"`, iguais aos do
painel. Dependência de desenvolvimento não entra no bundle nem muda o build
da Vercel.

- [ ] **Passo 2: Escrever os testes que falham**

```ts
describe("gruposEmDestaque", () => {
  it("devolve so os marcados", /* destaque true vs false */);
  it("destaque ausente conta como falso", /* undefined → fora. Frontend novo + backend velho */);
  it("grupo sem item nenhum fica de fora", /* items: [] → nao vira carrossel vazio */);
  it("grupos sem destaque nenhum devolve lista vazia", /* o caso de hoje */);
  it("lista de grupos ausente nao quebra", /* undefined → [] */);
});

describe("gruposNormais", () => {
  it("devolve o complemento exato de gruposEmDestaque", /* a uniao reconstroi a lista */);
  it("mantem grupo em destaque vazio aqui", /* se nao virou vitrine, segue como lista */);
});

describe("pendenciaObrigatoria", () => {
  it("nula quando nao ha grupo obrigatorio", /* min_escolha 0 */);
  it("nula quando o obrigatorio ja foi atendido", /* selecao satisfaz o minimo */);
  it("nomeia o grupo pendente pelo titulo do cliente", /* titulo vence nome */);
  it("cai no nome quando nao ha titulo", /* titulo null */);
  it("ignora o obrigatorio que esta em destaque", /* ja visivel no topo */);
  it("NAO ignora o obrigatorio marcado destaque que ficou sem itens", /* destaque true + items [] → volta a contar como pendencia */);
  it("conta quantos faltam quando ha mais de um", /* quantosFaltam */);
});

describe("tituloDoGrupo", () => {
  it("titulo em branco cai no nome", /* "   " → nome */);
});
```

- [ ] **Passo 3: Rodar e ver falhar**

`npm test` → FALHA (módulo não existe).

- [ ] **Passo 4: Tipo e implementação**

- `src/types/ComplementGroup.ts`: `destaque?: boolean;` — **opcional de
  propósito**: se os frontends subirem antes do backend, o campo vem
  `undefined`, é falso, e a página renderiza como hoje.
- `src/lib/vitrineDoProduto.ts`: as funções acima. `grupoEhObrigatorio` é
  `(grupo.min_escolha ?? 0) >= 1`. `pendenciaObrigatoria` usa a mesma
  contagem que `areAllRulesMet` já faz em `ProductDetail.tsx:152` — conta as
  OPÇÕES DISTINTAS escolhidas (`selection.length`) e compara com `min_escolha`. NÃO somar `quantity`: duas Cocas iguais não satisfazem um mínimo de duas opções, e o aviso tem de concordar com o botão.
- **`pendenciaObrigatoria` ignora o grupo apenas se ele estiver no resultado
  de `gruposEmDestaque`**, não pela bandeira `destaque` sozinha. A razão
  escrita na spec é "já está visível no topo"; um grupo marcado como
  destaque mas sem itens não é carrossel nenhum, e ignorá-lo deixaria o
  cliente com o botão travado e nenhuma explicação — o problema que a meta 4
  existe para resolver.
- Comentário no topo explicando por que `destaque` é opcional e por que o
  grupo em destaque vazio não vira carrossel.

- [ ] **Passo 5: Rodar e ver passar**

`npm test` → PASSA. `npm run typecheck` → sem erro novo.

- [ ] **Passo 6: Commit**

```bash
git add package.json package-lock.json vitest.config.ts src/types/ComplementGroup.ts src/lib/vitrineDoProduto.ts src/lib/vitrineDoProduto.test.ts
git commit -m "feat: logica da vitrine do produto, com o primeiro teste da loja"
```

---

### Task 5: Loja — o carrossel

Repositório: `delivery-hub-multitenant`

**Arquivos:**
- Criar: `src/components/produto/VitrineDeSugestoes.tsx`
- Teste: o caso 3 do Foco de revisão (preço zero) vira teste da função de
  rótulo abaixo. O caso 4 (opção sem foto) é conferido à mão — a loja não
  tem ambiente de teste de componente React.
- Criar: `src/lib/rotuloDaOpcao.ts` + `src/lib/rotuloDaOpcao.test.ts`

**Interfaces:**
- Consome: `gruposEmDestaque`, `tituloDoGrupo`, `grupoEhObrigatorio`,
  `SelectedComplements` (Tarefa 4); `precoDaOpcao` de `@/lib/precoDaOpcao`;
  `embla-carousel-react`, **já instalado** (`^8.6.0`).
- Produz:

```tsx
export function VitrineDeSugestoes(props: {
  grupos: ComplementGroup[];
  selecionados: SelectedComplements;
  corDaLoja?: string;
  onMudarOpcao: (groupId: number, item: ComplementItem, novaQuantidade: number) => void;
}): JSX.Element | null;
```

e, em `src/lib/rotuloDaOpcao.ts`:

```ts
export function rotuloDePreco(opcao: OpcaoComPreco): string;
```

- [ ] **Passo 1: Escrever o teste que falha**

```ts
describe("rotuloDePreco", () => {
  it("preco normal vira '+ R$ 8,00'", /* precoNoGrupo null, product.preco 8 */);
  it("preco zero vira 'Incluso'", /* precoNoGrupo 0 → nunca "+ R$ 0,00" */);
  it("preco do grupo vence o do produto", /* precoNoGrupo 5, product.preco 8 → 5 */);
});
```

A regra do zero que não se anuncia: opção inclusa no combo não pode
prometer um acréscimo que não existe.

- [ ] **Passo 2: Rodar e ver falhar** — `npm test` → FALHA.

- [ ] **Passo 3: Implementar `rotuloDePreco`** em `src/lib/rotuloDaOpcao.ts`,
  sobre o `precoDaOpcao` que já existe.

- [ ] **Passo 4: Rodar e ver passar** — `npm test` → PASSA.

- [ ] **Passo 5: Escrever o componente**

Um bloco por grupo, empilhados na ordem recebida. Cada bloco:

- Cabeçalho: `tituloDoGrupo(grupo)` em destaque, mais o **mesmo selo de
  limite que o grupo normal já mostra** (`Escolha de X a Y opções`) e, se
  `grupoEhObrigatorio(grupo)`, o selo de obrigatório. Sem o selo de limite,
  num grupo "até 2 bebidas" o terceiro clique dispara um toast vermelho de
  erro — erro em resposta a um convite.
- Carrossel horizontal com `embla-carousel-react`. Cartão de ~118px de
  largura no telefone. `scroll-snap` por cartão.
- Cartão: foto (`item.product.img`) em ~104px de altura; **sem foto, um
  quadro neutro com o nome dentro** — nunca sumir, ou o cliente não consegue
  escolher o que o lojista cadastrou. Abaixo: nome, `rotuloDePreco(item)`, e
  o controle.
- Controle espelha as regras do grupo, chamando sempre `onMudarOpcao`:
  - sem repetição (`max_por_opcao` nulo ou 1) → botão que alterna
    "Adicionar" / "Adicionado", mandando `1` ou `0`;
  - com repetição → contador `−  n  +`, mandando a quantidade nova, com o
    teto de `item.max_escolha ?? grupo.max_por_opcao ?? 1`.
- Cor do botão: `corDaLoja`, como no resto da página.
- Acessibilidade: o carrossel recebe `aria-label` dizendo que é uma lista de
  sugestões; cada cartão é alcançável por `Tab` com foco visível.
- Devolve `null` se `grupos` vier vazio.
- Limiares do detector de design valem aqui (≥ 11px funcional, ≥ 14px corpo,
  ≥ 12px de respiro, contraste AA). Ele roda como hook na máquina de quem
  desenvolve e não é configuração do repositório — conferir à mão.

- [ ] **Passo 6: Conferir** — `npm run typecheck` sem erro novo;
  `npm run build` passa.

- [ ] **Passo 7: Commit**

```bash
git add src/components/produto/VitrineDeSugestoes.tsx src/lib/rotuloDaOpcao.ts src/lib/rotuloDaOpcao.test.ts
git commit -m "feat: carrossel de sugestoes com cartoes grandes"
```

---

### Task 6: Loja — montar a vitrine na página e consertar o aviso

Repositório: `delivery-hub-multitenant`

**Arquivos:**
- Modificar: `src/pages/ProductDetail.tsx` (tipo local ~linha 20, montagem do
  JSX ~linha 240, condição morta linha 396)

**Interfaces:**
- Consome: tudo das Tarefas 4 e 5.
- Produz: nada que outra tarefa use.

- [ ] **Passo 1: Trocar o tipo local pelo compartilhado**

Apagar o `type SelectedComplements` local e importar o da Tarefa 4.

- [ ] **Passo 2: Montar a vitrine no topo**

- `const emDestaque = gruposEmDestaque(product?.complements);`
- `const normais = gruposNormais(product?.complements);`
- `<VitrineDeSugestoes …>` entra **antes** do bloco que hoje percorre
  `product.complements`, logo abaixo do nome/preço/descrição.
- O bloco existente passa a percorrer `normais` em vez de
  `product.complements`.

- [ ] **Passo 3: O aviso do obrigatório**

`const pendencia = pendenciaObrigatoria(product?.complements, selectedComplements);`

Quando não for nulo **e houver vitrine**, uma faixa entre o preço e a
vitrine: fundo âmbar claro, nomeando o grupo e dizendo para rolar. Com mais
de um pendente, nomeia o primeiro e diz quantos faltam. Some sozinha quando
a escolha é feita.

- [ ] **Passo 4: A marcação do grupo obrigatório**

**Só quando há vitrine na página** (`emDestaque.length > 0`): o grupo normal
obrigatório ainda não atendido ganha borda e cabeçalho vermelhos e o selo
"Obrigatório" no lugar do selo neutro. Sem vitrine, nada foi empurrado para
baixo da dobra e o grupo segue como hoje — é o que mantém de pé a promessa
de que nada muda para quem não ligar o destaque.

- [ ] **Passo 5: Consertar a frase morta**

Linha 396. Hoje:

```jsx
{!isCartButtonDisabled && !areAllRulesMet && <p …>Por favor, verifique as opções obrigatórias.</p>}
```

Como `isCartButtonDisabled = !product?.ativo || !areAllRulesMet`, a condição
`!isCartButtonDisabled && !areAllRulesMet` **nunca é verdadeira**: a frase
nunca apareceu para ninguém, e hoje o cliente trava no botão sem nenhuma
explicação. Vira `!areAllRulesMet && product?.ativo`. Deixe um comentário
dizendo que a condição anterior se anulava.

- [ ] **Passo 6: Conferir na tela**

`npm run dev`, abrir a página de um produto. Com o backend local, ligar o
`destaque` num grupo e conferir, em largura de telefone (375px):

- grupo em destaque vira carrossel no topo; grupos normais seguem abaixo;
- sem nenhum grupo em destaque, a página fica **idêntica à de hoje**;
- opção sem foto mostra quadro neutro, não some;
- opção de preço zero diz "Incluso";
- com obrigatório pendente, a faixa aparece e some ao escolher.

- [ ] **Passo 7: Conferir o resto** — `npm test`, `npm run typecheck`,
  `npm run build`.

- [ ] **Passo 8: Commit**

```bash
git add src/pages/ProductDetail.tsx
git commit -m "feat: vitrine no topo da pagina do produto, com aviso do obrigatorio"
```

---

### Task 7: Loja de teste descartável

Não existe tenant de homologação, e a Ilma's atende cliente de verdade.

**Arquivos:**
- Criar: `src/scripts/criarLojaDeTeste.ts` em `Sistema-Delivery-backend`,
  no padrão dos scripts já existentes (`recalcularDisponibilidadeDeTodos.ts`)

- [ ] **Passo 1: Escrever o script**

Cria (ou atualiza, por `upsert` no slug) um tenant `vitrine-teste` com dois
ou três produtos, um grupo "Que tal uma bebida?" com `destaque: true` e três
opções — uma **sem foto** e uma com `precoNoGrupo: 0`, para os dois casos
difíceis aparecerem na tela de verdade. Idempotente: rodar duas vezes não
duplica nada.

**Todos os produtos nascem com `ativo: true` e `disponivel: true`,
explicitamente.** O filtro da Tarefa 2 esconde o que não estiver assim, e o
script sumiria com exatamente os casos que existe para mostrar. "Sem foto" é
`img` nulo — não é produto desligado, são coisas diferentes.

- [ ] **Passo 2: Rodar e abrir**

Rodar contra o banco local, subir a loja em `npm run dev` e abrir o produto
do tenant de teste. Conferir a lista do Passo 6 da Tarefa 6.

- [ ] **Passo 3: Commit**

```bash
git add src/scripts/criarLojaDeTeste.ts
git commit -m "chore: script da loja de teste para validar a vitrine"
```

---

## Depois do plano (não é tarefa)

O deploy é manual e fica para o lojista decidir quando:

1. Backend primeiro, com backup do banco antes. A migration é aplicada pelo
   serviço `migracao` do compose, que termina antes de a api subir.
2. Depois os frontends (`main` → Vercel).
3. **Atenção:** o filtro da Tarefa 2 passa a valer para toda loja no instante
   em que o backend sobe, independente de switch. Opções esgotadas ou de
   grupo desligado somem da página do produto nesse momento. Vale subir fora
   do horário de pico.
4. A Ilma's só recebe a vitrine quando o lojista ligar o switch.

Invertida a ordem dos deploys nada quebra: `destaque` chega `undefined`, que
é falso, e a página renderiza como hoje.
