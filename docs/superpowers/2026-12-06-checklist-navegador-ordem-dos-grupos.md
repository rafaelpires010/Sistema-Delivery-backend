# Passada no navegador — o que estressar

Lista para a verificação ao vivo, adiada até as Tasks 11 e 12 (que também mexem
no painel) estarem dentro. Montada pelo revisor da Task 3 enquanto o código
estava fresco, para o adiamento não custar precisão.

Portas sem colisão: backend 9000, painel 5173, loja 5174.
`DATABASE_URL` aponta para `localhost:5432` — banco local, sem risco de
produção. Falta credencial de login do painel.

## Da Task 3 (ordem dos grupos)

1. **Primeira abertura.** A lista sai em ordem de criação, não de A a Z.
   Comparar com a página do produto na loja: tem de ser a mesma.
2. **O Step 4 que ficou pendente.** Arrastar, Salvar, recarregar, e então abrir
   a página do produto na loja e confirmar a mesma ordem.
3. **Só teclado.** Tab até a seta, Enter, Tab até a barra, Salvar. Conferir o
   anel de foco e as setas desabilitadas nas pontas.
4. **Slow 3G.** Salvar e olhar se a linha volta para trás antes de corrigir
   (era o Important 2). Soltar uma linha no meio do salvamento. Clicar Salvar
   duas vezes rápido.
5. **Duas abas.** Aba 2 cria ou apaga um grupo, aba 1 salva: esperar o aviso
   genérico e a lista recarregada. Depois arrastar uma vez na aba 1 e ver se
   aparece erro falso (era o Important 1).
6. **Busca com rascunho sujo.** Arrastar uma linha, digitar na busca: a barra
   continua e o Salvar manda todos os ids, não só os filtrados. Limpar a busca
   e o rascunho continua lá.
7. **Tela estreita (tablet).** A tabela tem 7 colunas e `overflow-x-auto`; a
   coluna de ordem pode sair de vista.
8. **Grupo de vitrine arrastado para baixo dos normais.** Ele sai do fluxo
   normal e vai para o carrossel do topo, então arrastar para a posição 5 não
   muda nada para o cliente. Decidido assim no design; conferir se confunde.

## O que o revisor não conseguiu verificar e só o navegador responde

- Se a loja ou algum cache do backend guarda a lista de produtos e mostra a
  ordem velha.
- Se `ProdutosDoGrupo.tsx` ou o formulário de produto reordenam os grupos por
  conta própria.

## Loja — a regra em unidades e o grupo que cede lugar (Task 10)

Tudo abaixo precisa de olho humano na tela: nenhum teste automatizado cobre.

- [ ] **O `+` cede lugar em vez de travar.** Num grupo cheio, com duas opcoes
      de uma unidade cada, apertar `+` numa delas **tira uma unidade da
      escolhida ha mais tempo** e adiciona na que voce apertou. O botao nao
      pode ficar morto. Era pedido seu, de 2026-12-05, olhando a tela.
- [ ] **O proprio item nao doa para si mesmo.** No mesmo grupo cheio, o `+`
      sobre a opcao que esta na primeira posicao tem de funcionar, nao ficar
      parado.
- [ ] **O selo curto ao lado de "Obrigatorio".** O rotulo virou `Escolha 2`
      (sem a palavra "opcoes", que mentia). Confira se ele nao parece
      redundante encostado no selo "Obrigatorio".
- [ ] **Grupo sem teto nao mostra selo.** A linha do cabecalho fica mais vazia
      que antes. Confira se nao ficou desequilibrada.
- [ ] **O aviso de pendencia.** `Falta 1 em "X", mais abaixo.` — confira se o
      texto cabe e se o nome do grupo nao estoura a linha.
- [ ] **A mensagem de recusa do servidor aparece.** Force um 400 (por exemplo,
      um grupo obrigatorio vazio) e confirme que o cliente le a mensagem do
      servidor, nao um erro generico.
- [ ] **Carrinho nao funde itens diferentes.** Monte o mesmo lanche duas vezes,
      um com 2x Coca e outro com 1x Coca. Tem de aparecer como **dois** itens.
- [ ] **Quantidade aparece como `2x`** no carrinho, na gaveta e no resumo do
      checkout — e **sem** `1x` quando a quantidade e 1. (So depois da Task 11.)

## Painel — grupo com máximo inválido já gravado (sem teste automatizado)

Este repo não tem teste de página, então estes dois itens só o navegador
prova. Precisa de um grupo com `max_escolha` 0 ou negativo no banco — a
consulta 6 da varredura diz se existe algum; se não existir, dá para criar
um à mão no banco de dev.

- [ ] Abrir esse grupo para editar. Os campos **Mínimo** e **Máximo**
      aparecem (antes ficavam escondidos, porque o grupo era lido como
      "escolha única") e o Máximo mostra o valor ruim.
- [ ] Abaixo do formulário há uma linha vermelha dizendo por que o
      **Salvar** está desabilitado. Corrigir o Máximo para 1 ou mais
      habilita o Salvar, e salvar funciona.
- [ ] Um grupo normal de escolha única **continua** sem mostrar os campos
      Mínimo e Máximo, e sem a linha vermelha.
