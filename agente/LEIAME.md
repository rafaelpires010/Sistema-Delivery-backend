# Agente de impressão — instalação no computador da loja

Programa pequeno que fica rodando no computador do balcão. Ele pergunta ao
servidor se há nota para imprimir e manda para a térmica.

## Por que ele existe

O sistema roda num servidor na internet. A impressora está na rede da loja, num
endereço como `192.168.0.50` ou num compartilhamento do Windows. **Esses
endereços só existem dentro da loja** — de fora, eles não levam a lugar nenhum.
O navegador também não resolve: o `imprimir` de uma página só enxerga as
impressoras do próprio aparelho, e no tablet isso nunca inclui a térmica da
cozinha.

O agente fica do lado de dentro e faz a ponte.

**Ele só puxa, nunca recebe.** Não abre porta, não precisa de IP fixo e não exige
nada do roteador. Funciona em qualquer internet, inclusive 4G.

## O que você precisa

- O computador da loja, com **Node.js** instalado (<https://nodejs.org>, versão 18
  ou mais nova).
- A pasta `agente` copiada para esse computador. Sugestão: `C:\Bevon\agente`.
- O **token** gerado no painel, em **Impressora → Agente da loja → Gerar token**.

## Instalação, uma vez

**1. Copie a pasta** `agente` para `C:\Bevon\agente`.

**2. Crie o arquivo de configuração.** Na pasta, copie `config.exemplo.json`
para `config.json` e preencha:

```json
{
  "api": "https://api.bevon.com.br",
  "token": "o token que o painel mostrou"
}
```

O token aparece **uma única vez** no painel. Se você perder, gere outro — o
anterior deixa de valer na hora, que é justamente como se tira o acesso de um
computador que saiu da loja.

**3. Ligue a chave no painel.** Em **Impressora**, ative *Agente da loja* e
**Salvar**. Enquanto ela estiver desligada, o servidor tenta falar direto com a
impressora — e não vai conseguir.

**4. Teste.** Dê dois cliques em `Bevon-Agente.bat`. Deve aparecer:

```
[INICIO] Agente ligado. Servidor: https://api.bevon.com.br. Perguntando a cada 3s.
```

Com ele aberto, clique em **Imprimir teste** no painel. A nota deve sair em
poucos segundos.

**5. Faça subir sozinho com o Windows.**

- Tecla `Windows` + `R`
- Digite `shell:startup` e Enter
- Arraste `Bevon-Agente.bat` para dentro dessa pasta segurando `Alt`
  (cria um atalho)

Pronto: toda vez que alguém ligar o computador e entrar no Windows, o agente
sobe junto. **Pode minimizar a janela, mas não feche** — fechar para a
impressão.

## No dia a dia

**A janela precisa ficar aberta.** Minimizada tudo bem; fechada, não imprime.

**Computador desligado não imprime — mas nada se perde.** A nota fica na fila e
sai quando o agente voltar. O painel mostra quantas estão esperando.

**Trocar de impressora é no painel**, não aqui. O agente não guarda endereço de
impressora: ele recebe o destino junto com cada nota.

**Mudanças na nota não exigem atualizar o agente.** Quem monta o papel é o
servidor; o agente só repassa os bytes.

## Quando algo não sai

O arquivo `agente.log`, na mesma pasta, guarda tudo com data e hora. As
mensagens mais comuns:

| O que aparece | O que significa |
|---|---|
| `Token recusado` | O token do `config.json` não vale mais. Gere outro no painel e atualize o arquivo. |
| `A impressao pelo agente esta desligada no painel` | Ative *Agente da loja* em **Impressora** e salve. |
| `A impressora ... recusou a conexao` | A térmica está desligada, sem rede, ou o IP mudou. |
| `Nao achei a impressora em \\PC\NOME` | O compartilhamento mudou de nome ou foi desativado no Windows. |
| `Sem contato com o servidor` | A internet da loja caiu. Ele volta sozinho quando voltar. |

Nota que falhou cinco vezes para de ser tentada e aparece no painel como
travada — evita que uma nota ruim fique na frente das novas para sempre.
Resolva o problema da impressora e mande imprimir de novo pela tela do pedido.
