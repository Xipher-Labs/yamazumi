// Charts shared by the PDF report and the interactive one. Every function here is self-contained on
// purpose: the interactive page receives them with toString(), so a body cannot use anything
// declared outside it. Text uses the classes .lbl and .val that both pages define.

export type Flow = { from: string; to: string; v: number };
/** Money from where it was spent (left) to how it ended (right). Ribbon height is dollars. */
export function flowSvg(flows: Flow[], colors: Record<string, string>, o: { w?: number; h?: number } = {}): string {
  const W = o.w ?? 960, H = o.h ?? 300, narrow = W < 500, L = narrow ? 96 : 210, R = narrow ? 136 : 250, bar = 14, gap = 16, top = 6;
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");
  const usd = (v: number) => "$" + Math.round(v).toLocaleString("en-US");
  const fs = flows.filter((f) => f.v > 0), total = fs.reduce((a, f) => a + f.v, 0);
  if (!total) return "";
  const names = (k: "from" | "to") => [...new Set(fs.map((f) => f[k]))], sum = (k: "from" | "to", n: string) => fs.reduce((a, f) => a + (f[k] === n ? f.v : 0), 0);
  const side = (k: "from" | "to") => {
    const ns = names(k), scale = (H - top * 2 - gap * (Math.max(names("from").length, names("to").length) - 1)) / total, used = ns.reduce((a, n) => a + sum(k, n) * scale, 0) + gap * (ns.length - 1);
    let y = (H - used) / 2;
    return new Map(ns.map((n) => { const h = sum(k, n) * scale, e = { y, h, at: y, scale }; y += h + gap; return [n, e]; }));
  };
  const a = side("from"), b = side("to"), x0 = L + bar, x1 = W - R - bar, mid = (x0 + x1) / 2;
  let svg = "";
  for (const t of b.keys()) for (const f of fs.filter((x) => x.to === t)) {
    const s = a.get(f.from)!, d = b.get(f.to)!, h = f.v * s.scale;
    svg += `<path d="M${x0} ${s.at.toFixed(1)}C${mid} ${s.at.toFixed(1)} ${mid} ${d.at.toFixed(1)} ${x1} ${d.at.toFixed(1)}V${(d.at + h).toFixed(1)}C${mid} ${(d.at + h).toFixed(1)} ${mid} ${(s.at + h).toFixed(1)} ${x0} ${(s.at + h).toFixed(1)}Z" fill="${colors[f.to] ?? "#A9ACC6"}" fill-opacity=".28"><title>${esc(f.from)} to ${esc(f.to)}: ${usd(f.v)}</title></path>`;
    s.at += h; d.at += h;
  }
  const label = (n: string, v: number, y: number, x: number, anchor: string) => `<text x="${x}" y="${(y - 3).toFixed(1)}" text-anchor="${anchor}" class="val">${esc(n)}</text><text x="${x}" y="${(y + 13).toFixed(1)}" text-anchor="${anchor}" class="lbl">${usd(v)} · ${((100 * v) / total).toFixed(v / total < 0.1 ? 1 : 0)}%</text>`;
  // Labels of thin neighbours are pushed apart so they never overlap.
  const place = (m: Map<string, { y: number; h: number }>) => { let last = -99; const out = [...m].map(([n, e]) => { const y = Math.max(e.y + e.h / 2, last + 33); last = y; return [n, y] as [string, number]; }); const over = Math.max(0, (out.at(-1)?.[1] ?? 0) + 16 - H); for (let i = out.length - 1, cap = H - 16; over && i >= 0; i--, cap -= 33) out[i][1] = Math.min(out[i][1], cap); return out; };
  for (const [n, e] of a) svg += `<rect x="${L}" y="${e.y.toFixed(1)}" width="${bar}" height="${Math.max(1, e.h).toFixed(1)}" fill="#151B46"/>`;
  for (const [n, e] of b) svg += `<rect x="${x1}" y="${e.y.toFixed(1)}" width="${bar}" height="${Math.max(1, e.h).toFixed(1)}" fill="${colors[n] ?? "#A9ACC6"}"/>`;
  for (const [n, y] of place(a)) svg += label(n, sum("from", n), y, L - 10, "end");
  for (const [n, y] of place(b)) svg += label(n, sum("to", n), y, W - R + 10, "start");
  return `<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="Agent spend by origin and by how it ended">${svg}</svg>`;
}

