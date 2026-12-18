# Automation: Claude review / auto-fix / QA and e-mail alerts

What runs automatically in this repository, what the owner has to configure, what it
costs and what it is allowed to do. Workflow files: `.github/workflows/claude*.yml` and
`alert-email.yml`; alert script: `.github/scripts/send_alert.py`; project guidance Claude
reads on every run: `CLAUDE.md`. (How code reaches the tablets — CI, EAS Update, EAS
Build — is described in `README.md` and `BUILD.md`.)

> **Nothing here is active until these files are on `main`.** GitHub only fires
> `workflow_run` and `schedule` triggers for workflow files on the default branch, and
> the Claude GitHub App refuses to run a Claude workflow whose file differs from the
> default branch's copy (so a PR that edits a `claude*.yml` skips that workflow for
> that PR). Merging the PR that adds these files is the activation step.

## 1. Trigger → action

| When | Workflow | What happens |
|---|---|---|
| PR opened / pushed to / marked ready / reopened (not draft, not from a fork, not from a bot) | `Claude Review` | Claude reads the diff and posts **inline comments** (data-loss risks in the offline path, bugs, security, missing tests) plus one short summary comment that also says whether the change is OTA-safe or needs a new APK. Read-only. |
| Someone with write access writes `@claude …` in an issue, PR comment or review | `Claude` | Claude answers; if asked to change code it commits to the PR's branch or to a new `claude/…` branch and gives a link. It does not open or merge PRs. |
| `CI` fails on a **PR branch** of this repo | `Claude Auto-fix CI` | Claude reads the failed job logs, fixes the code on a new branch `claude-auto-fix-ci-<branch>-<run id>`, opens a **fix PR against the PR's branch**, and a comment with the link is posted on the original PR. If it cannot fix it, it comments why. |
| `CI` fails on **`main`** | `Claude Auto-fix CI` **and** `Alert e-mail` | Fix PR against `main` (never a direct push) **plus** everything in the next row. |
| `CI`, `EAS Update`, `EAS Build` or `Claude QA` ends in failure / timeout on `main` — or `EAS Build` fails for a pushed release tag `v*` | `Alert e-mail` | **E-mail** (workflow, branch, commit SHA + message + author, failed jobs and steps, log excerpt, run URL) → **`incident` issue** opened (or commented if one is already open for that workflow) → **Claude triage** posts a root-cause analysis on the issue and, when the cause is in this repo's code (and it is not a `CI` failure — those belong to auto-fix), opens a fix PR. |
| The same workflow succeeds on `main` (or on a release tag) after a failure | `Alert e-mail` | **"Recovered" e-mail**, the incident issue is commented and closed. |
| Every night (08:47 UTC) or *Run workflow* | `Claude QA` | Baseline (typecheck, lint, `npm test`) → Claude hunts for bugs and untested edge cases in the outbox / sync / payload-building / migration logic with the Node test runner, writes tests → findings go to **one open `claude-qa` issue** (a comment is added to the existing one), test additions go to a **PR from `claude/qa-<date>`**. |
| *Run workflow* on `Alert e-mail` | `Alert e-mail` → `test-mail` | Runs the alert script's unit tests and sends (or with `dry_run` prints) a **test e-mail** — use it to verify the SMTP secrets. |

Nothing in this table ever merges a PR, pushes to `main`, publishes an OTA update,
starts an APK build, or edits `.github/workflows/**`. (A merged fix does reach the
tablets through the normal path: CI green on `main` → `EAS Update`, behind the
`production` environment's approval — its required reviewers are mandatory, see
`docs/PRODUCTION_CHECKLIST.md` §2.1.)

### Details worth knowing

- **Alert throttling.** While a workflow keeps failing at the *same commit* (re-runs,
  the nightly QA) only the first failure sends a mail and writes to the issue; a reminder follows every `ALERT_REMINDER_HOURS`
  (default 6). A failure at a *new* commit always notifies. Recovery always notifies.
