import type { ConfigContext, ExpoConfig } from 'expo/config';

// Env comes from EXPO_PUBLIC_* per EAS profile (design-arch.md §7 env table).
// Local: .env (see .env.example). Staging/production: eas.json profile env blocks.

/**
 * Google Sign-In (vendor addition 2026-09-01). The URL scheme the Google iOS SDK
 * needs to return to the app is the iOS OAuth client id REVERSED — derived here
 * so the client id stays the single source of truth (no third env var).
 */
// = src/features/auth/social.ts isGoogleClientId (repeated: this file stays import-free).
// A REPLACE_* placeholder is non-empty but NOT a client id — treated as unset, so an
// EAS build with the committed eas.json placeholders fails HERE, not on the device.
const GOOGLE_CLIENT_ID_RE = /^\d+-[a-z0-9]+\.apps\.googleusercontent\.com$/;
const rawGoogleIosClientId = process.env.EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID;
const googleIosClientId =
  rawGoogleIosClientId && GOOGLE_CLIENT_ID_RE.test(rawGoogleIosClientId)
    ? rawGoogleIosClientId
    : undefined;
const googleIosUrlScheme = googleIosClientId
  ? 'com.googleusercontent.apps.' + googleIosClientId.replace(/\.apps\.googleusercontent\.com$/, '')
  : undefined;
/**
 * The domain that proves this app owns its links — Security Layer 1, Block 4 ·
 * Mobile (SEC-18) — the auth links and, since open matches, the match invites
 * (`/m/*`, `/en/m/*`, `/ar/m/*`; docs/design/open-matches/guest.md §4.19).
 *
 * The domain is live (www.touch-padel.com; the web app serves the two
 * association files) and every eas.json profile sets EXPO_PUBLIC_LINK_DOMAIN
 * to it; features/matches' links test holds that value equal to the share
 * links' host. A staging build claims production links too, and answers them
 * with the closed layout (accepted: staging builds are internal). The fallback
 * is deliberately a `.invalid` host — reserved by RFC 2606 and guaranteed never
 * to resolve — so a build without the variable (Expo Go, a local run) fails the
 * association cleanly instead of pointing at somebody else's domain.
 */
const LINK_DOMAIN = process.env.EXPO_PUBLIC_LINK_DOMAIN ?? 'touchpadel.invalid';

/**
 * Android App Links for the match invites (§4.19): `autoVerify`, so Android
 * checks `/.well-known/assetlinks.json` and opens the app without a chooser.
 * Only with a real domain; until the Play fingerprints are on the web app the
 * verification fails closed and a link opens the web page, whose "Open in the
 * app" still works. A native change: a new dev client and store builds.
 */
const MATCH_LINK_PREFIXES = ['/m/', '/en/m/', '/ar/m/'];
/**
 * A coach's page (docs/design/coaching/guest.md §4.12; C-11): the website's
 * `/c/<coachId>` and its locale spellings, folded onto `app/coach/[id].tsx` by
 * app/+native-intent.ts. Same filter, same verification as the match links;
 * iOS takes its paths from the web's association file (`LINK_PATHS`).
 */
const COACH_LINK_PREFIXES = ['/c/', '/en/c/', '/ar/c/'];
const androidIntentFilters =
  LINK_DOMAIN === 'touchpadel.invalid'
    ? undefined
    : [
        {
          action: 'VIEW',
          autoVerify: true,
          category: ['BROWSABLE', 'DEFAULT'],
          data: [...MATCH_LINK_PREFIXES, ...COACH_LINK_PREFIXES].map((pathPrefix) => ({
            scheme: 'https',
            host: LINK_DOMAIN,
            pathPrefix,
          })),
        },
      ];

// EAS sets EAS_BUILD=true in every build job. A binary without the scheme has a
// Google button that never returns to the app, so an EAS build with the env
// unset fails LOUDLY here, at config time — never at app runtime (see
// src/lib/supabase.ts configError for why runtime throws are banned).
if (process.env.EAS_BUILD === 'true' && !googleIosUrlScheme) {
  throw new Error(
    'EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID is unset or still a placeholder for this EAS profile — put the real ' +
    'iOS OAuth client id (<project-number>-<hash>.apps.googleusercontent.com) in the eas.json env block',
  );
}
if (!googleIosUrlScheme) {
  // Expo Go / CI bundle / local without Google credentials: the plugin is
  // skipped and the app hides the Google button (features/auth/providers/google.ts).
  console.warn(
    '[app.config] EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID unset or a placeholder — Google sign-in unavailable in this build',
  );
}

