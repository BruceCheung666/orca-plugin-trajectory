# Trajectory for Orca

[English](README.md) · [简体中文](README.zh-CN.md) · [繁體中文](README.zh-TW.md)

Review native chats from your current workspace in the [Orca](https://github.com/stablyai/orca) sidebar. Zoom in on a failed call, select the part of the timeline you want to measure and inspect the command and output. Follow subagents, check token and cache usage, and save a JSON or Markdown report.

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

Save the [sample session.v4.jsonl](examples/session.v4.jsonl) from this version of the plugin. Click **Import trajectory** in the top right of the panel and select the file. The sample shows how a test exposed a $6 shipping charge on an empty cart.

1. Click the red **1 issue** count above the chart to zoom to the failed `bash` call. Drag across the red bar, then click **Range stats**. The 3.44-second call includes 680 ms of approval and 2.76 seconds of tool execution.
2. Close the report. Click the red bar to compare `Expected: 0` with `Received: 6`. Select **Arguments** to check the command, `pnpm test cart.test.ts`.
3. Close the details, click **Fit all** and open the `bash` call in turn 2. The **Result** tab shows `8 passed`.

![Zooming to a failed test, measuring a range and checking the rerun](assets/demo.gif)

The preview pauses local chat reads. Click **Back to local** to resume. The example, screenshots and demo use synthetic data.

## Zoom and select a range

The small timeline above the tracks shows all loaded activity. Its outlined window shows where you are. Zooming changes the time scale. Selecting a range filters the entry list.

| Action | Mouse or trackpad | Keyboard with the chart focused |
| --- | --- | --- |
| Zoom | Scroll over the point to keep in view, or use the − and + buttons to zoom around the center. | `+` or `-` |
| Pan | Right-drag the chart, scroll horizontally or drag the window in the small timeline. Click outside that window to jump. | Focus the small timeline and use the arrows, `Home` or `End`. |
| Select | Drag left or right across any track. The selection snaps to nearby bar edges. Hold Option or Alt for free selection. Click **Zoom** to fit the selection. | Hold `Shift` and press an arrow key. |
| Clear the selection | Right-click the chart or click × beside **Range stats**. | `Esc` |
| Restore the loaded timeline and clear the selection | Click **Fit all**. | `0` |

The list includes entries whose markers overlap the range. A wait belongs to the reply or call that follows it. **Range stats** measures only the selected time across all loaded tracks, even when you filter the list or focus on one agent. Parallel work counts once. A range spanning a collapsed gap includes that gap in elapsed time and excludes it from active time. Without reliable timestamps you can zoom and select by event order, but time breakdowns for the selection are unavailable.

While you zoom or select, new entries wait so the timeline stays in place. Clear the range and use **Jump to latest** to see pending entries. **Stats** and exports still cover the full visible chat.

![A zoomed test failure and the time spent on approval and execution](assets/zoom.webp)

## Session statistics

Click **Stats** at the top of the sidebar. The example spans 16.7 seconds. One of three tool calls failed (33.3%). The two `bash` calls took 5.8 seconds in total, followed by `edit` at 630 ms.

The report includes all visible entries in the selected chat since the last context clear, even on earlier pages. Search, filters and range selection leave it unchanged. Click **Refresh statistics** for a fresh snapshot of a running chat. Offline reports cover supported events in the imported file.

- **Elapsed** spans the first to last recorded activity, including gaps. Overlapping time counts once.
- The **Tool calls** count includes subcalls. Separate result messages do not add calls. **Failure rate** divides failures by successes plus failures. Running, interrupted and unconfirmed calls are excluded from the rate. A dash indicates an unavailable value.
- **Tools by total time** lists up to ten tools by cumulative duration. Averages use only timed calls. Parallel and nested calls can add up to more than the elapsed time.

### Time breakdown

The six tracks show user input, model wait, assistant output, tools, approval and unclassified time. User messages and turn starts are points. A recorded question can also show how long it took to answer. Parallel calls share the tool track. Dotted lines mark collapsed gaps. Click **Gaps collapsed** to restore wall-clock spacing or **Collapse gaps** to skip them again. Only a confirmed interval between turns can collapse. The chart keeps the original timestamps, and the toggle leaves statistics and exports unchanged.

**Active time** equals elapsed time minus gaps between turns. Each share uses active time. In the example, 16.7 seconds include a 1.7-second gap. Of the remaining 15 seconds, 4.14 went to estimated model wait, 3.1 to assistant output, 5.75 to tools, 0.68 to approval and 1.33 remained unclassified. The tool ranking includes the approval in the original call duration.

- **Recorded** intervals come from tool durations, explicit prompt and decision times or timed text chunks in a DeepSeek Harness stream. The breakdown counts each millisecond once, giving recorded prompts priority over tools and output, followed by estimates.
- **Estimated** intervals carry `≈`. In native chats, wait runs from the turn start or the previous completion to the next reply or tool call. Assistant output uses the first and last journal updates. A tool with a recorded duration ends at its last update when available. An update window can estimate a missing duration. An automatic decision needs one matching call in the same turn. Explicit zero durations stay zero.
- **Unclassified** time lacks enough evidence. Wait may include processing, scheduling and network delays. When an imported request has no text timestamps, its estimated wait can include the entire reply. These logs cannot isolate model thinking or time to first token.

![The six tracks skip a gap between turns. The report separates recorded and estimated time.](assets/timing.webp)

### Tokens and cache

The sample's four requests used 10,253 tokens. They read 6,300 of 10,000 prompt tokens from cache, a **63% cache hit rate**. The denominator includes uncached input, cache reads and cache writes. Only requests with both a known read count and a known, nonzero prompt size contribute to the rate.

- **Orca chats** show the latest context occupancy and the latest recorded main-agent response separately. Each turn can retain just one response sample. A window size or percentage alone gives no measure of spending. Subagent counts stay on their own tracks.
- **Imported sessions** show recorded counts across requests, including retries. The final usage for an attempt takes precedence over its stream. Reasoning tokens are part of output. A fraction such as `3/4` means three of four requests supplied that value. Missing counts stay unknown.

![Token usage, cache hits, tool times and a masked authorization header](assets/statistics.webp)

## Read the timeline

| To see | What to do |
| --- | --- |
| Another chat | Use the dropdown to choose a recent chat in the focused workspace. The default is the most recently active chat, which may differ from the current tab. |
| When a step ran | Hover over a bar for its time and source. Click to open the entry. With the chart focused, use the arrow keys and Enter. |
| A long sequence | Click a turn heading to collapse it or the arrow beside a call to hide linked subcalls. Click the duration at the right of a heading for turn details. |
| Failed, interrupted or unconfirmed entries | Select **Issues** to filter the list. Click the red count above the chart to zoom to the next matching issue. |
| A command or call ID | Press `/` to search loaded names, previews, statuses and call IDs. With details open, use `↑` and `↓` to move between entries or `Esc` to close. |
| Earlier entries | Scroll up and click **Load earlier entries**. Automatic refresh pauses until you select **Jump to latest** or resume it. |

<details>
<summary>Light and dark screenshots</summary>

![Light timeline with failed test output](assets/timeline.webp)

![Dark panel showing command arguments and a passing rerun](assets/inspect.webp)

</details>

## Follow subagents

When the journal identifies a subagent, it gets a separate track for its runs, messages and tools. Click the track name to focus on it. Click again or use the × above the chart to clear the filter. Hover over the name for the task label, parent and latest reported token count when available.

Four agents fit on each page. The time scale stays fixed as you page through tracks. Resumed agents keep their track. The run bar shows the latest recorded interval. Background work stays with its owner, and nested tool calls alone do not create agents.

## Export a report

Click **Export trajectory** in the upper right. Choose **JSON** for structured data or **Markdown** for a readable report. The export covers the same entries as **Stats**, including unloaded pages. **Search, filters, zoom, range selection and collapsed turns do not restrict the export.**

The default report includes statistics, timings, relationships and masked previews of up to 180 characters each. Enable **Include message text, arguments and results** to add the available details within the panel’s display limits. Reports use numbered references in place of internal IDs. The JSON report is for analysis and cannot be imported as a session.

Both formats include the time breakdown. JSON keeps the original `timeMs` and `durationMs`, adds available `firstUpdateMs` and `lastUpdateMs`, and lists non-overlapping `intervals` with their phase and basis. In `stats.breakdown`, stage shares use active time and the idle share uses elapsed time.

Preview the first 2,000 characters, then click **Save as…** to choose a local file. If the chat changes while pages load, retry when it is idle. Native data collected for an export and the final file are each limited to 64 MiB. Try turning off details for a large chat.

**Check the entire file before sharing.** Even a short preview can include private text or paths. Masking can miss sensitive values. The saved file remains on disk until you remove it.

![Subagent tracks alongside a Markdown export preview](assets/analysis.webp)

## Permissions and data

| Orca permission | How Trajectory uses it |
| --- | --- |
| `trusted-worker` | Runs local code with your user account’s file access. The worker opens `agent-session-domain.db` read-only in the host’s data directory and sets SQLite’s `query_only`. |
| `workspace:read` | Allows access to workspace, project and terminal metadata. Trajectory calls `workspace.readContext` and `workspace.list` to identify the focused local workspace and listens for workspace changes. |

The plugin filters by workspace, execution host, chat, journal generation and the last context clear. It skips hidden entries, forgotten chats and separate reasoning records. It decompresses tool output when you open details or include them in an export. Orca’s save dialog handles file writes without giving the plugin the chosen path. It does not connect to the network, write to chats, execute logged commands or read attachment contents.

Trajectory replaces recognized API keys, tokens, passwords and private keys with `••••` in previews, details and exports. The worker masks native text and the panel processes imported files in memory. The originals stay unchanged. **Copy contents** copies the displayed text, including masks. If clipboard access is blocked, the panel selects the same text for manual copying. Pattern matching may miss credentials or hide ordinary text. Review screenshots and copied text before sharing.

## Compatibility and limits

- Native chats use Orca’s internal SQLite format, which can change between versions. If the log is unavailable, confirm that the workspace is local and has a native chat, then refresh. SSH workspaces and external terminal history are outside the plugin’s scope.
- The open panel refreshes about every two seconds. It lists up to 100 recent chats with visible messages and loads up to 120 entries per page. Timeline counts, search and filters use loaded entries. **Stats** and **Export trajectory** cover the full visible chat.
- If timestamps are missing, the chart uses event order. Unknown durations appear as `—`. Context usage comes from the latest record for each turn, with `≈` for estimates. The plugin cannot recover unrecorded first-token latency, billing data or missing output.
- Native details show up to 48,000 UTF-16 code units for arguments, 78,000 for results and 28,000 for code. The panel flags clipped, truncated or unavailable content.
- Offline preview accepts DeepSeek Harness `session.v4.jsonl` files up to 12 MiB and 40,000 lines. It pairs calls and results by call ID and skips unsupported events. Importing a file previews it without restoring or executing the session.

## Development

The plugin uses HTML, CSS and ES modules. No build or npm runtime dependencies are needed. With TypeScript installed, run `tsc -p .` after generating the Orca types to check the host tests, language catalogs, timeline model, export code and formatters. With a Node.js version that includes `node:sqlite` and Zstandard (for example, Node.js 24), run these checks from the plugin root.

```sh
orca plugin types . --json
orca plugin validate . --json
orca plugin inspect . --json
orca plugin test . --json
orca plugin check . --json
```

Run `node --test tests/*.test.mjs` for the journal, locale, import, subagent, usage, statistics, export and masking tests. To check the HTML panel, run `orca plugin dev load . --json`, try the example above and finish with `orca plugin dev unload . --json`.

- [Workspace and requests](src/worker.mjs) · [Read-only queries](src/journal.mjs) · [Native events](src/project.mjs)
- [Grouping and timeline](panel/model.mjs) · [Time analysis](shared/phases.mjs) · [Chart rendering](panel/plot.mjs) · [Viewport calculations](panel/viewport.mjs) · [Zoom and selection](panel/navigation.mjs) · [Offline import](panel/import.mjs) · [Panel interactions](panel/app.mjs)
- [Locale selection and translations](locales/index.mjs) · [UI labels and formatters](panel/i18n.mjs)
- [Session statistics](shared/stats.mjs) · [Token accounting](shared/usage.mjs) · [Credential masking](shared/redact.mjs)
- [Report formats](panel/export.mjs) · [Export dialog](panel/export-dialog.mjs)

## License

[MIT](LICENSE) © 2026 BruceCheung666
