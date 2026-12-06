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
