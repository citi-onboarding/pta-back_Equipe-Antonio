# Diagnóstico da planilha de pedidos

## Volume

A aba **Pedidos** contém **15.359 linhas preenchidas** e **11 colunas**.
O cabeçalho está na linha 4. Dados e fórmulas após o cabeçalho entram na contagem.
O volume esperado na tarefa é 15.359 linhas. A diferença em relação às cerca de 9.700 do PRD é de 5.659 linhas.

## Duplicidades e outras ocorrências

| Categoria                        | Linhas | Exemplos (linha do Excel) | Regra sugerida para a S2                                                              |
| -------------------------------- | -----: | ------------------------- | ------------------------------------------------------------------------------------- |
| Duplicata exata                  |      5 | 2408, 4959, 7143          | Conservar a primeira ocorrência após conferir a identidade do item.                   |
| Quase duplicata                  |      7 | 7201, 7408, 7489          | Revisar os candidatos do mesmo pedido e produto antes de consolidar.                  |
| Cliente só pelo nome             |    429 | 8, 12, 92                 | Buscar o código no cadastro e encaminhar correspondências ambíguas para pendências.   |
| Cliente ausente                  |      0 | —                         | Encaminhar a linha para identificação manual no cadastro.                             |
| Código de cliente fora do padrão |      0 | —                         | Conferir o identificador no cadastro antes de corrigir.                               |
| Código de produto ausente        |    363 | 188, 256, 269             | Buscar o código pela descrição e validar contra o catálogo.                           |
| Código de produto fora do padrão |      0 | —                         | Consultar o catálogo antes de substituir o código.                                    |
| Quantidade em texto              |    308 | 27, 77, 84                | Converter separador decimal e extrair a unidade quando ela coincidir com a coluna Un. |
| Quantidade ausente ou inválida   |      0 | —                         | Encaminhar para pendências com a unidade original.                                    |
| Quantidade zero ou negativa      |      0 | —                         | Conferir se a linha é ajuste ou erro antes de importar.                               |
| Quantidade fracionária           |      0 | —                         | Validar a fração pela unidade de medida.                                              |
| Quantidade alta para a unidade   |    375 | 109, 1126, 1805           | Conferir unidade, embalagem e escala na origem.                                       |
| Linha de total ou subtotal       |      0 | —                         | Excluir da carga de itens e conservar para conciliação.                               |
| Linha com pedido cancelado       |    580 | 49, 50, 51                | Preservar o status de cancelamento no histórico e excluir da carga de pedidos ativos. |

As contagens representam linhas e podem se sobrepor. A duplicata exata repete as dez colunas de entrada com os mesmos tipos e formatos. Quase duplicatas são linhas distintas na origem que coincidem nessas colunas após normalização e têm pedido, produto válido, data, quantidade e preço interpretáveis. Ambas as contagens excluem a primeira ocorrência de cada grupo. A coluna calculada Total fica fora da comparação.

O padrão observado é `C` seguido de quatro dígitos para clientes e `P` seguido de cinco dígitos para produtos. São verificações de formato. A conferência de existência fica para o cadastro da S2.

Uma linha de total ou subtotal tem um rótulo correspondente e nenhum número de pedido, data, código de produto ou status de uma linha de item.

Há **580 linhas com status cancelado** e **174 pedidos distintos** entre essas linhas. A contagem por pedido considera somente números preenchidos e conta cada identificador uma vez.

O limite de quantidade alta por unidade usa Q3 + 1,5 × (Q3 − Q1) entre quantidades positivas interpretáveis. Os limites são indicadores para revisão.

- CX: 6
- M: 155
- RL: 12
- UN: 47

## Formatos de data

| Categoria                     | Linhas | Exemplos (linha do Excel) | Regra sugerida para a S2                                   |
| ----------------------------- | -----: | ------------------------- | ---------------------------------------------------------- |
| Data nativa do Excel          | 14.877 | 5, 6, 7                   | Converter para dd/mm/aaaa e enviar falhas para pendências. |
| Texto aaaa-mm-dd              |    165 | 14, 166, 249              | Converter para dd/mm/aaaa e enviar falhas para pendências. |
| Texto dd/mm/aaaa              |    159 | 105, 338, 432             | Converter para dd/mm/aaaa e enviar falhas para pendências. |
| Texto dd.mm.aaaa              |    158 | 150, 202, 258             | Converter para dd/mm/aaaa e enviar falhas para pendências. |
| Texto d/mmm/aa ou d/mmm/aaaa  |      0 | —                         | Converter para dd/mm/aaaa e enviar falhas para pendências. |
| Data em texto não reconhecida |      0 | —                         | Converter para dd/mm/aaaa e enviar falhas para pendências. |
| Data inválida ou ausente      |      0 | —                         | Converter para dd/mm/aaaa e enviar falhas para pendências. |

## Formatos de preço unitário

| Categoria                           | Linhas | Exemplos (linha do Excel) | Regra sugerida para a S2                                                                  |
| ----------------------------------- | -----: | ------------------------- | ----------------------------------------------------------------------------------------- |
| Número com formato decimal do Excel | 15.359 | 5, 6, 7                   | Converter valores reconhecidos para centavos na S2 e enviar ambiguidades para pendências. |

## Formatos da coluna Total

| Categoria                  | Linhas | Exemplos (linha do Excel) | Regra sugerida para a S2                                                              |
| -------------------------- | -----: | ------------------------- | ------------------------------------------------------------------------------------- |
| Fórmula sem valor em cache | 15.359 | 5, 6, 7                   | Recalcular com quantidade e preço validados e conferir o resultado antes de importar. |

Os exemplos indicam coordenadas locais. O relatório contém contagens agregadas.

Exemplos sintéticos dos formatos observados:

- Data nativa exibida como `03/02/2025`.
- Data em texto com ano primeiro, como `2025-02-03`.
- Data em texto com barras, como `03/02/2025`.
- Data em texto com pontos, como `03.02.2025`.
- Preço numérico exibido como `1.234,56`.
- Total calculado por uma fórmula como `=G5*I5`.

O exemplo sintético `3/fev/25` ilustra um formato com zero ocorrências na planilha.
