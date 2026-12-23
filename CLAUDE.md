# CLAUDE.md

## ⚠️ Base de conhecimento central: D:\Gestao2027\Infra-IA

Antes de qualquer tarefa neste projeto, consulte `D:\Gestao2027\Infra-IA\INDICE_CENTRAL.md`
(documentação, skills, agentes e decisões arquiteturais vigentes). Em especial:
- Banco de dados: `Infra-IA/database/PADROES_BANCO.md` + skill `revisar-ddl.md` (obrigatório antes de DDL)
- Decisões vigentes (Fase 2): `Infra-IA/setes-api/prompt_fase2_gerenciamento_central.md` — JWT usa
  `institutionId` int (nunca `tenantId`), tabelas `tb_institution`/`tb_feature_flag`/`tb_sync_api_key`,
  schemas `setes_<nome>`.
Ao concluir tarefa que gere conhecimento novo, siga `Infra-IA/skills-genericas/atualizar-infra-ia.md`.



This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Quick Commands

```bash
# Development
npm run dev                 # Start with hot reload (tsx watch)
npm run build              # Build TypeScript to dist/
npm start                  # Run compiled JavaScript

# Testing
npm test                   # Run all tests
npm test -- specific.test  # Run specific test file
npm test -- --testNamePattern="pattern" # Run tests matching pattern

# Check
npx tsc --noEmit          # Type check without emitting
```

## Architecture Overview

**setes-api** is a modular multi-tenant Express.js API serving:
- **setes-app** (Flutter web client) via JWT authentication

⚠️ Sincronização com o legado NÃO vive aqui: é o projeto irmão **setes-sync**
(porta 3001) — regra canônica dos dois grupos (setes-app↔setes-api ×
Sincronizador↔setes-sync). Nada de rotas/módulos `/sync` neste projeto
(módulo legado removido em 2026-08-24 por decisão do Valdo).

### Request Flow

```
Health Check (no auth)
    ↓
├─→ /health → 200 OK (always open)
│
└─→ /api/* (Client app endpoints)
    ├─ JWT authentication
    ├─ Feature-flag middleware (per module)
    ├─ Rate limited
    └─ Routes by module (core, erp, admin, etc.)
```

## Code Structure

### Folder Organization

