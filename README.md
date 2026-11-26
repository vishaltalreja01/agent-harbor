# Agent Harbor

Run a local coding dashboard with your own Claude Code, Codex, Cursor Agent, or Gemini CLI account. Cezar supplies the interface, task queue, worktrees, and workflows. This integration adds explicit model approvals, subscription-only provider bridges, and controls that keep agent work local.

The dashboard binds to **http://127.0.0.1:4321**. Each person installs and runs their own copy; account credentials and project state are never included in the shared source.

## First-time setup

Requirements:

- Linux with Node.js **24 or newer**, npm, and Git available on PATH.
- Your own account for each provider you enable, with access to the selected model.
- The official Claude Code, Codex, or Cursor Agent CLI installed on PATH if you use that provider. Setup installs Gemini CLI locally.
- User systemd only if you want the optional background service. Other operating systems have not been validated.

Clone this repository, then open a terminal in its directory:

```sh
git clone https://github.com/vishaltalreja01/agent-harbor.git
cd agent-harbor
npm run setup
npm test
```

Setup installs the required **Cezar 0.20.0** and **Gemini CLI 0.71.1** packages under the ignored `.tools/` directory with lifecycle scripts disabled. It applies version-checked compatibility corrections and creates local configuration. It does not sign in, enable providers, start the dashboard, or install a service. Rerunning setup preserves existing model approvals and project state. The top-level package has no npm dependencies; `npm install` alone does not install these tools.

On a fresh installation **all providers are disabled**. Sign in with your own accounts using the official CLIs you installed:

```sh
claude auth login
codex login
cursor-agent login
```

Run only the commands for providers you intend to use. Use subscription/browser login rather than API-key login. For Gemini, follow the Google login instructions below.

Enable each installed provider with a model included in your account, replacing the uppercase model placeholder:

```sh
npm run configure -- --provider claude --model YOUR_INCLUDED_CLAUDE_MODEL \
  --confirm-included-model --confirm-extra-usage-disabled
npm run configure -- --provider codex --model YOUR_INCLUDED_CODEX_MODEL \
  --confirm-included-model --confirm-extra-usage-disabled
```

The supplied `subscription-development` workflow requires **both Claude and Codex** configured. Individual tasks can use other enabled providers. Model availability and billing controls belong to each user's account; configuration flags record your confirmation and do not verify or change account billing.

Launch in the foreground:

```sh
npm start
```

Open **http://127.0.0.1:4321** and add the Git projects you want to work on. Keep the dashboard local; do not expose its port through a public proxy or tunnel.

## Running service

For an optional background service on Linux with user systemd, finish setup and provider configuration first, then run:

```sh
npm run service:install
```

The user service is `cezar-local.service`:

```sh
systemctl --user status cezar-local
systemctl --user restart cezar-local
systemctl --user stop cezar-local
journalctl --user -u cezar-local -f
```

The service restarts after process failures. It runs on the machine where you installed it; that machine must remain powered on and connected. Running after logout requires user lingering. The service installer validates its unit and refuses to replace a foreground instance with active tasks.

For a foreground launch, stop the service first, then run `npm start`. Both use port 4321 and the same state. Do not launch a second instance against the same state.

## Provider configuration

Official CLI logins remain in each user's normal account directories. Credentials are not copied into this project. A fresh installation has no approved models or inherited billing confirmations.

Cezar displays native provider login status in Settings. A login can be connected while dispatch remains disabled by the subscription guard. Only approved models can execute. Selecting another model in Cezar does not silently authorize new billing.

To enable or change a provider, first check that the model is included in your plan and extra usage, overages, and automatic top-ups are disabled in that provider account. Then run:

```sh
npm run configure -- --provider cursor --model YOUR_INCLUDED_MODEL \
  --confirm-included-model --confirm-extra-usage-disabled
systemctl --user restart cezar-local
```

Use `claude`, `codex`, `cursor`, or `gemini` as the provider. To disable dispatch:

```sh
npm run configure -- --provider cursor --disable
```

The bridge reads policy on every launch. Restarting refreshes model defaults in the interface. Account billing settings cannot be audited automatically; account-level overage controls remain necessary.

Cursor login is `cursor-agent login`; `cursor-agent models` lists its available models. Cursor uses its cached browser login and an enabled sandbox. Gemini is installed at `.tools/gemini/node_modules/.bin/gemini`.

To sign in to Gemini using Google only, run this in your own Ubuntu terminal:

```sh
npm run login:gemini
```

Complete Google's browser consent yourself, then exit the CLI without starting a task. If opening the browser fails, use `npm run login:gemini -- --manual` and follow the CLI's manual sign-in instructions. Do not paste authorization codes or tokens into this chat. This command uses the Google OAuth configuration, excludes API keys from its environment, and opens the CLI in read-only plan mode. Cezar's Connect action can also open the Google-only login screen while task dispatch remains disabled.

The folder-diagnostic correction recognizes existing `settings.json` or `oauth_creds.json` files. It does not mark a user signed in or bypass Cezar's authentication checks. It is reapplied idempotently at startup only for the pinned Cezar version.

### Gemini account verification

After completing Google login, enable Gemini using the verified account session:

```sh
npm run connect:gemini
```

