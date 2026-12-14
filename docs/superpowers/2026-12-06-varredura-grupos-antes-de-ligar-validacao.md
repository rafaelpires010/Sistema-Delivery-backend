# Varredura dos grupos antes de ligar a validação no servidor

Para rodar **no banco de produção**, antes de a validação de complementos
entrar no ar. Hoje o servidor não valida nada: as regras `min_escolha`,
`max_escolha` e `max_por_opcao` só existem na tela. Quando ele passar a
validar, **dado mal cadastrado vira venda recusada**.

Estas consultas só leem. Nenhuma altera nada.

## 1. Grupos com máximo não configurado, que não limitam nada

> **Título corrigido em 2026-12-12.** Antes dizia "grupos que derrubariam o
> produto inteiro". **Não derrubam.** Isso era verdade numa leitura literal do
> valor, mas o servidor normaliza `max_escolha` nulo, zero, negativo ou
> fracionário para **sem teto** (`validarEscolhas.ts:123`), justamente para que
> um cadastro ruim nunca recuse pedido legítimo. O título antigo faria você
> priorizar isto como urgência de deploy, e não é.

```sql
SELECT c.id, COALESCE(c.titulo, c.nome) AS grupo,
       c.min_escolha, c.max_escolha, c.max_por_opcao,
       c.ativo, t.slug AS loja
FROM "Complements" c
JOIN "Tenant" t ON t.id = c.id_tenant
WHERE c.max_escolha IS NULL OR c.max_escolha <= 0
ORDER BY t.slug, grupo;
```

(A versão anterior filtrava só `<= 0` e **perdia os nulos**, que são o caso mais
comum de "não configurado".)

**Como ler:** nada aqui quebra no deploy. O que cada linha significa é que
**aquele grupo não limita coisa alguma** — o cliente pode levar quantas
unidades quiser. Se algum desses deveria ter limite, é cadastro a corrigir, mas
**sem pressa de deploy**.

**Rode junto com a consulta 6**, que é a mesma população vista por outro
ângulo: esses mesmos grupos são os que o painel estraga ao salvar. Se esta
consulta devolver linhas, leia a 6 antes de mexer em qualquer um deles pelo
painel.

## 2. Grupos que podem recusar o que o lojista nunca proibiu

O campo de máximo deixado **em branco** no cadastro grava **1**, não "sem
limite". Somado a `max_por_opcao` nulo (que significa "não repete"), um grupo
de adicionais cadastrado em branco vira "exatamente um adicional, sem repetir".

```sql
SELECT c.id, c.nome, c.titulo, c.min_escolha, c.max_escolha, c.max_por_opcao,
       COUNT(ci.id) AS qtd_opcoes, t.slug AS loja
FROM "Complements" c
JOIN "Tenant" t ON t.id = c.id_tenant
LEFT JOIN "Complement" ci ON ci."complementsId" = c.id
WHERE c.ativo = true
  AND c.max_escolha = 1
  AND c.max_por_opcao IS NULL
GROUP BY c.id, t.slug
HAVING COUNT(ci.id) > 1
ORDER BY t.slug, c.nome;
```

**Como ler:** grupo com várias opções, máximo 1 e sem repetição. Alguns são
legítimos ("escolha o ponto da carne"). Os que forem **adicionais opcionais**
precisam do máximo corrigido antes de a validação entrar, senão o cliente
deixa de conseguir pedir dois adicionais.

Isto o sistema não decide sozinho — só o lojista sabe quais são quais.

## 3. Grupos impossíveis de satisfazer

> **Corrigida em 2026-12-12.** A versão anterior desta consulta dizia que
> mínimo maior que máximo torna o produto impossível de pedir. **Não torna** —
> fui conferir `validarEscolhas.ts:131` e o servidor, nesse caso, zera o mínimo
> e o grupo vira **opcional**. E a contagem de opções estava errada para grupo
> com repetição, porque o mínimo conta **unidades**, e uma opção sozinha pode
> contribuir várias. As duas coisas estão corrigidas abaixo.

São duas situações diferentes, com consequências diferentes. A consulta devolve
as duas, numa coluna `situacao`.

