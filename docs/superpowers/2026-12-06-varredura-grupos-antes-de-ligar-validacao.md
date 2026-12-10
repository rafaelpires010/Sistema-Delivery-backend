# Varredura dos grupos antes de ligar a validação no servidor

Para rodar **no banco de produção**, antes de a validação de complementos
entrar no ar. Hoje o servidor não valida nada: as regras `min_escolha`,
`max_escolha` e `max_por_opcao` só existem na tela. Quando ele passar a
validar, **dado mal cadastrado vira venda recusada**.

Estas consultas só leem. Nenhuma altera nada.

## 1. Grupos que derrubariam o produto inteiro

`max_escolha` zero ou negativo. Um negativo recusa **todo** pedido do produto,
mesmo um que não encoste no grupo. Zero recusa qualquer pedido que use o grupo.

```sql
SELECT c.id, c.nome, c.titulo, c.min_escolha, c.max_escolha, c.max_por_opcao,
       t.slug AS loja
FROM "Complements" c
JOIN "Tenant" t ON t.id = c.id_tenant
WHERE c.max_escolha <= 0
ORDER BY t.slug, c.nome;
```

**Esperado: nenhuma linha.** Qualquer linha aqui é cadastro a corrigir antes
do deploy. O conserto no código trata `<= 0` como "sem teto", então nada
quebra, mas o grupo também não limita nada — o que provavelmente não é o que
o lojista quis.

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

Mínimo maior que o máximo, ou mínimo maior que o número de opções.

```sql
SELECT c.id, c.nome, c.min_escolha, c.max_escolha,
       COUNT(ci.id) AS qtd_opcoes, t.slug AS loja
FROM "Complements" c
JOIN "Tenant" t ON t.id = c.id_tenant
LEFT JOIN "Complement" ci ON ci."complementsId" = c.id
WHERE c.ativo = true
GROUP BY c.id, t.slug
HAVING (c.max_escolha IS NOT NULL AND c.min_escolha > c.max_escolha)
    OR (c.min_escolha > COUNT(ci.id))
ORDER BY t.slug, c.nome;
```

**Esperado: nenhuma linha.** Uma linha aqui é um produto que ninguém consegue
pedir depois que a validação entrar.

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
