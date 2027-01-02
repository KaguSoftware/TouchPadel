// @ts-check
// electron-builder config (design-arch.md 2.5, 8). Wired via `pnpm dist` /
// `pnpm dist:dir` (local) and .github/workflows/operator-release.yml (tag
// operator-v*). Always passed explicitly with `--config electron-builder.config.cjs`:
// electron-builder only auto-discovers `electron-builder.{yml,js,cjs,...}`.
//
// Why JavaScript rather than the old YAML: Windows signing has three routes
// (Azure Trusted Signing, SSL.com eSigner, classic PFX) and none may be
// configured yet. A static `win.azureSignOptions` block makes
// Invoke-TrustedSigning fail whenever the Azure env is absent (local builds, the
// CI smoke job), so that block only exists when all of its env is present. The
// PFX route needs no config at all for the signing itself: electron-builder
// reads CSC_LINK / CSC_KEY_PASSWORD itself and treats an empty value as
// "unsigned, no error". Same idea on macOS: `notarize: true` is a
// no-op warning until APPLE_ID / APPLE_APP_SPECIFIC_PASSWORD / APPLE_TEAM_ID exist.

const env = (/** @type {string} */ key) => (process.env[key] ?? '').trim();

const AZURE_ENV = [
  'AZURE_TENANT_ID',
  'AZURE_CLIENT_ID',
  'AZURE_CLIENT_SECRET',
  'AZURE_CODE_SIGNING_ENDPOINT',
  'AZURE_CODE_SIGNING_ACCOUNT_NAME',
  'AZURE_CERTIFICATE_PROFILE_NAME',
];
const azureSigning = AZURE_ENV.every((key) => env(key) !== '');

const ESIGNER_ENV = [
  'WIN_ESIGNER_USERNAME',
  'WIN_ESIGNER_PASSWORD',
  'WIN_ESIGNER_CREDENTIAL_ID',
  'WIN_ESIGNER_TOTP_SECRET',
];
// WIN_SIGN_DRY_RUN=1 turns the eSigner route on without credentials; the hook
// then only logs what it would sign (scripts/sign-win.cjs), to count the
// signings one release costs. eSigner bills per signing.
const dryRun = env('WIN_SIGN_DRY_RUN') === '1';
// Precedence: Azure > eSigner > PFX. Mutually exclusive on purpose: electron-builder
// refuses azureSignOptions together with signtoolOptions, and two routes would
// sign twice.
const esignerSigning = !azureSigning && (dryRun || ESIGNER_ENV.every((key) => env(key) !== ''));
const pfxSigning = !azureSigning && !esignerSigning && (env('CSC_LINK') !== '' || env('WIN_CSC_LINK') !== '');
const anySigning = azureSigning || esignerSigning || pfxSigning;

// Comma-separated so a renewed certificate with a different CN can be listed
// beside the old one. electron-builder writes it into resources/app-update.yml
// and electron-updater then refuses any update not signed by one of these names.
// Never set without a signing route: an unsigned build carrying it would make
// every installed app reject its own updates (and unsigned ones are all it has).
const publisherNames = env('WIN_SIGN_PUBLISHER_NAME')
  .split(',')
  .map((name) => name.trim())
  .filter(Boolean);
const publisherName = anySigning && publisherNames.length > 0 ? publisherNames : null;

