# macOS Code Signing, Hardened Runtime & Notarisation (`M0.5`)

## 1. Unified Version Source of Truth
- Version (`4.1.0`) is defined in `package.json` (`version`), `macos/Info.plist` (`CFBundleShortVersionString` & `CFBundleVersion`), the in-app About panel (`ZionApp.swift`), Studio header badges (`App.tsx`, `ProjectHubScreen.tsx`), `cli/zion.mjs --version`, and `mcp/zion-mcp-server.mjs`.
- `scripts/build-macos-dmg.sh` reads `package.json` and verifies that `Info.plist`, app bundle metadata, and DMG filenames (`Zion-<version>-macOS.dmg` and `Zion-<version>-Test-macOS.dmg`) match identically.

## 2. Hardened Runtime & Minimal Entitlements (`macos/Zion.entitlements`)
All Mach-O executables (`Contents/MacOS/ZionAVEncoder` and `Contents/MacOS/Zion`) and the outer `.app` bundle are signed inside-out with `--options runtime` (`flags=0x10000(runtime)`):

| Entitlement | Value | Reason |
| :--- | :--- | :--- |
| `com.apple.security.network.client` | `true` | Allows the app shell to connect to the local `127.0.0.1` studio server and query HTTPS EdDSA-signed appcast feeds for auto-updates. |

No unsafe runtime exceptions (`cs.allow-unsigned-executable-memory`, `cs.disable-library-validation`, or `cs.allow-dyld-environment-variables`) are requested; `WKWebView` runs JavaScript/WebGL JIT inside Apple's system-signed `WebContent` XPC service.

## 3. Dual Build Targets (Production vs. Test)
- **Production (`ZION_ENV=production`):** Builds `Zion.app` (`ai.neomyth.zion`) with the cream/white `AppIcon-Production.icns` into `Zion-4.1.0-macOS.dmg`. Eligible for Developer ID notarisation & stapling.
- **Test (`ZION_ENV=test`):** Builds `Zion Test.app` (`ai.neomyth.zion.test`) with the dark/orange `AppIcon-Test.icns` into `Zion-4.1.0-Test-macOS.dmg`. Intentionally skipped by notarisation so internal test builds are never distributed externally.
- **Both (`ZION_ENV=both` / `npm run build:dmg:all`):** Compiles the frontend and server once and produces both signed `.app` bundles and `.dmg` installers in one pipeline run.

## 4. Release Notarisation Environment Variables
Store your Apple notary credentials once in Keychain:
```zsh
xcrun notarytool store-credentials "zion-notary" \
  --apple-id "<apple-id>" \
  --team-id "<team-id>" \
  --password "<app-specific-password>"
```

Then run a notarised + stapled Production release build:
```zsh
ZION_DEVELOPER_ID="Developer ID Application: <Org Name> (<TEAMID>)" \
ZION_NOTARY_KEYCHAIN_PROFILE="zion-notary" \
ZION_REQUIRE_NOTARISATION=1 \
npm run build:dmg:all
```
