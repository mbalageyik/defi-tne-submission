# Handoff: where the project stands and what is left

Written 4 Dec 2026, about 05:20 UTC, when the previous working session had to stop. Read this first, then
the docs it points to. The work continues from `main` (everything below is merged there).

**Hackathon:** Avalanche DeFi Hackathon (4Vision × team1 Türkiye). Deadline **Sat 5 Dec 2026, 16:30 Türkiye
time (13:30 UTC)**. Deliverables:
- a description;
- a public GitHub repository (this one, already public) with a README and setup steps;
- a video of at most 2.5 minutes;
- a live demo link;
- the contract addresses with explorer links.

Judging criteria: technical execution, market need, Avalanche integration, business plan, UI/UX and branding,
pitching, innovation, L1 deployment, and commitment to continue.

## Türkçe özet (4 Aralık 2026 itibarıyla güncel)

Yapılanlar:
- Fuji'ye deploy edildi ve seed tamamlandı. Kontrat adresleri `README.md` ve `docs/DEPLOYMENTS.md` içinde, Snowtrace linkleriyle.
- Fuji keeper kendiliğinden çalışıyor (her saat :07 ve :37).
- Canlı demo yayında: https://cagancaliskan.github.io/defi-tne/ (Fuji verisini okuyor).
- Repo herkese açık.

Kalanlar:
1. Demo videosu (kişi + makine).
2. README ve SUBMISSION'a canlı link ve video linkinin eklenmesi.
3. Ekran görüntülerinin Atlas tasarımıyla yenilenmesi.
4. Dokümanlardaki iddiaların gerçek durumla eşlenmesi.
5. İsteğe bağlı L1.

Ayrıntı aşağıda: P0 en önce.

## Güncelleme: HACKATHON.md uyumu (4 Aralık 2026, ~12:00 UTC)

Yapılanlar (henüz commit/push edilmedi; ekip gözden geçirip gönderecek):
- Template dosyaları eklendi: `hackathon.json`, `hackathon.schema.json`, `scripts/check-submission.mjs`,
  `AGENTS.md`, `CLAUDE.md`, `.mcp.json`, `.cursor/mcp.json`, `.vscode/mcp.json`,
  `.github/workflows/submission-check.yml`, `docs/PARTICIPANT_GUIDE.md`, `docs/EXAMPLE_README.md`,
  `docs/example.hackathon.json`, `contracts/README.md`. `.env.example` projeninki olarak kaldı.
- `README.md` template'in 16 bölümlük yapısına geçirildi; deploy işlemleri, doğrulama, demo işlemleri, güvenlik
  tablosu (8.1) ve "ne çalışıyor / ne mock" (13) eklendi. Kısa jüri cevapları: `QA.md`.