```
src/
├── gateway/           # Middlewares & entry point
│   ├── auth.middleware.ts          # JWT validation
│   ├── feature-flag.middleware.ts  # Module access control
│   ├── rate-limit.middleware.ts    # Per-tenant rate limiting
│   ├── super.guard.ts              # isSuper() — aplicado POR MÓDULO nos cadastros do catálogo central
│   └── router.ts                   # Routes registration (1 cadastro = /api/<modulo> + guard)
├── modules/           # Feature modules — 1 CADASTRO = 1 MÓDULO (simetria com o setes-app)
│   ├── countries/     # countries.{interface,dto,repository,service,controller,routes}.ts
│   ├── states/        # idem (JOIN devolve countryName)
│   ├── cities/        # idem (JOIN devolve stateName)
│   ├── interfaces/    # SÓ LEITURA do registro (tb_interface_has_privilege é escrito pela auth-api — AUTH.E7.P2); a config
│   │                  # da tela segue aqui (o CONFIGURAR é DERIVADO de ter config/campo — D-AU29)
│   ├── privileges/    # SÓ LEITURA (o registro é da auth-api — AUTH.E7.P2)
│   ├── institutions/  # cadeia de entidade fiscal (skill cadastro-entidade-fiscal.md):
│   │                  # cascade em transação única; POST absorveu o onboarding
│   │                  # (cadeia → runMigrationsForSchema → active='N', sem admin nem estruturais — AUTH.E7.P2;
│   │                  # a passagem N→S exige vínculo admin ativo ou convite pendente, senão 422 INSTITUTION_WITHOUT_ADMIN)
│   ├── taxes-ibscbs/  # Registro da reforma tributária do estabelecimento (IBS.E10.P2, migration 090): tb_taxes_ibscbs +
│   │                  # diferimento por tributo (tb_taxes_ibscbs_deferral); a regra aponta por tb_tax_rule.tb_taxes_ibscbs_id
│   │                  # (só registro vivo do mesmo estabelecimento — 422); com regra viva ligada não exclui (409)
│   ├── admin/         # Admin operations (POST /institutions APOSENTADO 2026-07-11 —
│   │                  # onboarding vive no módulo institutions; GET/interfaces/flags ficam)
│   ├── core/          # Tenant info & setup (GET /api/core/menus lê tb_interface)
│   └── erp/           # ERP module stub
├── feature-flags/     # Feature flag system
│   ├── flag.service.ts      # In-memory cache with TTL
│   └── flag.repository.ts   # DB queries
├── migrations/        # Database schema management
├── shared/
│   ├── db/connection.ts     # MySQL pool (decimalNumbers: true — NUNCA remover)
│   ├── address/             # peça independente: tb_address (types/dto/repository —
│   │                        # syncAddresses/listAddresses; recebe conn + entityId)
│   ├── phone/               # peça independente: tb_phone (syncPhones/listPhones)
│   ├── social-media/        # peça independente: tb_social_media
│   ├── fiscal/              # peça independente: tb_person × tb_company (upsertFiscal,
│   │                        # getPerson/getCompany)
│   ├── entity/              # tb_entity + entity-fiscal.ts (COMPOSIÇÃO da cadeia de
│   │                        # entidade fiscal: saveEntityFiscalChain, getEntityFiscalFull,
│   │                        # entityFiscalBody+withFiscalRefinements) + index.ts (barrel
│   │                        # '@shared/entity'); peças NUNCA importam entity/ — só a
│   │                        # composição importa as peças; concretos consomem o barrel
│   ├── ibscbs-calculation/  # peça PURA: motor próprio de IBS/CBS do item de mercadoria (D-IB132;
│   │                        # regular por fora/por dentro, Simples no DAS, totais). Centavos inteiros e
│   │                        # milionésimos; sem banco/relógio/import de outra peça (cerca
│   │                        # ibscbs-calculation-fence); vetores neutros em __tests__/vectors/ibscbs.
│   │                        # Chamam: ibscbs-simples-das/-rate (Simples), ibscbs-rate e ibscbs-regular (regular) e taxes-ibscbs
│   │                        # (o cadastro do registro da reforma converte o percentual de diferimento — IBS.E10.P2, Q-CLS14)
│   │                        # IBS.E9.P3 (D-IB133 a D-IB136): a regra de tributação traz a classificação
│   │                        # (peça `ibscbs` em tax-rule, tb_tax_rule_ibscbs, só o cClassTrib) e o
│   │                        # faturamento a grava por item (tb_order_item_ibscbs, migration 083) — sem
│   │                        # valor. Mercadoria com regra sem classificação vigente NÃO fatura (422)
│   │                        # IBS.E10.P2: o elo da regra com o registro da reforma é tb_tax_rule.tb_taxes_ibscbs_id (migration
│   │                        # 090, campo selector.taxesIbscbsId); a peça `ibscbs` segue até o IBS.E10.P3/P5
│   │                        # IBS.E9.P5 (D-IB138 a D-IB141): o Simples no DAS de 2027 em diante — `ibscbs-simples-rate`
│   │                        # (percentual do mês por estabelecimento, tb_establishment_simples_rate), `ibscbs-simples-activity`
│   │                        # (cAtivSN: padrão em tb_entity_tax, exceção em tb_merchandise) e `ibscbs-simples-das` (quando vale
│   │                        # e a declaração do item, tb_order_item_ibscbs_simples, migration 084). Piso 2027-01-01 no código
│   │                        # (a config `billing/ibscbs_simples_start` só adia); sem o percentual do mês o faturamento RECUSA (422)
│   │                        # IBS.E9.P4 (D-IB143 a D-IB145): o regime regular (CRT 3) calcula já em 2026, por fora — `ibscbs-rate`
│   │                        # (alíquotas datadas, setes_central.tb_tax_ibscbs_rate, script sql/81) e `ibscbs-regular` (quando vale,
│   │                        # o que recusa e a declaração do item: base em tb_order_item_ibscbs.base_value e uma linha por tributo
│   │                        # U/M/C em tb_order_item_ibscbs_tax, migration 085). Recusa (422) CST fora de 000/200, sem presença no
│   │                        # modelo 55, redução desconhecida e sem alíquota vigente (a CBS de 2027 não tem linha); a redução vem do
│   │                        # catálogo (pRedIBS/pRedCBS); a carga do catálogo passa a gerir o modelo 55
│   ├── tax-rule/            # regra de tributação de mercadoria: seletor (tb_tax_rule) + 6 peças 1:1 (pieces.ts) e o match.
│   │                        # GRUPO.E7.P2 (PM-30): chave (id, institution) na regra e nas peças, migration 086 — matriz e
│   │                        # filial no mesmo schema com o mesmo id (TRB_CODIGO pelo setes-sync); toda leitura e escrita de
│   │                        # peça leva o par, e o id novo do cadastro nasce por institution
│   ├── taxes-ibscbs/        # peça do registro da reforma (IBS.E10.P2): os CHECK conferidos no boot, deferralRateText (o
│   │                        # percentual de diferimento pelo motor), a leitura travante do registro vivo (o elo da regra) e a
│   │                        # contagem das regras ligadas (409 na exclusão). Só lê e trava; o escritor é o módulo taxes-ibscbs
│   ├── product-kind/        # tipo do produto (tb_product.kind): P, M, C (uso e consumo) e S; mercadoria = P/M/C
│   │                        # (PROD.E11.P1 — ERP-DESKTOP-SINCRONIZADOR#8, D-PR79/D-PR80). Lista, guardas e o predicado
│   │                        # SQL merchandiseKindSql() saem do MESMO array; CHECK binário ck_product_kind (migration 087)
│   │                        # conferido no boot (assertProductKindChecks). Peça pura (não importa outra peça)
│   ├── field-config/        # adaptador FINO do motor de campos (CAMPO.E10.P1 — D-CF6/D-CF10): a regra pura (catálogo × ajuste do
│   │                        # cliente e a conferência do salvar) é a biblioteca `auth-api/fields` (pacote `vendor/auth-api-X.Y.Z.tgz`,
│   │                        # cerca auth-api-package-fence; desde o AUTH.E7.P1); aqui só a leitura, o cache TTL e o 400 REQUIRED_FIELDS
│   ├── errors/http-error.ts # Custom HTTP error class
│   ├── http/controller-utils.ts # handleError + parseId (todo controller usa)
│   ├── logger/logger.ts     # Simple console logger with timestamps
│   └── types/express.d.ts   # TypeScript augmentation for req.tenant
├── app.ts            # Express app configuration
└── server.ts         # Server bootstrap
```