- **One incident issue per workflow.** It is found by the `incident` label plus a hidden
  marker in the issue body. Closing it by hand is fine; the next failure opens a new one.
- **Claude triage runs once per incident** (when the issue is created), not on every
  repeat, and never for `Claude QA` failures. On top of that at most
  `CLAUDE_TRIAGE_MAX_PER_DAY` (default 3) triage runs per 24 h across all incidents; when
  the cap is reached the triage job skips with a warning — mail and issue are unaffected.
- **Ordering of alerts.** The mail/issue job runs one at a time per monitored workflow
  (so two failures cannot both open an incident issue) and takes well under a minute;
  the triage job has its own queue and never delays it. GitHub keeps at most one job
  *waiting* per queue: if three runs of the same workflow finish within that minute, the
  middle one's alert is dropped — the newest state (failed / recovered) still wins.
- **Release tags.** `EAS Build` runs on pushed tags `v<version>`, not on `main`; a failed
  release build is alerted like a failure on `main` (the script verifies that the tag
  really exists and points at the built commit). Manual preview builds from other
  branches are not alerted.
- **A rejected/expired approval** of the `production` environment makes `EAS Update` /
  `EAS Build` end as a failure and therefore sends an alert. That is intended.
- **No-op runs** (`EAS Update` is triggered by every finished CI run and skips itself
  for PRs) are ignored: a run without a single successful job is neither failure nor
  recovery. An OTA guard that says "native change — needs a new build" is a green run
  and sends nothing. An OTA guard that **breaks** (cannot compute or compare the
  fingerprints) fails the `EAS Update` run and is alerted like any other failure.
- **A Claude QA session that does not finish** (out of turns, API error) does not fail
  the `Claude QA` run and sends no alert: the run stays green with a warning annotation
  ("Claude QA incomplete" / "no report"). Setup failures (install, branch preparation)
  and a QA branch that touches `.github/**` still fail the run and alert.
- **Auto-fix attempt limits.** One open auto-fix PR per branch; at most
  `CLAUDE_AUTOFIX_MAX_PER_DAY` (default 3) per branch per 24 h; only the first attempt
  of a CI run (a manual "Re-run failed jobs" does not trigger another fix); only while
  the failing commit is still the tip of its branch. Only PRs from branches of this
  repository count towards these limits (and towards "is a QA PR already open") — a
  fork PR from a look-alike branch name cannot block the automation. CI runs of Claude's own branches
  (`claude-auto-fix-ci-*`, `claude/*`), of Dependabot and of any bot are never auto-fixed.
