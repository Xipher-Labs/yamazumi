// Interactive delivery report. Data arrives in window.yzExplore; `panelSvg` is shipped by
// src/explore-html.ts from src/timeline.ts, so this page and the PDF draw the same chart.
(() => {
  const $ = (s) => document.querySelector(s), NS = "http://www.w3.org/2000/svg";
  let D = window.yzExplore;
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const M = () => Object.fromEntries(D.metrics.map((m) => [m.key, m]));
  const fmt = (u, v) => (v == null ? "no data" : u === "usd" ? "$" + v.toLocaleString("en-US", { minimumFractionDigits: v < 100 ? 2 : 0, maximumFractionDigits: v < 100 ? 2 : 0 }) : u === "pct" ? (100 * v).toFixed(1) + "%" : u === "min" ? Math.round(v).toLocaleString("en-US") + " min" : u === "h" ? (v < 48 ? v.toFixed(1) + " h" : (v / 24).toFixed(1) + " days") : v.toFixed(1));
  const date = (d, o) => new Date(d + "T00:00:00Z").toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC", ...o });
  const lastDay = (p) => new Date(Date.parse(p.to) - 864e5).toISOString().slice(0, 10);
  const monthName = (p) => date(p.from, { month: "long", day: undefined, year: "numeric" });
  const span = (p) => (p.from === lastDay(p) ? date(p.from) : `${date(p.from)} to ${date(lastDay(p))}`);
  const name = (p) => (p.weeks ? monthName(p) + (p.partial ? ` (to ${date(lastDay(p))})` : "") : span(p));
  const periods = () => D.months.flatMap((m) => [m, ...m.weeks.map((w) => ({ ...w, month: m.from }))]);

  // View state lives in the address, so a view can be bookmarked; rules stay in this browser.
  const S = { metric: "mergedPerDay", a: "", b: "", q: "", tier: "", area: "", executor: "", status: "", pick: "", sort: "usd", ...Object.fromEntries(new URLSearchParams(location.hash.slice(1))) };
  const keep = () => history.replaceState(null, "", "#" + new URLSearchParams(Object.entries(S).filter(([, v]) => v)));
  const store = "yamazumi-rules:" + D.repo;
  let rules = { ...D.rules };
  try { rules = { ...rules, ...JSON.parse(localStorage.getItem(store) ?? "{}") }; } catch { /* storage blocked */ }
  const rule = (m) => (rules[m.key] == null || rules[m.key] === "" ? null : m.better === "up" ? { below: +rules[m.key] } : { above: +rules[m.key] });
  const breaks = (m, v) => { const r = rule(m); return !!r && v != null && (r.above != null ? v > r.above : v < r.below); };

  const tip = $("#tip");
  const show = (e, text) => { tip.textContent = text; tip.hidden = false; const w = tip.offsetWidth, h = tip.offsetHeight; tip.style.left = Math.max(8, Math.min(innerWidth - w - 8, e.clientX + 14)) + "px"; tip.style.top = (e.clientY + h + 24 > innerHeight ? e.clientY - h - 12 : e.clientY + 16) + "px"; };
  const hide = () => { tip.hidden = true; };

  /** Change between two values, in words: better, worse or about the same. */
  function delta(m, now, was) {
    if (now == null || was == null) return null;
    const pts = m.unit === "pct", d = pts ? 100 * (now - was) : was ? (100 * (now - was)) / was : 0;
    const same = Math.abs(d) < (pts ? 1 : 3);
    return { worse: !same && (m.better === "up") !== d > 0, text: same ? "about the same" : `${d > 0 ? "+" : "−"}${Math.abs(d).toFixed(0)}${pts ? " points" : "%"}, ${(m.better === "up") === d > 0 ? "better" : "worse"}` };
  }

  function bindPanel(el, m) {
    el.querySelectorAll(".hit").forEach((r) => {
      const mo = D.months.find((x) => x.from === r.dataset.month), w = mo.weeks.find((x) => x.from === r.dataset.week);
      r.addEventListener("pointermove", (e) => show(e, `${span(w)}${w.partial ? " (not finished)" : ""}\n${m.label}: ${fmt(m.unit, w.values[m.key])}${breaks(m, w.values[m.key]) ? " · breaks your rule" : ""}\n${monthName(mo)}: ${fmt(m.unit, mo.values[m.key])}\n${w.merged} merged in ${w.days} day${w.days === 1 ? "" : "s"} · agent data for ${w.coverage == null ? "no changes" : (100 * w.coverage).toFixed(0) + "%"}`));
      r.addEventListener("pointerleave", hide);
      r.addEventListener("click", () => { S.pick = S.pick === w.from ? "" : w.from; keep(); changes(); if (S.pick) $("#changes").scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" }); });
    });
  }

  function cards() {
    const [prev, now] = D.months.slice(-2).length === 2 ? D.months.slice(-2) : [null, D.months.at(-1)];
    $("#grid").innerHTML = D.metrics.map((m) => {
      const d = prev && delta(m, now.values[m.key], prev.values[m.key]);
      return `<section class="card"><h3><button data-m="${m.key}" title="See it larger">${esc(m.label)}</button></h3><div class="d">${d ? `vs ${monthName(prev)}: ${d.worse ? `<b>${d.text}</b>` : d.text}` : ""}</div>${panelSvg(m, D.months, { w: 360, h: 150, rule: rule(m) })}</section>`;
    }).join("");
    $("#grid").querySelectorAll(".card").forEach((c, i) => bindPanel(c, D.metrics[i]));
    $("#grid").querySelectorAll("button").forEach((b) => b.addEventListener("click", () => { S.metric = b.dataset.m; keep(); big(); $("#detail").scrollIntoView({ block: "start" }); }));
  }

  function big() {
    const m = M()[S.metric] ?? D.metrics[0];
    $("#metric").value = m.key; $("#about").textContent = `${m.about} ${m.better === "up" ? "Higher" : "Lower"} is better.`;
    const narrow = innerWidth < 640;
    $("#big").innerHTML = panelSvg(m, D.months, { w: narrow ? 360 : 1180, h: narrow ? 220 : 340, rule: rule(m) });
    bindPanel($("#big"), m);
    $("#bigtable").innerHTML = `<table><thead><tr><th>Period</th><th class="r">${esc(m.label)}</th><th class="r">Merged</th><th class="r">Agent data</th></tr></thead><tbody>${periods().map((p) => `<tr><td>${p.weeks ? `<b style="font-family:Mid;font-weight:400">${name(p)}</b>` : "&emsp;" + name(p)}</td><td class="r">${fmt(m.unit, p.values[m.key])}${breaks(m, p.values[m.key]) ? ' <span class="flag">breaks rule</span>' : ""}</td><td class="r">${p.merged}</td><td class="r">${p.coverage == null ? "–" : (100 * p.coverage).toFixed(0) + "%"}</td></tr>`).join("")}</tbody></table>`;
  }

  const id = (p) => (p.weeks ? "m" : "w") + p.from;
  function compare() {
    const ps = periods(), find = (k, d) => ps.find((p) => id(p) === k) ?? d;
    const a = find(S.a, D.months.at(-2) ?? ps[0]), b = find(S.b, D.months.at(-1));
    for (const [sel, cur] of [["#a", a], ["#b", b]]) $(sel).innerHTML = D.months.map((m) => `<optgroup label="${monthName(m)}">${[m, ...m.weeks].map((p) => `<option value="${id(p)}"${id(p) === id(cur) ? " selected" : ""}>${p.weeks ? monthName(p) : span(p)}</option>`).join("")}</optgroup>`).join("");
    shift(a, b);
    $("#cmp").innerHTML = `<table><thead><tr><th>Metric</th><th class="r">${name(a)}</th><th class="r">${name(b)}</th><th class="r">Change</th></tr></thead><tbody>${D.metrics.map((m) => { const d = delta(m, b.values[m.key], a.values[m.key]); return `<tr><td>${esc(m.label)}</td><td class="r">${fmt(m.unit, a.values[m.key])}</td><td class="r">${fmt(m.unit, b.values[m.key])}</td><td class="r${d?.worse ? " flag" : ""}">${d ? d.text : "–"}</td></tr>`; }).join("")}</tbody></table>`;
  }

  const wide = () => (innerWidth < 640 ? 360 : 1180);
  function shift(a, b) {
    const rows = D.metrics.map((m) => ({ label: m.label, was: a.values[m.key], now: b.values[m.key], better: m.better, wasText: fmt(m.unit, a.values[m.key]), nowText: fmt(m.unit, b.values[m.key]) })).filter((x) => x.was && x.now);
    $("#shift").innerHTML = shiftSvg(rows, { w: wide(), was: name(a), now: name(b) }) || "<p>These two periods have no measures in common.</p>";
  }
  function output() {
    const w = D.months.flatMap((m) => m.weeks).filter((x) => x.values.mergedPerDay && x.values.perMergedUsd != null && (x.coverage ?? 0) >= .6 && x.days >= 3);
    $("#path").innerHTML = pathSvg(w.map((x) => ({ label: date(x.from), x: x.values.mergedPerDay, y: x.values.perMergedUsd, partial: x.partial || x.days < 7 })), { w: wide(), h: innerWidth < 640 ? 300 : 440, x: "merged per day", y: "Agent spend per merged change" }) || "<p>Not enough weeks with agent data yet.</p>";
    const days = {}; for (const c of D.changes) if (c.status === "merged") days[c.date.slice(0, 10)] = (days[c.date.slice(0, 10)] ?? 0) + 1;
    const best = Object.entries(days).sort((x, y) => y[1] - x[1])[0];
    $("#callead").textContent = best ? `One square per day; darker means more merged. The busiest was ${date(best[0])}, with ${best[1]}. Select a day to see its week below.` : "Nothing merged yet.";
    $("#cal").innerHTML = calendarSvg(days, D.months[0].from, D.months.at(-1).to, { w: innerWidth < 640 ? 360 : 760, cell: 46, unit: "merged" });
    $("#cal").querySelectorAll(".day").forEach((r) => { const d = r.dataset.day; r.addEventListener("pointermove", (e) => show(e, `${date(d)}: ${days[d] ?? 0} merged`)); r.addEventListener("pointerleave", hide); r.addEventListener("click", () => { const p = D.months.flatMap((m) => m.weeks).find((x) => d >= x.from && d < x.to); if (p) { S.pick = p.from; keep(); changes(); $("#changes").scrollIntoView(); } }); });
  }
  function flow() {
    $("#flow").hidden = !D.flows.length; if (!D.flows.length) return;
    const sel = $("#flowm"), cur = D.flows.find((f) => f.from === sel.value) ?? D.flows.at(-1);
    sel.innerHTML = D.flows.map((f) => `<option value="${f.from}"${f === cur ? " selected" : ""}>${date(f.from, { month: "long", day: undefined, year: "numeric" })}</option>`).join("");
    $("#flowsvg").innerHTML = flowSvg(cur.flows, D.colors, { w: wide(), h: 340 });
  }

  const scale = (m) => (m.unit === "pct" ? 100 : 1);
  function rulesTable() {
    $("#rulebody").innerHTML = D.metrics.map((m) => `<tr><td>${esc(m.label)}</td><td>${m.better === "up" ? "at least" : "at most"} <input type="number" step="any" min="0" data-k="${m.key}" aria-label="Limit for ${esc(m.label)}" value="${rules[m.key] == null || rules[m.key] === "" ? "" : +(rules[m.key] * scale(m)).toFixed(4)}"> ${{ usd: "USD", pct: "%", h: "hours", min: "minutes", n: "" }[m.unit]}</td><td data-hits="${m.key}"></td></tr>`).join("");
    $("#rulebody").querySelectorAll("input").forEach((i) => i.addEventListener("input", () => {
      const m = M()[i.dataset.k]; rules[m.key] = i.value === "" ? "" : +i.value / scale(m);
      try { localStorage.setItem(store, JSON.stringify(rules)); } catch { /* storage blocked */ }
      hits(); cards(); big();
    }));
    hits();
  }
  function hits() {
    for (const m of D.metrics) {
      const weeks = D.months.flatMap((x) => x.weeks).filter((w) => w.values[m.key] != null), bad = weeks.filter((w) => breaks(m, w.values[m.key]));
      const cell = document.querySelector(`[data-hits="${m.key}"]`);
      cell.className = bad.length ? "flag" : "";
      cell.textContent = !rule(m) ? "No rule" : bad.length ? `${bad.length} of ${weeks.length} weeks break it; last: ${span(bad.at(-1))}` : `Met in all ${weeks.length} weeks`;
    }
  }
  function saveRules() {
    const out = { days: 7, rules: D.metrics.filter((m) => m.alert && rule(m)).map((m) => ({ metric: m.alert, ...rule(m) })) };
    const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([JSON.stringify(out, null, 2) + "\n"], { type: "application/json" })); a.download = "alerts.json"; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  function savings() {
    const hosts = (D.savingsHosts && D.savingsHosts.length ? D.savingsHosts : D.savings ? [D.savings] : []);
    const missing = D.missingSavingsHosts ?? [];
    $("#savings").hidden = !hosts.length && !missing.length; if (!hosts.length && !missing.length) return;
    const money = (v) => v == null ? "–" : "$" + Math.round(v).toLocaleString("en-US");
    $("#svhosts").innerHTML = `<thead><tr><th>Host</th><th class="r">Jobs</th><th class="r">Minutes</th><th class="r">Our cost</th><th class="r">GitHub, same size</th><th class="r">Margin</th></tr></thead><tbody>${hosts.map((h) => `<tr><td>${esc(h.host)}</td><td class="r">${Math.round(h.jobs).toLocaleString("en-US")}</td><td class="r">${Math.round(h.minutes).toLocaleString("en-US")}</td><td class="r">${money(h.ownUsd)}</td><td class="r">${money(h.sameSize)}</td><td class="r">${h.margin == null ? "unavailable" : "±" + money(h.margin)}</td></tr>`).join("")}</tbody>`;
    const miss = $("#svmissing");
    if (miss) { miss.hidden = !missing.length; miss.textContent = missing.length ? `No sampled jobs for ${missing.join(", ")}. A missing total is not zero.` : ""; }
    if (!hosts.length) return;
    const wrap = $("#svhostwrap"), sel = $("#svhost");
    if (wrap && sel) {
      wrap.hidden = hosts.length < 2;
      if (hosts.length > 1) {
        const cur = hosts.some((h) => h.host === sel.value) ? sel.value : hosts[0].host;
        sel.innerHTML = hosts.map((h) => `<option value="${esc(h.host)}"${h.host === cur ? " selected" : ""}>${esc(h.host)}</option>`).join("");
        sel.onchange = savings;
      }
    }
    const s = hosts.find((h) => sel && h.host === sel.value) ?? hosts[0];
    const n = (v) => Math.round(v).toLocaleString("en-US"), month = 365 / 12 / s.days, $$ = (v) => "$" + n(v);
    $("#svlead").textContent = `${esc(s.host)} · ${span(s)}: ${n(s.minutes)} runner minutes in ${n(s.jobs)} jobs, on one server of ${s.vcpus} vCPUs that costs ${$$(s.usdMonth)} a month.`;
    $("#svsum").textContent = `Our server cost ${$$(s.ownUsd)} in this period. On GitHub's Linux x64 runners with the same vCPUs the same jobs would have cost ${$$(s.sameSize)}, ${(s.sameSize / s.ownUsd).toFixed(0)} times as much: ${$$((s.sameSize - s.ownUsd) * month)} saved per month at this pace.`;
    $("#svblocks").innerHTML = blocksSvg([{ label: "Our server", v: s.ownUsd, note: $$(s.ownUsd) }, { label: "GitHub", v: s.sameSize, note: `${$$(s.sameSize)}, ${(s.sameSize / s.ownUsd).toFixed(0)}× as much` }], { w: wide() });
    const price = (v, d) => v == null ? "–" : "$" + v.toFixed(d), bill = { minute: "each job rounded up to a minute", second: "by the second" };
    const line = (name, ps, d, how, v) => `<tr><td>${esc(name)}</td>${ps.map((p) => `<td class="r">${price(p, d)}</td>`).join("")}<td>${how}</td><td class="r">${v == null ? "–" : $$(v)}</td><td class="r">${v == null ? "–" : (v / s.ownUsd).toFixed(0) + "×"}</td></tr>`;
    $("#svprov").innerHTML = `<thead><tr><th>Price per minute</th>${s.classes.map((c) => `<th class="r">${esc(c.key)}, ${c.vcpus} vCPU</th>`).join("")}<th>Billing</th><th class="r">Same jobs</th><th class="r">Against ours</th></tr></thead><tbody>${line("Our server, effective", s.classes.map((c) => c.usdPerMinEffective), 5, "fixed monthly price", s.ownUsd)}${line("GitHub", s.classes.map((c) => c.githubUsdPerMin), 3, bill.minute, s.sameSize)}${s.others.map((p) => line(p.name, p.usdPerMin, 3, bill[p.billing], p.usd)).join("")}</tbody>`;
    $("#svprovnote").textContent = `Linux x64 list prices read on ${s.pricesChecked}${s.pricesStale ? ", more than a quarter ago: review them" : ""}. ${s.others.filter((p) => p.note).map((p) => `${p.name}: ${p.note}`).join(" ")}`;
    $("#svgap").innerHTML = gapSvg(s.byDay.map((t) => ({ d: t.d, low: t.own, high: t.sameSize })), { w: wide(), h: 250, low: "our server", high: "GitHub" });
    $("#svrange").innerHTML = rangeSvg([{ name: "", rows: s.classes.map((c) => ({ label: c.key, note: `${c.vcpus} vCPU`, a: c.usdPerMinEffective * 1000, b: c.githubUsdPerMin * 1000 })) }], { w: wide() });
    $("#svrows").innerHTML = s.classes.map((c) => `<tr><td>${esc(c.key)}</td><td class="r">${c.runners}</td><td class="r">${c.vcpus} / ${c.memGb ?? "?"} GB</td><td class="r">${(100 * c.share).toFixed(1)}%</td><td class="r">${n(c.minutes)}</td><td class="r">${c.p50JobMin.toFixed(1)} / ${c.avgJobMin.toFixed(1)} min</td><td class="r">$${c.usdPerMinFull.toFixed(5)}</td><td class="r">$${c.usdPerMinEffective.toFixed(5)}</td><td class="r">$${c.githubUsdPerMin.toFixed(3)}</td></tr>`).join("");
    $("#svnote").textContent = `An estimate, not a bill. Jobs come from ${n(s.sampledRuns)} sampled runs (${s.margin == null ? "insufficient sample for margin" : `±${$$(s.margin)}, approximate 95%`}), priced at GitHub's list price with each job rounded up to a whole minute, and assumed to take as long there. Some ran on a larger runner than they asked for; at the size asked for, GitHub would charge ${$$(s.requested)}. Server administration is not included; GitHub's included usage is not deducted.${s.unsampledDays.length ? ` No job detail for ${s.unsampledDays.map((d) => date(d)).join(", ")}: estimated from the rest of the week.` : ""}`;
  }

  function capacity() {
    const hosts = D.capacityHosts ?? [];
    $("#capacity").hidden = !hosts.length; if (!hosts.length) return;
    const f1 = (v) => v == null ? "–" : Number(v).toFixed(1), pc = (v) => v == null ? "–" : (100 * v).toFixed(0) + "%";
    $("#caphosts").innerHTML = `<thead><tr><th>Host</th><th>Active</th><th class="r">Runners</th><th class="r">vCPUs</th><th class="r">Busy mean / P95 / peak</th><th class="r">Occupancy</th><th class="r">CPU demand</th><th>Verdict</th></tr></thead><tbody>${hosts.map((h) => `<tr><td>${esc(h.host)}</td><td>${esc(h.activeFrom)} to ${esc(h.activeTo)}</td><td class="r">${h.runnersDeclared ?? h.runnersObserved}</td><td class="r">${h.vcpus ?? "?"}</td><td class="r">${f1(h.busy.mean)} / ${f1(h.busy.p95)} / ${f1(h.busy.peak)}</td><td class="r">${pc(h.occupancyP95)}</td><td class="r">${pc(h.cpuDemandP95)}</td><td>${esc(h.verdict)}</td></tr>`).join("")}</tbody>`;
  }

  let open = null;
  function changes() {
    const w = periods().find((p) => !p.weeks && p.from === S.pick), q = S.q.toLowerCase();
    const xs = D.changes.filter((c) => (!w || (c.date >= w.from && c.date < w.to)) && ["tier", "area", "executor", "status"].every((k) => !S[k] || (c[k] ?? "none") === S[k]) && (!q || `#${c.n ?? ""} ${c.title ?? ""}`.toLowerCase().includes(q)));
    for (const k of ["tier", "area", "executor", "status"]) {
      const vs = [...new Set(D.changes.map((c) => c[k] ?? "none"))].sort();
      $("#f-" + k).innerHTML = `<option value="">All</option>` + vs.map((v) => `<option${v === S[k] ? " selected" : ""}>${esc(v)}</option>`).join("");
      $("#f-" + k).closest("label").hidden = vs.length < 2;
    }
    $("#q").value = S.q; $("#q").hidden = D.anonymous;
    const cost = xs.map((c) => c.usd).filter((v) => v > 0).sort((a, b) => a - b), at = (p) => cost[Math.floor((cost.length - 1) * p)];
    $("#count").textContent = `${xs.length.toLocaleString("en-US")} changes${w ? ` from ${span(w)}` : ""}${cost.length ? `. Agent cost: P50 ${fmt("usd", at(.5))}, P90 ${fmt("usd", at(.9))}, total ${fmt("usd", cost.reduce((a, v) => a + v, 0))}` : ""}.`;
    $("#clear").hidden = !["pick", "q", "tier", "area", "executor", "status"].some((k) => S[k]);
    scatter(xs, w);
    const key = { usd: (c) => -c.usd, date: (c) => -Date.parse(c.date), ci: (c) => -c.ci, lines: (c) => -c.lines }[S.sort] ?? ((c) => -c.usd);
    const top = [...xs].sort((a, b) => key(a) - key(b)).slice(0, 20);
    $("#rows").innerHTML = top.map((c, i) => `<tr class="pick" tabindex="0" data-i="${i}" aria-expanded="false"><td>${D.anonymous ? `Change ${i + 1}` : `#${c.n} ${esc(c.title ?? "")}`}</td><td class="hide">${esc(c.area ?? "–")}</td><td class="r hide">${date(c.date)}</td><td class="r hide">${c.lines.toLocaleString("en-US")}</td><td class="r hide">${c.ci}</td><td class="r">${c.usd > 0 ? fmt("usd", c.usd) : "no data"}</td></tr>`).join("") || `<tr><td colspan="6">No changes match these filters.</td></tr>`;
    $("#more").textContent = xs.length > 20 ? `Showing the first 20 of ${xs.length.toLocaleString("en-US")}. Narrow the filters to see others.` : "";
    $("#rows").querySelectorAll("tr.pick").forEach((tr) => {
      const go = () => {
        const was = open === tr; document.querySelector("tr.more")?.remove(); open?.setAttribute("aria-expanded", "false"); open = null;
        if (was) return;
        const c = top[+tr.dataset.i]; tr.setAttribute("aria-expanded", "true"); open = tr;
        tr.insertAdjacentHTML("afterend", `<tr class="more"><td colspan="6">${[`${fmt("usd", c.direct)} on the change itself and ${fmt("usd", c.usd - c.direct)} of shared coordination`, `${c.hours < 48 ? c.hours.toFixed(1) + " hours" : (c.hours / 24).toFixed(1) + " days"} from opening to close`, `Review tier ${c.tier ?? "not set"}`, `Executor ${c.executor ?? "not set"}`, c.why ? "Why it cost this: " + c.why : ""].filter(Boolean).map(esc).join(". ")}${D.anonymous ? "" : `. <a href="https://github.com/${esc(D.repo)}/pull/${c.n}" rel="noreferrer">Open on GitHub</a>`}</td></tr>`);
      };
      tr.addEventListener("click", go); tr.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); go(); } });
    });
  }

  function scatter(xs, w) {
    const narrow = innerWidth < 640, W = narrow ? 360 : 1180, H = narrow ? 230 : 300, L = 48, B = H - 24, pts = xs.filter((c) => c.usd > 0);
    if (!pts.length) { $("#scatter").innerHTML = ""; return; }
    const from = Date.parse(w?.from ?? D.months[0].from), to = Date.parse(w?.to ?? D.months.at(-1).to), lo = Math.log10(Math.max(.01, Math.min(...pts.map((c) => c.usd)))), hi = Math.log10(Math.max(...pts.map((c) => c.usd)) * 1.15);
    const y = (v) => B - ((B - 10) * (Math.log10(Math.max(.01, v)) - lo)) / Math.max(.1, hi - lo);
    // Same-day changes are spread over the day so they do not stack in one column.
    const x = (c, i) => L + ((W - L - 8) * (Date.parse(c.date) + (((i * 7919) % 97) / 97) * 864e5 - from)) / (to - from);
    const ticks = [.01, .1, 1, 10, 100, 1000, 10000].filter((v) => Math.log10(v) >= lo && Math.log10(v) <= hi);
    const xt = w ? [w.from, new Date(to - 864e5).toISOString().slice(0, 10)] : D.months.map((m) => m.from);
    $("#scatter").innerHTML = `<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="Agent cost of each change by date, logarithmic scale">${ticks.map((v) => `<line x1="${L}" x2="${W}" y1="${y(v)}" y2="${y(v)}" stroke="#D9D8D0"/><text x="${L - 8}" y="${y(v) + 4}" text-anchor="end" class="lbl">$${v}</text>`).join("")}${xt.map((d) => { const px = L + ((W - L - 8) * (Date.parse(d) - from)) / (to - from); return `<text x="${px}" y="${H - 4}" class="lbl">${date(d)}</text>`; }).join("")}${pts.map((c, i) => `<circle cx="${x(c, i).toFixed(1)}" cy="${y(c.usd).toFixed(1)}" r="4" fill="${c.status === "closed" ? "#ED4824" : "#151B46"}" fill-opacity=".45" data-i="${i}"/>`).join("")}</svg>`;
    $("#scatter svg").addEventListener("pointermove", (e) => { const c = e.target.dataset?.i && pts[+e.target.dataset.i]; if (c) show(e, `${D.anonymous ? "One change" : `#${c.n} ${c.title ?? ""}`}\n${date(c.date)} · ${fmt("usd", c.usd)}\n${c.status === "closed" ? "Closed or reverted" : "Merged"} · ${c.ci} CI runs`); else hide(); });
    $("#scatter svg").addEventListener("pointerleave", hide);
    if (!D.anonymous) $("#scatter svg").addEventListener("click", (e) => { const c = e.target.dataset?.i && pts[+e.target.dataset.i]; if (c) { S.q = "#" + c.n; keep(); changes(); } });
  }

  function draw() {
    const f = D.months[0], l = D.months.at(-1);
    $("#title").textContent = D.title; $("#range").textContent = `${date(f.from, { year: "numeric" })} to ${date(lastDay(l), { year: "numeric" })}. Costs are API list prices, not a subscription bill.${D.demo ? " Synthetic demo data." : ""}`;
    $("#metric").innerHTML = D.metrics.map((m) => `<option value="${m.key}">${esc(m.label)}</option>`).join("");
    cards(); big(); compare(); output(); flow(); savings(); capacity(); rulesTable(); changes();
  }
  $("#metric").addEventListener("change", (e) => { S.metric = e.target.value; keep(); big(); });
  $("#a").addEventListener("change", (e) => { S.a = e.target.value; keep(); compare(); });
  $("#b").addEventListener("change", (e) => { S.b = e.target.value; keep(); compare(); });
  for (const k of ["tier", "area", "executor", "status"]) $("#f-" + k).addEventListener("change", (e) => { S[k] = e.target.value; keep(); changes(); });
  $("#q").addEventListener("input", (e) => { S.q = e.target.value; keep(); changes(); });
  $("#clear").addEventListener("click", () => { for (const k of ["pick", "q", "tier", "area", "executor", "status"]) S[k] = ""; keep(); changes(); });
  document.querySelectorAll("[data-sort]").forEach((b) => b.addEventListener("click", () => { S.sort = b.dataset.sort; keep(); changes(); }));
  $("#flowm").addEventListener("change", flow);
  $("#save").addEventListener("click", saveRules);
  $("#reset").addEventListener("click", () => { rules = { ...D.rules }; try { localStorage.removeItem(store); } catch { /* storage blocked */ } rulesTable(); cards(); big(); });
  let t; addEventListener("resize", () => { clearTimeout(t); t = setTimeout(() => { big(); compare(); output(); flow(); savings(); changes(); }, 150); });
  addEventListener("scroll", hide, { passive: true });
  draw();

  // Live only when the local server sent this page: it says when the ledger changed, and the
  // page redraws with your view, filters and rules kept.
  const st = $("#status"), clock = () => new Date(D.generated).toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
  st.textContent = `Data from ${clock()}`;
  if (D.live && window.EventSource) {
    const es = new EventSource("/events");
    es.onopen = () => { st.textContent = `Live · data from ${clock()}`; };
    es.onerror = () => { st.textContent = `Not connected · data from ${clock()}`; };
    es.addEventListener("ledger", async () => {
      st.textContent = "New data, updating…";
      try { const r = await fetch("/explore.json"); if (!r.ok) throw 0; D = await r.json(); const y = scrollY; draw(); scrollTo(0, y); st.textContent = `Live · updated ${clock()}`; }
      catch { st.textContent = `Could not update · data from ${clock()}`; }
    });
  }
})();
