/* ============================================================================
   backend.js  —  BACKEND / API-LAAG
   ----------------------------------------------------------------------------
   "Durf er op te sturen": elke KPI heeft een definitie, een formule, een
   streefwaarde en een richting (hoger of lager is beter). De frontend gebruikt
   dat om status (groen/oranje/rood) te bepalen.

   Deze laag gedraagt zich als een API: je geeft een filter (periode + outlet)
   en krijgt berekende, gefilterde resultaten terug. De UI rekent zelf niets uit.
   ========================================================================== */

(function (global) {
  "use strict";

  const DB = global.MuseumDB;

  /* ---- KPI-register: de "integrale KPI's" uit het advies ---------------- */
  const KPI = {
    omzet:        { label: "Horeca-omzet",            eenheid: "€",   beter: "hoog", doel: null,  format: "euro" },
    besteding:    { label: "Gem. besteding/gast",     eenheid: "€",   beter: "hoog", doel: 11.0,  format: "euro2" },
    loonpct:      { label: "Personeelskosten % omzet", eenheid: "%",  beter: "laag", doel: 32,    format: "pct" },
    bezetting:    { label: "Bezettingsgraad",          eenheid: "%",  beter: "hoog", doel: 45,    format: "pct" },
    omlooptijd:   { label: "Omlooptijd",               eenheid: "min", beter: "neutraal", doel: 45, format: "min" },
    tevredenheid: { label: "Gasttevredenheid",         eenheid: "/5", beter: "hoog", doel: 4.2,   format: "score" },
    conversie:    { label: "Horeca-conversie",         eenheid: "%",  beter: "hoog", doel: 28,    format: "pct" },
    eventmarge:   { label: "Marge per event",          eenheid: "%",  beter: "hoog", doel: 50,    format: "pct" },
  };

  /* ---- Filterhelpers ---------------------------------------------------- */
  function dateFloorISO(daysBack) {
    const d = new Date();
    d.setHours(0, 0, 0, 0);
    d.setDate(d.getDate() - daysBack + 1);
    return d.toISOString().slice(0, 10);
  }
  // filter = { dagen: 7|30|90, outletId: 0=alle }
  function inScope(rows, filter, dateField = "datum", outletField = "outlet_id") {
    const from = dateFloorISO(filter.dagen);
    return rows.filter((r) => {
      const d = (r[dateField] || "").slice(0, 10);
      if (d < from) return false;
      if (filter.outletId && r[outletField] !== filter.outletId) return false;
      return true;
    });
  }
  const sum = (rows, f) => rows.reduce((a, r) => a + (f(r) || 0), 0);
  const round = (n, d = 1) => {
    const p = Math.pow(10, d);
    return Math.round(n * p) / p;
  };

  /* ---- Status bepalen t.o.v. doel --------------------------------------- */
  function status(kpiKey, value) {
    const k = KPI[kpiKey];
    if (!k || k.doel == null || value == null) return "neutraal";
    if (k.beter === "hoog") {
      if (value >= k.doel) return "goed";
      if (value >= k.doel * 0.9) return "let-op";
      return "actie";
    }
    if (k.beter === "laag") {
      if (value <= k.doel) return "goed";
      if (value <= k.doel * 1.1) return "let-op";
      return "actie";
    }
    return "neutraal";
  }

  /* ======================================================================
     SEGMENT-BEREKENINGEN
     ====================================================================== */

  // ---- DAGHORECA: omzet, gem. besteding, loonkosten% --------------------
  function daghoreca(filter) {
    const sales = inScope(DB.table("fact_sales_daily"), filter);
    const labor = inScope(DB.table("fact_labor_daily"), filter);
    const omzet = sum(sales, (r) => r.omzet);
    const gasten = sum(sales, (r) => r.gasten);
    const transacties = sum(sales, (r) => r.transacties);
    const loon = sum(labor, (r) => r.loonkosten);
    const besteding = gasten ? omzet / gasten : 0;
    const loonpct = omzet ? (loon / omzet) * 100 : 0;

    // trend per dag (voor grafiek)
    const perDag = {};
    sales.forEach((r) => {
      perDag[r.datum] = perDag[r.datum] || { datum: r.datum, omzet: 0, gasten: 0 };
      perDag[r.datum].omzet += r.omzet;
      perDag[r.datum].gasten += r.gasten;
    });
    const trend = Object.values(perDag).sort((a, b) => a.datum.localeCompare(b.datum));

    return {
      omzet: round(omzet, 0),
      gasten,
      transacties,
      loonkosten: round(loon, 0),
      besteding: round(besteding, 2),
      loonpct: round(loonpct, 1),
      trend,
    };
  }

  // ---- BEZOEKERS: bezettingsgraad, omlooptijd, drukte per uur -----------
  function bezoekers(filter) {
    const visits = inScope(DB.table("fact_visitors_hourly"), filter, "tijdstip");
    const dwell = inScope(DB.table("fact_dwell_daily"), filter);

    const bezetting = visits.length
      ? (sum(visits, (r) => r.aanwezig) / sum(visits, (r) => r.capaciteit)) * 100
      : 0;

    const omlooptijd = dwell.length
      ? sum(dwell, (r) => r.omlooptijd_min * r.metingen) / Math.max(1, sum(dwell, (r) => r.metingen))
      : 0;

    // drukte per uur (gemiddelde bezetting% per uur van de dag)
    const perUur = {};
    visits.forEach((r) => {
      const h = new Date(r.tijdstip).getHours();
      perUur[h] = perUur[h] || { uur: h, aanwezig: 0, capaciteit: 0 };
      perUur[h].aanwezig += r.aanwezig;
      perUur[h].capaciteit += r.capaciteit;
    });
    const druktePerUur = Object.values(perUur)
      .map((u) => ({ uur: u.uur, bezetting: round((u.aanwezig / Math.max(1, u.capaciteit)) * 100, 0) }))
      .sort((a, b) => a.uur - b.uur);

    return {
      bezetting: round(bezetting, 1),
      omlooptijd: round(omlooptijd, 0),
      druktePerUur,
    };
  }

  // ---- MENU: bijdrage per item, bestsellers -----------------------------
  function menu(filter) {
    const items = DB.table("fact_item_sales_daily");
    const scoped = inScope(items, filter);
    const cat = {};
    DB.table("dim_menu_item").forEach((m) => (cat[m.item_id] = m));

    const agg = {};
    scoped.forEach((r) => {
      const m = cat[r.item_id];
      if (!m) return;
      agg[r.item_id] = agg[r.item_id] || {
        item_id: r.item_id,
        naam: m.naam,
        categorie: m.categorie,
        aantal: 0,
        omzet: 0,
        marge: 0,
      };
      agg[r.item_id].aantal += r.aantal;
      agg[r.item_id].omzet += r.omzet;
      agg[r.item_id].marge += r.aantal * (m.verkoopprijs - m.inkoopprijs);
    });
    const rows = Object.values(agg).map((x) => ({
      ...x,
      omzet: round(x.omzet, 0),
      marge: round(x.marge, 0),
      margepct: x.omzet ? round((x.marge / x.omzet) * 100, 0) : 0,
    }));
    const bestsellers = [...rows].sort((a, b) => b.aantal - a.aantal);
    const bijdrage = [...rows].sort((a, b) => b.marge - a.marge);
    return { bestsellers, bijdrage, totaalMarge: round(sum(rows, (r) => r.marge), 0) };
  }

  // ---- BANQUETING: aantal events, omzet/event, marge/event --------------
  function banqueting(filter) {
    // events filteren alleen op datum (outletfilter n.v.t. tenzij banqueting-outlet)
    const f = { dagen: filter.dagen, outletId: 0 };
    let ev = inScope(DB.table("fact_events"), f);
    if (filter.outletId && filter.outletId !== 4) ev = []; // events horen bij banqueting-outlet (id 4)

    const aantal = ev.length;
    const omzet = sum(ev, (r) => r.omzet);
    const kosten = sum(ev, (r) => r.directe_kosten);
    const marge = omzet - kosten;
    const types = {};
    DB.table("dim_event_type").forEach((t) => (types[t.type_id] = t.naam));

    const perType = {};
    ev.forEach((e) => {
      const naam = types[e.type_id] || "?";
      perType[naam] = perType[naam] || { type: naam, aantal: 0, omzet: 0, marge: 0 };
      perType[naam].aantal += 1;
      perType[naam].omzet += e.omzet;
      perType[naam].marge += e.omzet - e.directe_kosten;
    });

    return {
      aantal,
      omzetPerEvent: aantal ? round(omzet / aantal, 0) : 0,
      margePct: omzet ? round((marge / omzet) * 100, 0) : 0,
      totaalOmzet: round(omzet, 0),
      perType: Object.values(perType).map((p) => ({
        ...p,
        omzet: round(p.omzet, 0),
        marge: round(p.marge, 0),
      })),
    };
  }

  // ---- GASTBELEVING: tevredenheid, conversie, klachten ------------------
  function gastbeleving(filter) {
    const sat = inScope(DB.table("fact_satisfaction_daily"), filter);
    const responses = sum(sat, (r) => r.responses);
    const score = responses
      ? sum(sat, (r) => r.score * r.responses) / responses
      : 0;
    const aanbevelers = sum(sat, (r) => r.aanbevelers);

    const conv = inScope(DB.table("fact_conversion_daily"), filter);
    const museum = sum(conv, (r) => r.museumbezoekers);
    const horeca = sum(conv, (r) => r.horecabezoekers);
    const conversie = museum ? (horeca / museum) * 100 : 0;

    const comp = inScope(DB.table("fact_complaints"), filter);
    const klachtenPerCat = {};
    comp.forEach((c) => (klachtenPerCat[c.categorie] = (klachtenPerCat[c.categorie] || 0) + 1));

    // tevredenheidstrend
    const perDag = {};
    sat.forEach((r) => {
      perDag[r.datum] = perDag[r.datum] || { datum: r.datum, w: 0, n: 0 };
      perDag[r.datum].w += r.score * r.responses;
      perDag[r.datum].n += r.responses;
    });
    const trend = Object.values(perDag)
      .map((d) => ({ datum: d.datum, score: round(d.n ? d.w / d.n : 0, 2) }))
      .sort((a, b) => a.datum.localeCompare(b.datum));

    return {
      score: round(score, 2),
      conversie: round(conversie, 1),
      klachten: comp.length,
      opgelostPct: comp.length ? round((comp.filter((c) => c.opgelost).length / comp.length) * 100, 0) : 0,
      npsProxy: responses ? round((aanbevelers / responses) * 100, 0) : 0,
      klachtenPerCat: Object.entries(klachtenPerCat).map(([categorie, n]) => ({ categorie, n })),
      trend,
    };
  }

  /* ======================================================================
     OVERZICHT: de integrale stuur-KPI's in één call
     ====================================================================== */
  function overzicht(filter) {
    const d = daghoreca(filter);
    const b = bezoekers(filter);
    const g = gastbeleving(filter);
    const bq = banqueting(filter);

    const make = (key, waarde) => ({
      key,
      ...KPI[key],
      waarde,
      status: status(key, waarde),
    });

    return {
      kpis: [
        make("omzet", d.omzet + bq.totaalOmzet),
        make("besteding", d.besteding),
        make("loonpct", d.loonpct),
        make("bezetting", b.bezetting),
        make("tevredenheid", g.score),
        make("conversie", g.conversie),
        make("eventmarge", bq.margePct),
      ],
      omzetTrend: d.trend,
    };
  }

  global.MuseumAPI = {
    KPI,
    status,
    overzicht,
    daghoreca,
    bezoekers,
    menu,
    banqueting,
    gastbeleving,
    outlets: () => DB.table("dim_outlet"),
  };
})(typeof window !== "undefined" ? window : globalThis);