- **CI on fix PRs.** A fix PR opened by the Claude GitHub App gets a normal CI run
  (this repo's CI runs for every pull request). If that CI run fails, it is *not*
  auto-fixed again — a human looks at it.
- **What Claude cannot verify.** Only what runs in Node: typecheck, lint, `npm test`,
  the secret guard. Expo steps of CI (`expo-doctor`, `expo export`), EAS, and anything
  on a device are out of its reach; it says so instead of guessing.

## 2. What the owner must configure

Everything is optional in the sense that a missing piece makes the affected job skip
with a notice (never a red X) — except the Claude GitHub App, see below.

### 2.1 Secrets (Settings → Secrets and variables → Actions → *Repository secrets*)

| Secret | Needed for | Value |
|---|---|---|
| `ANTHROPIC_API_KEY` | all Claude workflows | API key from console.anthropic.com. Recommended for a shared/organisation repo: usage is billed to the API account and can be capped there. |
| `CLAUDE_CODE_OAUTH_TOKEN` | alternative to the API key | Output of `claude setup-token` (bills a Claude subscription instead). Set **one** of the two; if both are set the action receives both. |
| `SMTP_HOST` | e-mail alerts | SMTP server, e.g. `smtp.gmail.com` or `email-smtp.us-east-1.amazonaws.com` |
| `SMTP_PORT` | e-mail alerts | `587` (STARTTLS, default when empty) or `465` (implicit TLS). Unencrypted SMTP is not supported. |
| `SMTP_USERNAME` | e-mail alerts | SMTP login (leave unset only for a relay that needs no login) |
| `SMTP_PASSWORD` | e-mail alerts | SMTP password / app password. Use a credential that can only send mail. |
| `ALERT_EMAIL_FROM` | e-mail alerts | Sender, e.g. `Captura Pronatura <alertas@example.org>` (must be allowed by the SMTP server) |
| `ALERT_EMAIL_TO` | e-mail alerts | One or more recipients, comma-separated |

Without the SMTP secrets the alert job logs a `::warning::` and still opens the
incident issue (which then says that no mail was sent). If the secrets are set but
delivery fails (wrong password, blocked port), the `Alert e-mail` run turns red and
the incident issue is still written.

These must be **repository** secrets, not environment secrets: the jobs that use them
do not run in an environment. `EXPO_TOKEN` is the opposite case: it **must** be a secret
of the `production` environment and must **not** exist as a repository secret
(`docs/PRODUCTION_CHECKLIST.md` §2.1) — otherwise every job listed here, and any
workflow file pushed to a branch, could read the token that publishes to the tablets. The same alert secrets can be reused in both repositories
(as organisation secrets limited to these two repos, if you prefer).

### 2.2 Variables (same page → *Variables* → Repository variables)

| Variable | Default | Effect |
|---|---|---|
| `CLAUDE_MODEL` | `claude-sonnet-5-5` | Model for all Claude jobs. Cheaper: `claude-haiku-5-5`. Stronger: `claude-opus-5-5`, `claude-fable-5-2`. |
| `CLAUDE_REVIEW_MODEL` | = `CLAUDE_MODEL` | Model for PR review only (the most frequent job). |
| `CLAUDE_QA_MODEL` | = `CLAUDE_MODEL` | Model for the nightly QA only (the longest job). |
| `CLAUDE_AUTOMATION_DISABLED` | *(unset)* | `true` = kill switch: every Claude job is skipped. E-mail alerts keep working. |
| `CLAUDE_QA_DISABLED` | *(unset)* | `true` = no nightly QA. |
| `CLAUDE_AUTOFIX_MAX_PER_DAY` | `3` | Ceiling of auto-fix PRs per branch per 24 h. `0` disables auto-fix. |
| `CLAUDE_TRIAGE_MAX_PER_DAY` | `3` | Ceiling of Claude incident-triage runs per 24 h (all incidents together). `0` disables triage; alerts and incident issues are unaffected. |
| `CLAUDE_GITHUB_AUTH` | *(unset)* | Unset = Claude acts as the **Claude GitHub App** (recommended). `workflow-token` = use the workflow's `GITHUB_TOKEN` instead (no App needed, but see 2.3). |
| `ALERT_REMINDER_HOURS` | `6` | Reminder interval while a workflow keeps failing at the same commit. |
| `ALERT_ON_PR_FAILURES` | *(unset)* | `true` = also e-mail failures of monitored workflows on non-default branches of this repo (mail only, no issue). GitHub already notifies the PR author, so this is off by default. |

### 2.3 Claude GitHub App

Install **https://github.com/apps/claude** on this repository (organisation owner →
*Only select repositories* → this repo). Why the App and not the workflow token:

- GitHub does **not** start workflows for events caused by the built-in `GITHUB_TOKEN`.
  A fix PR opened with it would never get a CI run. PRs opened by the App do.
- The App token is short-lived, scoped to this repository (contents, pull requests,
  issues) and **cannot change workflow files**.