This command initializes local policy if needed and checks an authenticated Google-only ACP session without sending a model prompt. It selects a model advertised by that session. It does not claim elevated subscription quota or change billing settings.

Verification is cached for five minutes and refreshed when Cezar probes the CLI or dispatches Gemini work. Expired or failed Google verification cannot fall back to an API key. A stale `selectedType` in the CLI's user file or the absence of the legacy `oauth_creds.json` is not treated as authoritative over the verified, Google-only session. The controller forces Google OAuth at execution and never copies or prints credentials.

Dispatch uses Google-account quota. No API key or Vertex billing fallback is configured. Check your account's current quota before enabling work. Run `npm run connect:gemini` again to recheck the login. Restart the dashboard after changing enabled providers to refresh its defaults.

## Projects and unattended work

Add your actual Git repository using Cezar's **Add project** interface. The initial entry is the dashboard integration repository itself. Add your application repositories separately. Select a real Git project for isolated worktrees and concurrent coding.

Cezar provides the task queue, native account profiles, agent conversations and handoff notes, scheduling, workflow execution, worktrees, and usage-limit fallback. The workspace permits two concurrent tasks. These features are supplied by Cezar, not a second custom controller.

Newly registered projects receive the approved fallback list and the `subscription-development` workflow within about ten seconds. Existing fallback choices are preserved. Running the provider configuration command intentionally refreshes approved candidates across registered projects.

Choose **subscription-development** for this workflow:

1. Claude plans the work and records handoff notes.
2. Codex implements and adds useful regression tests.
3. The repository test command executes; failures retry implementation at most twice.
4. Claude independently reviews the diff, acceptance criteria, and security implications.
5. Tests execute again.
6. A local `pull-request.md` and `changes.patch` are written to the task artifacts directory.

For Node projects, verification uses the existing `test` script and declared package manager. For another stack, create `.ai/cezar/verification.json` in the project, for example:

```json
{ "argv": ["python3", "-m", "pytest"] }
```

Commands execute without an implicit shell. No test command means failed verification, never an invented pass. Dependency installation and test environments must be prepared for the repository. The review step produces findings; passing tests and a review report are evidence for your inspection, not proof that all defects are absent.

Quota fallback uses Cezar's native project policy and handoff mechanism. It is restricted to approved, enabled subscription providers. The configuration and candidate selection have been tested against the installed Cezar modules; live quota exhaustion has not been induced against your accounts. All unavailable providers must wait or report the unavailable condition rather than switch to paid APIs.

## Publishing remains disabled

The installed workflow contains no push, PR, merge, or deployment step. Global agent instructions forbid publishing. A preloaded guard rejects Cezar publication HTTP routes, direct controller-issued `git push`, and controller-issued GitHub mutations. Agents receive restricted execution settings: Claude has file tools, Codex uses workspace-write with shell network access disabled, and Cursor uses its sandbox. These are local development controls, not a complete operating-system boundary for hostile code.

No branch is pushed and no PR is opened as part of setup or the installed workflow. Publishing requires a new explicit request from you. Preparation writes local artifacts only.

## State and recovery

- `.cezar/config.json`: native Cezar workspace settings and project registry.
- `.cezar/agent-fallback.json`: native fallback policies, keyed by project root.
- `.cezar/subscription-policy.json`: approved models, CLI locations, and billing confirmations.
- `.cezar/migration-backup.json`: imported settings and legacy task records, without CLI credentials.
- `.agent-control/`: untouched legacy SQLite state retained for recovery.
- Each project's `.ai/cezar/`: native Cezar task records, worktrees metadata, notes, and workflow files.

These directories contain private project data and are ignored by Git. Do not delete them to troubleshoot a task. Cezar owns restart/queue recovery. Inspect interrupted work and uncertain external actions before resuming.

## Checks and troubleshooting

```sh
npm test
```

Tests use temporary repositories and simulated agents. Native Cezar workflow parsing, fallback selection, subscription restrictions, publication guards, first-run setup, and CLI discovery are covered. Tests do not intentionally consume model quota. Actual account login and live quota exhaustion must be checked separately.

If Cezar is missing or compatibility checks reject its version, rerun `npm run setup`. Install official provider CLIs before configuring them; if a CLI is installed or moved later, rerun its configure command to refresh the executable path. A connected login alone does not enable dispatch.

The historical controller modules remain as regression fixtures and migration support. `npm run demo` exercises the simulated handoff harness. Existing installations may import their own legacy `.agent-control/` database; this data must stay private.

## Sharing the source

Share only source files selected by Git and keep `.gitignore` intact. Never force-add private state or upload an archive of the entire working folder. Ignored directories include `.cezar/`, `.agent-control/`, `.ai/cezar/`, `.tools/`, and provider account directories. Environment files, credential files, private keys, logs, and database files are also excluded; sanitized `.env.example` files may be committed.

Before each public push, inspect `git status --short` and `git diff --cached`, including every new file. Ignore rules do not remove files already tracked by Git. Do not share home-directory CLI login files, OAuth codes, project transcripts, or billing confirmations. Recipients run setup and sign in with their own accounts.

## License

The integration is MIT licensed; see [LICENSE](LICENSE). Cezar and installed CLI packages retain their own licenses and notices; see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
