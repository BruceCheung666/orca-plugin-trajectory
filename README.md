# Trajectory for Orca

[English](README.md) · [简体中文](README.zh-CN.md) · [繁體中文](README.zh-TW.md)

Review native chats from your current workspace in the [Orca](https://github.com/stablyai/orca) sidebar. Select a red marker on the timeline to see which tool failed, what it ran, how long it took and what it returned.

This Orca plugin is modeled on the Trajectory feature in [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness).

![Trajectory showing a failed test, a file edit and a successful rerun](assets/cover.webp)

## Languages

The panel follows Orca’s interface language. It supports English, Simplified Chinese and Traditional Chinese, with English as the fallback. If you change the language in Orca while the panel is open, close and reopen it if the old labels remain.

Dates and durations use the selected language. The timeline uses a 24-hour clock in your local time zone. Chats, tool names, arguments and results stay in their original language. The plugin listing, **Trajectory** sidebar label, screenshots and demo use English.

## Install from GitHub

Use **Orca desktop 1.4.313 or newer** and turn on plugins in Settings. In Orca’s terminal, install from this repository’s `main` branch.

```sh
orca plugin install BruceCheung666/orca-plugin-trajectory@main --json
```

On first install, expect `approval_required`. Verify the repository and review [permissions and data](#permissions-and-data). To approve, run the command returned in `error.data.command` on your machine. It includes a fingerprint for that installation.

Open a local workspace and click **Trajectory** in the right sidebar, or run the following command.

```sh
orca plugin open brucecheung666.agent-trajectory --panel agent-trajectory --json
```

<details>
<summary>Update, disable or uninstall</summary>

GitHub installs use `brucecheung666.agent-trajectory`. A local folder uses `local.agent-trajectory`. If you see two panels, run `orca plugin list --json` to check their sources before disabling one.

```sh
# Update from main
orca plugin update brucecheung666.agent-trajectory --json

# Disable
orca plugin disable brucecheung666.agent-trajectory --json

# Uninstall
orca plugin uninstall brucecheung666.agent-trajectory --json
```

</details>

## Try the example

Save the [sample session.v4.jsonl](https://raw.githubusercontent.com/BruceCheung666/orca-plugin-trajectory/main/examples/session.v4.jsonl). Click **Import trajectory** in the top right of the panel and select the file. The sample shows how a test exposed a $6 shipping charge on an empty cart.

1. Select **Issues** and open the failed `bash` call. Compare `Expected: 0` with `Received: 6`.
2. Select **Arguments** to check the command, `pnpm test cart.test.ts`.
3. Close the details, select **All** and open the `bash` call in turn 2. The **Result** tab shows `8 passed`.

![Filtering a failed call, checking its arguments and verifying the rerun](assets/demo.gif)

The preview pauses local chat reads. Click **Back to local** to resume. The example, screenshots and demo use synthetic data.

## Session statistics

Click **Stats** at the top of the sidebar. The example spans 16.7 seconds. One of three tool calls failed (33.3%). The two `bash` calls took 5.8 seconds in total, followed by `edit` at 630 ms.

The report includes all visible entries in the selected chat since the last context clear, even on earlier pages. Search and filters leave it unchanged. Click **Refresh statistics** for a fresh snapshot of a running chat. Offline reports cover supported events in the imported file.

- **Elapsed** spans the first to last recorded activity, including gaps. Overlapping time counts once.
- The **Tool calls** count includes subcalls. Separate result messages do not add calls. **Failure rate** divides failures by successes plus failures. Running, interrupted and unconfirmed calls are excluded from the rate. A dash indicates an unavailable value.
- **Tools by total time** lists up to ten tools by cumulative duration. Averages use only timed calls. Parallel and nested calls can add up to more than the elapsed time.

![Tool times and a masked authorization header](assets/statistics.webp)

## Read the timeline

| To see | What to do |
| --- | --- |
| Another chat | Use the dropdown to choose a recent chat in the focused workspace. The default is the most recently active chat, which may differ from the current tab. |
| When a step ran | Hover over a marker to see the time. Click to jump to its entry. The three tracks cover input and status, assistant messages, and tools and file changes. |
| A long sequence | Click a turn heading to collapse it or the arrow beside a call to hide linked subcalls. Click the duration at the right of a heading for turn details. |
| Failed, interrupted or unconfirmed entries | Select **Issues**. The timeline keeps its full time scale. |
| A command or call ID | Press `/` to search loaded names, previews, statuses and call IDs. With details open, use `↑` and `↓` to move between entries or `Esc` to close. |
| Earlier entries | Scroll up and click **Load earlier entries**. Automatic refresh pauses until you select **Jump to latest** or resume it. |

<details>
<summary>Light and dark screenshots</summary>

![Light timeline with failed test output](assets/timeline.webp)

![Dark panel showing command arguments and a passing rerun](assets/inspect.webp)

</details>

## Permissions and data

| Orca permission | How Trajectory uses it |
| --- | --- |
| `trusted-worker` | Runs local code with your user account’s file access. The worker opens `agent-session-domain.db` read-only in the host’s data directory and sets SQLite’s `query_only`. |
| `workspace:read` | Allows access to workspace, project and terminal metadata. Trajectory calls `workspace.readContext` and `workspace.list` to identify the focused local workspace and listens for workspace changes. |

The plugin filters by workspace, execution host, chat, journal generation and the last context clear. It skips hidden entries, forgotten chats and separate reasoning records. It decompresses tool output when you open the corresponding details. It does not connect to the network, write to chats, execute logged commands or read attachment contents.

Trajectory replaces recognized API keys, tokens, passwords and private keys with `••••` in previews and details. The worker masks native text and the panel processes imported files in memory. The originals stay unchanged. **Copy contents** copies the displayed text, including masks. If clipboard access is blocked, the panel selects the same text for manual copying. Pattern matching may miss credentials or hide ordinary text. Review screenshots and copied text before sharing.

## Compatibility and limits

- Native chats use Orca’s internal SQLite format, which can change between versions. If the log is unavailable, confirm that the workspace is local and has a native chat, then refresh. SSH workspaces and external terminal history are outside the plugin’s scope.
- The open panel refreshes about every two seconds. It lists up to 100 recent chats with visible messages and loads up to 120 entries per page. Timeline counts, search and filters use loaded entries. **Stats** covers the full visible chat.
- If timestamps are missing, the chart uses event order. Unknown durations appear as `—`. Context usage comes from the latest record for each turn, with `≈` for estimates. The plugin cannot recover unrecorded first-token latency, billing data or missing output.
- Native details show up to 48,000 UTF-16 code units for arguments, 78,000 for results and 28,000 for code. The panel flags clipped, truncated or unavailable content.
- Offline preview accepts DeepSeek Harness `session.v4.jsonl` files up to 12 MiB and 40,000 lines. It pairs calls and results by call ID and skips unsupported events. Importing a file previews it without restoring or executing the session.

## Development

The plugin uses HTML, CSS and ES modules. No build or npm runtime dependencies are needed. With TypeScript installed, run `tsc -p .` after generating the Orca types to check the host tests, language catalogs, timeline model and formatters. With a Node.js version that includes `node:sqlite` and Zstandard (for example, Node.js 24), run these checks from the plugin root.

```sh
orca plugin types . --json
orca plugin validate . --json
orca plugin inspect . --json
orca plugin test . --json
orca plugin check . --json
```

Run `node --test tests/*.test.mjs` for the journal, locale, import, statistics and masking tests. To check the HTML panel, run `orca plugin dev load . --json`, try the example above and finish with `orca plugin dev unload . --json`.

- [Workspace and requests](src/worker.mjs) · [Read-only queries](src/journal.mjs) · [Native events](src/project.mjs)
- [Grouping and timeline](panel/model.mjs) · [Offline import](panel/import.mjs) · [Panel interactions](panel/app.mjs)
- [Locale selection and translations](locales/index.mjs) · [UI labels and formatters](panel/i18n.mjs)
- [Session statistics](shared/stats.mjs) · [Credential masking](shared/redact.mjs)

## License

[MIT](LICENSE) © 2026 BruceCheung666