export type PathPoint = { label: string; x: number; y: number; partial?: boolean };
/** One point per week joined in order: right is more merged, down is cheaper. */
export function pathSvg(points: PathPoint[], o: { w?: number; h?: number; x: string; y: string }): string {
  if (points.length < 2) return "";
  const W = o.w ?? 960, H = o.h ?? 380, L = 52, B = H - 44, T = 26, Rt = 40;
  const step = (m: number) => { const p = 10 ** Math.floor(Math.log10(m / 4)); return [1, 2, 5, 10].map((k) => k * p).find((s) => m / s <= 5)!; };
  const mx = Math.max(...points.map((p) => p.x)) * 1.06, my = Math.max(...points.map((p) => p.y)) * 1.1, sx = step(mx), sy = step(my);
  const x = (v: number) => L + ((W - L - Rt) * v) / mx, y = (v: number) => B - ((B - T) * v) / my;
  let svg = "";
  for (let v = 0; v <= my; v += sy) svg += `<line x1="${L}" x2="${W - Rt}" y1="${y(v).toFixed(1)}" y2="${y(v).toFixed(1)}" stroke="#D9D8D0"/><text x="${L - 8}" y="${(y(v) + 4).toFixed(1)}" text-anchor="end" class="lbl">$${v}</text>`;
  for (let v = 0; v <= mx; v += sx) svg += `<text x="${x(v).toFixed(1)}" y="${B + 18}" text-anchor="middle" class="lbl">${v}</text>`;
  svg += `<text x="${W - Rt}" y="${H - 6}" text-anchor="end" class="lbl">${o.x} →</text><text x="0" y="12" class="lbl">${o.y}</text>`;
  const P = points.map((p) => ({ ...p, px: x(p.x), py: y(p.y) }));
  P.slice(1).forEach((p, i) => { const q = P[i]; svg += `<line x1="${q.px.toFixed(1)}" y1="${q.py.toFixed(1)}" x2="${p.px.toFixed(1)}" y2="${p.py.toFixed(1)}" stroke="#151B46" stroke-width="2" stroke-opacity="${(0.25 + (0.6 * (i + 1)) / P.length).toFixed(2)}"/>`; });
  const boxes = P.map((p) => [p.px - 8, p.py - 8, p.px + 8, p.py + 8]);
  const hit = (a: number[]) => boxes.reduce((n, b) => n + (a[0] < b[2] && a[2] > b[0] && a[1] < b[3] && a[3] > b[1] ? 1 : 0), 0);
  const crosses = (a: number[]) => P.slice(1).reduce((n, p, i) => { for (let t = 0; t <= 1; t += 0.04) { const u = P[i].px + (p.px - P[i].px) * t, v = P[i].py + (p.py - P[i].py) * t; if (u > a[0] && u < a[2] && v > a[1] && v < a[3]) return n + 1; } return n; }, 0);
  P.forEach((p, i) => {
    const end = i === P.length - 1, w = p.label.length * 6.8;
    const spots: [number, number, string][] = [[12, 4, "start"], [-12, 4, "end"], [0, -13, "middle"], [0, 22, "middle"], [10, -10, "start"], [10, 18, "start"], [-10, -10, "end"], [-10, 18, "end"]];
    const best = spots.map(([dx, dy, a]) => { const l = p.px + dx - (a === "end" ? w : a === "middle" ? w / 2 : 0), box = [l, p.py + dy - 11, l + w, p.py + dy + 3]; return { dx, dy, a, box, bad: 3 * hit(box) + crosses(box) + (l < L || l + w > W || box[3] > B ? 9 : 0) }; }).sort((q, r) => q.bad - r.bad)[0];
    boxes.push(best.box);
    svg += `<circle cx="${p.px.toFixed(1)}" cy="${p.py.toFixed(1)}" r="${end ? 7 : 5}" fill="${p.partial ? "#FAF9F4" : end ? "#ED4824" : "#151B46"}" stroke="${end ? "#ED4824" : p.partial ? "#151B46" : "#FAF9F4"}" stroke-width="2"><title>${p.label}: ${p.x.toFixed(1)}, $${p.y.toFixed(2)}</title></circle><text x="${(p.px + best.dx).toFixed(1)}" y="${(p.py + best.dy).toFixed(1)}" text-anchor="${best.a}" class="${end || !i ? "val" : "lbl"}" stroke="#FAF9F4" stroke-width="4" stroke-linejoin="round" paint-order="stroke">${p.label}</text>`;
  });
  return `<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="${o.y} against ${o.x}, week by week">${svg}</svg>`;
}

