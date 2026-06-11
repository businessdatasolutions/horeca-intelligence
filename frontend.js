/* ============================================================================
   frontend.js  —  FRONTEND (presentatie + interactie)
   ----------------------------------------------------------------------------
   "Bouw dashboards waar keuzes op gemaakt kunnen worden" (filters periode/outlet)
   "Zorg dat hierbinnen deep-dives gemaakt kunnen worden" (klik op KPI → drawer)
   "Stel integrale KPI's op" (Overzicht). De UI rekent niets uit: alles komt
   uit MuseumAPI. Grafieken zijn handgetekende SVG — geen externe libraries.
   ========================================================================== */

(function () {
  "use strict";
  const API = window.MuseumAPI;
  const DB = window.MuseumDB;

  const state = { view: "overzicht", dagen: 30, outletId: 0 };
  const filter = () => ({ dagen: state.dagen, outletId: state.outletId });

  /* ---------------- Formatters (NL) ---------------- */
  const nl = (n, opt) => Number(n || 0).toLocaleString("nl-NL", opt);
  const fmt = {
    euro: (n) => "€\u00A0" + nl(Math.round(n)),
    euro2: (n) => "€\u00A0" + nl(n, { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
    pct: (n) => nl(n, { maximumFractionDigits: 1 }) + "%",
    score: (n) => nl(n, { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
    min: (n) => Math.round(n) + " min",
    num: (n) => nl(Math.round(n)),
  };
  const byKey = (key, v) => (fmt[key] ? fmt[key](v) : nl(v));
  const statusLabel = { goed: "Op koers", "let-op": "Let op", actie: "Actie nodig", neutraal: "Volume" };
  const statusClass = { goed: "goed", "let-op": "letop", actie: "actie", neutraal: "neutraal" };

  /* ---------------- SVG-grafiekhelpers ---------------- */
  function svgLine(values, o) {
    o = o || {};
    const W = 540, H = 180, pl = 46, pr = 14, pt = 16, pb = 26;
    const iw = W - pl - pr, ih = H - pt - pb;
    if (!values.length) return `<div class="hint">Geen data in deze periode.</div>`;
    const ys = values.map((v) => v.y);
    let min = Math.min(...ys), max = Math.max(...ys);
    if (min === max) { min -= 1; max += 1; }
    const pad = (max - min) * 0.15; max += pad; min = Math.max(0, min - pad);
    const X = (i) => pl + (values.length === 1 ? iw / 2 : (i / (values.length - 1)) * iw);
    const Y = (v) => pt + ih - ((v - min) / (max - min)) * ih;
    const color = o.color || "#15233f";

    let grid = "", ylab = "";
    for (let g = 0; g <= 4; g++) {
      const gy = pt + (g / 4) * ih;
      const gv = max - (g / 4) * (max - min);
      grid += `<line class="grid" x1="${pl}" y1="${gy.toFixed(1)}" x2="${W - pr}" y2="${gy.toFixed(1)}"/>`;
      ylab += `<text class="axis" x="${pl - 6}" y="${(gy + 3).toFixed(1)}" text-anchor="end">${o.fmtY ? o.fmtY(gv) : Math.round(gv)}</text>`;
    }
    const dPath = values.map((v, i) => `${i ? "L" : "M"}${X(i).toFixed(1)},${Y(v.y).toFixed(1)}`).join(" ");
    const area = `${dPath} L${X(values.length - 1).toFixed(1)},${(pt + ih).toFixed(1)} L${X(0).toFixed(1)},${(pt + ih).toFixed(1)} Z`;

    let xlab = "";
    const step = Math.max(1, Math.ceil(values.length / 6));
    values.forEach((v, i) => {
      if (i % step === 0 || i === values.length - 1) {
        xlab += `<text class="axis" x="${X(i).toFixed(1)}" y="${H - 8}" text-anchor="middle">${v.x}</text>`;
      }
    });
    return `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img">
      ${grid}${ylab}
      <path d="${area}" fill="${color}" opacity="0.07"/>
      <path d="${dPath}" fill="none" stroke="${color}" stroke-width="2.2" stroke-linejoin="round"/>
      ${values.map((v, i) => `<circle cx="${X(i).toFixed(1)}" cy="${Y(v.y).toFixed(1)}" r="${values.length > 40 ? 0 : 2.4}" fill="${color}"/>`).join("")}
      ${xlab}
    </svg>`;
  }

  function svgBars(items, o) {
    o = o || {};
    const W = 540, H = 180, pl = 40, pr = 12, pt = 14, pb = 28;
    const iw = W - pl - pr, ih = H - pt - pb;
    if (!items.length) return `<div class="hint">Geen data.</div>`;
    const max = Math.max(...items.map((d) => d.value)) * 1.12 || 1;
    const bw = iw / items.length;
    let grid = "", ylab = "";
    for (let g = 0; g <= 4; g++) {
      const gy = pt + (g / 4) * ih, gv = max - (g / 4) * max;
      grid += `<line class="grid" x1="${pl}" y1="${gy.toFixed(1)}" x2="${W - pr}" y2="${gy.toFixed(1)}"/>`;
      ylab += `<text class="axis" x="${pl - 6}" y="${(gy + 3).toFixed(1)}" text-anchor="end">${o.fmtY ? o.fmtY(gv) : Math.round(gv)}</text>`;
    }
    const bars = items.map((d, i) => {
      const h = (d.value / max) * ih;
      const x = pl + i * bw + bw * 0.16;
      const w = bw * 0.68;
      const y = pt + ih - h;
      const col = d.color || o.color || "#c08a2d";
      return `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${w.toFixed(1)}" height="${Math.max(0, h).toFixed(1)}" rx="3" fill="${col}"/>
        <text class="axis" x="${(pl + i * bw + bw / 2).toFixed(1)}" y="${H - 9}" text-anchor="middle">${d.label}</text>`;
    }).join("");
    return `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img">${grid}${ylab}${bars}</svg>`;
  }

  /* ---------------- KPI-card ---------------- */
  function kpiCard(k, clickable) {
    const cls = statusClass[k.status] || "neutraal";
    return `<button class="kpi ${clickable ? "clickable" : ""}" ${clickable ? `data-kpi="${k.key}"` : "disabled style='cursor:default'"}>
      <div class="k-label"><span class="dot dot-${cls}" style="width:8px;height:8px;border-radius:50%"></span>${k.label}</div>
      <div class="k-val">${byKey(k.format, k.waarde)}</div>
      <div class="gilt-underline"></div>
      <div class="k-foot">
        <span class="pill s-${cls}">${statusLabel[k.status]}</span>
        ${k.doel != null ? `<span>doel ${byKey(k.format, k.doel)}</span>` : `<span class="drill">deep-dive ›</span>`}
      </div>
    </button>`;
  }

  /* ---------------- Views ---------------- */
  const outletName = (id) => (API.outlets().find((o) => o.outlet_id === id) || {}).naam || "—";

  function viewOverzicht() {
    const o = API.overzicht(filter());
    const cards = o.kpis.map((k) => kpiCard(k, true)).join("");
    const trend = o.omzetTrend.map((d) => ({ x: d.datum.slice(5), y: d.omzet }));
    return `
      <div class="section-intro">
        <h2>Integrale stuur-KPI's</h2>
        <p>Eén beeld over alle segmenten heen. Klik op een KPI voor de deep-dive: definitie, formule, onderliggende query en trend. Status t.o.v. de afgesproken streefwaarde.</p>
      </div>
      <div class="kpi-grid">${cards}</div>
      <div class="cards">
        <div class="panel">
          <div class="panel-head"><h3>Omzettrend daghoreca</h3><span class="hint">per dag · ${state.dagen} dagen</span></div>
          ${svgLine(trend, { color: "#15233f", fmtY: (v) => "€" + Math.round(v / 1000) + "k" })}
        </div>
      </div>
      <div class="note"><b>Sturen:</b> bezettingsgraad staat op “let op”. De deep-dive (klik de kaart) toont de drukte per uur — daar zie je waar capaciteit of personeel verschuift kan worden.</div>`;
  }

  function viewDaghoreca() {
    const d = API.daghoreca(filter());
    const perOutlet = API.outlets()
      .filter((o) => o.type === "daghoreca")
      .map((o) => {
        const x = API.daghoreca({ dagen: state.dagen, outletId: o.outlet_id });
        return { naam: o.naam, omzet: x.omzet, besteding: x.besteding, loonpct: x.loonpct };
      });
    const trend = d.trend.map((t) => ({ x: t.datum.slice(5), y: t.omzet }));
    const bestedingStatus = API.status("besteding", d.besteding);
    const loonStatus = API.status("loonpct", d.loonpct);
    return `
      <div class="section-intro"><h2>Daghoreca</h2>
        <p>KPI's: gemiddelde besteding en personeelskosten als % van de omzet.</p></div>
      <div class="kpi-grid">
        ${kpiCard({ key: "besteding", label: "Gem. besteding/gast", format: "euro2", waarde: d.besteding, doel: 11, status: bestedingStatus }, true)}
        ${kpiCard({ key: "loonpct", label: "Personeelskosten % omzet", format: "pct", waarde: d.loonpct, doel: 32, status: loonStatus }, true)}
        ${kpiCard({ key: "omzet", label: "Omzet daghoreca", format: "euro", waarde: d.omzet, doel: null, status: "neutraal" }, false)}
        ${kpiCard({ key: "gasten", label: "Gasten (covers)", format: "num", waarde: d.gasten, doel: null, status: "neutraal" }, false)}
      </div>
      <div class="cards cols-2">
        <div class="panel"><div class="panel-head"><h3>Omzet per dag</h3></div>
          ${svgLine(trend, { color: "#15233f", fmtY: (v) => "€" + Math.round(v / 1000) + "k" })}</div>
        <div class="panel"><div class="panel-head"><h3>Per outlet</h3><span class="hint">${state.dagen} dagen</span></div>
          <table class="data"><thead><tr><th>Outlet</th><th class="num">Omzet</th><th class="num">Besteding</th><th class="num">Loon%</th></tr></thead>
          <tbody>${perOutlet.map((r) => `<tr><td>${r.naam}</td><td class="num">${fmt.euro(r.omzet)}</td><td class="num">${fmt.euro2(r.besteding)}</td>
            <td class="num"><span class="pill s-${statusClass[API.status("loonpct", r.loonpct)]}">${fmt.pct(r.loonpct)}</span></td></tr>`).join("")}</tbody></table>
        </div>
      </div>`;
  }

  function viewBezoekers() {
    const b = API.bezoekers(filter());
    const bars = b.druktePerUur.map((u) => ({ label: u.uur + "u", value: u.bezetting, color: u.bezetting >= 80 ? "#b5463a" : u.bezetting >= 55 ? "#c08a2d" : "#3a7a78" }));
    return `
      <div class="section-intro"><h2>Bezoekers</h2>
        <p>KPI's: bezettingsgraad, omlooptijd en drukte per uur — basis om personeel en capaciteit op te plannen.</p></div>
      <div class="kpi-grid">
        ${kpiCard({ key: "bezetting", label: "Bezettingsgraad (gem.)", format: "pct", waarde: b.bezetting, doel: 45, status: API.status("bezetting", b.bezetting) }, true)}
        ${kpiCard({ key: "omlooptijd", label: "Omlooptijd", format: "min", waarde: b.omlooptijd, doel: 45, status: "neutraal" }, false)}
        ${kpiCard({ key: "piek", label: "Piekbezetting", format: "pct", waarde: Math.max(...b.druktePerUur.map((u) => u.bezetting)), doel: null, status: "neutraal" }, false)}
      </div>
      <div class="cards">
        <div class="panel"><div class="panel-head"><h3>Drukte per uur</h3><span class="hint">gemiddelde bezetting per openingsuur</span></div>
          ${svgBars(bars, { fmtY: (v) => Math.round(v) + "%" })}
          <div class="legend"><span><i style="background:#3a7a78"></i>rustig</span><span><i style="background:#c08a2d"></i>druk</span><span><i style="background:#b5463a"></i>vol (&ge;80%)</span></div>
        </div>
      </div>
      <div class="note"><b>Sturen:</b> de piek ligt rond lunchtijd. Buiten de piek is er onbenutte capaciteit — kans voor een lunchactie of flexibele personeelsinzet.</div>`;
  }

  function viewMenu() {
    const m = API.menu(filter());
    const top = m.bestsellers.slice(0, 8);
    const maxAantal = Math.max(...top.map((r) => r.aantal), 1);
    const bijdrage = m.bijdrage.slice(0, 8);
    const maxMarge = Math.max(...bijdrage.map((r) => r.marge), 1);
    const row = (r, val, max, fmtFn) => `<tr>
      <td>${r.naam}<div class="ct" style="font-size:11px;color:var(--slate-soft)">${r.categorie}</div></td>
      <td class="num bar-cell"><div class="fill" style="width:${(val / max) * 100}%"></div><span>${fmtFn(val)}</span></td>
      <td class="num">${fmt.pct(r.margepct)}</td></tr>`;
    return `
      <div class="section-intro"><h2>Menu</h2>
        <p>KPI's: bijdrage per item (marge in €) en bestsellers (volume). Samen bepalen ze je menu-engineering: behouden, promoten of schrappen.</p></div>
      <div class="kpi-grid">
        ${kpiCard({ key: "marge", label: "Totale marge menu", format: "euro", waarde: m.totaalMarge, doel: null, status: "neutraal" }, false)}
        ${kpiCard({ key: "topitem", label: "Bestseller", format: "num", waarde: top[0] ? top[0].aantal : 0, doel: null, status: "neutraal" }, false)}
      </div>
      <div class="cards cols-2">
        <div class="panel"><div class="panel-head"><h3>Bestsellers</h3><span class="hint">verkochte stuks</span></div>
          <table class="data"><thead><tr><th>Item</th><th class="num">Aantal</th><th class="num">Marge%</th></tr></thead>
          <tbody>${top.map((r) => row(r, r.aantal, maxAantal, fmt.num)).join("")}</tbody></table></div>
        <div class="panel"><div class="panel-head"><h3>Bijdrage per item</h3><span class="hint">marge in €</span></div>
          <table class="data"><thead><tr><th>Item</th><th class="num">Marge €</th><th class="num">Marge%</th></tr></thead>
          <tbody>${bijdrage.map((r) => row(r, r.marge, maxMarge, fmt.euro)).join("")}</tbody></table></div>
      </div>`;
  }

  function viewBanqueting() {
    const bq = API.banqueting(filter());
    const maxOmzet = Math.max(...bq.perType.map((p) => p.omzet), 1);
    return `
      <div class="section-intro"><h2>Banqueting</h2>
        <p>KPI's: aantal events, omzet per event en marge per event.</p></div>
      <div class="kpi-grid">
        ${kpiCard({ key: "aantal", label: "Aantal events", format: "num", waarde: bq.aantal, doel: null, status: "neutraal" }, false)}
        ${kpiCard({ key: "omzetev", label: "Omzet per event", format: "euro", waarde: bq.omzetPerEvent, doel: null, status: "neutraal" }, false)}
        ${kpiCard({ key: "eventmarge", label: "Marge per event", format: "pct", waarde: bq.margePct, doel: 50, status: API.status("eventmarge", bq.margePct) }, true)}
      </div>
      <div class="cards">
        <div class="panel"><div class="panel-head"><h3>Per event-type</h3><span class="hint">${state.dagen} dagen</span></div>
          <table class="data"><thead><tr><th>Type</th><th class="num">Aantal</th><th class="num">Omzet</th><th class="num">Marge €</th><th class="num">Marge%</th></tr></thead>
          <tbody>${bq.perType.map((p) => `<tr><td>${p.type}</td><td class="num">${p.aantal}</td>
            <td class="num bar-cell"><div class="fill" style="width:${(p.omzet / maxOmzet) * 100}%"></div><span>${fmt.euro(p.omzet)}</span></td>
            <td class="num">${fmt.euro(p.marge)}</td><td class="num">${fmt.pct(p.omzet ? (p.marge / p.omzet) * 100 : 0)}</td></tr>`).join("")}</tbody></table></div>
      </div>`;
  }

  function viewGastbeleving() {
    const g = API.gastbeleving(filter());
    const trend = g.trend.map((t) => ({ x: t.datum.slice(5), y: t.score }));
    const klachten = g.klachtenPerCat.map((k) => ({ label: k.categorie, value: k.n, color: "#b5563f" }));
    return `
      <div class="section-intro"><h2>Gastbeleving</h2>
        <p>KPI's: tevredenheidsscore, horeca-conversie en klachten.</p></div>
      <div class="kpi-grid">
        ${kpiCard({ key: "tevredenheid", label: "Gasttevredenheid", format: "score", waarde: g.score, doel: 4.2, status: API.status("tevredenheid", g.score) }, true)}
        ${kpiCard({ key: "conversie", label: "Horeca-conversie", format: "pct", waarde: g.conversie, doel: 28, status: API.status("conversie", g.conversie) }, true)}
        ${kpiCard({ key: "klachten", label: "Klachten", format: "num", waarde: g.klachten, doel: null, status: g.klachten > 25 ? "actie" : "neutraal" }, false)}
        ${kpiCard({ key: "nps", label: "Aanbevelers", format: "pct", waarde: g.npsProxy, doel: null, status: "neutraal" }, false)}
      </div>
      <div class="cards cols-2">
        <div class="panel"><div class="panel-head"><h3>Tevredenheidstrend</h3></div>
          ${svgLine(trend, { color: "#3a7a78", fmtY: (v) => v.toFixed(1) })}</div>
        <div class="panel"><div class="panel-head"><h3>Klachten per categorie</h3><span class="hint">${g.opgelostPct}% opgelost</span></div>
          ${klachten.length ? svgBars(klachten, { fmtY: (v) => Math.round(v) }) : '<div class="hint">Geen klachten in deze periode.</div>'}</div>
      </div>`;
  }

  /* ---------------- Database-weergave ---------------- */
  function viewDatabase() {
    const info = DB.storageInfo();
    const schema = DB.SCHEMA;
    const cards = Object.entries(schema).map(([name, def]) => {
      const rows = DB.table(name);
      const cls = def.role === "dimensie" ? "dim" : "feit";
      const cols = def.columns.map((c) => {
        const isPk = (c[2] || "").includes("PK");
        return `<div class="col"><span class="cn ${isPk ? "pk" : ""}">${c[0]} ${isPk ? "🔑" : ""}</span><span class="ct">${c[1]}${c[2] ? " · " + c[2] : ""}</span></div>`;
      }).join("");
      return `<div class="tbl-card ${cls}">
        <h4>${name}<span class="role">${def.role}</span></h4>
        <div class="grain">grain: ${def.grain} · ${rows.length} rijen</div>
        <div class="cols">${cols}</div>
        <div class="preview">eerste rij: ${rows.length ? "<code>" + esc(JSON.stringify(rows[0])).slice(0, 90) + "…</code>" : "leeg"}</div>
      </div>`;
    }).join("");

    return `
      <div class="section-intro"><h2>Database-inrichting</h2>
        <p>Een klein <b>star schema</b>: dimensietabellen (wie/wat) rond feittabellen (de meetbare gebeurtenissen). Zo is elke KPI te herleiden tot één bron. De data staat lokaal in je browser.</p></div>
      <div class="db-meta">
        <div class="db-stat"><div class="v">${info.mode.split(" ")[0]}</div><div class="l">opslag-engine</div></div>
        <div class="db-stat"><div class="v">${(info.bytes / 1024).toFixed(0)} KB</div><div class="l">grootte</div></div>
        <div class="db-stat"><div class="v">${info.dagen}</div><div class="l">dagen historie</div></div>
        <div class="db-stat"><div class="v">${Object.keys(schema).length}</div><div class="l">tabellen</div></div>
      </div>
      <div style="display:flex;gap:10px;margin-bottom:18px;flex-wrap:wrap">
        <button class="btn ghost" id="db-export">Exporteer JSON</button>
        <button class="btn gilt" id="db-reset">Hergenereer demo-data</button>
        <span class="hint" style="align-self:center">key: <code>${info.key}</code></span>
      </div>
      <div class="schema-grid">${cards}</div>
      <div class="note"><b>Waarom zo?</b> Daily/hourly grain houdt de dataset klein (≈${(info.bytes / 1024).toFixed(0)} KB) én demonstreert dimensioneel modelleren. In productie wordt dit een database (bv. Postgres of een datawarehouse); LocalStorage is hier de lokale stand-in.</div>`;
  }
  const esc = (s) => String(s).replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]));

  /* ---------------- Deep-dive drawer ---------------- */
  function deepdiveConfig(key, f) {
    const O = API.overzicht(f);
    const kpi = O.kpis.find((k) => k.key === key) || {};
    const per = (fn) => API.outlets().filter((o) => o.type === "daghoreca").map((o) => ({ naam: o.naam, ...fn(o.outlet_id) }));

    const configs = {
      omzet: {
        def: "Totale horeca-omzet: daghoreca-omzet plus banqueting-omzet over de gekozen periode.",
        formule: "omzet = Σ fact_sales_daily.omzet + Σ fact_events.omzet",
        sql: `<span class="kw">SELECT</span> <span class="fn">SUM</span>(omzet)\n<span class="kw">FROM</span> <span class="tb">fact_sales_daily</span>\n<span class="kw">WHERE</span> datum >= :van;`,
        trend: O.omzetTrend.map((d) => ({ x: d.datum.slice(5), y: d.omzet })), trendColor: "#15233f", trendFmt: (v) => "€" + Math.round(v / 1000) + "k",
        table: { head: ["Outlet", "Omzet"], rows: per((id) => ({ v: API.daghoreca({ ...f, outletId: id }).omzet })).map((r) => [r.naam, fmt.euro(r.v)]) },
      },
      besteding: {
        def: "Gemiddelde besteding per gast: hoeveel een bezoeker gemiddeld in de daghoreca uitgeeft. Hefboom voor omzet zonder meer bezoekers.",
        formule: "besteding = Σ omzet ÷ Σ gasten (covers)",
        sql: `<span class="kw">SELECT</span> <span class="fn">SUM</span>(omzet) / <span class="fn">SUM</span>(gasten)\n<span class="kw">FROM</span> <span class="tb">fact_sales_daily</span>\n<span class="kw">WHERE</span> datum >= :van;`,
        trend: API.daghoreca(f).trend.map((t) => ({ x: t.datum.slice(5), y: t.gasten ? t.omzet / t.gasten : 0 })), trendColor: "#c08a2d", trendFmt: (v) => "€" + v.toFixed(1),
        table: { head: ["Outlet", "Besteding"], rows: per((id) => ({ v: API.daghoreca({ ...f, outletId: id }).besteding })).map((r) => [r.naam, fmt.euro2(r.v)]) },
      },
      loonpct: {
        def: "Personeelskosten als percentage van de omzet — de belangrijkste kostenstuurknop in horeca. Lager is beter; te laag kan op service drukken.",
        formule: "loon% = (Σ loonkosten ÷ Σ omzet) × 100",
        sql: `<span class="kw">SELECT</span> <span class="fn">SUM</span>(l.loonkosten) / <span class="fn">SUM</span>(s.omzet) * 100\n<span class="kw">FROM</span> <span class="tb">fact_labor_daily</span> l\n<span class="kw">JOIN</span> <span class="tb">fact_sales_daily</span> s <span class="kw">USING</span>(datum, outlet_id);`,
        trend: null,
        table: { head: ["Outlet", "Loon%"], rows: per((id) => ({ v: API.daghoreca({ ...f, outletId: id }).loonpct })).map((r) => [r.naam, fmt.pct(r.v)]) },
      },
      bezetting: {
        def: "Bezettingsgraad: gemiddeld bezette plaatsen t.o.v. capaciteit over de openingsuren. De drukte-per-uur laat zien wáár het knelt.",
        formule: "bezetting% = (Σ aanwezig ÷ Σ capaciteit) × 100",
        sql: `<span class="kw">SELECT</span> <span class="fn">SUM</span>(aanwezig) / <span class="fn">SUM</span>(capaciteit) * 100\n<span class="kw">FROM</span> <span class="tb">fact_visitors_hourly</span>\n<span class="kw">WHERE</span> tijdstip >= :van\n<span class="kw">GROUP BY</span> <span class="fn">HOUR</span>(tijdstip);`,
        bars: API.bezoekers(f).druktePerUur.map((u) => ({ label: u.uur + "u", value: u.bezetting, color: u.bezetting >= 80 ? "#b5463a" : u.bezetting >= 55 ? "#c08a2d" : "#3a7a78" })), barsFmt: (v) => Math.round(v) + "%",
      },
      tevredenheid: {
        def: "Gewogen gemiddelde tevredenheidsscore (1–5) op basis van het aantal responses per dag.",
        formule: "score = Σ (score × responses) ÷ Σ responses",
        sql: `<span class="kw">SELECT</span> <span class="fn">SUM</span>(score*responses) / <span class="fn">SUM</span>(responses)\n<span class="kw">FROM</span> <span class="tb">fact_satisfaction_daily</span>\n<span class="kw">WHERE</span> datum >= :van;`,
        trend: API.gastbeleving(f).trend.map((t) => ({ x: t.datum.slice(5), y: t.score })), trendColor: "#3a7a78", trendFmt: (v) => v.toFixed(1),
      },
      conversie: {
        def: "Horeca-conversie: welk deel van de museumbezoekers ook iets in de horeca besteedt. Belangrijkste groeiknop voor bezoek-gedreven omzet.",
        formule: "conversie% = (Σ horecabezoekers ÷ Σ museumbezoekers) × 100",
        sql: `<span class="kw">SELECT</span> <span class="fn">SUM</span>(horecabezoekers) / <span class="fn">SUM</span>(museumbezoekers) * 100\n<span class="kw">FROM</span> <span class="tb">fact_conversion_daily</span>\n<span class="kw">WHERE</span> datum >= :van;`,
        trend: null,
      },
      eventmarge: {
        def: "Gemiddelde marge per banqueting-event: omzet minus directe kosten, als percentage van de omzet.",
        formule: "marge% = ((Σ omzet − Σ directe_kosten) ÷ Σ omzet) × 100",
        sql: `<span class="kw">SELECT</span> (<span class="fn">SUM</span>(omzet)-<span class="fn">SUM</span>(directe_kosten)) / <span class="fn">SUM</span>(omzet) * 100\n<span class="kw">FROM</span> <span class="tb">fact_events</span>\n<span class="kw">WHERE</span> datum >= :van;`,
        table: { head: ["Type", "Marge%"], rows: API.banqueting(f).perType.map((p) => [p.type, fmt.pct(p.omzet ? (p.marge / p.omzet) * 100 : 0)]) },
      },
    };
    return { kpi, cfg: configs[key] };
  }

  function openDeepdive(key) {
    const { kpi, cfg } = deepdiveConfig(key, filter());
    if (!cfg) return;
    const cls = statusClass[kpi.status] || "neutraal";
    let body = `
      <div class="dd-big">${byKey(kpi.format, kpi.waarde)}</div>
      <div class="dd-meta"><span class="pill s-${cls}">${statusLabel[kpi.status]}</span>
        ${kpi.doel != null ? `<span class="hint">streefwaarde: ${byKey(kpi.format, kpi.doel)} · ${kpi.beter === "laag" ? "lager" : "hoger"} is beter</span>` : `<span class="hint">volume-indicator (geen doel)</span>`}</div>
      <p style="color:var(--slate);font-size:14px">${cfg.def}</p>
      <div class="formula">${cfg.formule}</div>
      <h4 style="margin:18px 0 8px;font-size:13px;color:var(--slate)">Onderliggende query</h4>
      <div class="sql">${cfg.sql}</div>`;
    if (cfg.trend) body += `<h4 style="margin:20px 0 6px;font-size:13px;color:var(--slate)">Trend</h4><div class="panel" style="padding:12px">${svgLine(cfg.trend, { color: cfg.trendColor, fmtY: cfg.trendFmt })}</div>`;
    if (cfg.bars) body += `<h4 style="margin:20px 0 6px;font-size:13px;color:var(--slate)">Verdeling per uur</h4><div class="panel" style="padding:12px">${svgBars(cfg.bars, { fmtY: cfg.barsFmt })}</div>`;
    if (cfg.table) body += `<h4 style="margin:20px 0 6px;font-size:13px;color:var(--slate)">Uitsplitsing</h4>
      <table class="data"><thead><tr>${cfg.table.head.map((h, i) => `<th class="${i ? "num" : ""}">${h}</th>`).join("")}</tr></thead>
      <tbody>${cfg.table.rows.map((r) => `<tr>${r.map((c, i) => `<td class="${i ? "num" : ""}">${c}</td>`).join("")}</tr>`).join("")}</tbody></table>`;

    document.getElementById("dd-eyebrow").textContent = "Deep-dive · " + (state.dagen + " dagen");
    document.getElementById("dd-title").textContent = kpi.label;
    document.getElementById("drawer-body").innerHTML = body;
    document.getElementById("scrim").classList.add("open");
    document.getElementById("drawer").classList.add("open");
  }
  function closeDeepdive() {
    document.getElementById("scrim").classList.remove("open");
    document.getElementById("drawer").classList.remove("open");
  }

  /* ---------------- Render + wiring ---------------- */
  const views = {
    overzicht: { title: "Overzicht", fn: viewOverzicht },
    daghoreca: { title: "Daghoreca", fn: viewDaghoreca },
    bezoekers: { title: "Bezoekers", fn: viewBezoekers },
    menu: { title: "Menu", fn: viewMenu },
    banqueting: { title: "Banqueting", fn: viewBanqueting },
    gastbeleving: { title: "Gastbeleving", fn: viewGastbeleving },
    database: { title: "Database", fn: viewDatabase },
  };

  function render() {
    const v = views[state.view];
    document.getElementById("page-title").textContent = v.title;
    const ctx = state.outletId ? outletName(state.outletId) : "Alle outlets";
    document.getElementById("page-ctx").textContent = `Paleis Het Loo · museumhoreca · ${state.dagen} dagen · ${ctx}`;
    document.getElementById("content").innerHTML = v.fn();
    // outletfilter verbergen op niet-relevante views
    document.getElementById("outlet-filter").style.display = state.view === "database" ? "none" : "";
    wireContent();
    document.querySelectorAll(".nav-item").forEach((b) => b.classList.toggle("active", b.dataset.view === state.view));
  }

  function wireContent() {
    document.querySelectorAll("[data-kpi]").forEach((el) => el.addEventListener("click", () => openDeepdive(el.dataset.kpi)));
    const reset = document.getElementById("db-reset");
    if (reset) reset.addEventListener("click", () => { DB.reset(); render(); });
    const exp = document.getElementById("db-export");
    if (exp) exp.addEventListener("click", exportJSON);
  }

  function exportJSON() {
    const blob = new Blob([JSON.stringify(DB.load(), null, 2)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "museumhoreca_dwh.json";
    a.click();
    URL.revokeObjectURL(a.href);
  }

  function init() {
    // nav
    document.querySelectorAll(".nav-item").forEach((b) => b.addEventListener("click", () => { state.view = b.dataset.view; render(); }));
    // periodefilter
    document.querySelectorAll("#period-seg button").forEach((b) =>
      b.addEventListener("click", () => {
        state.dagen = +b.dataset.dagen;
        document.querySelectorAll("#period-seg button").forEach((x) => x.classList.toggle("on", x === b));
        render();
      }));
    // outletfilter
    const sel = document.getElementById("outlet-select");
    API.outlets().forEach((o) => { const op = document.createElement("option"); op.value = o.outlet_id; op.textContent = o.naam; sel.appendChild(op); });
    sel.addEventListener("change", () => { state.outletId = +sel.value; render(); });
    // drawer
    document.getElementById("drawer-close").addEventListener("click", closeDeepdive);
    document.getElementById("scrim").addEventListener("click", closeDeepdive);
    document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeDeepdive(); });
    render();
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
