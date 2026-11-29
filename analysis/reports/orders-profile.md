# Diagnóstico da planilha de pedidos

## Volume

A aba **Pedidos** contém **15.359 linhas preenchidas** e **11 colunas**, com **4.814 números de pedido distintos**.
O cabeçalho está na linha 4. Dados e fórmulas após o cabeçalho entram na contagem.
O PRD cita cerca de 9.700 linhas; a diferença para esta contagem é de 5.659 linhas. A planilha sozinha não explica a diferença, que deve ser confirmada com a cliente.

## Duplicidades e outras ocorrências

| Categoria                        | Linhas | Exemplos (linha do Excel) | Regra sugerida para a S2                                                                |
| -------------------------------- | -----: | ------------------------- | --------------------------------------------------------------------------------------- |
| Duplicata exata                  |      5 | 2408, 4959, 7143          | Conservar a primeira ocorrência após conferir a identidade do item.                     |
| Quase duplicata                  |     25 | 202, 1076, 2366           | Revisar os candidatos antes de consolidar.                                              |
| Cliente só pelo nome             |    429 | 8, 12, 92                 | Usar o código de outra linha do mesmo pedido; o restante vai para o cadastro.           |
| Cliente ausente                  |      0 | —                         | Encaminhar a linha para identificação manual no cadastro.                               |
| Código de cliente fora do padrão |      0 | —                         | Conferir o identificador no cadastro antes de corrigir.                                 |
| Código de produto ausente        |    363 | 188, 256, 269             | Completar pela descrição já ligada a um código na planilha e validar contra o catálogo. |
| Código de produto fora do padrão |      0 | —                         | Consultar o catálogo antes de substituir o código.                                      |
| Quantidade em texto              |    308 | 27, 77, 84                | Converter separador decimal e extrair a unidade quando ela coincidir com a coluna Un.   |
| Quantidade ausente ou inválida   |      0 | —                         | Encaminhar para pendências com a unidade original.                                      |
| Quantidade zero ou negativa      |      0 | —                         | Conferir se a linha é ajuste ou erro antes de importar.                                 |
| Quantidade fracionária           |      0 | —                         | Validar a fração pela unidade de medida.                                                |
| Quantidade alta para a unidade   |    375 | 109, 1126, 1805           | Conferir unidade, embalagem e escala na origem.                                         |
| Linha de total ou subtotal       |      0 | —                         | Excluir da carga de itens e conservar para conciliação.                                 |
| Linha com pedido cancelado       |    580 | 49, 50, 51                | Preservar o status de cancelamento no histórico e excluir da carga de pedidos ativos.   |

Itens lançados em dobro: **30** (5 por duplicata exata e 25 por quase duplicata). São candidatos a conferir antes de consolidar.

As contagens representam linhas e podem se sobrepor. A duplicata exata repete as dez colunas de entrada com os mesmos tipos e formatos. Quase duplicatas são linhas distintas na origem que coincidem nessas colunas depois de normalizar o texto, agrupar as grafias de vendedor e completar o código de cliente e de produto; exigem pedido, data, quantidade e preço interpretáveis e um código de produto, ou a descrição quando o código está vazio. Quando há código de produto, a grafia da descrição não separa duas linhas. Ambas as contagens excluem a primeira ocorrência de cada grupo. A coluna calculada Total fica fora da comparação.

O padrão observado é `C` seguido de quatro dígitos para clientes e `P` seguido de cinco dígitos para produtos. São verificações de formato. A conferência de existência fica para o cadastro da S2.

Uma linha de total ou subtotal tem um rótulo correspondente e nenhum número de pedido, data, código de produto ou status de uma linha de item.

Há **580 linhas com status cancelado** e **174 pedidos distintos** entre essas linhas. A contagem por pedido considera somente números preenchidos e conta cada identificador uma vez.

O limite de quantidade alta por unidade usa Q3 + 1,5 × (Q3 − Q1) entre quantidades positivas interpretáveis. Os limites são indicadores para revisão.

- CX: 6
- M: 155
- RL: 12
- UN: 47

## Vendedores

**11 grafias** de vendedor correspondem a **5 pessoas**.

| Vendedor   | Grafias | Linhas |
| ---------- | ------: | -----: |
| Vendedor A |       3 |  3.485 |
| Vendedor B |       2 |  2.822 |
| Vendedor C |       2 |  3.185 |
| Vendedor D |       2 |  2.838 |
| Vendedor E |       2 |  3.029 |

Regra: grafias que aparecem no mesmo número de pedido são a mesma pessoa. Por construção, nenhum pedido fica com dois vendedores, o que não prova o agrupamento: um número de pedido errado juntaria duas pessoas. O par de grafias com menos apoio aparece junto em **456** pedidos. Confirmar os grupos com a cliente antes da carga, porque o histórico por vendedor e a carteira (RN-08) dependem deles.

## Resolução de cliente e produto

| Resolução                           | Linhas | Exemplos (linha do Excel) | Regra sugerida para a S2                                      |
| ----------------------------------- | -----: | ------------------------- | ------------------------------------------------------------- |
| Cliente resolvido pelo pedido       |    412 | 12, 92, 154               | Usar o código das outras linhas do pedido.                    |
| Cliente sem código no pedido        |     17 | 8, 1336, 2065             | Buscar no cadastro e encaminhar ambiguidades para pendências. |
| Cliente com dois códigos no pedido  |      0 | —                         | Encaminhar para pendências, sem escolher um código.           |
| Produto resolvido pela descrição    |    363 | 188, 256, 269             | Usar o código e validar contra o catálogo.                    |
| Produto sem código para a descrição |      0 | —                         | Buscar no catálogo.                                           |
| Produto com descrição ambígua       |      0 | —                         | Encaminhar para pendências, sem escolher um código.           |

Há **60 códigos de produto** com **120 grafias de descrição** (74 sem contar maiúsculas e espaços repetidos).

## Status

| Grafia                    | Linhas | Valor proposto na carga |
| ------------------------- | -----: | ----------------------- |
| `Faturado`                | 14.078 | faturado                |
| `FATURADO`                |    373 | faturado                |
| `faturado ` (com espaço)  |    328 | faturado                |
| `Cancelado`               |    552 | cancelado               |
| `cancelado ` (com espaço) |     15 | cancelado               |
| `CANCELADO`               |     13 | cancelado               |
| Outro valor               |      0 | Enviar para pendências  |
| Vazio                     |      0 | Enviar para pendências  |

Regra para a carga: remover espaços nas pontas e passar para minúsculas.

## Formatos de data

| Categoria                     | Linhas | Exemplos (linha do Excel) | Regra sugerida para a S2      |
| ----------------------------- | -----: | ------------------------- | ----------------------------- |
| Data nativa do Excel          | 14.877 | 5, 6, 7                   | —                             |
| Texto aaaa-mm-dd              |    165 | 14, 166, 249              | Converter e gravar como data. |
| Texto dd/mm/aaaa              |    159 | 105, 338, 432             | Converter e gravar como data. |
| Texto dd.mm.aaaa              |    158 | 150, 202, 258             | Converter e gravar como data. |
| Texto d/mmm/aa ou d/mmm/aaaa  |      0 | —                         | —                             |
| Data em texto não reconhecida |      0 | —                         | —                             |
| Data inválida ou ausente      |      0 | —                         | —                             |

Na carga, a data é gravada como data, não como texto.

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