/** One square per day, darker when more happened. `days` is YYYY-MM-DD -> count; `to` is exclusive. */
export function calendarSvg(days: Record<string, number>, from: string, to: string, o: { w?: number; cell?: number; unit: string }): string {
  const W = o.w ?? 960, a = Date.parse(from), b = Date.parse(to), mon = (t: number) => t - ((new Date(t).getUTCDay() + 6) % 7) * 864e5, start = mon(a), cols = Math.floor((mon(b - 864e5) - start) / (7 * 864e5)) + 1;
  const L = 36, gap = 4, cell = Math.min(o.cell ?? 38, (W - L) / cols - gap), top = 22, max = Math.max(...Object.values(days), 1), iso = (t: number) => new Date(t).toISOString().slice(0, 10);
  const ramp = ["#ECEBE4", "#C9CBDC", "#9599BC", "#5A6090", "#151B46"], tone = (v: number) => ramp[v ? Math.min(4, 1 + Math.floor((3.999 * v) / max)) : 0];
  let svg = "", month = "";
  for (let t = a; t < b; t += 864e5) {
    const d = iso(t), v = days[d] ?? 0, c = Math.floor((t - start) / (7 * 864e5)), r = (new Date(t).getUTCDay() + 6) % 7, x = L + c * (cell + gap), y = top + r * (cell + gap);
    if (d.slice(0, 7) !== month && (r === 0 || !month)) { month = d.slice(0, 7); svg += `<text x="${x.toFixed(1)}" y="13" class="lbl">${new Date(t).toLocaleDateString("en-US", { month: "short", timeZone: "UTC" })}</text>`; }
    svg += `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${cell.toFixed(1)}" height="${cell.toFixed(1)}" rx="3" fill="${tone(v)}" class="day" data-day="${d}"><title>${d}: ${v} ${o.unit}</title></rect>`;
    if (cell >= 24 && v) svg += `<text x="${(x + cell / 2).toFixed(1)}" y="${(y + cell / 2 + 4).toFixed(1)}" text-anchor="middle" class="lbl" style="font-size:11px;pointer-events:none;fill:${v / max > 0.5 ? "#FAF9F4" : "#151B46"}">${v}</text>`;
  }
  ["Mon", "", "Wed", "", "Fri", "", "Sun"].forEach((n, r) => { if (n) svg += `<text x="0" y="${(top + r * (cell + gap) + cell / 2 + 4).toFixed(1)}" class="lbl">${n}</text>`; });
  const H = top + 7 * (cell + gap);
  return `<svg viewBox="0 0 ${W} ${H.toFixed(0)}" width="${W}" height="${H.toFixed(0)}" role="img" aria-label="${o.unit} per day">${svg}</svg>`;
}

