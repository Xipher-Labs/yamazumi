# Yamazumi · Reference frontend

Open Yamazumi.html in your browser. From the home page, choose **Docs** or **View reports**. When the home page opens, the mountain turns into a chart by stage on its own. You can go back to the landscape with the control below it. The report uses plain bars without illustrations. It includes **Sources and schedule** to simulate choosing services and frequencies.

The prototype works offline and has no external dependencies. It uses fictional data. Local files you import are processed in the current tab.

To make changes, edit the sources and run the following commands from this folder with Node.js 22 or later.

```sh
node build.cjs
node test-ui.cjs
```

The first command rebuilds the HTML. The second checks the calculation rules behind the interface. [../docs/FRONTEND-HANDOFF.md](../docs/FRONTEND-HANDOFF.md) describes the proposal for the service, the documentation and the public repository. The assets folder holds the web version of the engraving and the font licenses. The high-resolution original stays out of the repository until its rights are confirmed.

## Data contract

Imports accept CSV (UTF-8) or a JSON list with one row per change:

```csv
id,date,repo,direct_usd,coordination_usd,tokens,minutes,status
pr-1,2025-10-02,core,5,1,22000,40,kept
```

`status` is `kept`, `discarded` or `pending`. Report frequencies are `week`, `fortnight`, `split-week`, `month`, `quarter` and `year`. A server can inject real data before the dashboard script runs with `window.yzSource = { rows, asOf, demo }`, where `rows` uses the same keys.