### Module Pattern (Routes → Controller → Service → Repository)

**Cadastros seguem o padrão simétrico com o setes-app** — regras completas e
checklist em `D:\Gestao2027\Infra-IA\setes-api\ARQUITETURA_MODULOS_API.md`
(LER antes de criar/alterar módulo de cadastro). Resumo:

- `<m>.interface.ts` tipos Row/Input · `<m>.dto.ts` Zod · `<m>.repository.ts` SQL
  · `<m>.service.ts` regra (404/409/MAX+1) · `<m>.controller.ts` HTTP ↔ service
  · `<m>.routes.ts` router fino + Swagger
- "Super" NÃO é módulo — nem pasta, nem URL: é só agrupador de menu no app. A URL
  segue o módulo: `/api/<modulo>` espelha `/home/<modulo>` (ex.: /api/countries).
  Guard POR MÓDULO no gateway: `router.use('/countries', superGuard, countriesRoutes)`
- Módulo nunca importa módulo; compartilhado vai para `shared/`
- Módulos legados (admin, core, erp) ainda usam Repository → Service → Routes
  sem controller/dto separados — migrar quando forem tocados

## Authentication & Authorization

### JWT (Client Apps)

All `/api/*` routes require JWT in header:
```
Authorization: Bearer <jwt_token>
```

**Payload shape** (`InstitutionPayload` em `src/shared/types/express.d.ts`; PADROES_BANCO §7):
```typescript
{ institutionId: number, userId: number, role: string, schemaName: string }   // role: super | admin | user …
```