The workflows that use it (`Claude`, `Claude Auto-fix CI`, `Claude QA`, the triage job)
need `id-token: write` to obtain that token; it is already declared. **If the App is not
installed and `CLAUDE_GITHUB_AUTH` is unset, those jobs fail** at "Could not fetch an OIDC
token / app token". Either install the App, or set `CLAUDE_GITHUB_AUTH=workflow-token`
and accept that (a) fix/QA PRs get no CI run until you close and reopen them, and
(b) Settings → Actions → General → *Allow GitHub Actions to create and approve pull
requests* must be enabled, otherwise the PR is replaced by a compare link.

`Claude Review` always uses the workflow token (read-only reviewer, least privilege);
its comments appear as `github-actions[bot]` and it needs no App.

### 2.4 Labels

| Label | Created by | Meaning |
|---|---|---|
| `incident` | `Alert e-mail` (automatically, idempotent) | A monitored workflow is failing on `main`. |
| `claude-qa` | `Claude QA` (automatically, idempotent) | The QA findings issue. |
| `skip-claude-review` | you, optional | Put it on a PR to stop automatic reviews of that PR. |

### 2.5 Environments, branch protection, other settings

- No GitHub environment is needed for any workflow in this document.
- **Mandatory, not optional** (`docs/PRODUCTION_CHECKLIST.md` §2.1 has the click path):
  a ruleset on `main` (pull request + the CI check required) with an **empty bypass
  list**, a tag ruleset on `v*`, required reviewers on the `production` environment,
  and `EXPO_TOKEN` stored only as a secret of that environment. A change merged to
  `main` is published over the air to every tablet once CI is green, and a `v*` tag
  starts a release build — so nothing that the automation holds (the Claude GitHub App
  token, the workflow token) may be able to push to `main`, create a `v*` tag or read
  `EXPO_TOKEN`. **Do not add the Claude GitHub App to any bypass list.**
- GitHub **disables scheduled workflows after 60 days without repository activity**
  (it e-mails a warning first). `Claude QA` then stops silently — re-enable it in the
  Actions tab.
- Watch the repository (or at least *Issues*) to also get GitHub's own notifications
  for `incident` and `claude-qa` issues.

### 2.6 First-time check list

1. Merge these files to `main`. Add the secrets/variables, install the App.
2. Actions → **Alert e-mail** → *Run workflow* with `dry_run` ticked (prints the test
   mail), then again unticked (sends it). Check the inbox and the spam folder.
3. Open a small PR → a `Claude Review` comment should appear within a few minutes.
4. Comment `@claude what does this PR change?` on it.
5. Actions → **Claude QA** → *Run workflow* (optionally with a focus).

## 3. What is *not* monitored here

There is no server to probe: the app runs on the tablets and talks to Supabase. The
uptime probe of the admin console lives in the `catalog-review-app` repository
(`Uptime` workflow + the Route 53 health check in its `infra/monitoring.tf`). Crashes
on a tablet are stored locally on the device (header **ⓘ** → *Ver errores*, see
`README.md`); nothing is uploaded, so no workflow can alert on them. GitHub's cron is
best-effort — the nightly QA can start late or occasionally be skipped.

## 4. Cost controls

Claude usage is billed per token to the configured key; every run is bounded:

| Job | Model variable | `--max-turns` | Job timeout | Frequency |
|---|---|---|---|---|
| Review | `CLAUDE_REVIEW_MODEL` | 30 | 20 min | every push to an open, non-draft PR |
| `@claude` | `CLAUDE_MODEL` | 40 | 30 min | on demand |
| Auto-fix | `CLAUDE_MODEL` | 40 | 30 min | per failed CI run, capped (see above) |
| Incident triage | `CLAUDE_MODEL` | 40 | 30 min | once per new incident, at most `CLAUDE_TRIAGE_MAX_PER_DAY` per 24 h |
| QA | `CLAUDE_QA_MODEL` | 80 | 60 min | nightly |