```sql
SELECT t.slug AS loja, c.id, COALESCE(c.titulo, c.nome) AS grupo,
       c.min_escolha, c.max_escolha, c.max_por_opcao,
       COUNT(ci.id) FILTER (WHERE ci.ativo) AS opcoes_ativas,
       COUNT(ci.id) FILTER (WHERE ci.ativo)
         * GREATEST(COALESCE(c.max_por_opcao, 1), 1) AS unidades_possiveis,
       CASE
         WHEN c.max_escolha IS NOT NULL AND c.max_escolha > 0
              AND c.min_escolha > c.max_escolha
           THEN 'minimo acima do maximo: o servidor ZERA o minimo, grupo vira OPCIONAL'
         ELSE 'minimo acima da capacidade: o produto NAO FECHA pedido'
       END AS situacao
FROM "Complements" c
JOIN "Tenant" t ON t.id = c.id_tenant
LEFT JOIN "Complement" ci ON ci."complementsId" = c.id
WHERE c.ativo = true AND COALESCE(c.min_escolha, 0) > 0
GROUP BY t.slug, c.id, c.titulo, c.nome, c.min_escolha, c.max_escolha,
         c.max_por_opcao
HAVING (c.max_escolha IS NOT NULL AND c.max_escolha > 0
        AND c.min_escolha > c.max_escolha)
    OR (c.min_escolha > COUNT(ci.id) FILTER (WHERE ci.ativo)
                        * GREATEST(COALESCE(c.max_por_opcao, 1), 1))
ORDER BY t.slug, grupo;
```

**Como ler cada situação:**

- **`minimo acima do maximo`** — o servidor zera o mínimo e o grupo passa a ser
  **opcional**. O produto continua vendendo. Mas o **painel vai mentir**:
  a frase-resumo dirá "Precisa escolher ao menos 5" para um grupo que, na
  prática, ninguém é obrigado a preencher. Mentira na direção restritiva, menos
  perigosa que o contrário, mas é configuração quebrada que vale arrumar.
- **`minimo acima da capacidade`** — **este sim derruba o produto.** Nem
  repetindo a mesma opção o cliente alcança o mínimo, então o pedido é recusado
  sempre. Conserte **antes** do deploy.

**Por que `max_por_opcao` entra na conta:** o mínimo conta **unidades**, não
opções distintas. Um grupo com mínimo 3, duas opções e `max_por_opcao` 2 é
satisfeito (2 de uma + 1 da outra). A versão antiga desta consulta marcaria
esse grupo como impossível — falso alarme que custaria uma correção
desnecessária na véspera do deploy.

**`GREATEST(COALESCE(max_por_opcao, 1), 1)`** copia a normalização do servidor:
`max_por_opcao` não configurado vale **1** (sem repetição), e nunca menos que 1.
Atenção: essa coluna normaliza para 1, enquanto `max_escolha` nulo normaliza
para *sem teto* — são nulos com significados diferentes, e o servidor os trata
diferente de propósito.

## Por que isto não dá para medir daqui

O banco de produção fica no VPS. As três consultas precisam rodar lá, e a
leitura da consulta 2 depende de conhecer o cardápio — qual grupo é "escolha
uma opção" e qual é "adicionais à vontade".

## 4. Produto com preço negativo (pré-checagem da migration)

`Product.preco` não tem CHECK no banco — só a API valida (`nonnegative`). Um
preço negativo gravado por outro caminho seria herdado pelo backfill via
`COALESCE(precoNoGrupo, Product.preco)` e **derrubaria a migration** no CHECK
`opcao_do_pedido_preco_nao_negativo`. Falharia limpo, com rollback, mas
travaria o deploy — e, pelo P3009, travaria todos os deploys seguintes até
alguém rodar `migrate resolve --rolled-back`.

```sql
SELECT p.id, p.nome, p.preco, t.slug AS loja
FROM "Product" p
JOIN "Tenant" t ON t.id = p.id_tenant
WHERE p.preco < 0
ORDER BY t.slug, p.nome;
```

**Esperado: nenhuma linha.** Qualquer linha aqui precisa ser corrigida antes de
rodar a migration.

## 5. Grupos obrigatórios que a vitrine não consegue oferecer — a consulta mais importante

A validação passa a rodar **mesmo quando o cliente não manda escolha nenhuma**.
É o que faz `min_escolha` existir no servidor pela primeira vez.

E o risco não é só "a vitrine não mostra o grupo". O cardápio público filtra as
opções pelo **produto da opção** (`ativo` e, com `estoqueFechaCardapio` ligado,
estoque). `validarEscolhas` não sabe disso: ele lê todas as opções do grupo e
cobra o mínimo de qualquer jeito. Então:

> O lojista desativa a "Coca-Cola", ou ela sai de estoque. O grupo "Escolha o
> refrigerante", com `min_escolha = 1`, passa a aparecer **vazio** na vitrine.
> O cliente não tem o que escolher, e o produto inteiro passa a tomar 400 no
> checkout — sem ninguém ter encostado em `min_escolha`.

Esta consulta mostra o mínimo **ao lado de quantas opções a vitrine ainda
consegue oferecer**. Troque o slug pela loja que for conferir.