/** @type {import('electron-builder').Configuration} */
const config = {
  appId: 'com.kagu.touchpadel.operator',
  productName: 'Touch Padel Operator',
  // electron-builder needs an exact version (it downloads that release's
  // binaries); the same exact version is pinned in package.json. Bump together.
  // 42 is the newest line that runs on 32-bit Windows AND has better-sqlite3
  // prebuilds for it; Electron 44 dropped ia32.
  electronVersion: '42.11.18',
  // One 1024px png; electron-builder derives icon.ico / icon.icns from it.
  // Placeholder artwork until the client's brand files land (assets/icon.svg).
  icon: 'assets/icon.png',
  directories: {
    output: 'release',
    buildResources: 'assets',
  },
  files: ['dist/**', 'package.json'],
  // The built apps/operator SPA rides as the renderer payload, loaded from
  // process.resourcesPath/renderer (main/index.ts), never from a URL. This is
  // what makes Module 7 possible: the UI boots with zero network.
  extraResources: [
    { from: '../operator/dist', to: 'renderer' },
    // station.json.example ships beside the app so the install runbook can copy it.
    { from: 'station.json.example', to: 'station.json.example' },
  ],
  // better-sqlite3's .node binary cannot load from inside the asar.
  asarUnpack: ['**/*.node'],
  // Native deps are rebuilt by scripts/native-abi.mjs (`pnpm native:electron`),
  // which `pnpm dist` and operator-release.yml run before this. electron-builder's
  // own rebuild is a no-op here — node-linker=hoisted puts better-sqlite3 at the
  // repo root, out of its reach — and it shipped a Node-ABI binary in
  // operator-v0.2.0 (app never opened a window). Off, so it can never look like
  // it did the job.
  npmRebuild: false,
  // …and once more per packaged arch, right before the files are collected:
  // the mac build ships arm64 AND x64 from one arm64 runner, the Windows build
  // x64 AND ia32 from one x64 runner, and each must carry its own better-sqlite3
  // slice. See scripts/before-pack.cjs.
  beforePack: 'scripts/before-pack.cjs',

  // The public download host and the electron-updater feed. Publishing needs
  // GH_TOKEN (a PAT with contents:write on THAT repo; the workflow's own
  // GITHUB_TOKEN cannot write to a foreign repo). The release itself is NOT
  // created here: operator-release.yml's `prepare` job creates a draft first
  // (electron-builder runs one publisher per artifact, and two concurrent
  // creates raced to a 422 on the first real run), the builders upload into it,
  // and the `publish` job flips it live once every asset is present.
  // `releaseType: release` stays — electron-publish reuses a matching draft
  // either way, but with `draft` it would silently skip an already-published
  // release instead of uploading. Even a `--publish never` build embeds this as
  // resources/app-update.yml, so local installs self-update too.
  publish: {
    provider: 'github',
    owner: 'KaguSoftware',
    repo: 'touchpadel-releases',
    releaseType: 'release',
  },

  // Windows. One installer carrying x64 AND ia32: the NSIS script installs the
  // x64 app on a 64-bit Windows and the ia32 one otherwise. ia32 is for 32-bit
  // Windows 10, where an x64-only setup exe stops at "This app can't run on your
  // PC", and for Windows 10 on ARM, which emulates x86 but not x64. One combined
  // installer rather than one per arch: there is a single latest.yml feed, so a
  // 32-bit station on a per-arch installer would be fed the x64 one by its
  // updater, and the download link stays the same. Costs ~2x the download;
  // updates stay differential via the blockmap. scripts/before-pack.cjs swaps in
  // the ia32 better-sqlite3 before that arch's files are collected.
  win: {
    target: [{ target: 'nsis', arch: ['x64', 'ia32'] }],
    ...(azureSigning
      ? {
          azureSignOptions: {
            endpoint: env('AZURE_CODE_SIGNING_ENDPOINT'),
            codeSigningAccountName: env('AZURE_CODE_SIGNING_ACCOUNT_NAME'),
            certificateProfileName: env('AZURE_CERTIFICATE_PROFILE_NAME'),
            // Azure does not tell electron-builder the certificate's CN, and
            // electron-updater only verifies a downloaded installer's signature
            // when app-update.yml carries publisherName. Must equal the CN exactly.
            // Azure takes one string (also used when signing): the first name.
            ...(publisherName ? { publisherName: publisherName[0] } : {}),
          },
        }
      : {}),
    // eSigner and PFX share signtoolOptions (never alongside azureSignOptions).
    ...(esignerSigning || pfxSigning
      ? {
          signtoolOptions: {
            // eSigner: the hook signs each file via CodeSignTool. sha256 only, so
            // each file is signed (and billed) once; sha1 is long obsolete.
            ...(esignerSigning ? { sign: 'scripts/sign-win.cjs', signingHashAlgorithms: ['sha256'] } : {}),
            ...(publisherName ? { publisherName } : {}),
          },
        }
      : {}),
  },
  nsis: {
    // Assisted installer, not one-click: a welcome page, a folder picker, then a
    // finish page with "Run Touch Padel Operator" ticked. Always per-user:
    // assets/installer.nsh skips the "just me / everyone" page, so there is no
    // UAC prompt, the app lands in %LOCALAPPDATA%\Programs and update-at-start
    // keeps working. The one-click variant flashed a progress bar and vanished,
    // which on the first public build read as "nothing happened" (2026-09-07).
    oneClick: false,
    include: 'assets/installer.nsh',
    allowToChangeInstallationDirectory: true,
    createDesktopShortcut: true,
    createStartMenuShortcut: true,
    // Launch-on-boot: runAfterFinish for the first session; app.setLoginItemSettings
    // (main/index.ts) keeps it registered on every packaged boot.
    runAfterFinish: true,
    // Version-less on purpose: the download link on the staff page never changes
    // (.../releases/latest/download/Touch-Padel-Operator-Setup.exe). Release URLs
    // carry the version in the tag segment, so electron-updater and the
    // differential blockmap lookup still resolve per version.
    artifactName: 'Touch-Padel-Operator-Setup.${ext}',
  },

  // macOS. Builds only run on the mac job, which the release workflow enables
  // once a Developer ID cert + Apple credentials exist: an unsigned mac app is
  // unusable on current macOS (no "Run anyway") and Squirrel.Mac refuses to
  // update it. zip is the updater's format; dmg is what people download.
  // One dmg + zip per arch, Apple silicon (arm64) and Intel (x64), both from
  // the arm64 runner: electron-builder only needs to download the x64 Electron
  // and sign it, and scripts/before-pack.cjs swaps in the x64 better-sqlite3
  // before that arch's files are collected. Not a universal build: it would
  // double the download for a venue Mac that only ever runs one of them.
  // The artifact names carry the arch on purpose — electron-updater picks the
  // mac zip by whether "arm64" appears in its name (MacUpdater.filterFilesForArch),
  // so an Intel Mac takes -x64.zip and an Apple-silicon Mac takes -arm64.zip.
  mac: {
    target: [
      { target: 'dmg', arch: ['arm64', 'x64'] },
      { target: 'zip', arch: ['arm64', 'x64'] },
    ],
    artifactName: 'Touch-Padel-Operator-${arch}.${ext}',
    category: 'public.app-category.business',
    hardenedRuntime: true,
    gatekeeperAssess: false,
    entitlements: 'assets/entitlements.mac.plist',
    entitlementsInherit: 'assets/entitlements.mac.plist',
    // Notarization is scripts/notarize-mac.cjs (afterSign below), not
    // electron-builder's: its `notarytool submit --wait` is one long-poll that
    // died with the runner's network blip after Apple had held the submission
    // ~55 min (operator-v0.2.5). Ours submits --no-wait and polls, shrugging
    // off transport failures until Apple answers.
    notarize: false,
  },
  afterSign: 'scripts/notarize-mac.cjs',
};

module.exports = config;