- Biggest levers: the model variables; `CLAUDE_QA_DISABLED=true` or a rarer cron in
  `claude-qa.yml`; draft PRs (not reviewed) and the `skip-claude-review` label;
  `CLAUDE_AUTOFIX_MAX_PER_DAY`, `CLAUDE_TRIAGE_MAX_PER_DAY`.
- A new push to a PR cancels the review still running for the previous push.
- **Set a spend limit / usage alert** for the API key's workspace in the Anthropic
  Console. That is the only hard ceiling.
- **Turn everything off:** `CLAUDE_AUTOMATION_DISABLED=true`, or remove the
  `ANTHROPIC_API_KEY` secret (jobs then skip with a notice), or disable individual
  workflows in the Actions tab.
- GitHub Actions minutes are free for public repositories. `Alert e-mail` uses no paid
  service. EAS build/update quotas are not touched by any workflow in this document.

## 5. Security model

This is a **public** repository; the design assumes hostile PRs, issues and comments.

- **Who can trigger Claude:** only accounts with write access. The action checks the
  actor (and, for `workflow_run`, the actor of the upstream run) and stops otherwise;
  `allowed_non_write_users` and `allowed_bots` are deliberately not set. A stranger
  writing `@claude` produces a failed `Claude` run and nothing else.
- **Forks:** fork PRs receive no secrets from GitHub, `Claude Review` skips them, the
  action skips them (`allow_fork_prs` stays `false`), and the `workflow_run` workflows
  check `head_repository == this repository` before doing anything. No workflow uses
  `pull_request_target`. Fork code is never checked out in a job that has secrets.
- **`workflow_run` jobs** (`Alert e-mail`, auto-fix, triage) run with this repo's
  secrets. `Alert e-mail` only ever checks out the default branch. Auto-fix checks out
  the failing commit of a **same-repo** branch and runs its tests — exactly like the
  official example, this means *everyone with write access to this repository can run
  code in that job*. Keep write access limited to trusted people.
