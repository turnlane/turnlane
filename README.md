# Turnlane

**A daily planner for people who run AI coding agents.** Your calendar, your own tasks, and the work of Claude Code and Codex, in the terminal or in their desktop apps, sit on the same day lane. Nothing is typed in by hand: AI work is read from the agents' local files, and the moments an agent is waiting on you surface as *Your turn*.

> **Public since 0.7.0 (2026-10-27); the current version is on the [Releases page](https://github.com/turnlane/turnlane/releases).** macOS only (macOS 14 or later, Apple Silicon). Install with Homebrew or the signed zip (below); [CHANGELOG.md](CHANGELOG.md) lists what changes between versions. Interfaces, file formats, and the CLI may still change before 1.0.

![Three-day board: yesterday, today, and the next workday. Events and your tasks on the left of today, AI work on the right, Your turn at the top.](docs/assets/board.png)

## What you see

- **Board** — three columns: the previous workday, today, and the next workday. Today has two lanes on a shared time axis: *Events · Me* (calendar events and your tasks) and *AI* (what Claude Code and Codex did, grouped by repository and branch). The header shows free time, planned time, and how long AI sat idle waiting for you. Leftovers from yesterday move to today with one click; if you plan more than fits, the number turns amber.
- **Your turn** — the queue of moments an agent needs you: a permission to approve, a question to answer, a PR to review, an error to resume. Items are created automatically from the agents' files and hooks and closed automatically when the agent moves on or the PR is merged. Each item shows how long you have been keeping the agent waiting.
- **Answer from Turnlane** — write your answer to an agent's question (or allow a permission) right from the waiting row; Turnlane types it into that session's terminal tab (tmux, Terminal, iTerm2, Ghostty, or Orca). If it can't confirm the agent picked it up, it brings the tab to the front. For Claude Code permissions and multiple-choice questions (`AskUserQuestion`), once you reinstall the hooks (`turnlane hooks install`), Allow and your choice go back through Claude Code's own permission hook instead, so they work in any terminal and in apps built on the Claude Agent SDK such as T3 Code. Choose an option per question (several for a multi-select question, or write your own) and press Send; nothing is sent until you do. Turnlane never sends "always allow" or a denial. From the AI detail panel you can also send the next instruction to a session that is waiting at its prompt; Turnlane only types it while the agent is still running in that tab and its turn has ended (never into a shell after it exits). It never sends on its own, and what you write is not stored.
- **AI detail** — select any AI item to see its result (PR, CI, size of the change), what it needs from you, a timeline of running, waiting, idle, and in-meeting stretches, and the agent's last reply, read from the local log when you open it and never stored. Expand it to read the conversation back: earlier instructions and replies load from the same log as you scroll up, only while the view is open. What you asked and what it stopped on are stored.
- **Daily note** — the day's record (time breakdown, what you did, what AI did, what carried over) is kept automatically and available as Markdown from the day view, `turnlane report`, or the MCP server.

<p>
  <img src="docs/assets/your-turn.png" alt="Your turn: a list of agents waiting on you, filtered by blocked / reply / review / error, with the selected item's timeline on the right." width="49%">
  <img src="docs/assets/ai-detail.png" alt="AI detail panel: PR awaiting review, CI passed, +312 −48 in 9 files, and a timeline of running, grace, idle, away, and in-meeting stretches." width="49%">
</p>

Screenshots use synthetic data from `scripts/dev-board.ts`.

## Install

Turnlane is a single `Turnlane.app` (menu bar item, notifications, quick add) plus a background daemon `turnlaned` and a CLI `turnlane`, all running on your Mac.

**With Homebrew** (recommended; signed and notarized):

```sh
brew install --cask turnlane/tap/turnlane
```

Then open Turnlane from Applications. The cask also puts `turnlane` on your PATH. Turnlane downloads new versions from GitHub Releases and installs them when you choose Restart to update (turn this off in Settings › General); `brew upgrade --cask turnlane` also works.

**From GitHub Releases:** download `Turnlane-<version>.zip` from the [Releases page](https://github.com/turnlane/turnlane/releases/latest), unzip it, and move `Turnlane.app` to Applications. `Turnlane-<version>.zip.sha256` holds the checksum (`shasum -a 256 -c Turnlane-<version>.zip.sha256`). To use `turnlane` in your shell, choose *Install* next to *Command line* on the last setup screen (or in Settings › General); it links `~/.local/bin/turnlane`.

**Uninstall.** Run `turnlane uninstall --all` first: it removes Turnlane's hooks and MCP entries from Claude Code and Codex, which `brew uninstall` cannot do. Then `brew uninstall --cask turnlane` (or move the app to the Trash). Your data in `~/Library/Application Support/turnlane/` stays; `brew uninstall --zap --cask turnlane` removes it too.

The first time you open it, macOS asks whether to open an app downloaded from the internet. The dialog should say that Apple checked it for malicious software (the release build is notarized). If macOS instead says it cannot verify the developer or that the app may contain malware, do not open it; download it again from the Releases page.
If you used an earlier build signed with a different certificate, macOS may ask again for Calendar and Automation access, or you may need to turn Turnlane on again in System Settings > Privacy & Security. `turnlane doctor` shows how the installed app is signed and notarized ([docs/dev/codesign.md](docs/dev/codesign.md) 5.6).

**From source** (Bun 1.4.x, Xcode command line tools, and Rust for the desktop shell):

```sh
git clone https://github.com/turnlane/turnlane.git
cd turnlane
bun install
bun run check          # lint, typecheck, tests
bun run build          # out/turnlaned and out/turnlane
out/turnlane self-install --dry-run   # shows what will be written
out/turnlane self-install             # ~/.local/bin + a LaunchAgent, then starts the daemon
turnlane open                         # opens the board (desktop app if installed, otherwise your browser)
```

Building `Turnlane.app` and the calendar helper from source: see [docs/dev/](docs/dev/).

## Using it

**Board.** Add a task with `New` (or from the `⌘K` command palette), drag it onto the time axis to plan it, drag it to another day to move it. Calendar events come from macOS Calendar (EventKit), so every account your Mac already has shows up; Turnlane can create and edit events there too.

**Your turn.** Items are generated from the agents' local files and from hooks (install below). `Open and respond` brings you to the terminal where the agent is waiting. Snooze, mark as handled, or say it is not needed.

**Ask AI.** From any task, press `Ask AI` to start Claude Code or Codex in a new tab of your usual terminal, in a fresh git worktree, with the task title, note, and your instructions as the first prompt. The run shows up as that task's AI work, and the task gets its own *Your turn* items and a quick check of the result (diff size, tests, CI).

**Daily note and MCP.** The record for any day is available as Markdown:

```sh
turnlane report                 # today's note as Markdown (--copy for the clipboard)
turnlane report 2026-10-02
turnlane today                  # events, tasks, Your turn
turnlane free                   # your free time for the next 7 days, one line per day, to paste (--copy)
turnlane add "Reply to the design review" --date 2026-10-03 --est 30
```

The same data is exposed to agents through a stdio MCP server (`turnlane mcp`) with the tools `add_task`, `list_tasks`, `get_today`, `get_day`, `get_free_slots`, `schedule_task`, `complete_task`, `list_your_turn`, `get_ai_work`, `get_daily_report`, `report_ai_work`, and `ask_user`, so a Claude Code or Codex session can add a task to your Inbox or read today's plan. `get_free_slots` also returns your free time over a range as the same pasteable text (times only, never event titles); in the app, press `⇧F`, click *Free time* in the top bar, or click *Free* in the day view.

### Connect Claude Code and Codex

Turnlane works by reading the agents' local session files alone. Two optional installs make it faster and two-way:

```sh
turnlane hooks install   # hooks: tells Turnlane the moment an agent waits for permission or a reply
turnlane mcp install     # MCP: lets Claude Code / Codex add tasks to Turnlane and read your day
turnlane mcp status      # where it is registered (also shown by turnlane doctor)
```

Both commands apply to every Claude Code profile found (`~/.claude` and the `~/.claude-*` directories used with `CLAUDE_CONFIG_DIR`) and to Codex (`~/.codex`); narrow with `--claude-dir <dir>` / `--codex`, preview with `--dry-run`. Turnlane only adds and removes its own entries (tagged `--managed-by turnlane`), never touches other tools' hooks, and backs up each file before writing (`*.bak-turnlane-<timestamp>`). Restart a running agent to pick the change up; `turnlane hooks uninstall` / `turnlane mcp uninstall` remove it.

### Report from your own scripts and agents

Work that leaves no session log for Turnlane to read, such as your own scripts, cron jobs, or an agent running in a sandbox, can report its state itself. Each report shows up as AI work next to Claude Code and Codex, and a `waiting` report lands on *Your turn* right away:

```sh
turnlane ai report --source myscript --id nightly --title "Nightly export" --project Reports --state started
turnlane ai report --source myscript --id nightly --state waiting --kind question --text "Overwrite last night's file?" --option Overwrite --option "Keep both" --url https://example.com/runs/42
turnlane ai report --source myscript --id nightly --state done
turnlane ai report --source myscript --id weekly --title "Weekly digest" --state scheduled --at 2026-10-30T22:00:00+09:00
```

`--source` is any lowercase name you choose; `--state` is `scheduled`, `started`, `running`, `waiting`, `done`, or `error`; `scheduled` with `--at` puts a planned run on the AI lane until it starts. If Turnlane isn't running, the report is saved and read when it starts. The same report can be sent with the MCP tool `report_ai_work` or `POST /api/ai/reports`. For now you answer in your own tool: Turnlane shows the question and opens the `--url`.

### Let the AI ask you with figures

When an agent is about to ask you to decide or confirm something that a figure can explain better than text alone (a screen layout, an architecture, a flow, the before and after of a change, numbers side by side), it calls the MCP tool `ask_user` instead of Claude Code's built-in question or a question in the terminal. The question lands on *Your turn* as "Needs answer", with a card per option (a small figure, a description, and the agent's recommendation) and an explanation page the agent wrote. Press `f` (or the Expand button) to see it nearly full-window, or click an option's figure to enlarge it. Pick an option with `1`–`4`, add a note if you like, and press `⌘⏎` (Send to AI); your choice and note go back to the agent as the tool's result, so it carries on without you returning to the terminal. This also works in apps built on the Claude Agent SDK, such as T3 Code.

```sh
turnlane mcp install      # if you haven't yet
turnlane skill install --claude-md ~/.claude/CLAUDE.md   # the skill, plus a short section in your CLAUDE.md
turnlane skill install --agents-md ./AGENTS.md           # Codex: the same section in AGENTS.md
turnlane skill status --claude-md ~/.claude/CLAUDE.md    # "outdated" after an update: run install again
turnlane skill snippet    # print that section to paste yourself
turnlane skill uninstall --claude-md ~/.claude/CLAUDE.md # remove the skill and the section
```

Add the section to CLAUDE.md (`--claude-md <file>`, your own or a project's) as the standard step: the skill alone is often not picked up, because agents see only its one-line description, while CLAUDE.md is read every time. When Turnlane updates the wording, `turnlane skill status` shows the skill and the section as `outdated`, and `turnlane skill install` with the same files replaces them in place (the section is never added twice).

Like the hooks, the skill (`<config dir>/skills/turnlane-ask/SKILL.md`) and the CLAUDE.md / AGENTS.md section are marked as Turnlane's, so only they are changed or removed; edited files are backed up first. Claude Code asks for permission the first time `ask_user` runs.

- **Figures run no scripts and reach no network.** They are static HTML/SVG files the agent writes (up to 200 KB each). The MCP server reads them with the agent's permissions; Turnlane shows them in a sandboxed frame with a Content Security Policy that blocks scripts and every network request, and passes its colors and fonts as CSS variables (`--tl-text`, `--tl-bg`, and so on) so they read in light and dark.
- **Nothing is stored.** The question, options, figures, and your answer live only in the background service's memory while the question is open. The database keeps only that the work waited for an answer, and when. If Turnlane restarts, an open question is lost and the agent is told to ask in the terminal instead.
- **Long waits.** Claude Code keeps the call open for hours and moves it to a background task after two minutes; Turnlane sends progress notifications so it is not cut off.
- **Codex** stops an MCP tool call after 60 seconds by default. To give yourself time to answer, raise the limit for Turnlane in `~/.codex/config.toml`:

  ```toml
  [mcp_servers.turnlane]
  tool_timeout_sec = 86400   # one day
  ```

## Supported agents

| Agent | Tested with | What is read |
|---|---|---|
| Claude Code | 2.1.x | `projects/**/*.jsonl` (metadata only), `sessions/*.json`, hooks |
| Codex CLI | 0.147–0.159 | `sessions/**/rollout-*.jsonl`, `session_index.jsonl` (the SQLite database is never opened), hooks |
| Claude Desktop app, Code tab | the Claude Code it bundles | the same files as Claude Code, in that Claude Code's config directory; nothing extra to set up |
| Codex app | the Codex it bundles | the same `~/.codex` files as Codex CLI; nothing extra to set up |
| T3 Code (Claude Code and Codex sessions) | the Claude Code or Codex it runs | Claude Code sessions: the same files as Claude Code; Codex sessions: the same `~/.codex` files as Codex CLI. With the hooks installed, Claude Code sessions T3 Code starts by delegating a task are shown as run by a program ("via SDK") and never become your turn (Codex does not pass this to its hooks yet). With the hooks installed (reinstall them with `turnlane hooks install` after updating), Allow and multiple-choice answers reach Claude Code sessions in T3 Code through the hook, as long as T3 Code loads your user settings (not yet checked in the real app); free-form replies, Next instruction, and Open still do not reach T3 Code, nor Codex sessions |

Chats in claude.ai, in the Claude app's chat view, or in the ChatGPT app are not read: those conversations are not stored on your Mac.

Each agent is an adapter in [`packages/collectors`](packages/collectors/README.md). Adapters are small, dependency-free, and tested against anonymized fixtures; adding another agent is the most useful contribution you can make. Open an [adapter request](https://github.com/turnlane/turnlane/issues/new?template=adapter_request.yml) first so the log format can be discussed without posting conversation text.

## Privacy

Turnlane is built so that you can check these claims in the code.

- **Everything stays on your Mac unless you connect your own phone.** The daemon listens on `127.0.0.1` only. There is no account, no cloud sync, no telemetry, and no server run by the author. All data lives in `~/Library/Application Support/turnlane/`; `turnlane export --json` gets it all out again. The only way Turnlane itself sends your data off the Mac is the phone connection described below, which is off until you turn it on.
- **Conversation text goes nowhere but your own devices.** Turnlane sends nothing to an LLM, a server, a relay, or telemetry; the two opt-in features that hand data to tools you already run (the daily note summary and the MCP server) and the opt-in phone connection are described below. From Claude Code and Codex sessions, Turnlane stores timestamps, repository, branch, and state, plus the session title the tool assigned (optional). Turnlane stores only, after masking secrets on a best-effort basis: the first line of each of your instructions (up to 120 characters), the question the AI asked you and its options, the tool and command (or file path) it asked permission for, and the error kind. That is what keeps an item's name stable all day and keeps it after Claude Code deletes its logs. AI replies, diffs, file contents, and copies of the session log are never stored. The last reply in the AI detail, and the earlier conversation in its expanded view, are read from the local session log only while they are on screen, and are not stored or logged ([ADR 0026](docs/adr/0026-expanded-detail-reads-the-conversation-back.md)). The daily record and its MCP tool may include these lines; the optional AI summary of your day never receives them. Turn storing off, or delete what is stored, in Settings › Data ([ADR 0018](docs/adr/0018-bounded-local-storage-of-wait-details.md), amending [ADR 0005](docs/adr/0005-no-ai-session-body-storage-or-transmission.md)). `turnlane doctor` audits the database for anything longer than these limits.
- **Answer from Turnlane.** When you answer a waiting item, the full question is read from the local session log only while the answer box is open, and your answer is typed into the session's own terminal tab on this Mac (for Terminal and iTerm2, macOS asks once to let Turnlane control the app). Neither is stored; the log keeps only the character count and which terminal it went to ([ADR 0019](docs/adr/0019-answer-from-turnlane.md)). When the answer goes through Claude Code's permission hook instead ([ADR 0023](docs/adr/0023-answer-through-the-permission-hook.md)), the hook sends Turnlane only the session ID, the subagent ID and the tool's name, never the command or the question; Turnlane sends back the option numbers (or the text you wrote) and the hook turns them into the labels from its own copy of the question. The wait and your answer live only in the daemon's memory and are dropped once the hook takes them. The hook waits up to 24 hours; after that, or if Turnlane restarts, answer in the terminal or app as usual. The same goes for a next instruction sent from the AI detail panel: it is typed into the tab and not stored (only its first line is kept later, from the session log, like any instruction you type). If you drop or paste an image into the next instruction box, the daemon writes a copy to a temporary folder only you can read (`turnlane-images` under macOS's per-user temporary folder, not the data folder, and never in the database, exports, or backups), and the box gets that file's path as text so the agent can read it. Copies are deleted 24 hours after they were made, when Turnlane starts or receives another image; image contents and file names are never logged ([ADR 0029](docs/adr/0029-attach-images-to-an-instruction.md)).
- **Reports from your own scripts and agents.** A report is written to a file in Turnlane's own data directory and read from there. Turnlane keeps its title, project, and link, and, when storing is on, the question or permission text and options cut to the limits above and masked the same way. It calls nothing back ([ADR 0021](docs/adr/0021-report-from-own-scripts-and-agents.md)).
- **Questions with figures (`ask_user`).** The question, its options and figures, and your answer are kept only in the background service's memory while the question is open, and are dropped when it closes or Turnlane restarts; they are never written to the database, the spool, logs, live updates, exports, or backups. The database records only that the work waited for an answer and when. Your choice and note go back only to the agent that asked, as the MCP tool's result. With the phone connection on, an open question, its options and figures are also shown on a paired phone and can be answered there; they are encrypted on the way and not stored on the phone. Figures are shown in a sandboxed frame that runs no scripts and allows no network request ([ADR 0022](docs/adr/0022-ask-user-with-figures.md)).
- **Phone connection (Turnlane Pro, off by default).** If you turn on Connect from your phone in Settings › Pro, the Pro extension opens a second listener for the Turnlane phone app, by default on `127.0.0.1` and a port of its own. You choose where it listens: you can change the address, and you can add a listener on the Mac's address in a private VPN such as Tailscale. You pair a phone by scanning a code shown on the Mac (the same text is shown as a link); the code carries a key that only the Mac and that phone hold, and it expires after 10 minutes if the phone does not confirm. After that, the phone can read today's plan, your waiting items, your AI work and the conversation of an AI session, and open questions with figures, and can send a next instruction or an answer through the same checks as the Mac app. Every request and reply is encrypted and authenticated with that key, so the route in between can neither read nor change it. You provide the route yourself (for example a private VPN such as Tailscale, or your own tunnel); the author runs no relay and no server. The route's provider can see that traffic happened, when, how much, and the addresses at both ends; outside the encryption it can also see the protocol version, a random ID for the phone, and a header that marks the reply as coming from Turnlane, but never the content. The phone keeps the key, its ID, the addresses to try, and the Mac's name (plus its own appearance setting), and nothing else: conversation text, the plan, and questions with figures are shown and then dropped. On the Mac, the key is kept in your login Keychain, not in the database. The listener stores none of the content: it keeps only each paired phone's name and times, recently used request nonces (to refuse replays), and the IDs and results of sent instructions and answers (not their text, for 7 days). Its log lines name the phone's ID, the kind of request and its result, or why a request was refused; never content, keys, or the phone's address. Unpairing a phone on the Mac deletes its key and refuses its requests from then on ([ADR 0027](docs/adr/0027-send-conversation-only-to-paired-devices.md)).
- **Presence.** Idle time (how long you kept an agent waiting) only counts while you were at the Mac. Every 30 seconds the daemon reads two numbers: seconds since the last keyboard or mouse input, and whether the screen is locked. It stores only the start and end of each stretch of activity, never which keys or which apps ([ADR 0013](docs/adr/0013-presence-from-input-idle-only.md)).
- **Ask AI.** The prompt built from your task is handed to the `claude` or `codex` you already have installed, in your terminal, under your own account. Turnlane does not keep the prompt and does not talk to Anthropic or OpenAI itself ([ADR 0014](docs/adr/0014-ai-launch-via-launch-id.md)).
- **Daily note summary (opt-in, off by default).** If you turn it on, Turnlane runs your local `claude` or `codex` CLI with a fixed instruction and the day's Markdown note (task titles, AI work titles, repository names, PR numbers, durations, your notes). That request goes to the tool's provider through the tool itself, under your account. The run uses a scratch directory and a flag that does not save a session, and it is not counted as AI work.
- **MCP server (opt-in).** `turnlane mcp install` registers Turnlane with Claude Code and Codex. Any tool you connect it to can then add tasks and read your tasks, today's plan, AI work, and the daily record, including the stored lines above. Turnlane sends nothing on its own; what the connected tool does with what it reads is up to that tool. `turnlane mcp uninstall` removes the entry.
- **Update check and automatic updates.** The release build fetches one static file, `https://github.com/turnlane/turnlane/releases/latest/download/latest.json` (GitHub redirects it to the file attached to the latest release), once a day to tell you about new versions. When there is one, it downloads that release's zip from the same GitHub Releases (the `url` in `latest.json`; nothing outside GitHub), checks it against the sha256 in `latest.json`, Apple's code signature and notarization, and that it is signed by the same developer team as the app you are running, then installs it when you choose Restart to update or while the app isn't running. If any check fails, nothing is installed and you are pointed to `brew upgrade --cask turnlane` or the Releases page instead. Both requests are plain GETs with the user agent `turnlane/<version>`; no cookies, identifiers, or usage data are sent. The notarization check (`spctl`) normally works offline because the ticket is stapled to the app, but macOS may contact Apple when it can't find one. `turnlane config set update.download false` stops the download and install (you are only told about new versions); `turnlane config set update.check false` turns both off. With automatic checks off, Turnlane still fetches `latest.json` when you press Check now in Settings › General or Check for Updates… in the app menu, and makes no other connection. Both are also in Settings › General. The official build checks even though it includes an extension; a build you make yourself with an extension and a development install (`out/turnlane self-install`) never check ([ADR 0030](docs/adr/0030-official-release-with-extensions.md)). `turnlane doctor` shows whether the check and the download are on and what they last did ([ADR 0008](docs/adr/0008-mit-no-server-open-source.md)).
- **Extensions.** The official build includes a separately licensed extension (Turnlane Pro). It connects to polar.sh (`api.polar.sh`) to verify a license key, sending the key and a random per-Mac ID. Only if you turn on the phone connection above, it accepts connections from phones you paired, and checks that the addresses you give the phone reach this Mac by sending each one an empty request that carries only a random value made for that check. A build from this repository contains no extension and makes no connection of its own apart from the update check and the update download; `gh`, `claude`, and `codex` run under your own account when you use the features that call them. See [ADR 0015](docs/adr/0015-extension-points-and-separately-licensed-additions.md).

## Turnlane Pro

Turnlane Pro is a separately licensed extension included in the official build. What it adds is at [turnlane.dev](https://turnlane.dev).

## Documentation

Specifications and decision records are currently written in Japanese; the code, UI, and CLI are in English.

| Document | Contents |
|---|---|
| [docs/spec/phase0-plan.md](docs/spec/phase0-plan.md) | Implementation plan: repository layout, schema, HTTP API, CLI, MCP tools, test strategy |
| [docs/spec/ai-session-ingestion.md](docs/spec/ai-session-ingestion.md) | How sessions are read per agent, state derivation, follow-ups, privacy rules |
| [docs/spec/ux-mvp.md](docs/spec/ux-mvp.md) | Screens, state model, shortcuts |
| [docs/design/](docs/design/README.md) | Final designs and the design system |
| [docs/adr/](docs/adr/) | Architecture decision records |

## Layout

| Name | Role |
|---|---|
| `turnlaned` | Background daemon (Bun + Hono + SQLite): ingestion, local API, serves the UI |
| `turnlane` | CLI: tasks, hooks endpoint, stdio MCP server, daemon management |
| `Turnlane.app` | Desktop shell (Tauri 2): window, menu bar, notifications, quick add |
| `TurnlaneCalendarHelper.app` | Small Swift helper that talks to EventKit |

## Contributing and support

- [CONTRIBUTING.md](CONTRIBUTING.md) — development setup, rules, how to add an adapter
- [SUPPORT.md](SUPPORT.md) — questions go to GitHub Discussions; bugs and adapter requests to the issue forms. `turnlane doctor --redact` prints shareable diagnostics with paths and names removed
- [SECURITY.md](SECURITY.md) — how to report a vulnerability privately

This is a side project maintained by one person. Issues and discussions are read, but there is no promise of a reply or a fix on any schedule.

## License

Turnlane is released under the [MIT License](LICENSE). Copyright (c) 2026 Rootstack Inc. Bundled third-party packages are listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). Extensions included in the official build are licensed separately and are not part of this repository. The app shows the license of Turnlane and of each extension it includes, with their third-party notices, in Settings › About; `turnlane licenses` prints the same.