/** A hundred squares, one per percent. */
export function waffleSvg(parts: { label: string; v: number; c: string }[], o: { cell?: number; rows?: number } = {}): string {
  const total = parts.reduce((a, p) => a + p.v, 0), cell = o.cell ?? 20, gap = 3, rows = o.rows ?? 10, cols = 100 / rows;
  if (!total) return "";
  // Largest remainders, so the squares always add up to 100.
  const raw = parts.map((p) => (100 * p.v) / total), n = raw.map(Math.floor), order = raw.map((v, i) => [v - n[i], i]).sort((a, b) => b[0] - a[0]);
  for (let k = 0, left = 100 - n.reduce((a, v) => a + v, 0); k < left; k++) n[order[k][1]]++;
  let i = 0, svg = "";
  parts.forEach((p, k) => { for (let j = 0; j < n[k]; j++, i++) svg += `<rect x="${Math.floor(i / rows) * (cell + gap)}" y="${(i % rows) * (cell + gap)}" width="${cell}" height="${cell}" rx="2" fill="${p.c}"><title>${p.label}: ${raw[k].toFixed(1)}%</title></rect>`; });
  const W = cols * (cell + gap) - gap, H = rows * (cell + gap) - gap;
  return `<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="${parts.map((p, k) => `${p.label} ${n[k]}%`).join(", ")}">${svg}</svg>`;
}

/** How many times one amount fits in others, as countable blocks. The first row is the unit. */
export function blocksSvg(rows: { label: string; v: number; note: string }[], o: { w?: number } = {}): string {
  const W = o.w ?? 960, narrow = W < 500, L = narrow ? 0 : 250, unit = rows[0].v, most = Math.max(...rows.map((r) => r.v / unit)), cell = most > 120 ? 9 : narrow ? 13 : 17, gap = 3, per = Math.floor((W - L) / (cell + gap));
  let y = 0, svg = "";
  for (const [k, r] of rows.entries()) {
    const n = r.v / unit, lines = Math.ceil(n / per - 1e-9), y0 = y + (narrow ? 38 : 0);
    svg += narrow ? `<text x="0" y="${y + 13}" class="val">${r.label}</text><text x="0" y="${y + 29}" class="lbl">${r.note}</text>` : `<text x="0" y="${y + 13}" class="val">${r.label}</text><text x="0" y="${y + 29}" class="lbl">${r.note}</text>`;
    for (let i = 0; i < Math.ceil(n - 1e-9); i++) svg += `<rect x="${L + (i % per) * (cell + gap)}" y="${y0 + Math.floor(i / per) * (cell + gap)}" width="${(cell * Math.min(1, n - i)).toFixed(1)}" height="${cell}" rx="${n - i < 0.3 ? 0 : 2}" fill="${k ? "#151B46" : "#ED4824"}"/>`;
    y = Math.max(y0 + lines * (cell + gap), y + 34) + 14;
  }
  return `<svg viewBox="0 0 ${W} ${y - 14}" width="${W}" height="${y - 14}" role="img" aria-label="${rows.map((r) => `${r.label}: ${r.note}`).join("; ")}">${svg}</svg>`;
}

