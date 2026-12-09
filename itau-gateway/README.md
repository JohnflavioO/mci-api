# itau-gateway

Servidor intermediário entre a loja (Vercel) e o Itaú Checkout. Existe porque o Itaú exige, em produção:

- chamadas vindas de **IP fixo cadastrado** (a Vercel não tem IP de saída fixo por padrão);
- **mTLS** com o Certificado Dinâmico em toda chamada, inclusive na geração do token;
- webhook entregue numa URL cuja **cadeia de certificado** é enviada à Rede (aqui o domínio é nosso).

O gateway **não tem regra de negócio**: confere a assinatura do site, repassa só as rotas permitidas com os headers
obrigatórios e devolve a resposta do Itaú. Toda decisão (valor, status do pedido, estoque) continua no site e no banco.

## O que ele faz

| Rota | Quem chama | O que faz |
|---|---|---|
| `POST/GET /itau/v1/...` | Site (assinado) | Repassa ao Itaú: criar pedido, consultar, estornar/cancelar, capturar |
| `POST /webhooks/itau` | Itaú | Confere IP de origem e token, repassa ao site assinado |
| `GET /health` | Monitoramento | Responde `ok` e quantos dias faltam para o certificado vencer |

- Token OAuth de 5 minutos em cache, renovado 60 s antes de vencer e uma vez após 401.
- Assinatura HMAC-SHA256 com horário (janela de 60 s) e bloqueio de reenvio da mesma requisição.
- **Nunca registra corpo de requisição ou resposta** (pode conter número do cartão e CVV). O log tem só rota,
  status, duração e o id da requisição.

## Variáveis de ambiente

| Variável | Exemplo | Observação |
|---|---|---|
| `GATEWAY_SECRET` | 64 caracteres aleatórios | O mesmo valor vai em `ITAU_GATEWAY_SECRET` na Vercel |
| `ITAU_BASE_URL` | `https://sandbox-itau-checkout.api.itau.com/checkout-sandbox` | Produção: `https://itau-checkout.api.itau.com/checkout` |
| `ITAU_CLIENT_ID` / `ITAU_CLIENT_SECRET` | — | Credenciais do ambiente (Sandbox e Produção são diferentes) |
| `ITAU_COMPANY_ID` | `12345678` | Código PV do estabelecimento |
| `ITAU_CERT_PATH` / `ITAU_KEY_PATH` | `/run/secrets/itau.crt` | Certificado Dinâmico e chave privada (arquivos, nunca no Git) |
| `ITAU_CA_PATH` | opcional | Cadeia do STS do Itaú, se for validar explicitamente (seção 4.8) |
| `SITE_WEBHOOK_URL` | `https://loja/api/public/itau-webhook` | Para onde os webhooks são repassados |
| `ITAU_WEBHOOK_TOKEN` | — | Token cadastrado na Central E-Commerce para os webhooks |
| `ITAU_WEBHOOK_HEADER` | opcional | Nome do header personalizado, se não for `Authorization: Bearer` |
| `WEBHOOK_ALLOWED_IPS` | padrão: 18.96.64.24 a .29 | IPs de saída do Itaú (seção 11.1) |
| `TRUST_PROXY` | `true` | Quando está atrás do Caddy/nginx |

## Instalação (resumo)

1. Uma máquina pequena com **IP público fixo** (ex.: VPS ou instância de nuvem com IP elástico).
2. Docker: `docker build -t itau-gateway . && docker run -d --restart=always -p 127.0.0.1:8080:8080 --env-file /etc/itau-gateway.env -v /etc/itau:/run/secrets:ro itau-gateway`
3. Caddy na frente (veja `Caddyfile.example`) com um domínio próprio, por exemplo `pagamentos.seudominio.com.br`.
4. Cadastrar o IP da máquina no **Portal Use Rede › E-commerce › Gestão de IPs**.
5. Pedir à Central E-Commerce o cadastro da URL `https://pagamentos.seudominio.com.br/webhooks/itau`
   com a cadeia de CA do certificado e o token escolhido.
6. Monitorar `GET /health`: renovar o certificado bem antes de `certificateExpiresInDays` chegar a 30.

## Segurança (PCI DSS)

O gateway transporta dados de cartão, então faz parte do escopo PCI da loja. Mantenha: sistema e Node atualizados,
acesso SSH só por chave, firewall liberando apenas 80/443, certificado e chave com permissão restrita, nenhum log de
corpo e nenhum armazenamento em disco.

## Testes

`npm test` (Node 20+). O Itaú é simulado: nenhuma chamada sai para a internet.
