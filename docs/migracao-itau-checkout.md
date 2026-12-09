# Levantamento: migração InfinitePay → Itaú Checkout (Rede)

Fonte: "Documentação de Integração — Itaú Checkout, versão 3.3" (atualizada em 08/12/2026), lida em 09/12/2026.
O produto está em fase de **piloto** (a própria documentação diz que as estimativas de prazo virão "dos clientes do piloto").

## 1. Como a loja recebe hoje (InfinitePay)

- **Checkout hospedado:** `/api/orders` cria o pedido no banco e gera um **link de pagamento da InfinitePay**
  (`src/server/payments/infinitepay.ts`). O cliente digita cartão ou paga Pix **na página da InfinitePay**,
  então a loja nunca vê dados de cartão (escopo PCI mínimo, SAQ A).
- **Confirmação:** webhook `/api/public/infinitepay-webhook` e retorno `/api/public/infinitepay-confirm`;
  ambos **reconsultam a InfinitePay** antes de marcar como pago (`infinitepay-reconcile.ts` → `apply_payment_status`).
- **Já existe** uma abstração de provedor (`checkout-provider.ts`, com `"rede"` previsto e ainda não implementado),
  um núcleo agnóstico de provedor (`core.ts`, `apply_payment_status`, fila de estornos `claim_refund`) e a tela
  Admin › Pagamentos (`AdminPaymentSettings.tsx`) já mostra "Rede" como opção futura.
- Tudo o que depende do pagamento (estoque, comissão de afiliado, Store House Pontos) reage ao status do pedido
  no banco, então **continua funcionando** se o novo provedor chamar o mesmo `apply_payment_status`.

## 2. O que é o Itaú Checkout

API REST única (`POST /v1/orders`) para cartão de crédito/débito (à vista, parcelado, pré-autorização),
Pix (QR Code dinâmico), carteiras (Google Pay, Apple Pay, Click to Pay) e Itaú Pay.

| Meio | Como funciona | Confirmação | Dados sensíveis passam pela loja? |
|---|---|---|---|
| Cartão crédito/débito | Loja envia número, validade e CVV no `POST /v1/orders` | Síncrona (APPROVED/DECLINED) | **Sim** |
| Pix | Loja pede a cobrança, recebe QR Code (Base64) + Copia e Cola, mostra ao cliente | Assíncrona (webhook ou consulta) | Não |
| Itaú Pay com redirecionamento | Cliente vai ao ambiente Itaú (app) e autoriza | Captura automática | Não, mas **só correntistas Itaú** |
| Carteiras digitais | Loja integra o SDK da carteira e envia o payload criptografado | Síncrona | Não (payload criptografado), mas exige integração de cada carteira |

**Não há página de pagamento hospedada para cartão** (como o link da InfinitePay). A documentação não oferece
captura do cartão direto do navegador para o Itaú (campos hospedados / tokenização no front).

## 3. Requisitos técnicos (o que muda na infraestrutura)

1. **Credenciamento e credenciais:** contrato ativo do Itaú Checkout por CNPJ; recebe por e-mail `client_id` e um
   **token temporário válido por 7 dias** para gerar o certificado. Pedido em ecommerce@userede.com.br /
   4001-4433. O e-mail de recebimento tem de ser de alguém da própria empresa.
2. **mTLS com Certificado Dinâmico:** toda chamada (inclusive a do token OAuth em `sts.itau.com.br`) exige o
   certificado + chave privada do cliente. O certificado vale **365 dias** e precisa ser renovado antes de vencer.
   O `client_secret` sai do processo de emissão do certificado.
3. **OAuth 2.0:** `access_token` com validade de **5 minutos**; o servidor precisa renovar automaticamente.
4. **Headers obrigatórios:** `Authorization: Bearer`, `X-Company-Id` (código PV) e `X-Forwarded-For` (IP do comprador).
5. **IPs confiáveis (produção):** o Itaú **só aceita chamadas de IPs de saída cadastrados** no Portal Use Rede.
   ⚠️ A loja roda em funções da Vercel, que **não têm IP de saída fixo** por padrão. Opções:
   - recurso de IP estático da Vercel (plano pago; confirmar disponibilidade e custo no plano atual), ou
   - um pequeno serviço intermediário com IP fixo (ex.: VPS ou serviço de nuvem com IP elástico) que guarda o
     certificado mTLS e repassa as chamadas ao Itaú. Isso também tira o certificado e a chave das variáveis da Vercel.
   No Sandbox essa validação não é aplicada, então o problema só aparece na produção.
6. **Webhooks (Pix e eventos):** URL cadastrada **só para produção**, pedida à Central E-Commerce (cadastros a partir
   de 19/10/2026). Para URL cadastrada o Itaú exige receber a cadeia de CA do certificado HTTPS do nosso domínio
   (arquivo .pem). ⚠️ Na Vercel o certificado é Let's Encrypt e a cadeia intermediária muda periodicamente: será
   preciso reenviar à Rede quando mudar, ou usar domínio próprio com certificado sob nosso controle.
   Autenticação recomendada: Bearer token ou header próprio; IPs de saída do Itaú: 18.96.64.24 a 18.96.64.29.
   **No Sandbox não dá para cadastrar URL de webhook**, então o teste de confirmação Pix será por consulta.