/**
 * The system prompts' purpose strings (Info.plist base, English); locales/ios.{en,ar}.json carry
 * both languages under the same keys. Each is declared once here because two plugins write the
 * same key and the last writer would win: the camera (expo-image-picker and expo-camera) and the
 * motion text (expo-sensors and expo-location, which links CoreMotion's activity API).
 */
const CAMERA_PERMISSION =
  'Touch Padel uses the camera only when you take a profile photo or a work photo, or scan the desk QR code to start or finish work.';
const MOTION_PERMISSION =
  "Touch Padel uses your phone's motion only to move your points card as you tilt the phone. It never counts steps or tracks activity.";
/**
 * Staff clock-in (0442). Apple rejects a vague purpose, so it says exactly when and why, and
 * that nothing runs in the background. Only the staff clock page ever asks
 * (src/features/staff/clock/location.ts); a guest never sees this prompt.
 */
const LOCATION_PERMISSION =
  'Touch Padel uses your location only when a staff member starts or finishes work, to check they are at the club. It is read at that moment only, never in the background.';

const plugins: NonNullable<ExpoConfig['plugins']> = [
  // Wi-Fi and portrait are optional hardware features for Play's device compatibility.
  './plugins/withOptionalFeatures',
  'expo-router',
  // Declared per SDK 57's `expo install --fix` (both packages are already deps).
  'expo-font',
  'expo-status-bar',
  'expo-secure-store',
  // THE NATIVE RTL FLAG IS PINNED LEFT-TO-RIGHT, ON EVERY LAUNCH, BEFORE REACT.
  //
  // Layout direction in this app is application state: src/i18n/direction.tsx
  // puts the chosen language's direction on the root view and Fabric mirrors
  // the whole tree live, no reload. React Native's own flag (RCTI18nUtil /
  // I18nUtil) is a boot-time constant the running bundle cannot observe, and
  // when RTL it makes Fabric rewrite every physical `left`/`right` into
  // start/end for the whole surface — a second render model for the same
  // language. So it stays LTR:
  //
  // `supportsRTL: false` makes expo-localization's OnCreate write
  // RCTI18nUtil_allowRTL=false before React loads, on every launch — and on
  // iOS RCTI18nUtil_forceRTL=false as well (LocalizationModule.swift), which
  // retires the forceRTL(true) older builds persisted. Android's module
  // (LocalizationModule.kt) writes forceRTL only from a `forcesRTL` option,
  // which must NEVER be passed: on iOS that branch sets allowRTL=true and
  // derives forceRTL from the DEVICE language. So on Android the retired
  // forceRTL(true) of an old install is cleared by index.js's JS pin instead,
  // and that install's first launch after the update may sample an RTL root
  // once — harmless: the root view carries its own direction, the only
  // physical props live in an LtrIsland, and the flag is never read in JS.
  // Expo Go carries no Info.plist keys, so there the JS pin does all of it.
  //
  // With only `supportsRTL: true`, forceRTL would follow the device language
  // and overwrite the in-app choice at every start — the original bug.
  ['expo-localization', { supportsRTL: false }],
  // Launch screen: the white wordmark on Touch Blue — the middle stop of the
  // Welcome screen's gradient (a native splash cannot draw the gradient itself),
  // so the first frame of the app is the same colour as the last frame of the
  // splash. assets/README.md covers every brand file here.
  //
  // ANDROID CLIPS THE SPLASH ICON TO A CIRCLE, AND THAT IS WHY ITS WIDTH IS
  // SMALLER THAN iOS's.
  //
  // Since Android 12 the launch icon is drawn by the platform's own
  // `Theme.SplashScreen`, via `windowSplashScreenAnimatedIcon`, and the OS masks
  // that drawable to a CIRCLE — roughly the inner two thirds of the icon window.
  // It is the framework's mask, not a layout of ours, so nothing in JS or in the
  // image can reach it: whatever falls outside the circle is simply not drawn.
  //
  // At 220 the lockup rendered 220 x 81 dp and the mask cut both ends off it —
  // the launch screen read "ouch Pad", then snapped to the full wordmark the
  // moment BootOverlay took over. That snap WAS the bug (owner, Android builds).
  //
  // A 900x332 lockup inscribed in the 160 dp safe circle may be at most
  // 160 / sqrt(1 + (332/900)^2) = 150 dp wide, so Android gets 150 and keeps the
  // whole word. iOS has no mask — its storyboard draws the image as given — so
  // it stays at 220 and loses nothing.
  //
  // BootOverlay's LOGO_W matches this PER PLATFORM (the two must agree or the
  // handoff jumps); bootOverlay.test.ts holds the numbers to each other.
  [
    'expo-splash-screen',
    {
      image: './assets/logo-white.png',
      imageWidth: 220,
      resizeMode: 'contain',
      backgroundColor: '#3360AB',
      android: { imageWidth: 150 },
    },
  ],
  // Android status-bar glyph (white-on-transparent, the platform tints it) and
  // the accent colour Android paints behind it. iOS uses the app icon.
  ['expo-notifications', { icon: './assets/notification-icon.png', color: '#3360AB' }],
  // Sign in with Apple entitlement (com.apple.developer.applesignin). EAS Build
  // syncs the capability to the App ID on every build (EXPO_NO_CAPABILITY_SYNC opts out).
  'expo-apple-authentication',
  /**
   * THE GREY BAND UNDER THE TAB BAR IS `enforceNavigationBarContrast`, AND ONLY
   * A NATIVE THEME ATTRIBUTE CAN TURN IT OFF.
   *
   * Android draws a translucent SCRIM over the navigation-bar region so the
   * system buttons stay legible against app content. It is the framework's own
   * `android:enforceNavigationBarContrast`, it defaults to TRUE, and the OS
   * paints it above the app and below the system bar.
   *
   * That is why it outlived every JS fix attempted for it: zeroing the
   * safe-area inset, trimming the bar height, letting the tab items fill the
   * bar, stretching the bar's background over the strip. None of them could
   * reach it — it is not the tab bar, not a layout gap and not a themed colour.
   * It also explains the one clue that never fitted: the band VANISHES when the
   * nav bar is swiped up, because the buttons are then drawn over the scrim.
   *
   * `hidden: true` matches what navigation/immersiveInsets.tsx asks for at
   * runtime, so the bar starts hidden from the very first frame instead of
   * being hidden a moment after launch.
   *
   * The app is managed (no android/ directory — styles.xml is generated at
   * build time), so this plugin is the ONLY way to set either attribute. Until
   * it was declared here, nothing ever wrote them and Android kept its default.
   *
   * NATIVE CHANGE: needs a new dev client or EAS build. An OTA update cannot
   * carry it, and neither can a JS reload.
   */
  ['expo-navigation-bar', { enforceContrast: false, hidden: true }],
  // Work photos on the staff screens (build-contracts-2026-09-23 §6.9, §6.10):
  // camera and library only, never the microphone. These EN strings are the
  // Info.plist base; locales/ios.{en,ar}.json carry both languages. The picker
  // and expo-image-manipulator (no plugin; it re-encodes every photo so no GPS
  // EXIF leaves the phone) are required by src/features/staff/photo.ts alone,
  // lazily, so a binary built before this line fails safe on the photo button
  // instead of crashing. NATIVE CHANGE: needs a new development dev client.
  [
    'expo-image-picker',
    {
      photosPermission: 'Touch Padel uses your photos only when you choose a profile photo or attach a work photo.',
      cameraPermission: CAMERA_PERMISSION,
      microphonePermission: false,
    },
  ],
  // Staff clock-in (0442; docs/design/clock-in/contracts-2026-11-15.md §5): the desk QR is
  // scanned with expo-camera's barcode scanner, and the phone's location is read once per scan
  // to check the person is at the club. Camera: the same purpose string as the picker, no
  // microphone (no RECORD_AUDIO, no microphone string). Location: "while using the app" ONLY.
  // No background location on either platform (no UIBackgroundModes location, no
  // ACCESS_BACKGROUND_LOCATION, no foreground service), no "Always" strings (false removes
  // them), and no temporary full-accuracy request (the page sends a person with Precise
  // Location off to Settings instead). Both modules are required by src/features/staff/clock/
  // alone. NATIVE CHANGE: needs a new dev client and store build; until then the clock page
  // cannot open on a phone.
  [
    'expo-camera',
    {
      cameraPermission: CAMERA_PERMISSION,
      microphonePermission: false,
      recordAudioAndroid: false,
      barcodeScannerEnabled: true,
    },
  ],
  [
    'expo-location',
    {
      locationWhenInUsePermission: LOCATION_PERMISSION,
      locationAlwaysAndWhenInUsePermission: false,
      locationAlwaysPermission: false,
      locationFullAccuracyPermission: false,
      motionUsagePermission: MOTION_PERMISSION,
      isIosBackgroundLocationEnabled: false,
      isAndroidBackgroundLocationEnabled: false,
      isAndroidForegroundServiceEnabled: false,
      isAndroidMotionActivityEnabled: false,
    },
  ],
  // The Club tab's points card leans with the phone (src/features/loyalty/useCardMotion.ts,
  // Majed 2026-10-22). It reads the raw gyroscope, which asks no permission, and never calls the
  // pedometer or the activity APIs, so nobody is ever shown this text. It is declared anyway
  // because expo-sensors still LINKS CMPedometer with `motionPermission: false`
  // (PedometerModule.swift), and a binary that links a privacy API without its purpose string
  // risks App Store Connect's missing-purpose-string rejection. Said plainly, both languages in
  // locales/ios.{en,ar}.json. NATIVE CHANGE: needs a new dev client and store build.
  [
    'expo-sensors',
    {
      motionPermission: MOTION_PERMISSION,
    },
  ],
  // Play Console "DEX code optimization" (Obfuscation 1%, release 0.4.0, fix by Feb 2027):
  // Expo leaves R8 off in release builds. On = code shrunk and obfuscated, resources shrunk.
  // NATIVE CHANGE: needs a new binary. If a release build breaks on something reflective,
  // add keep rules via `extraProguardRules` here.
  [
    'expo-build-properties',
    {
      android: {
        // R8 ON (the Play "DEX code optimization" fix), with the keep rules below. Without them
        // versionCode 17 crashed ~2 s after launch (Galaxy A32, Android 13): "IllegalStateException:
        // Didn't find a correct constructor for class ri3", thrown while Fabric created an Expo view.
        // Expo's own rule keeps the constructors of ExpoView subclasses only; GLView (expo-gl, a
        // TextureView) and LinearGradientView (a plain View) are not ExpoViews, so R8 stripped theirs.
        enableMinifyInReleaseBuilds: true,
        // Resource shrinking stays OFF: Play's warning is about code, and RN loads bundled images from
        // drawables by name (android_res/...), which the shrinker can drop. Not worth the risk.
        enableShrinkResourcesInReleaseBuilds: false,
        extraProguardRules: [
          // expo-modules-core builds every `View(X::class)` through getConstructor(Context[, AppContext]).
          // Keep those two constructors on every View subclass, not just ExpoView ones.
          '-keepclassmembers class * extends android.view.View {',
          '  public <init>(android.content.Context);',
          '  public <init>(android.content.Context, expo.modules.kotlin.AppContext);',
          '}',
          // Enums that cross into JS (expo-crypto, expo-haptics, expo-application ...) are read by
          // field name; the "does not implement Enumerable" warnings in the device log are these.
          '-keepclassmembers enum expo.modules.** { *; }',
          '-keepclassmembers enum io.github.expo.** { *; }',
          // Expo modules are reflection and JNI all the way down: native code calls Java classes and
          // methods by name (expo-gl calls GLContext.flush(), expo-updates its BSPatch, modules-core
          // its jni/* classes), which R8 renames. versionCode 19 died on expo-gl's `flush` with
          // "NoSuchMethodError: Lnh3;.flush()V". Keep every Expo module whole rather than chase the
          // next one build by build; the app's own Java/Kotlin and the other libraries stay shrunk.
          '-keep class expo.modules.** { *; }',
          '-keep class io.github.expo.** { *; }',
          // Native methods and the classes that carry them, wherever they are.
          '-keepclasseswithmembernames,includedescriptorclasses class * { native <methods>; }',
          // Expo reads Kotlin types and annotations by reflection (argument converters, records).
          '-keepattributes *Annotation*,Signature,InnerClasses,EnclosingMethod,RuntimeVisibleAnnotations',
          '-keep class kotlin.Metadata { *; }',
          // Native libraries that ship no consumer rules of their own, or only partial ones, and
          // reach native or JS code by name (JNI, view managers, TurboModules). Small, so kept whole.
          '-keep class com.margelo.nitro.** { *; }',
          '-keep class com.nitrogooglesignin.** { *; }',
          '-keep class com.swmansion.reanimated.** { *; }',
          '-keep class com.swmansion.worklets.** { *; }',
          '-keep class com.swmansion.gesturehandler.** { *; }',
          '-keep class com.swmansion.rnscreens.** { *; }',
          '-keep class com.horcrux.svg.** { *; }',
          '-keep class com.th3rdwave.safeareacontext.** { *; }',
          '-keep class org.reactnative.maskedview.** { *; }',
          '-keep class com.reactcommunity.rndatetimepicker.** { *; }',
          // async-storage and netinfo, both under this package.
          '-keep class com.reactnativecommunity.** { *; }',
        ].join('\n'),
      },
    },
  ],
];
if (googleIosUrlScheme) {
  plugins.push(['react-native-nitro-google-signin', { iosUrlScheme: googleIosUrlScheme }]);
}