/** Two running totals and the distance between them. */
export function gapSvg(days: { d: string; low: number; high: number }[], o: { w?: number; h?: number; low: string; high: string }): string {
  if (days.length < 2) return "";
  const W = o.w ?? 960, H = o.h ?? 230, L = 50, narrow = W < 500, R = narrow ? 14 : 180, B = H - 26, T = 24, usd = (v: number) => "$" + Math.round(v).toLocaleString("en-US");
  let a = 0, b = 0; const pts = [{ low: 0, high: 0 }, ...days.map((p) => ({ low: (a += p.low), high: (b += p.high) }))];
  const x = (i: number) => L + ((W - L - R) * i) / (pts.length - 1), y = (v: number) => B - ((B - T) * v) / Math.max(b, a, 1), line = (k: "low" | "high") => pts.map((p, i) => `${x(i).toFixed(1)},${y(p[k]).toFixed(1)}`);
  const date = (d: string) => new Date(d + "T00:00:00Z").toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
  let svg = `<polygon points="${[...line("high"), ...line("low").reverse()].join(" ")}" fill="#151B46" fill-opacity=".1"/>`;
  for (const f of [0, 0.5, 1]) svg += `<line x1="${L}" x2="${W - R}" y1="${y(b * f).toFixed(1)}" y2="${y(b * f).toFixed(1)}" stroke="#D9D8D0"/><text x="${L - 8}" y="${(y(b * f) + 4).toFixed(1)}" text-anchor="end" class="lbl">${usd(b * f)}</text>`;
  svg += `<polyline points="${line("high").join(" ")}" fill="none" stroke="#151B46" stroke-width="2.5"/><polyline points="${line("low").join(" ")}" fill="none" stroke="#ED4824" stroke-width="2.5"/>`;
  const every = Math.ceil(days.length / (narrow ? 4 : 10));
  days.forEach((p, i) => { if (i % every === 0) svg += `<text x="${x(i + 1).toFixed(1)}" y="${H - 6}" text-anchor="middle" class="lbl">${date(p.d)}</text>`; });
  const end = (v: number, name: string) => narrow ? `<text x="${W - R}" y="${(y(v) - 8).toFixed(1)}" text-anchor="end" class="val">${name} ${usd(v)}</text>` : ((t) => `<text x="${W - R + 10}" y="${(t - 1).toFixed(1)}" class="val">${usd(v)}</text><text x="${W - R + 10}" y="${(t + 14).toFixed(1)}" class="lbl">${name}</text>`)(Math.min(y(v), B - 14));
  return `<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="${o.high} ${usd(b)}, ${o.low} ${usd(a)}, added up day by day">${svg}${end(b, o.high)}${end(a, o.low)}</svg>`;
}

/** A line from one value to another per row, on a logarithmic dollar axis. */
export function rangeSvg(groups: { name: string; rows: { label: string; note?: string; a: number; b: number }[] }[], o: { w?: number; aColor?: string; bColor?: string } = {}): string {
  const esc = (t: string) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;");
  const W = o.w ?? 960, narrow = W < 500, L = narrow ? 104 : 200, R = 64, rowH = 26, head = groups.some((g) => g.name) ? 24 : 4;
  const xs = groups.flatMap((g) => g.rows.flatMap((r) => [r.a, r.b])).filter((v) => v > 0);
  if (!xs.length) return "";
  const lo = Math.log10(Math.min(...xs) / 1.25), hi = Math.log10(Math.max(...xs) * 1.15), x = (v: number) => L + ((W - L - R) * (Math.log10(Math.max(v, 10 ** lo)) - lo)) / (hi - lo), usd = (v: number) => "$" + (v < 10 ? v.toFixed(2) : v.toFixed(v < 100 ? 1 : 0));
  const H = groups.reduce((a, g) => a + head + g.rows.length * rowH, 0) + 24;
  let y = 0, svg = "";
  for (const t of [0.01, 0.1, 1, 10, 100, 1000]) if (Math.log10(t) >= lo && Math.log10(t) <= hi) svg += `<line x1="${x(t).toFixed(1)}" x2="${x(t).toFixed(1)}" y1="0" y2="${H - 20}" stroke="#D9D8D0"/><text x="${x(t).toFixed(1)}" y="${H - 5}" text-anchor="middle" class="lbl">$${t}</text>`;
  for (const g of groups) {
    if (g.name) svg += `<text x="0" y="${y + 16}" class="val">${esc(g.name)}</text>`;
    y += head;
    for (const r of g.rows) {
      const c = y + rowH / 2, a = x(r.a), b = x(r.b), close = b - a < 52;
      svg += `<text x="0" y="${c + 4}" class="lbl">${esc(r.label)}${r.note && !narrow ? ` <tspan fill-opacity=".7">${esc(r.note)}</tspan>` : ""}</text><line x1="${a.toFixed(1)}" x2="${b.toFixed(1)}" y1="${c}" y2="${c}" stroke="#A9ACC6" stroke-width="3"/><circle cx="${a.toFixed(1)}" cy="${c}" r="5.5" fill="${o.aColor ?? "#ED4824"}"/><circle cx="${b.toFixed(1)}" cy="${c}" r="5.5" fill="${o.bColor ?? "#151B46"}"/><text x="${(a - 10).toFixed(1)}" y="${c + 4}" text-anchor="end" class="lbl" stroke="#FAF9F4" stroke-width="4" paint-order="stroke">${close && a - 10 - 40 < L ? "" : usd(r.a)}</text><text x="${(b + 10).toFixed(1)}" y="${c + 4}" class="val">${usd(r.b)}</text>`;
      y += rowH;
    }
  }
  return `<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="${groups.flatMap((g) => g.rows.map((r) => `${esc(r.label)} ${usd(r.a)} to ${usd(r.b)}`)).join("; ")}">${svg}</svg>`;
}