7. **3DS:** **obrigatório para débito** em compra online; para crédito é opcional (transfere a responsabilidade
   de fraude ao emissor). Exige montar o desafio do banco num iframe no nosso checkout.

## 4. O ponto mais importante: PCI DSS no cartão

Hoje o cliente digita o cartão na página da InfinitePay. No Itaú Checkout, **o número do cartão e o CVV passam pelo
nosso servidor** para chegar ao Itaú. Isso coloca a loja no escopo completo do **PCI DSS** (questionário SAQ D):
controles de segurança, varreduras trimestrais e responsabilidade em caso de vazamento. Não é só código:
é uma obrigação contratual com as bandeiras e com a Rede. A tokenização (Cofre de Cartões) reduz o risco de guardar
o cartão, mas **o primeiro envio do cartão continua passando pela loja**.

Antes de decidir, perguntar à Rede:
- se existe **página de pagamento hospedada** ou **link de pagamento** para cartão (sem a loja tocar o cartão);
- se há **campos hospedados / SDK de navegador** para enviar o cartão direto ao Itaú;
- qual o nível PCI exigido e se aceitam o SAQ da loja.

## 5. Caminhos possíveis

| Caminho | O que entrega | Esforço | Risco |
|---|---|---|---|
| **A. Só Pix no Itaú, cartão continua na InfinitePay** (recomendado para começar) | Pix com taxa do Itaú, QR Code no nosso checkout; cartão segue hospedado | Médio | Baixo: sem PCI. Ainda exige mTLS, IP fixo e webhook |
| **B. Pix + Itaú Pay (com redirecionamento)** | Correntistas Itaú pagam com saldo ou crédito (inclusive parcelado) no app do Itaú | Médio | Baixo: sem PCI; só atende clientes Itaú |
| **C. Migração completa (cartão + Pix + 3DS)** | Tudo no Itaú, checkout 100% nosso | Alto | **Alto: PCI DSS completo**, 3DS, tela de cartão própria |
| **D. Esperar/pedir página hospedada da Rede** | Equivale à InfinitePay de hoje | Baixo (se existir) | Depende da Rede oferecer |

## 6. Trabalho de código (para o caminho A ou B)

1. **Cliente do Itaú no servidor** (`src/server/payments/itau/`): token OAuth com cache de 5 min, chamadas com mTLS,
   headers obrigatórios, `companyOrderId` = id do pedido (idempotência e conciliação).
2. **Pix:** criar cobrança (`POST /v1/orders` com `pix`), salvar `orderId`, `paymentId`, `txId`, EMV e expiração
   no pedido (nova migration com colunas do provedor Itaú).
3. **Tela de pagamento Pix no site:** QR Code + Copia e Cola + contador de expiração + atualização automática do status
   (hoje o cliente vai para a página da InfinitePay; com Pix do Itaú a tela é nossa).
4. **Confirmação:** webhook `/api/public/itau-webhook` com token próprio e allowlist de IPs, que **reconsulta**
   `GET /v1/orders/{id}` antes de chamar `apply_payment_status` (mesmo padrão da InfinitePay); mais uma rota de
   consulta para quando o webhook não chegar.
5. **Estornos/devoluções:** adaptador da fila `claim_refund` para `POST /v1/orders/{orderId}/payments/{paymentId}/refunds`
   (Pix: até 90 dias após o pagamento, assíncrono).
6. **Seleção do provedor:** completar `checkout-provider.ts` e a tela Admin › Pagamentos para escolher Itaú/InfinitePay
   por meio de pagamento, sem fallback silencioso.
7. **Testes:** Sandbox (cartões e cenários de teste da seção 10), checklist de homologação (10.6) e de produção (13.1).

Sem mudanças necessárias em: estoque, comissão de afiliado, Store House Pontos e desconto progressivo
(todos dependem do status do pedido no banco).

## 7. Decisões (09/12/2026) e plano

- **Escopo:** integração completa: crédito à vista e parcelado, Pix, débito com 3DS e Itaú Pay.
  Carteiras digitais (Google Pay, Apple Pay, Click to Pay) ficam para depois.
- **Infraestrutura:** **servidor intermediário** (`itau-gateway/`) com IP fixo. Ele guarda o certificado mTLS e as
  credenciais, renova o token OAuth, só repassa as rotas permitidas e também recebe os webhooks do Itaú no próprio
  domínio (certificado sob nosso controle), repassando ao site com assinatura.
- **Parcelas:** sem juros até X vezes, com parcela mínima, definidos no admin.
- **Transição:** o admin escolhe o provedor ativo (InfinitePay ou Itaú) e pode voltar atrás; pedidos antigos
  continuam conciliados no provedor de origem.