```sql
SELECT c.id AS grupo_id, COALESCE(c.titulo, c.nome) AS grupo,
       c.min_escolha, c.max_escolha, c.max_por_opcao,
       p.id AS produto_id, p.nome AS produto,
       COUNT(*) FILTER (WHERE i.ativo AND po.ativo) AS opcoes_oferecidas
FROM "Complements" c
JOIN "_ComplementsToProduct" cp ON cp."A" = c.id
JOIN "Product" p ON p.id = cp."B"
LEFT JOIN "Complement" i ON i."complementsId" = c.id
LEFT JOIN "Product" po ON po.id = i."productId"
WHERE c.id_tenant = (SELECT id FROM "Tenant" WHERE slug = 'jamal-buurger')
  AND c.ativo AND p.ativo AND COALESCE(c.min_escolha, 0) > 0
GROUP BY c.id, c.titulo, c.nome, c.min_escolha, c.max_escolha, c.max_por_opcao,
         p.id, p.nome
ORDER BY opcoes_oferecidas ASC;
```

**Como ler:** toda linha com `opcoes_oferecidas = 0` é um produto que **para de
fechar pedido** no dia do deploy. Linha com `opcoes_oferecidas < min_escolha`
também. Para as demais, abra o produto na loja e confira se o grupo aparece e
se dá para avançar sem escolher — se der, esse produto também para.

Nenhuma linha = nada a fazer.

---

## 6. Grupos que o painel descreve ou trata errado

**Esta nao e sobre o deploy.** Sao defeitos que **ja existem hoje**, achados ao
escrever a Task 12. Esta consulta diz se te afetam de verdade ou se sao so
teoria.

Todos tem a mesma raiz: o painel e o servidor discordam sobre o que certos
valores de `max_escolha` significam. **Nenhum deles pode ser criado pelo proprio
formulario** — ele exige maximo inteiro >= 1, e forca maximo >= 2 ao escolher
repeticao. So chegam por importacao, pela API, ou de cadastro antigo. Por isso a
pergunta "isso me afeta?" e empirica, e so o banco responde.

### Os tres defeitos, conferidos no codigo

**A. Maximo nulo: o grupo vira "no maximo 1" ao salvar, em silencio.**
`Complements.tsx:830` inicializa o campo com `String(grupo?.max_escolha ?? 1)`.
Abrir um grupo sem teto para **qualquer** coisa — mudar o nome, marcar
destaque, acrescentar uma opcao — e clicar em Salvar grava `max_escolha: 1`.
O grupo passa a aceitar **uma unidade**. Sem aviso, sem confirmacao. A coluna
da tabela dizia "sem limite" e passa a dizer "no maximo 1".

**B. Maximo zero ou negativo: o botao Salvar fica morto e mudo.**
O grupo abre como tipo "Escolher uma", o que **esconde o campo Maximo** — e com
ele some a frase que explicaria o problema. `numerosValidos` exige inteiro >= 1,
entao Salvar nunca habilita, e a tela nao diz por que. O lojista edita o nome,
clica, e nada acontece.

**C. Maximo 1 com repeticao > 1: o resumo promete o que o servidor nao da.**
A frase-resumo sai como "ate 1 no total, podendo levar ate 2 vezes a mesma".
O lojista le "pode levar 2". O servidor aplica os dois limites, e o mais
apertado vence: **uma unidade**. Mentira na direcao permissiva, que e a
perigosa — e e exatamente o tipo de leitura que originou este plano.

### A consulta

```sql
SELECT t.slug AS loja, c.id, COALESCE(c.titulo, c.nome) AS grupo,
       c.min_escolha, c.max_escolha, c.max_por_opcao, c.ativo,
       CASE
         WHEN c.max_escolha IS NULL
           THEN 'A: vira maximo 1 no proximo Salvar, em silencio'
         WHEN c.max_escolha <= 0
           THEN 'B: nao da para salvar, e a tela nao explica'
         ELSE 'C: o resumo promete repeticao que o servidor nao da'
       END AS defeito
FROM "Complements" c
JOIN "Tenant" t ON t.id = c.id_tenant
WHERE c.max_escolha IS NULL
   OR c.max_escolha <= 0
   OR (c.max_escolha = 1 AND COALESCE(c.max_por_opcao, 1) > 1)
ORDER BY t.slug, defeito, c.id;
```

Roda em **todas** as lojas de proposito: o defeito e da plataforma, nao de uma
loja.

**Como ler:**

- **Nenhuma linha** — e so teoria. Nenhum grupo real cai nisso, e o formulario
  nao consegue criar nenhum. Vai para o backlog, sem pressa.
- **Alguma linha** — me avise **antes** do deploy. Nao e causado por esta
  branch, e nada piora com ela. Mas o `A` em especial significa que o lojista
  pode estragar a propria configuracao num clique comum, sem perceber, e isso
  nao depende de deploy nenhum para acontecer.

**Nao conserte pelo banco** sem decidir o que cada grupo deveria ser. Maximo
nulo pode ser "sem teto" de proposito ou lixo de importacao — sao coisas
diferentes, e so quem conhece o cardapio sabe qual e qual.
