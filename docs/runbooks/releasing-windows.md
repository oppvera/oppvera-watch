# Releasing the Windows app

Build on **Windows 11** (x64) with this repository, **Node.js 20+**, and **pnpm 10**. Staff install an unsigned NSIS installer from a GitHub **pre-release**. They do not need Git or Node.

macOS shipping today is documented in [releasing-macos.md](releasing-macos.md). Windows is the same Electron app and capture stack, with different packaging and a few platform-specific code paths.

## Where we are today

Windows ships on **[Latest](https://github.com/oppvera/oppvera-watch/releases/latest)** as an **unsigned** installer ([**v0.8.4**](https://github.com/oppvera/oppvera-watch/releases/tag/v0.8.4) today, with the notarized Mac `.dmg`). Future Windows builds before signing may go on a **pre-release** preview tag first; the staff table in [README.md](../../README.md) indexes those tags.

The Windows asset is `OppveraWatch-x64-setup.exe`. It is an unsigned NSIS installer. SmartScreen says Windows protected your PC; staff choose **More info → Run anyway**. About shows the `version` in [apps/desktop/package.json](../../apps/desktop/package.json). There is still no `dist:win` script. The build command is in [Produce an installer](#produce-an-installer).

Signing is not set up. The plan is [Azure Artifact Signing](#get-an-azure-artifact-signing-certificate) (Public Trust for **Oppkey, Inc.**). Until that account exists, keep publishing the unsigned installer as a pre-release.

| Area | macOS (shipped) | Windows (this runbook) |
| --- | --- | --- |
| Who installs it | Partners, via GitHub Releases **Latest** (Mac notarized; Windows unsigned on Latest since v0.8.4) | Optional **pre-release** preview tags for staff QA before you bump Latest |
| Packaged target | `pnpm dist:mac` → arm64 `.dmg` | Manual `electron-builder --win --x64`. No `dist:win` script and no `win` block in `package.json` |
| Signature | Developer ID, notarized | **Unsigned.** Plan: Azure Artifact Signing |
| App data paths | `~/Library/Application Support/Oppvera Watch/` | `%APPDATA%\Oppvera Watch\` ([paths.ts](../../apps/desktop/src/paths.ts)) |
| Camoufox / fonts | macOS font probes | Windows uses PowerShell font listing ([camoufox.ts](../../apps/agent/src/lib/browser/camoufox.ts)) |
| Child process cleanup | `SIGTERM` / process group | `taskkill` ([main.ts](../../apps/desktop/src/main.ts)) |
| Python discovery / venv | Framework paths + `venv/bin/python` | [python.ts](../../apps/desktop/src/python.ts) probes Windows Python 3.10–3.14 and uses `Scripts\python.exe`. Python 3.15 is rejected |
| Child `PATH` / Node binary | Homebrew paths, `:` delimiter | [childEnv](../../apps/desktop/src/main.ts) still joins `PATH` with `:`. Packaged builds spawn Electron as Node via `process.execPath` |

## One-time setup on your Windows 11 machine

Do this on the PC that builds the installer and runs smoke tests.

### Tools

1. **Git for Windows** — [git-scm.com](https://git-scm.com/download/win). Use Git Bash or PowerShell; both work with pnpm.
2. **Node.js 20 LTS** — [nodejs.org](https://nodejs.org/). Confirm:

   ```powershell
   node -v
   ```

3. **pnpm 10.16.0** (matches the repo):

   ```powershell
   corepack enable
   corepack prepare pnpm@10.16.0 --activate
   pnpm -v
   ```

4. **Python 3.12** — [python.org downloads](https://www.python.org/downloads/windows/). During install:

   - Check **Add python.exe to PATH** (or “Add Python to environment variables”).
   - Prefer **Install for all users** on a shared build VM if you use one.

5. **Disable the Microsoft Store `python` alias** (common blocker): **Settings → Apps → Advanced app settings → App execution aliases** → turn off **python.exe** and **python3.exe** so `python` resolves to python.org.

6. Confirm Python before cloning the repo:

   ```powershell
   py -3.12 -V
   py -3.12 -c "import sys; print(sys.version_info[:2])"
   ```

### Clone and install dependencies

```powershell
git clone https://github.com/oppvera/oppvera-watch.git
cd oppvera-watch
pnpm install
```

`electron` and native add-ons download Windows binaries on first install. Allow network through any corporate firewall.

### Optional: Visual C++ runtime

Electron ships its own runtime; partners need the **Microsoft Visual C++ Redistributable** only if a dependency doc calls for it. If the packaged app fails to start with a DLL error, install the latest [VC++ redistributable](https://learn.microsoft.com/en-us/cpp/windows/latest-supported-vc-redist) on the test machine.

## Packaging script (not in the repo yet)

Staff previews are already built with the manual command in [Produce an installer](#produce-an-installer). These items would turn that command into `pnpm dist:win`. They are not required to cut another unsigned preview.

### 1. Windows Python paths (`apps/desktop/src/python.ts`)

Done in the app that the unsigned preview ships. Discovery uses `py -3.14` through `py -3.10`, then `%LocalAppData%\Programs\Python\Python3xx\python.exe` and `C:\Program Files\Python3xx\python.exe`. Python 3.15 is rejected. The venv interpreter is:

```text
%APPDATA%\Oppvera Watch\python-venv\Scripts\python.exe
```

**Set up Camoufox Python** links to the Python 3.12.10 installers and runs `venv` → pinned `pip install` (`CAMOUFOX_PIP_SPEC` in `python.ts`) → `camoufox fetch`.

### 2. Child process environment (`apps/desktop/src/main.ts`)

- **`childNodeBin()`**: when not packaged, resolve `node.exe` from `process.execPath`’s directory, `npm_node_execpath`, or `where node` — do not rely on `/opt/homebrew/bin/node`.
- **`childEnv()`**: join `PATH` with `;` on `win32`, not `:`. Omit mac-only PATH entries on Windows.

### 3. Packaging script (mirror macOS)

Add `apps/desktop/scripts/stage-win.mjs` parallel to [stage-mac.mjs](../../apps/desktop/scripts/stage-mac.mjs):

1. `pnpm` build workspace packages and `@oppvera/watch-desktop`.
2. `pnpm deploy --prod` into `apps/desktop/.stage`.
3. Copy `apps/desktop/build` into the stage tree (icons).
4. Run `electron-builder --projectDir .stage --win --x64` with output `apps/desktop/release`.

Add root and desktop scripts:

- Root [package.json](../../package.json): `"dist:win": "pnpm --filter @oppvera/watch-desktop dist:win"`
- [apps/desktop/package.json](../../apps/desktop/package.json): `"dist:win": "node scripts/stage-win.mjs"`

### 4. `electron-builder` Windows config

In `apps/desktop/package.json` → `"build"`, add a `win` section, for example:

```json
"win": {
  "icon": "build/icon.ico",
  "target": [
    {
      "target": "nsis",
      "arch": ["x64"]
    }
  ]
},
"nsis": {
  "oneClick": false,
  "allowToChangeInstallationDirectory": true,
  "installerIcon": "build/icon.ico",
  "uninstallerIcon": "build/icon.ico"
}
```

The unsigned preview does not use this block. The build command passes `--config.win.icon=build/icon.png`. electron-builder’s default NSIS is one-click and per-user.

- **Icon**: `apps/desktop/build/icon.png` is what the preview uses. An `.ico` is only needed if you switch to the `win.icon` block above.
- **Architecture**: ship **x64** on Windows 11. Arm64 Windows is optional later.

### 5. CI (optional)

Extend [.github/workflows/build.yml](../../.github/workflows/build.yml) with a `windows-latest` job running `pnpm typecheck` and `pnpm test` so regressions surface before you build on a physical PC. **Packaging** still belongs on a Windows host (or a self-hosted runner) because that is where you sign and smoke-test the installer.

## Develop and smoke-test on Windows

Before cutting an installer, prove the unpackaged app on the same machine.

```powershell
pnpm install
pnpm dev:desktop
```

Checklist:

- [ ] Pair against `https://oppvera.com` or local Oppvera (`http://127.0.0.1:8000`).
- [ ] **Set up Camoufox Python** completes and a provider **Connect** opens Camoufox/Firefox.
- [ ] Run one query on one provider; capture file appears under `%APPDATA%\Oppvera Watch\captures\`.
- [ ] **Sync** uploads to Oppvera; no cookies or `storageState` in the payload (same as macOS).
- [ ] Quit mid-run; child Firefox exits (no orphan `firefox.exe` in Task Manager).

**Developer tools** (same env vars as macOS — see [apps/desktop/README.md](../../apps/desktop/README.md)):

- `WATCH_OPEN_DEVTOOLS=1`
- `WATCH_DEBUG_LOGS=1` or `DEBUG_ENABLED=1`

Keyboard shortcut for DevTools on Windows is **Ctrl+Shift+I** (not Option-Command-I).

### Data on disk (partner machines)

```text
%APPDATA%\Oppvera Watch\
  auth\sessions\{provider}\{provider}-auth.json
  auth\status\{provider}.json
  captures\{client_capture_id}.json
  devices.json
  watch.json
  python-venv\
```

Camoufox caches its Firefox build under the user profile (Camoufox default; not overridden in this repo). Session JSON is secret — never log or upload it.

## Code signing

Current Windows previews are **unsigned**. SmartScreen shows “Windows protected your PC.” Staff use **More info → Run anyway**.

The plan is **Azure Artifact Signing** (formerly Trusted Signing), Basic plan, Public Trust, legal name **Oppkey, Inc.** The certificate name is that legal name. It cannot be “Oppvera Watch.” This is not Microsoft Store submission. The signed file still goes on the GitHub pre-release as `OppveraWatch-x64-setup.exe`.

A signed file can still show SmartScreen until Windows has seen enough downloads of that publisher. Signing removes the “unknown publisher” label. It does not skip reputation.

| Approach | What it is | This repo |
| --- | --- | --- |
| **Unsigned** | No certificate. SmartScreen requires **More info → Run anyway** | What we ship today |
| **Azure Artifact Signing** | Microsoft’s cloud Authenticode service. Public Trust certificate for the validated company. Basic is $9.99/month for 5,000 signatures | **Plan.** Steps below |
| **Standard code signing** (Authenticode) | An Organization Validation certificate you buy from a public CA (SSL.com, Sectigo, DigiCert). The private key lives on a hardware token or that CA’s cloud HSM. electron-builder signs with `signtool` | Not the plan. Same signature format as Azure, different vendor and a higher yearly price |
| **EV code signing** | Extended Validation. Stricter company check, key on a hardware token, faster SmartScreen reputation, several hundred dollars a year | Not the plan |

### What “standard code signing (Authenticode)” means

Authenticode is the signature format Windows checks on an `.exe`. A standard code signing certificate is an OV certificate from a CA other than this Azure service. You pay the CA by the year (SSL.com lists the certificate at $129/year, then a YubiKey or their eSigner service on top). Since June 2023 the private key cannot be a loose `.pfx` generated on disk. The CA ships a token, or you sign through their cloud HSM.

On the build machine that looks like this. Keep the password out of git:

```text
WIN_CSC_LINK=path\to\certificate.pfx
WIN_CSC_KEY_PASSWORD=***
```

A token cert shows up in the Windows certificate store. Leave `CSC_IDENTITY_AUTO_DISCOVERY` unset so electron-builder can find it, or set `certificateSubjectName` to the publisher on the certificate.

Azure Artifact Signing produces an Authenticode signature too. The difference is that Microsoft holds the key and bills $9.99/month. You do not buy a token and you do not set `WIN_CSC_LINK`.

### Get an Azure Artifact Signing certificate

Official setup: [Quickstart: Set up Artifact Signing](https://learn.microsoft.com/en-us/azure/artifact-signing/quickstart). Pricing: [Artifact Signing pricing](https://azure.microsoft.com/en-us/pricing/details/artifact-signing/).

1. Create an Azure account and upgrade the subscription to **pay-as-you-go**. A free, trial, or credit-only subscription cannot create this resource. Pay-as-you-go has no monthly fee by itself. A credit card is required.
2. In the portal, register the resource provider `Microsoft.CodeSigning` on that subscription (Subscriptions → the subscription → Resource providers).
3. Create an **Artifact Signing** account in a [supported region](https://learn.microsoft.com/en-us/azure/artifact-signing/quickstart#azure-regions-that-support-artifact-signing) (East US and West US are both available). Choose the **Basic** pricing tier. Billing starts when this account is created, including while identity validation is still in progress. The charge is $9.99 for the month and is not prorated. Identity validation cannot be done before the account exists.
4. Assign yourself the **Artifact Signing Identity Verifier** role if **New identity** is disabled.
5. On that account, create an identity validation: **Organization**, **Public**. Use the legal name **Oppkey, Inc.** exactly as it appears on the articles of incorporation, the registered address, the company website, and a business identifier (EIN or state registration number).
6. Primary email: a real person’s mailbox on a domain the company owns. Not a shared mailbox or a distribution list. It must accept links from outside senders. The verification link expires in seven days. Secondary email: a different address on the same domain. A list is fine for the secondary address.
7. The named person completes an individual check: government photo ID whose name matches the form, a phone, and Microsoft Authenticator for the face check. Do that step off a VPN.
8. Have these ready if Microsoft asks (three upload attempts): articles of incorporation or a business registration listing that legal name and address, and a domain registration or renewal invoice listing the company and the domain. Documents should be from the last 12 months. If a document expires, it needs at least two months of life left.
9. Wait until the identity validation status is **Completed**. Microsoft says this takes 1 to 30 business days. If it fails, delete the Artifact Signing account so the $9.99 stops.
10. Create a **Public Trust** certificate profile on that account. The certificate subject is **Oppkey, Inc.** You cannot set a custom common name.
11. In Microsoft Entra, register an app, create a client secret, and grant that app the **Artifact Signing Certificate Profile Signer** role on the certificate profile. Save the tenant ID, application (client) ID, and secret value. The secret is shown once. Do not commit it.

### Sign a build after the certificate profile exists

This repo uses electron-builder 26. That version reads `win.azureSignOptions`. Set the three Azure environment variables in the PowerShell session that runs electron-builder. Do not set `CSC_IDENTITY_AUTO_DISCOVERY=false` for a signed build. That flag is only for the unsigned preview command below.

```powershell
$env:AZURE_TENANT_ID = "<tenant id>"
$env:AZURE_CLIENT_ID = "<application client id>"
$env:AZURE_CLIENT_SECRET = "<client secret value>"
```

Pass the account names on the electron-builder command (they are not secrets). `publisherName` must match the validated legal name. `endpoint` must be the endpoint for the account’s region. East US is `https://eus.codesigning.azure.net/`. The full table is in the quickstart.

```text
--config.win.azureSignOptions.publisherName="Oppkey, Inc."
--config.win.azureSignOptions.endpoint="https://eus.codesigning.azure.net/"
--config.win.azureSignOptions.certificateProfileName="<certificate profile name>"
--config.win.azureSignOptions.codeSigningAccountName="<artifact signing account name>"
```

electron-builder signs `Oppvera Watch.exe`, the NSIS uninstaller, and `Oppvera Watch Setup <version>.exe`. The log line `signing with signtool.exe` also appears on an unsigned build. Check the file:

```powershell
Get-AuthenticodeSignature "apps\desktop\.stage\release\Oppvera Watch Setup 0.8.3.exe" | Format-List Status, SignerCertificate
```

`Status` must be `Valid`, and the signer must be Oppkey, Inc. Then install that downloaded file and confirm SmartScreen shows Oppkey, Inc.

Replace the preview asset with `gh release upload --clobber` and keep the release a pre-release until you promote that version to **Latest** (as with [v0.8.4](https://github.com/oppvera/oppvera-watch/releases/tag/v0.8.4)). Update the release notes that say the Windows installer is unsigned.

Signing does not replace functional testing. Run the installed `.exe`, then pair, capture, and sync.

## Produce an installer

There is no `pnpm dist:win` yet. From the repo root in PowerShell, on the commit you intend to ship:

1. Bump `"version"` in [apps/desktop/package.json](../../apps/desktop/package.json). The footer and About panel show that number.
2. Build an **unsigned** installer. `CSC_IDENTITY_AUTO_DISCOVERY=false` keeps electron-builder from picking up a cert in the Windows store. Omit that variable, and add the Azure flags in [Sign a build after the certificate profile exists](#sign-a-build-after-the-certificate-profile-exists), when you mean to sign.

   ```powershell
   $env:CSC_IDENTITY_AUTO_DISCOVERY = "false"
   if (Test-Path apps\desktop\.stage) { Remove-Item -Recurse -Force apps\desktop\.stage }
   pnpm --filter @oneglanse/types --filter @oneglanse/errors --filter @oneglanse/utils --filter @oneglanse/agent --filter @oppvera/watch-desktop build
   pnpm --filter @oppvera/watch-desktop deploy --prod apps/desktop/.stage
   Copy-Item -Recurse -Force apps\desktop\build apps\desktop\.stage\build
   pnpm --dir apps/desktop exec electron-builder --projectDir .stage --win --x64 --config.directories.output=release --config.win.icon=build/icon.png
   ```

3. Artifact:

   ```text
   apps\desktop\.stage\release\Oppvera Watch Setup <version>.exe
   ```

   An unpacked app is under `apps\desktop\.stage\release\win-unpacked\` for debugging.

4. Confirm it is unsigned before you upload an unsigned preview:

   ```powershell
   Get-AuthenticodeSignature "apps\desktop\.stage\release\Oppvera Watch Setup 0.8.3.exe"
   ```

   `Status` is `NotSigned`. Ignore a log line that says `signing with signtool.exe`. That line also appears on this unsigned build.

5. Copy the installer **outside** this git checkout and smoke-test on a clean Windows profile if possible:

   - Install, launch, pair, Camoufox setup, one provider, one query, sync.
   - Uninstall from **Settings → Apps** and confirm user data under `%APPDATA%\Oppvera Watch\` is left in place (expected — partners may reinstall).

6. Do **not** commit `apps/desktop/release/` or `apps/desktop/.stage/`.

## Publish the file

GitHub Releases on `oppvera/oppvera-watch` hold the bytes. The remote is `origin` (`oppvera/oppvera-watch`). Push tags there, never to `oneglanse`.

Publish new versions as a **pre-release** preview tag for staff QA when you are not ready to move **Latest**. When you promote a version (for example 0.8.4), create a non–pre-release tag with the Mac DMG and Windows installer. Put both assets on one preview tag while QA is in progress.

Rename the installer to the stable asset name and upload it. If the preview tag already exists, use `gh release upload --clobber` instead of `gh release create`.

```powershell
Copy-Item "apps\desktop\.stage\release\Oppvera Watch Setup 0.8.3.exe" $env:TEMP\OppveraWatch-x64-setup.exe
gh release upload v0.8.3-preview $env:TEMP\OppveraWatch-x64-setup.exe --repo oppvera/oppvera-watch --clobber
```

Creating a new preview tag:

```powershell
gh release create v0.8.3-preview `
  --repo oppvera/oppvera-watch `
  --prerelease `
  --target <commit> `
  --title "Oppvera Watch 0.8.3 preview (Windows and Mac)" `
  --notes-file notes.md `
  $env:TEMP\OppveraWatch-x64-setup.exe
```

Do not publish `OppveraWatch-x64-setup.exe` on a release that is Latest until Windows is ready for the Visibility download. The partner URL would then be:

```text
https://github.com/oppvera/oppvera-watch/releases/latest/download/OppveraWatch-x64-setup.exe
```

### Hosted Oppvera download button

Today the Visibility page points at the Mac DMG. When Windows is ready, add **Download Oppvera Watch (Windows)** in the Oppvera repo with the URL above (or env override such as `WATCH_WINDOWS_SETUP_URL` — naming is a product choice in that repo). Do not bundle the installer in the Fly.io image; link GitHub Releases only (same rationale as [releasing-macos.md](releasing-macos.md)).

## Troubleshooting

### SmartScreen or “Unknown publisher”

Expected for the unsigned preview. Use **More info → Run anyway**, or follow [Code signing](#code-signing) when the Azure certificate exists. A newly signed build can still show SmartScreen until that publisher has download reputation.

### `python` opens the Store or is not found

Turn off App execution aliases; reinstall Python from python.org with PATH enabled; reopen the terminal.

### Camoufox fetch fails (firewall, proxy)

`camoufox fetch` downloads Firefox bits. Corporate proxies may need explicit proxy env vars. Surface stderr in the UI; do not fall back to stock Chromium for provider capture.

### Provider window does not appear

Check DevTools console and verbose logs (`WATCH_DEBUG_LOGS=1`). Confirm Windows display scaling does not push the Camoufox window off-screen.

### Sync works on Mac but not Windows

Usually pairing token or campaign id — not OS-specific. Confirm `%APPDATA%\Oppvera Watch\devices.json` has the expected campaign and that HTTPS to Oppvera is allowed.

## Every release

- [ ] Bump `apps/desktop/package.json` version (same semver as the Mac build when both ship on one tag).
- [ ] Run the [unsigned build command](#produce-an-installer), or the Azure-signed command once the certificate profile exists.
- [ ] `Get-AuthenticodeSignature` shows `NotSigned` for an unsigned preview, or `Valid` with signer Oppkey, Inc. for a signed build.
- [ ] Smoke-test the **downloaded** installer: install, pair, capture, sync. Unsigned builds need **More info → Run anyway**.
- [ ] Upload `OppveraWatch-x64-setup.exe` to the preview tag as a **pre-release**, or to **Latest** when you promote that version.
- [ ] Update the staff table in [README.md](../../README.md) and the release notes: Python 3.12.10, pairing, and whether the Windows installer is signed.

## Related docs

- [releasing-macos.md](releasing-macos.md) — Mac build, notarization, `OppveraWatch-arm64.dmg`
- [02-watch-desktop-electron.md](../plans/02-watch-desktop-electron.md) — product scope and platform roadmap
- [apps/desktop/README.md](../../apps/desktop/README.md) — UI behavior and dev env vars