![Oppvera Watch — AI Visibility Monitoring](docs/images/oppvera-watch-logo.png)

# Oppvera Watch

**Oppvera Watch** is a desktop application that uses browser automation on macOS and Windows computers. It is like a software robot that you give instructions to. You can assign it tedious and repetitive tasks such as asking the same 50 questions to ChatGPT every week and recording the results in a spreadsheet.
Following your saved instructions, Oppvera Watch will automatically open up a special browser called Camoufox per a schedule you set. It then automatically goes to ChatGPT, Claude, Gemini, Perplexity, Google AI Overview and asks the questions you have organized into campaigns.  

Oppvera Watch will then read the responses and citations. It will automatically upload the information to your private account on your cloud-based analysis system in [Oppvera](https://oppvera.com).

You are free to connect Oppvera Watch to a different analysis engine.

GEO scores, dashboards, and query-bank editing live on **hosted Oppvera**.

## Install

Packaged builds are on [GitHub Releases → Latest](https://github.com/oppvera/oppvera-watch/releases/latest):

| Platform | Download |
| --- | --- |
| **macOS** (Apple silicon) | `OppveraWatch-arm64.dmg` — also linked from the campaign **Visibility** page (**Download Oppvera Watch**) in hosted Oppvera |
| **Windows** (11, 64-bit) | `OppveraWatch-x64-setup.exe` |

You do not need Node.js, Git, or this repository for those installers. Developers can run from source with `pnpm dev:desktop`.

### macOS (Apple silicon)

1. Download **OppveraWatch-arm64.dmg** and open it. Drag **Oppvera Watch** to **Applications**.
2. Open the app from Applications. Current Mac releases are **notarized** (normal install). Older unsigned builds or quarantine errors may need `xattr`; see [releasing-macos.md](docs/runbooks/releasing-macos.md).
3. Install [Python 3.12](https://www.python.org/downloads/) (3.12–3.14 work; 3.15 does not) if the app asks. Quit and reopen Watch, then run **Set up Camoufox Python** on **Providers** once.
4. On **Settings**, paste a pairing code from that campaign’s Visibility page. Repeat for each campaign you want on this computer (one code per campaign).

**Video:** [Installation walkthrough](https://youtu.be/oQsWRqGl80Q) — download, Applications, Python, Camoufox setup, and pairing.

### Windows (11, 64-bit)

1. Download **OppveraWatch-x64-setup.exe** from Latest and run the installer. The Windows build is **unsigned**; if SmartScreen says Windows protected your PC, choose **More info → Run anyway**.
2. Install [Python 3.12](https://www.python.org/downloads/) (3.12–3.14 work; 3.15 does not). Check **Add python.exe to PATH**. Turn off the Microsoft Store **python.exe** and **python3.exe** aliases. Quit and reopen Watch, then run **Set up Camoufox Python** on **Providers** once.
3. On **Settings**, paste a pairing code from that campaign’s Visibility page. The name field is **This computer**. Repeat for each campaign (one code per campaign).

Details for maintainers: [releasing-macos.md](docs/runbooks/releasing-macos.md), [releasing-windows.md](docs/runbooks/releasing-windows.md).

## How it works

1. Pair with `https://oppvera.com` (or `http://127.0.0.1:8000` for a local Oppvera). **Settings** stores every paired campaign under its company. Select one. **Query bank** and **Run** use only that campaign.
2. Connect the consumer accounts you already pay for. Logins stay on this computer and are shared across paired campaigns.
3. The query bank is read-only. Edit questions in Oppvera.
4. Run connected providers one at a time for the selected campaign. Stop ends the capture, including the Camoufox browser window.
5. Sync uploads pending captures (each row uses the token for the campaign it was captured under). Oppvera scores them. Watch never asks for an analysis key.

### One campaign at a time (Settings)

Settings is the simple path. Paste a pairing code for each campaign you want on this computer. The list shows those campaigns under their company. The radio selects **one**. Query bank and Run follow that selection, even if six campaigns are stored.

To add another campaign, paste another code on Settings.

### Several campaigns (Advanced settings)

Open **Advanced settings** with the button on **Settings**. Clicking the version label in the footer does not open it.

Advanced settings is for running more than the one selected campaign:

- Each company has one weekday and local hour. Check the campaigns to include. **Select all** checks every campaign under that company. **Pause** grays that company and stops the automatic run until you press **Resume**. **Run now** still starts the checked campaigns. A campaign you pair later stays unchecked until you add it and save. The radio that selects one campaign stays on Settings.
- **Custom schedule** runs several companies together on one day and hour. You can save more than one custom row, so Tuesday and Thursday can each have their own mix.
- **Run now** under a company, or under a custom row, runs those campaigns one after another. There is no cap on how many campaigns are included.
- If two schedules are due at the same time, each campaign still runs once, in order.
- Runs are not parallel. Providers stay the last ones you used on **Run**, or ChatGPT and Claude if you have not run yet.

Settings shows a short summary of the days that are turned on.

| What a schedule does | What it does not do |
| --- | --- |
| Runs while Oppvera Watch is **open** (minimized is OK) | Run after you **quit** the app |
| Uses your last **Run** providers (or ChatGPT + Claude by default) | Start captures from hosted Oppvera or email reports |
| At most **once per calendar week** for each saved schedule | Phone home on a timer — see below |

**Trust and network behavior:** While a schedule is on, the app looks at the **local clock every 5 minutes** to see whether it is time to start a run. Those checks are **on-device only** (no Oppvera API calls, no telemetry ping). Data leaves this computer only when you **capture** answers and **sync** them, same as a manual run.

Hosted Oppvera can send **visibility report emails** on its own schedule; that email does **not** open ChatGPT or start Watch.

Details: [apps/desktop/README.md](apps/desktop/README.md).

## Developer console

Capture logs appear in Chromium DevTools.

- Alpha builds open the panel at the bottom when Oppvera Watch starts.
- Choose **View → Toggle Developer Tools**, or press Option-Command-I (⌥⌘I) on a Mac, or Ctrl+Shift+I on Windows.
- Use the **Console** tab.

See [apps/desktop/README.md](apps/desktop/README.md) for `WATCH_OPEN_DEVTOOLS` and verbose capture logging.

## Requirements

| Who | Need |
| --- | --- |
| Mac captures | Apple silicon Mac, **OppveraWatch-arm64.dmg** from Latest, Python 3.12–3.14 from python.org, network, pairing code per campaign |
| Windows captures | Windows 11 x64, **OppveraWatch-x64-setup.exe** from Latest, Python 3.12–3.14 from python.org (PATH + no Store aliases), network, pairing code per campaign |
| Signed-in captures | Your consumer logins in the Camoufox window (same on Mac and Windows) |
| Developers | Node.js 20+, pnpm 10+, this git checkout (`pnpm dev:desktop` on either OS) |

## Develop

```bash
git clone https://github.com/oppvera/oppvera-watch.git
cd oppvera-watch
pnpm install
pnpm dev:desktop
```

To build installers: Mac `.dmg` — [releasing-macos.md](docs/runbooks/releasing-macos.md); Windows `.exe` — [releasing-windows.md](docs/runbooks/releasing-windows.md).

Camoufox is pinned in `apps/desktop/src/python.ts` (`CAMOUFOX_PIP_SPEC`). It does not track the newest PyPI release on its own. Before a release, compare that pin with [camoufox on PyPI](https://pypi.org/project/camoufox/) and follow [apps/desktop/README.md](apps/desktop/README.md#camoufox-package-pin).

## Data that stays on this computer

App data (pairing tokens, schedules, unsynced captures, Camoufox Python venv, Playwright session files):

| Platform | Location |
| --- | --- |
| **macOS** | `~/Library/Application Support/Oppvera Watch/` |
| **Windows** | `%APPDATA%\Oppvera Watch\` (usually `C:\Users\<you>\AppData\Roaming\Oppvera Watch\`) |

The Camoufox browser downloaded by setup is cached separately (on Mac, `~/Library/Caches/camoufox`).

Watch uploads question text, answer markdown, citations, provider labels, and ids. It never uploads cookies, `storageState`, passwords, or localStorage.

## Documentation

- [apps/desktop/README.md](apps/desktop/README.md) — desktop develop notes
- [docs/runbooks/releasing-macos.md](docs/runbooks/releasing-macos.md) — produce a `.dmg` and publish it
- [docs/runbooks/releasing-windows.md](docs/runbooks/releasing-windows.md) — produce a Windows installer (maintainers; desktop v2)
- [docs/plans/README.md](docs/plans/README.md) — Watch / Probe specs (not a consumer install guide)

## License

This project is **MIT licensed**. See [LICENSE](LICENSE).

- Original capture project: **Aryaman Todkar / OneGlanse**
- This desktop product: **Craig Oda / Oppvera Watch**

**Trademark note:** "OneGlanse" is the upstream project name. Oppvera Watch is independent and is not an official OneGlanse release.

Application code is MIT. Camoufox, Playwright, Electron, and other packages ship under their own licenses.

Long ago, the capture engine started as a fork of [OneGlanse](https://github.com/aryamantodkar/oneglanse). This repository is the desktop client. Original OneGlanse features (dashboard, Docker, analysis keys) live on that upstream repo if you need to look them up. Do not merge `oneglanse/main`.