**Assinatura RS256 com `kid`** (D-F13 — F2a, etapa A2, 2026-10-12; setes-api:AUTH.E7.P3 — D-AU45): quem ASSINA o token é a
**auth-api** (login, seleção e troca de estabelecimento — D-AU16). O setes-api, como a nfse-api e a nfe-api, só tem chaves PÚBLICAS e só
VERIFICA, pela peça `@shared/auth/product-token`: `JWT_PUBLIC_KEYS` obrigatória (sem ela o boot NÃO sobe); só o token FINAL vale, e
qualquer `scope` é recusado, o de SELEÇÃO incluso; `exp` obrigatório; em produção, o kid do vetor de contrato da auth-api na lista faz
o boot recusar (D-AU22). HS256/`JWT_SECRET` aposentados. Testes assinam pelo `testToken` (`src/test-setup/test-token.ts`; par de TESTE
gerado pelo setup do jest — a pública em `JWT_PUBLIC_KEYS`, a privada só em `TEST_JWT_PRIVATE_KEY_PATH`). Os scripts de prova leem o
token da auth-api de `SETES_TOKEN` (`scripts/setes-token.ts`). NUNCA segredo em script versionado.

**Licença × privilégio** (D-F37, revista pela A-PV1 e pela D-PV62): as guardas de ação (`@shared/auth/require-privilege`) conferem a
interface CONTRATADA para todos menos o super (A-PV1); super e admin dispensam a CONCESSÃO (o admin, menos nas telas delegáveis do Super —
D-PV11), mas NUNCA o REGISTRO: só passam em par que existe em `tb_interface_has_privilege` (D-PV62 — verbo conferido sem seed = negado a
todos até o seed; a cerca da D-PV51 e o `check:privileges` barram antes de publicar).

**Veredito de acesso = UMA peça (costura A1 da frente auth-api — D-AU3/D-AU6/D-AU8, 2026-10-31)**: a regra "usuário U pode o verbo V
na interface I" mora numa pilha de VIEWS (`setes_central.vw_user_link`/`vw_interface_catalog` — script `sql/70`; `<schema>.vw_user_reach`
/`vw_user_access` — migration 075), lida VIVA (sem cache) pela biblioteca `fiscal-api/access`; aqui só o adaptador `@shared/access`
(o único que importa o subpath — cerca `f2a-fiscal-api-fence`). `require-privilege`, `module-privilege-gate`, políticas e o MENU leem por
ele; nenhum SQL próprio de `tb_user_has_privilege`/`tb_institution_has_interface` para decidir. O `authMiddleware` lê a SESSÃO viva em
toda rota (401 `SESSION_REVOKED`; o `role` do token é trocado pelo perfil vivo — D-UC9). Boot recusa subir sem as views do `sql/70`
(`assertAccessViews`). Prova da semântica: `scripts/prove-user-access-views.ts` (banco descartável). Na suíte, a leitura da sessão é
dublada globalmente (`src/test-setup/access-session.mock.ts`) e o veredito responde por `src/test-setup/access-model.ts`.

**Desde o AUTH.E7.P2 (T6)** o texto das views POR SCHEMA (`vw_user_reach`/`vw_user_access`) é da auth-api: o runner aplica o
`tenantViewStatements` de `auth-api/access-views` em TODO schema a CADA execução (`CREATE OR REPLACE`, depois das `.sql`, também sem
migration pendente — `applyTenantViews`), e o boot (`assertAccessSchemaViews`) confere as colunas pelo `VIEW_COLUMNS` do pacote. As
migrations 075/076 ficam no histórico; o vetor `auth-api/access-views-vector.json` é o texto de referência (provas em
`auth-e7-p2-tenant-views.test.ts` e `.live.test.ts`).

**Privilégio POR ESTABELECIMENTO (D-GE3, migration 076 — setes-api:GRUPO.E3.P1)**: `tb_user_has_privilege` tem `tb_institution_id` na
chave (usuário, institution, interface, privilégio) e a `vw_user_access` só aceita a concessão da MESMA institution do alcance: com o
grupo (filial no mesmo schema), o privilégio da matriz NÃO vale na filial. Todo SQL de produto que toca a tabela nomeia a institution
(cerca `grupo-e3-privilegio-por-estabelecimento.test.ts`). A 076 preenche a concessão antiga com a ÚNICA institution viva do schema e
PARA (erro 1242) se houver duas — escolher seria decisão do Valdo.

### A escrita de acesso é da auth-api (setes-api:AUTH.E7.P2 — janela A2; D-AU25…D-AU41)