export type ShiftRow = { label: string; was: number; now: number; better: "up" | "down"; wasText: string; nowText: string };
/** How far each metric moved between two periods. Right of the centre is better, left is worse. */
export function shiftSvg(rows: ShiftRow[], o: { w?: number; was: string; now: string }): string {
  const W = o.w ?? 960, narrow = W < 500, L = narrow ? 0 : 230, R = narrow ? 0 : 190, rowH = narrow ? 64 : 34, top = 26, mid = narrow ? W / 2 : (L + W - R) / 2, half = (narrow ? W : W - R - L) / 2 - 64;
  const ok = rows.filter((r) => r.was > 0 && r.now > 0), gain = (r: ShiftRow) => Math.log2(r.now / r.was) * (r.better === "up" ? 1 : -1);
  if (!ok.length) return "";
  const max = Math.max(1, ...ok.map((r) => Math.abs(gain(r)))), H = top + ok.length * rowH;
  let svg = `<text x="${mid - 10}" y="13" text-anchor="end" class="lbl">← worse</text><text x="${mid + 10}" y="13" class="lbl">better →</text>${narrow ? "" : `<text x="${W}" y="13" text-anchor="end" class="lbl">${o.was} → ${o.now}</text>`}`;
  ok.sort((a, b) => gain(b) - gain(a)).forEach((r, i) => {
    const g = gain(r), len = Math.max(1.5, (half * Math.abs(g)) / max), y = top + i * rowH + (narrow ? 22 : 7), f = r.now / r.was, same = Math.abs(f - 1) < 0.03;
    const text = same ? "about the same" : f >= 2 ? `${f.toFixed(1)}×` : `${f > 1 ? "+" : "−"}${Math.abs(100 * (f - 1)).toFixed(0)}%`;
    svg += `<text x="0" y="${narrow ? y - 7 : y + 16}" class="val" stroke="#FAF9F4" stroke-width="4" paint-order="stroke">${r.label}</text><rect x="${(g >= 0 ? mid : mid - len).toFixed(1)}" y="${y}" width="${len.toFixed(1)}" height="22" rx="2" fill="${same ? "#A9ACC6" : g >= 0 ? "#151B46" : "#ED4824"}"/><text x="${(g >= 0 ? mid + len + 8 : mid - len - 8).toFixed(1)}" y="${y + 16}" text-anchor="${g >= 0 ? "start" : "end"}" class="val">${text}</text><text x="${W}" y="${narrow ? y - 7 : y + 16}" text-anchor="end" class="lbl">${r.wasText} → ${r.nowText}</text>`;
  });
  return `<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="Change from ${o.was} to ${o.now}"><line x1="${mid}" x2="${mid}" y1="${top - 6}" y2="${H}" stroke="#8A8FB0"/>${svg}</svg>`;
}