export default ({ config }: ConfigContext): ExpoConfig => ({
  ...config,
  name: 'TouchPadel',
  slug: 'touchpadel',
  scheme: 'touchpadel',
  // 1.1.0: Expo SDK 58 (React Native 0.88). `runtimeVersion` follows this, so
  // an SDK 58 update can never land on a 1.0.0 binary built on SDK 57.
  // 1.2.0: 1.1.0 is approved, so Apple takes no more builds under it.
  version: '1.2.0',
  // EAS project @parsa-mansouri/touchpadel, created by `eas init` on 2026-09-01 on
  // Parsa's PERSONAL Expo account (the org question came before this line was set).
  // Handover item: transfer the project to a Kagu org in expo.dev, then change this.
  owner: 'parsa-mansouri',
  // Native only — no web target. Declared so 'expo export' does not demand
  // react-native-web, and so nothing accidentally ships a browser bundle.
  platforms: ['ios', 'android'],
  orientation: 'portrait',
  // The app has its own Light/Dark toggle (design). 'automatic' lets the
  // theme drive the native scheme (Appearance.setColorScheme in ThemeProvider)
  // so keyboards, alerts and share sheets follow it instead of staying light.
  userInterfaceStyle: 'automatic',
  // `newArchEnabled` left the schema in SDK 55: the New Architecture is the only one.
  // EAS Update (expo-updates, added eba8353 for the eas.json channels): store
  // binaries poll this URL on their profile's channel. 'appVersion' pins each
  // store version (1.0.0) to its own update runtime, so an OTA can never land
  // on incompatible natives. The development profile has no channel — the dev
  // client ignores this block.
  updates: {
    url: 'https://u.expo.dev/d9597f8e-79bb-4bc2-882e-c44c3a013045',
    // ── EAS Update code signing — Security Layer 1, Block 4 · Mobile (SEC-23) ──
    //
    // An OTA channel pushes JavaScript to every guest phone with NO store
    // review in between. That makes it the highest-leverage credential in the
    // mobile lane: whoever can publish an update owns the app on every device
    // that has installed it. Until now the only thing standing there was one
    // Expo account password.
    //
    // With this certificate embedded in the BINARY, expo-updates verifies the
    // signature on every manifest before applying it and REJECTS anything not
    // signed by the matching private key. Compromising the Expo account is then
    // no longer sufficient — the attacker also needs a key that was never on
    // Expo's servers.
    //
    // The private key is NOT in this repository and must never be. It lives in
    // the password manager and in EAS as a secret; `eas update` is given it with
    // --private-key-path at publish time. See docs/security/eas-update-signing.md.
    //
    // NOTE: signing takes effect for clients running a build that CONTAINS this
    // certificate. Binaries already installed without it keep accepting unsigned
    // manifests, so this must ship in a store release before it protects anyone.
    codeSigningCertificate: './certs/certificate.pem',
    codeSigningMetadata: { keyid: 'main', alg: 'rsa-v1_5-sha256' },
  },
  runtimeVersion: { policy: 'appVersion' },
  backgroundColor: '#FFFFFF',
  // The full-colour Touch Padel lockup on white (owner, 2026-09-12) — the same
  // mark as the web app's icon. Rendered from docs/brand/ by
  // `pnpm --filter @touch/mobile icons` (see assets/README.md). Square and
  // full-bleed on purpose: iOS and Android apply their own corner masks.
  icon: './assets/icon.png',
  // Per-language system prompts: the camera, photo-library, motion and
  // location permission text in EN and AR (iOS only; the files nest their
  // keys under `ios`). Each EN line equals its constant above.
  locales: { en: './locales/ios.en.json', ar: './locales/ios.ar.json' },
  ios: {
    supportsTablet: false,
    bundleIdentifier: 'com.kagu.touchpadel',
    // Universal Links — Security Layer 1, Block 4 · Mobile (SEC-18).
    //
    // A custom scheme (touchpadel://) is claimed by whichever app registered it
    // and iOS does NOT arbitrate: a malicious app installed alongside this one
    // can register the same scheme and receive the auth redirect, code included.
    // Universal Links cannot be hijacked that way — the association is proved by
    // a file served over https from a domain the attacker does not control.
    //
    // `applinks:` only. No `webcredentials:` — this app does not use the iOS
    // shared-credential API, and listing it would invite a password autofill
    // surface that nothing here handles.
    //
    // Domain comes from the environment (every eas.json profile names
    // www.touch-padel.com). A build without it resolves to the placeholder and
    // Apple simply fails the association: the app falls back to the custom
    // scheme. The paths it claims are the web app's LINK_PATHS (the auth
    // links and the match invites, apps/web/src/lib/security/applinks.ts).
    associatedDomains: [`applinks:${LINK_DOMAIN}`],
    // Sign in with Apple (owner decision D2, 2026-09-01: iOS only, native).
    usesAppleSignIn: true,
    infoPlist: {
      // Without this every App Store Connect upload stalls on the manual
      // export-compliance question. The app uses only standard HTTPS.
      ITSAppUsesNonExemptEncryption: false,
      // Arabic is a shipped locale, not a runtime accident — iOS needs to be
      // told, and App Store Connect gates AR listing metadata on it.
      CFBundleLocalizations: ['en', 'ar'],
    },
    // Apple privacy manifest (PrivacyInfo.xcprivacy). Required for every upload
    // since May 2024: without the required-reason API declarations App Store
    // Connect rejects the build (ITMS-91053). Collected types mirror the App
    // Privacy label in docs/store/app-store-submission.md §2 exactly — change
    // both together. Nothing is used for tracking and there are no tracking
    // domains.
    privacyManifests: {
      NSPrivacyTracking: false,
      NSPrivacyTrackingDomains: [],
      NSPrivacyCollectedDataTypes: [
        'NSPrivacyCollectedDataTypeName',
        'NSPrivacyCollectedDataTypeEmailAddress',
        'NSPrivacyCollectedDataTypePhoneNumber',
        'NSPrivacyCollectedDataTypeUserID',
        'NSPrivacyCollectedDataTypeOtherDataTypes',
        // Bookings, lessons and entries with their prices, and the member
        // card's points at the till. This build takes no payment in the app
        // (F-02); everything is paid at the venue. No card data.
        'NSPrivacyCollectedDataTypePurchaseHistory',
        // Work photos on staff accounts (build-contracts §6.10) and a guest's
        // own profile photo (0302); the free text of step notes, requests,
        // item notes and marketing drafts (staff only).
        'NSPrivacyCollectedDataTypePhotosorVideos',
        'NSPrivacyCollectedDataTypeOtherUserContent',
        // Staff accounts only (wave 5): wage advances and pay deductions.
        'NSPrivacyCollectedDataTypeOtherFinancialInfo',
        // Crash and error reports to the venue's monitoring page (F-15), linked
        // to the account when someone is signed in.
        'NSPrivacyCollectedDataTypeCrashData',
        // Staff clock-in (0442): one location fix per Start/Finish work press,
        // and the hashed app-scoped device id that binds the logging phone.
        'NSPrivacyCollectedDataTypePreciseLocation',
        'NSPrivacyCollectedDataTypeDeviceID',
      ].map((type) => ({
        NSPrivacyCollectedDataType: type,
        NSPrivacyCollectedDataTypeLinked: true,
        NSPrivacyCollectedDataTypeTracking: false,
        NSPrivacyCollectedDataTypePurposes: ['NSPrivacyCollectedDataTypePurposeAppFunctionality'],
      })),
      // Required-reason APIs the React Native / Expo runtime touches
      // (docs.expo.dev/guides/apple-privacy): UserDefaults (AsyncStorage, the
      // persisted query cache), file timestamps (image and font caches), system
      // boot time (RN's timing) and disk space. All for the app's own use.
      NSPrivacyAccessedAPITypes: [
        { NSPrivacyAccessedAPIType: 'NSPrivacyAccessedAPICategoryUserDefaults', NSPrivacyAccessedAPITypeReasons: ['CA92.1'] },
        { NSPrivacyAccessedAPIType: 'NSPrivacyAccessedAPICategoryFileTimestamp', NSPrivacyAccessedAPITypeReasons: ['C617.1'] },
        { NSPrivacyAccessedAPIType: 'NSPrivacyAccessedAPICategorySystemBootTime', NSPrivacyAccessedAPITypeReasons: ['35F9.1'] },
        { NSPrivacyAccessedAPIType: 'NSPrivacyAccessedAPICategoryDiskSpace', NSPrivacyAccessedAPITypeReasons: ['E174.1'] },
      ],
    },
  },
  android: {
    package: 'com.kagu.touchpadel',
    // SEC (pentest 2026-10): no Google Drive auto-backup and no `adb backup` of
    // app data (AsyncStorage: the query cache, pending-payment refs, the staff
    // hint). Expo's built-in withAllowBackup writes android:allowBackup="false"
    // on <application>; no expo-build-properties needed. NATIVE CHANGE: needs a
    // new dev client or EAS build. An OTA update cannot carry it.
    allowBackup: false,
    // Match invites open the app (§4.19); see androidIntentFilters above.
    ...(androidIntentFilters ? { intentFilters: androidIntentFilters } : {}),
    // FCM — Android push credentials. Android push IS Firebase Cloud Messaging,
    // so without this file expo-notifications cannot mint a token at all and
    // every Android notification silently never sends.
    //
    // NOT committed (.gitignore): it is a config file rather than a secret — it
    // ships inside every APK — but it belongs to one Firebase project and does
    // not want to be edited by hand in a repo. Locally it is read from disk;
    // on EAS Build the env var holds the path to the uploaded file secret, so
    // the cloud build does not need it in git. Set with:
    //   eas env:create --name GOOGLE_SERVICES_JSON --type file ...
    // The matching FCM V1 SERVICE ACCOUNT KEY is a real secret and lives only
    // in EAS credentials (`eas credentials --platform android`), never here.
    googleServicesFile: process.env.GOOGLE_SERVICES_JSON ?? './google-services.json',
    // Layered launcher icon: the lockup (inside the 66 % safe zone) over white,
    // plus the white silhouette Android 13+ tints for themed icons.
    adaptiveIcon: {
      foregroundImage: './assets/adaptive-icon.png',
      monochromeImage: './assets/adaptive-icon-monochrome.png',
      backgroundColor: '#FFFFFF',
    },
    // The system photo picker needs no storage or media permission, the app
    // records no sound and reads no location in the background, so none of
    // these reaches the manifest whatever a
    // library declares (expo-image-picker asks for READ_EXTERNAL_STORAGE up to
    // API 32). UNVERIFIED against SDK 57 on an Android 12 phone (§8.4).
    blockedPermissions: [
      'android.permission.READ_MEDIA_IMAGES',
      'android.permission.READ_MEDIA_VIDEO',
      'android.permission.READ_EXTERNAL_STORAGE',
      'android.permission.RECORD_AUDIO',
      // expo-sensors declares this for its Pedometer. The app reads only the gyroscope
      // (src/features/loyalty/useCardMotion.ts), which needs no permission, and has no health
      // feature. Play flags the permission under its Health apps policy, so strip it.
      'android.permission.ACTIVITY_RECOGNITION',
      // Staff clock-in reads the location only while its page is open (0442): never in the
      // background, never from a service, whatever a library declares.
      'android.permission.ACCESS_BACKGROUND_LOCATION',
      'android.permission.FOREGROUND_SERVICE_LOCATION',
    ],
  },
  plugins,
  extra: {
    // NOTE: `supabaseUrl` / `supabaseAnonKey` used to be mirrored here and read
    // by nothing (expo-constants is imported in zero files). The live path is
    // process.env.EXPO_PUBLIC_* inlined at build time — see src/lib/supabase.ts.
    // Two sources of truth, one of them dead, is how the wrong one gets edited.
    // Social sign-in reads EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID / _IOS_CLIENT_ID the
    // same way; Apple needs no env at all.
    //
    // From `eas init` (2026-09-01): https://expo.dev/accounts/parsa-mansouri/projects/touchpadel
    eas: { projectId: 'd9597f8e-79bb-4bc2-882e-c44c3a013045' },
  },
});