- **Escritores fora (T1)**: o setes-api não grava o registro (`tb_interface`, `tb_privilege`, `tb_interface_has_privilege`), o vínculo
  (`tb_institution_has_user`), a licença (`tb_institution_has_interface`) nem a concessão (`tb_user_has_privilege`); as rotas de
  LEITURA ficam. O cadastro de usuário grava só a pessoa e o e-mail de login (D-AU33). A cerca `auth-e7-p2-access-write-fence.test.ts`
  reprova SQL do `src` que escreva nessas tabelas, sem exceção: o `src/modules/auth/` (o aceite do convite no 1º login) saiu com o
  `/auth/*` no setes-api:AUTH.E7.P3 — o aceite é da auth-api.
- **CONFIGURAR derivado (T2, D-AU29)**: salvar/apagar config não toca o registro; o par vem da `vw_interface_privilege` (config ou campo
  vivo ⇒ CONFIGURAR).
- **Duas contas (T3)**: o app conecta com `DB_USER`; migrations, gatilhos e scripts de banco pela conta de MIGRAÇÃO
  (`DB_MIGRATION_USER`/`DB_MIGRATION_PASSWORD`, só em `src/migrations/migration-pool.ts` — sem ela o boot NÃO sobe, nunca cai para
  `DB_USER`). O GRANT documentado é `ops/grants.sql` (por schema de cliente e por tabela no central; o schema novo recebe o GRANT no
  onboarding; os que já existem, por `scripts/grant-tenant-schemas.ts` no ato da janela). A migration `091_access_write_freeze.sql`
  cria em cada schema os gatilhos de lista POSITIVA (`auth_api`, `setes_migration`) na licença e na concessão (errno 1644
  `AUTH_A2_ACCESS_FROZEN` para as outras contas); o boot confere o corpo (`assertAccessFreezeTriggers`) pela conta de migração.
  Também pela conta de migração, e conferida antes delas, as sondas de METADADO do central no boot (AUTH.E7.P4, PM-57): no MariaDB
  10.4 o `information_schema.CHECK_CONSTRAINTS` só mostra o central a quem tem privilégio NO BANCO, e a conta do app só tem privilégio
  por tabela (0 CHECKs). A cerca `auth-e7-p4-central-probes.test.ts` confere as chamadas e classifica quem lê os CHECKs (central ou
  por schema de cliente).
- **A declaração do que o código opera é da auth-api (T7, D-AU38)**: `CONSUMED_PRIVILEGES`, `RESERVED_PRIVILEGES` e
  `APP_INTERFACE_ROUTE_KEYS` SÃO o `auth-api/registry-declaration.json` do pacote (lido só por `src/shared/auth/registry-declaration.ts`).
  Par novo, consumidor novo ou tela nova no app = a auth-api regera a declaração e publica o pacote; aqui só se troca o `vendor/`. A
  cerca `privilege-catalog-fence` confere o código (a tabela do roteador, as primitivas, a nfse-api e o app) CONTRA a declaração, par a
  par e com os consumidores `api`/`nfse`/`app` exatos (o `nfe` é da cerca da auth-api); o CONFIGURAR da engrenagem do app é `derivedBy`
  (D-AU39): o registro não o exige (`registryRequires`).
- **Testes AO VIVO** (`*.live.test.ts`, fora do `npm test`): `npm run test:live -- <arquivo>` e `npm run test:grants`, só em
  descartáveis (`setes_adv_e7p2_*`, `auth_api_adv_e7p2`, `auth_api_adv_e7p4`, contas `setes_adv_e7p2_app` e `setes_adv_e7p4_app`) — o
  servidor do dev é o mesmo do banco vivo.

### Login, senha e e-mail são da auth-api (setes-api:AUTH.E7.P3 — D-AU45)

O `/auth/*` (login, seleção e troca de estabelecimento, recuperação e troca de senha), a política e o hash da senha (scrypt), o limite
por conta e o alarme do login, o e-mail (SMTP, `OPS_ALERT_EMAIL`) e o procedimento da senha perdida do Super SAÍRAM do setes-api: são
da **auth-api** (`D:\projetos\auth-api`; os documentos dela estão no Vault, `projetos/auth-api/`, e a senha perdida do Super é o
`scripts/reset-super-password.ts` de lá). Aqui não há rota `/auth`, chave privada, peça de senha nem mailer. O que fica:
- o cadastro de usuário grava só a pessoa e o e-mail de login (D-AU33); o `hasCredential` da ficha é LIDO da `vw_user_link`
  (`credentialState` em `users.repository.ts`; sem vínculo vivo, `null` — P-AUTH-9);