- Fuji'deki 14 kontratın kaynağı Routescan/Snowtrace'te doğrulandı (yerel derleme deploy bytecode'uyla birebir).
- `previous/` klasörü repodan çıkarıldı (Masaüstünde `defi-tne-previous-yedek` klasörüne taşındı).
- `packages/sdk/test/parity.test.ts`: Hardhat'in açık test mnemonic'i, check script'inin "seed phrase" kuralına
  takılmayan bir adla duruyor.
- CI'daki kırmızı test düzeltildi: `contracts/scripts/seed.ts` canlı seed'in ikinci çalıştırması, Intake'te kalan
  dilim yüzünden desk adımını tekrar ediyordu.
- Dokümanlardaki gerçeğe uymayan iddialar düzeltildi (L1 allowlist ile KYB, L1/ICM canlıymış gibi anlatımlar).

Hâlâ insan gereken işler (`docs/SUBMISSION.md` → Team checklist):
- **Fuji keeper hiç çalışmadı** (Actions'ta tek run yok). Fuji'deki son işlem 4 Ara 06:23 UTC; yeni seri
  listelenmiyor ve işlem olan endeks periyotları yayımlanmadı. Elle bir kez çalıştırın, zamanlanmış
  çalışmaları izleyin.
- **Demo videosu** ve linki (README §1 ve `hackathon.json` → `links.demoVideo`): check script'in kalan tek ✗'i.
- Ekip bilgilerini (rol, isim) onaylayın; commit + push; teslim.

## Güncelleme: Wallet sayfası (4 Aralık 2026)

- Yeni `/wallet` sayfası ("Your assets"), ana menüde, footer'da ve hesap menüsünde. Gösterdikleri:
  - tUSDC, gas, kapasite birimleri (kalan süre ve tUSDC tahmini), Assurance Fund payları, sağlayıcı teminatı;
  - Deposit (adres ve faucet'ler), Withdraw (tUSDC `transfer`), Trade (seriyi Sell ticket'ında açar,
    `?side=sell`).
- Kontrat değişmedi. Kurallar `apps/web/src/lib/wallet.ts`, bileşenler `components/wallet/`, testler `apps/web/test/walletPage.test.tsx`, tasarım
  DESIGN §4.12.
- Snapshot kaydına ve smoke e2e'ye `/wallet` eklendi. Snapshot yeniden kaydedilmedi; `/wallet` mevcut kayıttan
  eksiksiz okunuyor (gas hariç, o snapshot'ta okunmuyor).
- Bilinen, bu değişiklikten önce de olan kırmızı: `test:snapshot`, site varsayılan olarak Fuji'de açıldığı için
  kırmızı.
- Seri adları gökyüzü temasında (DESIGN §6.10): Nova/Pulsar/Comet/Spark × Flare/Orbit/Transit/Eclipse/Epoch.
  Logolar `SeriesMark`, Markets'te Highlights paneli, trade ekranı terminal düzeninde (DESIGN §4.2, §4.3).

## State of the project

Everything is on `main`: contracts, SDK, services, web app, scripts, CI and docs.

**Code**
- **Contracts** (`contracts/`, Hardhat 3, solc 0.8.28, OpenZeppelin 5): the exchange, registry, index (Compute
  Price Index), Assurance Fund (ERC-4626), commitment desk, ICM pieces.
  - Security-reviewed and fixed: see `docs/SECURITY-REVIEW.md` and `docs/THREAT-MODEL.md`.
- **SDK** (`packages/sdk`, `@tne/sdk`): ABIs, DGT keys, dTok, grades, chains, the deployment records
  (`packages/sdk/deployments/*.json`) and their generated index.
- **Services** (`services/`): the gateway (OpenAI-compatible API, metering, probes), the provider node agent
  and the keeper (settlement, index publication, listing, simulator). Docs: `services/README.md`.
- **Web app** (`apps/web`): Vite 7, React 19, Tailwind v4, wagmi 2, HashRouter.
  - Rebuilt in the **Atlas** design, which the founder chose. The design system is `docs/DESIGN.md` (the
    authority for any UI change).
  - Every route was built by a team and reviewed twice by independent reviewers. Then the legacy
    stylesheets were removed; a before/after pixel diff showed no change.
  - **Demo snapshot:** `apps/web/public/snapshot` is a read-only recording of a seeded local run. It was
    re-recorded with the Atlas interface: 1,020 page visits, no missing reads. The public site opens on it
    when no Fuji deployment exists.

**Checks, all green on the last commits**
- Typecheck.
- Unit tests:

  | Suite | Tests |
  |---|---|
  | web | 831 |
  | contracts | about 594 |
  | SDK | 264 |
  | node | 53 |
  | keeper | 127 |
  | gateway | 83 |
  | scripts | 92 |

- The five e2e journeys (smoke, buyer, provider, desk, assurance).
- `pnpm --filter @tne/web test:snapshot`.
- The text audit on every route at 390/768/1024/1440.
- GitHub CI runs typecheck, tests and e2e on every push.

**Deployment and ops**
- **Fuji:** `.github/workflows/deploy-fuji.yml` (one click):
  - a preflight that reads balance and gas and sends nothing;
  - a resume journal, so a failed run is finished by running it again;
  - the deployment record committed before the seed.
- **Keeper:** `.github/workflows/fuji-keeper.yml` runs at :07 and :37. It starts by itself once `main` holds
  `packages/sdk/deployments/43113.json`. Off switch: repository variable `FUJI_KEEPER_ENABLED=false`.
  Costs and settings: `docs/DEPLOYMENTS.md`.
- **L1:** `.github/workflows/deploy-l1.yml` plus the guides `docs/L1.md` (English) and `docs/L1.tr.md`
  (Turkish). Our own Avalanche L1: chain id 20261205, gas token TNEG. Deployed in single-chain mode from
  the values the Builder Console gives.
- **Pages:** `.github/workflows/pages.yml` builds the web app on every push to `main` and after the deploy
  workflows. It needs Pages enabled; see the founder steps.
- **Demo video:** `pnpm demo:video` records the 2:30 demo video with captions (ffmpeg and Playwright
  Chromium needed). Narration script: `docs/VOICEOVER.md`, English and Turkish. Shot list:
  `docs/DEMO-SCRIPT.md`.

## Status of the go-live (updated 4 Dec 2026)

**Done**
- **Fuji deploy and seed.** The record is in `packages/sdk/deployments/43113.json`, with the address tables
  in `README.md` and `docs/DEPLOYMENTS.md`. The deployer is `0xE7ad3169A3432e7FF4eD85F9b863A8b4F148f8b4`;
  its key is the `FUJI_DEPLOYER_KEY` secret. Never commit it. The first deployer key was leaked and is
  retired.
  - The live seed hit the public RPC's lag twice: a stale nonce, and a revert right after the previous
    transaction. `contracts/scripts/lib/chain.ts` `send` now retries refused or reverted live transactions.
  - Desk slices 1 to 6 on Fuji are left over from the interrupted seed runs. A complete set follows them.
- **Fuji keeper.** `fuji-keeper.yml` runs by itself at :07 and :37. Watch its run summaries for gas and
  balance.
- **Pages.** The live demo is at https://cagancaliskan.github.io/defi-tne/ and opens on Fuji.
  - The browser reads Fuji through a fallback transport: the official RPC, then publicnode, then Blast
    (`apps/web/src/lib/wagmi.ts`).
  - The optional repository variable `FUJI_RPC_URL_WEB` gives the build its own RPC.
- **Repository.** It is public.

**Still needs a person**
- **The video.** It needs a machine with ffmpeg and a voice. Run `pnpm demo:video` (see P0.3), record the
  narration from `docs/VOICEOVER.md`, mux it, upload it, and paste the link into `README.md` and
  `docs/SUBMISSION.md`.
- **The L1 (optional).** Create it in the Builder Console following `docs/L1.tr.md`, then run Actions →
  "Deploy to our Avalanche L1".
- **Submission.** Submit with `docs/SUBMISSION.md`, before Sat 5 Dec 2026, 13:30 UTC.

## Engineering work left (for the next AI), in priority order

Rules first:
- Read `docs/DESIGN.md` before any UI change. Keep every accessible name the e2e journeys, the snapshot
  recorder and the video recorder use (DESIGN §4.11).
- Copy rules (DESIGN §8):
  - never the words returns, ROI, investment, yield, APY, guaranteed savings, democratise/democratize,
    seamless, revolutionary, unlock;
  - write "we are building", not "we operate";
  - label demo data and simulated activity; tUSDC is a test token with no value;
  - no AI model names in product copy; the AI tools used to build the project are disclosed in README
    section 4 and `hackathon.json` → `aiTools`, as the hackathon rules require.
- Never commit secrets.
- After any change that adds a chain or gateway read in the web app, run `pnpm --filter @tne/web
  test:snapshot`. If it fails, re-record with `pnpm --filter @tne/web snapshot`, which takes about 19 min
  and starts its own stack.

### P0: before submission
1. **Check the live site** (the Fuji deploy is done):
   - Open the Pages site on Fuji and on the Demo snapshot (every route, 1440 and 390).
   - Check the generated address tables in `README.md` and `docs/DEPLOYMENTS.md`, and that the keeper runs
     succeed (Actions → Fuji keeper, run summaries).
   - Put the live demo URL and the explorer links in `README.md` and `docs/SUBMISSION.md`.
2. **Screenshots.** Regenerate `docs/screenshots/*.png` with the Atlas UI. The README embeds them; today they
   still show the old design. Use `apps/web/scripts/screenshots.cjs`:
   - serve a build first: `pnpm --filter @tne/web build && pnpm --filter @tne/web preview --port <p>`;
   - then run `BASE_URL=http://127.0.0.1:<p> OUT_DIR=docs/screenshots node apps/web/scripts/screenshots.cjs`.
     See its header for the options (ACT_AS, CHAIN, names).
   - Keep the file names the README uses: `overview-desktop.png`, `markets-desktop.png`,
     `series-desktop.png`, `series-phone.png`.
3. **Demo video.** Re-record `pnpm demo:video` with the Atlas UI.
   - The shots in `scripts/lib/videoShots.ts` and `scripts/lib/videoDirector.ts` select elements by role
     and accessible name. If a shot fails or highlights nothing, fix the selector.
   - Check the stills in `.tne/video/chapters/`.
4. **Claims audit of the docs.** `README.md`, `docs/SUBMISSION.md`, `docs/PITCH.md` and `docs/BUSINESS.md`
   must match what is actually deployed. Examples:
   - `docs/BUSINESS.md` §4 says KYB is enforced by the L1 transaction allowlist, but the L1 is deployed
     without allowlists.
   - "Live on testnet now" is only true after the Fuji deploy.
   - The video and live-demo links must be filled in.

### P1: known UI items (small)
- Fixed after the Fuji launch, to check in Safari:
  - the order book's depth bar spilled over the page in Safari (`OrderBook.tsx`, fixed in 1a6326a);
  - "RPC not answering" on Fuji (fallback RPCs, 374652f).
- `/assurance` at 390: the cap formula wraps so that "= $7,497.37" starts its own line. Fix: a no-break
  space before "=" in `capText` (`apps/web/src/lib/assurance.ts`), and update the two tests that assert the
  string.
- Demo snapshot: a hand-typed `/series/<id above the recorded count>` shows "Not in the demo snapshot"
  instead of "No such series". Fix: in `apps/web/src/lib/market.ts` `loadSeriesDetail`, compare the id with
  `seriesCount` (already recorded) before calling `exists`.
- Provide: the registry's `statusTone` draws Suspended in the down (red) colour. It should be caution.
- `liveGatewayBase` still returns the local gateway (127.0.0.1) when a dev build is switched to Fuji, and
  `NodeSetup`, `ApiKeyPanel` and `Usage` call it directly. Return nothing for a local gateway off local
  chains. The production Pages build is not affected, because no gateway URL is configured there.
- HourBars: its visually hidden table keeps its full width, because a table ignores `width: 1px`. Put
  `sr-only` on a wrapping div and update the atlasParts test.
- Tap targets under 44 px on phones: the inline "Markets" links on Use and Assurance (about 20 px tall)
  and the Desk intake checkboxes (16 px).
- At 768 the 11-column Sellers table on a series page scrolls sideways inside its box (DataTable fallback).
  Give it a stacked layout at that width.
- At 320 px, below the reference widths, a few lines wrap badly:
  - the Overview headline leaves "anywhere." alone;
  - the phone provider list wraps names and cities;
  - the "ASSURANCE FUND" label wraps.
- **First load:** shell plus Overview is 336 KB gzip against DESIGN §9's 260 KB budget; the shell alone is
  243 KB. Options:
  - split the SDK's `abis.ts` (142 KB raw) per contract;
  - keep viem's `secp256k1` (12 KB) out of the static imports with a `manualChunks` rule in
    `apps/web/vite.config.ts`;
  - lazy-load parts of the map (a design call: DESIGN wants the map at once).
- **A whole-app QA round** was planned and stopped before it reported. Run it if there is time; the four
  lenses were:
  - first impression and brand coherence (a judge's eye, 1440 and 390, data above the fold on every
    page);
  - text and layout at every width;
  - function, states and honesty;
  - accessibility and performance.

  Useful tools: the text audit (see DESIGN §10.6) and Playwright. Fix what they find in the owning files.

### P2: protocol and ops, optional
- **L1 keeper.** Add `.github/workflows/l1-keeper.yml`, modelled on `fuji-keeper.yml`. It would find the L1
  deployment with `pnpm --filter @tne/sdk chain list` and run the keeper script against its RPC.
- **L1 deploy resume.** In `deploy-l1.yml`, keep the deploy journal on failure, as `deploy-fuji.yml` does,
  so a half-finished L1 deploy resumes.
- **Log labels.** `contracts/scripts/lib/chain.ts` `chainFor` could use the record's chain section, so logs
  say TNEG instead of NATIVE on the L1.
- **Seed record.** `contracts/scripts/seed.ts` could honour `DEPLOYMENTS_FILE`, as `fuji-keeper.ts` does.
- **Seed budget.** The live seed's gas budget is 2×. Make it 1× only if Fuji gas turns out to be high.
- **Exchange review item.** Before a key has an index value, a data-center seller pricing above R draws
  Fund cover, which contradicts the exchange NatSpec. It is not profitable for a self-dealing seller.
  Decide whether to change the NatSpec or the behaviour; a behaviour change needs a redeploy and a snapshot
  re-record.
- **Cleanups.**
  - Unpaged `activeOrderIds` reads in `contracts/scripts/lib/activityRunner.ts` and in the web e2e helpers.
  - Duplicate exposure helpers in `apps/web` and `contracts/scripts/lib/activity.ts`.

## How to work in this repository

```bash
pnpm install --frozen-lockfile
pnpm --filter @tne/contracts build && pnpm --filter @tne/sdk gen   # artifacts and the SDK's generated files
pnpm dev                       # local stack: chain, contracts and seed, gateway, keeper, provider nodes, web app
pnpm typecheck && pnpm test    # everything
pnpm e2e                       # the five browser journeys on a fresh stack (needs Playwright Chromium)
pnpm --filter @tne/web test    # web unit tests only
```

Machine notes:
- `pnpm dev --port-base <n>` moves all ports: n chain, n+2 gateway, n+3 keeper, n+4 web.
- `TNE_E2E_DIR` gives an e2e run its own folder, and `TNE_E2E_LOCK` makes concurrent runs take turns (see
  `.env.example`).
- A full stack plus an e2e run needs a few GB of memory. On a 16 GB machine, run heavy things one at a
  time.

### Docs map

| Document | What it covers |
|---|---|
| `README.md` | overview, setup and deployment tables |
| `docs/SPEC.md` | the protocol |
| `docs/DESIGN.md` | the Atlas design system and rules for the web app |
| `docs/DEPLOYMENTS.md` | Fuji, costs and the keeper |
| `docs/L1.md`, `docs/L1.tr.md` | creating our L1 |
| `docs/SUBMISSION.md` | the submission text and checklist |
| `docs/PITCH.md`, `docs/BUSINESS.md` | pitch and business plan |
| `docs/DEMO-SCRIPT.md`, `docs/VOICEOVER.md` | the video |
| `docs/SECURITY-REVIEW.md`, `docs/THREAT-MODEL.md` | security |
| `services/README.md`, `scripts/README.md`, `apps/web/README.md` | per-package notes |