- **PCI DSS:** o cartão passa pelo site e pelo gateway. Regras do código: nunca gravar, registrar em log nem
  devolver número do cartão ou CVV; só os 4 últimos dígitos e a bandeira são guardados.

| Fase | Entrega |
|---|---|
| 1. Fundação | Gateway (mTLS, token, rotas permitidas, webhooks), cliente do Itaú no site, normalização de status, conciliação por webhook, colunas no banco |
| 2. Pix | Cobrança, tela de QR Code com atualização automática, confirmação e devolução |
| 3. Crédito | Formulário de cartão, parcelas sem juros, autorização, cancelamento e estorno |
| 4. Débito + 3DS | Desafio do banco em iframe no checkout |
| 5. Itaú Pay | Jornada com redirecionamento |
| 6. Admin e homologação | Troca de provedor, configuração de parcelas, detalhes da transação, checklist de homologação (10.6) e produção (13.1) |

### Status das fases

- **Fase 1 (fundação): pronta** — branch `feat/itau-fase-1-fundacao`.
- **Fase 2 (Pix): pronta** — branch `feat/itau-fase-2-pix` (inclui a fase 1).
  - Checkout mostra "Forma de pagamento: Pix" quando o Itaú é o provedor ativo; o botão vira "Gerar Pix".
  - `/pagamento/pix/:pedido`: QR Code, Copia e Cola, contagem regressiva e atualização a cada 5 s.
    O botão "Já paguei" e a própria atualização conferem o pedido direto no Itaú (no Sandbox não existe webhook).
  - Status do Pix conforme a seção 5.2.3: PENDING vencido = expirado (pedido cancelado e pontos devolvidos),
    CANCELED = devolvido (estorno), DENIED de webhook = devolução recusada (não altera o pedido).
  - Estornos: `/api/internal/itau-refunds` pede ao Itaú a devolução dos pedidos em `refund_required` do Itaú
    (uma vez por pedido) e confere os já pedidos. A fila antiga (`claim_refund`) não filtra provedor e não é usada aqui.

### Como ativar o Pix (Sandbox primeiro)

1. Aplicar no Supabase, nesta ordem: `20261209100000_itau_checkout_foundation.sql` e `20261209120000_itau_pix.sql`.
2. Subir o `itau-gateway` com as credenciais de **Sandbox** (ver `itau-gateway/README.md`).
3. Na Vercel (ambiente de Preview para testar): `ITAU_ENABLED=true`, `ITAU_GATEWAY_URL=https://pagamentos.seudominio.com.br`,
   `ITAU_GATEWAY_SECRET` (o mesmo `GATEWAY_SECRET` do gateway) e `CRON_SECRET` (16+ caracteres).
4. Trocar o provedor: `update checkout_settings set active_provider = 'itau';` (a tela de admin para isso vem na fase 6).
   Para voltar à InfinitePay: `update checkout_settings set active_provider = 'infinitepay';`.
5. Estornos automáticos: agendar `GET /api/internal/itau-refunds` (Vercel Cron com `CRON_SECRET`; a frequência
   disponível depende do plano da Vercel) ou chamar manualmente com `Authorization: Bearer <CRON_SECRET>`.

Enquanto a fase 3 (cartão) não estiver pronta, ativar o Itaú deixa a loja **só com Pix**.

## 8. Perguntas para a Rede

- Existe consulta de pedido pelo nosso `companyOrderId`? A seção 12.1.2 manda consultar antes de reenviar após
  timeout, mas `GET /v1/orders/{orderId}` usa o id gerado pelo Itaú, que não recebemos se a resposta não chegar.
- Um segundo `POST /v1/orders` com o mesmo `companyOrderId` é recusado (idempotência) ou cria outra cobrança?
- O `paymentStatus` hoje vem em português (`APROVADO`, `NEGADO`, `PENDENTE`) e "será alterado para inglês": há data?
- Política de reenvio dos webhooks (quantas tentativas, intervalo) e se existem webhooks de cartão além do Pix.
- Página hospedada ou campos hospedados para cartão e exigência PCI (SAQ) para a loja.

## 9. Pendências com a Rede/Itaú (antes de programar)

- [ ] Contratar o Itaú Checkout e os produtos (Pix, cartão, Itaú Pay, tokenização, 3DS) para o CNPJ da loja.
- [ ] Credenciais de Sandbox e de Produção (client_id + token temporário de 7 dias) e código PV.
- [ ] Gerar o Certificado Dinâmico logo que o token chegar; guardar certificado e chave em local seguro.
- [ ] Habilitar Pix e criar a chave Pix no Portal e-Rede.
- [ ] Definir o IP de saída fixo e cadastrá-lo no Portal Use Rede.
- [ ] Pedir o cadastro da URL de webhook (produção) com a cadeia de CA do domínio.
- [ ] Perguntar sobre página hospedada / campos hospedados para cartão e exigências PCI.
- [ ] Comparar taxas (MDR do cartão, tarifa Pix, antecipação) com a InfinitePay.