- nenhum SQL do `src` nem dos `scripts` grava a credencial (`password`, `password_set_at`, `password_author_role`, `activation_key`)
  ou as tabelas do login, nem cita a senha ou a `activation_key` da `tb_user` — cerca `auth-e7-p3-credential-fence.test.ts`; a exceção
  nomeada é a linha vazia que o `src/shared/user` cria (`INSERT … VALUES (?, NULL, NULL, NULL, 'S', …)`);
- o `authMiddleware` confere a sessão VIVA com o `iat` do token (D-EA7: a senha trocada na auth-api derruba o token anterior).

### Chave do Sincronizador

O módulo `institutions` ADMINISTRA a `setes_central.tb_sync_api_key` (emissão da
chave por institution — D12), mas quem CONSOME a chave é o setes-sync. Nenhuma
rota deste projeto autentica por X-Api-Key.

## Feature Flags

Located in MySQL `feature_flags` table. Each tenant has per-module toggles.

**How it works**:
1. Feature flag middleware extracts module key from URL (e.g., `/api/erp/status` → `erp`)
2. Calls `isModuleEnabled(tenantId, moduleKey)`
3. If not enabled and user is not setes_admin, returns 403

**Cache**: In-memory with TTL (default 60s, configurable via `FLAG_CACHE_TTL_MS`)

## Multi-Tenant & Database Schemas

Each client has its own MySQL schema (e.g., `schema_tenant_001`, `schema_beta`).

**Connection flow**:
```typescript
const conn = await getConnection(schemaName) // Uses `USE schema_name`
const [rows] = await conn.query('SELECT * FROM table')
conn.release()
```

Central database (`setes_central`) holds:
- `tenants` table (schema names, client metadata)
- `feature_flags` table (per-tenant module toggles)

## Rate Limiting

Uses `express-rate-limit` with **per-tenant keying**:
- **Window**: 60 seconds
- **Max requests**: 300 per tenant
- **Anonymous/unauthenticated**: Falls back to IP address

## Environment Variables

```bash
PORT=3000
JWT_PUBLIC_KEYS=<kid da auth-api>=./secrets/jwt/auth-api.public.pem   # OBRIGATÓRIA — a chave PÚBLICA da auth-api (D-AU16); ver .env.example
DB_HOST=localhost
DB_PORT=3306
DB_USER=root
DB_PASSWORD=password
DB_MIGRATION_USER=setes_migration   # conta de MIGRAÇÃO (runner, gatilhos, scripts de banco) — AUTH.E7.P2; sem ela o boot não sobe
DB_MIGRATION_PASSWORD=...
DB_NAME=setes_central
FLAG_CACHE_TTL_MS=60000
```

## Testing Notes

- Jest preset configured in `package.json` with path alias mapping
- Tests use `supertest` for HTTP assertions
- `ts-jest` handles TypeScript compilation

Example test:
```typescript
import request from 'supertest'
import app from '../app'

describe('GET /health', () => {
  it('returns status ok', async () => {
    const res = await request(app).get('/health')
    expect(res.status).toBe(200)
    expect(res.body.status).toBe('ok')
  })
})
```

## Common Workflows

**Adding a new API endpoint**:
1. Create file in `src/modules/[module]/[module].routes.ts` (or edit existing)
2. Implement repository query in `[module].repository.ts`
3. Add service logic in `[module].service.ts`
4. Register route in `src/gateway/router.ts` if new module
5. If new module needs feature flag: add entry to `feature_flags` table

**Debugging requests**:
- Check `src/shared/logger/logger.ts` — log middleware calls and errors
- Verify `req.tenant` is set after auth middleware
- Check feature flags cache with `FLAG_CACHE_TTL_MS`

## Key Files to Know

| File | Purpose |
|------|---------|
| `src/app.ts` | Express setup, middleware order, JWT routing |
| `src/gateway/router.ts` | All `/api/*` route registrations |
| `src/shared/db/connection.ts` | MySQL pool and schema switching |
| `src/shared/types/express.d.ts` | `req.tenant` type definitions |
| `.env.example` | Template for all environment variables |