- **What Claude may run:** every job passes an explicit tool allow-list
  (`--permission-mode default` / `acceptEdits`, not the action's default auto mode):
  file reads/edits in the checkout, `npm ci`, `npm test`, `npm run typecheck`,
  `npm run lint`, single test files with the Node test runner, the secret guard,
  read-only `git` commands, `git add`/`commit`, `git push origin <the one branch
  created for this run>` and `gh pr create --head <that branch>`. The jobs that can
  push (auto-fix, triage, QA) have **no** `gh issue view` / `gh pr view` / `gh pr list`
  and can read exactly one workflow run (`gh run view <id of the failed run>`, a run of
  this repository): text written by outsiders (issues, PR threads, fork CI logs) cannot
  be pulled into a session that holds write tools. What they need is fetched by a
  workflow step into `.claude-run/`. No blanket `Bash`, no web access, no
  `gh pr merge`. The review job has no edit tools and no test execution at all.
- **Dependency lifecycle scripts never run next to credentials:** every job that holds
  `id-token: write`, the Claude key or `EXPO_TOKEN` installs with
  `npm ci --ignore-scripts` (typecheck, lint, the tests and the Expo bundler work
  without them). The Anthropic key / OAuth token is passed only to the Claude action's
  step (`with:`), never as a job-level environment variable.
- **What Claude can reach:** the Anthropic key and a GitHub token — nothing else. No
  `EXPO_TOKEN`, no SMTP password, no real Supabase URL or key are present in any Claude
  job; `EXPO_PUBLIC_SUPABASE_*` are the same dummy values CI uses, so nothing can reach
  a real backend, publish an update or start a build.
- **Prompt injection:** PR text, issue text, commit messages, code comments and CI
  logs are untrusted. Every prompt says so; only numeric ids and workflow-computed
  values are interpolated into prompts; nothing from `github.event.*` is interpolated
  into a shell script (everything goes through `env:`). Remaining risk: allowing
  `npm test` means Claude can execute JavaScript it wrote; a successful injection could
  therefore misuse the two credentials above for the duration of the run. That is why
  those credentials are narrow (repo-scoped, short-lived App token; API key with a
  spend limit) and why no other secret is ever passed.
- **Never `main`, never workflows, never merge:** pushes are limited to the run's own
  new branch by the allow-list; the App token cannot modify workflow files; a
  post-step re-checks every pushed branch through the API and **deletes it and fails
  the run** if it touches `.github/workflows/**` (QA: anything under `.github/`).
  Claude has no merge tool and every PR text says "needs human review". Remember what
  a merge means in this repo: a merged JS change is published over the air once CI is
  green — review Claude's PRs as carefully as anyone else's.
- **Loops:** bot-authored PRs are not reviewed; CI failures of Claude's branches and of
  bot-started runs are not auto-fixed; incident issues are created with the workflow
  token (which cannot trigger other workflows) and triaged once; `Alert e-mail` does
  not monitor itself.
- **E-mail path:** `send_alert.py` is about 800 lines of standard-library Python
  (`smtplib`, `email`, `urllib`) with unit tests (`.github/scripts/test_send_alert.py`,
  `python3 -m unittest discover -s .github/scripts -p "test_*.py"` — they are not part
  of this repo's Node CI; the `test-mail` job runs them, and so can you locally). SMTP credentials
  are read from the environment of one step only, connections are TLS-only, the
  password is never printed, and the GitHub token is never sent to the log-storage
  host that job logs are downloaded from. Commit messages and log text are data: they
  are fenced in the issue and plain text in the mail. Throttle markers are only trusted
  when written by `github-actions[bot]`.
- **Logs are public.** `show_full_output` stays off; do not turn on Actions debug
  logging (`ACTIONS_STEP_DEBUG`) on this repository — it makes the Claude action print
  full tool output.
- **Supply chain:** only `actions/*` (major tag) and `anthropics/claude-code-action@v1`
  are used. `@v1` is a moving tag maintained by Anthropic; pin it to a commit SHA if
  you prefer reproducibility over automatic security fixes.

## 6. Troubleshooting

| Symptom | Cause / fix |
|---|---|
| Claude job is green but did nothing; log shows a `::notice::` | No `ANTHROPIC_API_KEY` / `CLAUDE_CODE_OAUTH_TOKEN`, or `CLAUDE_AUTOMATION_DISABLED=true`. |
| Claude step fails with an OIDC / app-token error | Claude GitHub App not installed on this repo (2.3). |
| "Action skipped due to workflow validation" | The PR changes that workflow file; it works again after merge. |
| Claude says a command was denied | It is not in the job's `--allowedTools` list (by design). Add a narrow rule in the workflow if it is really needed. |
| `Claude QA` is green with a warning "Claude QA incomplete" / "no report" | The Claude session ended early (out of turns, API error). One-off: ignore. Every night: the key, the Claude GitHub App (2.3) or the model variable is wrong — open the step log. |
| `EAS Update` is red at "Compare native fingerprints" | The OTA guard itself failed (not a native change): see the step log; usually the install of the baseline tag or `@expo/fingerprint`. Nothing was published. |
| Incident issue has no "🤖 Claude triage" comment | Daily cap reached (`CLAUDE_TRIAGE_MAX_PER_DAY`), no key configured, or the failure was started by a bot — the triage job's log says which. |
| No alert mail, incident issue says "NOT sent — SMTP secrets are not configured" | Add the SMTP secrets (2.1), then run the `Alert e-mail` test. |
| `Alert e-mail` run is red at "Send e-mail" | SMTP rejected the login/sender or the port is blocked; the log shows the server's reply. |
| Fix PR has no CI run | It was opened by the workflow token (close + reopen it). |
| No `Claude QA` runs any more | Scheduled workflows were disabled after 60 days of inactivity — re-enable in the Actions tab. |
| Alert mails stopped although the workflow still fails | Throttling: next reminder after `ALERT_REMINDER_HOURS`. |
