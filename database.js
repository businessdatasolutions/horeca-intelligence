/* ============================================================================
   database.js  —  DATABASELAAG
   ----------------------------------------------------------------------------
   Implementeert "Advies 1: verbeter de data-inrichting".
   Een klein dimensioneel datawarehouse (star schema) voor museumhoreca,
   gepersisteerd in de browser via LocalStorage. Volledig lokaal, geen server.

   Star schema:
     DIMENSIES   dim_outlet, dim_menu_item, dim_event_type
     FEITEN      fact_sales_daily, fact_item_sales_daily, fact_labor_daily,
                 fact_visitors_hourly, fact_dwell_daily, fact_events,
                 fact_satisfaction_daily, fact_complaints, fact_conversion_daily

   De grain (granulariteit) staat per tabel gedocumenteerd in SCHEMA hieronder.
   ========================================================================== */

(function (global) {
  "use strict";

  const STORAGE_KEY = "museumhoreca_dwh_v1";
  const DAYS = 90; // historische periode die we genereren

  /* --------------------------------------------------------------------------
     SCHEMA  —  expliciete metadata. De Database-weergave in de frontend
     leest dit uit om de inrichting te tonen (kolommen, types, relaties, grain).
     ------------------------------------------------------------------------ */
  const SCHEMA = {
    dim_outlet: {
      role: "dimensie",
      grain: "1 rij per horeca-outlet",
      pk: "outlet_id",
      columns: [
        ["outlet_id", "int", "PK"],
        ["naam", "text", ""],
        ["type", "text", "daghoreca | banqueting"],
        ["capaciteit", "int", "zitplaatsen"],
      ],
    },
    dim_menu_item: {
      role: "dimensie",
      grain: "1 rij per menu-item",
      pk: "item_id",
      columns: [
        ["item_id", "int", "PK"],
        ["naam", "text", ""],
        ["categorie", "text", "koffie | gebak | lunch | diner | dranken"],
        ["outlet_id", "int", "FK → dim_outlet"],
        ["inkoopprijs", "decimal", "kostprijs in €"],
        ["verkoopprijs", "decimal", "in €"],
      ],
    },
    dim_event_type: {
      role: "dimensie",
      grain: "1 rij per event-type",
      pk: "type_id",
      columns: [
        ["type_id", "int", "PK"],
        ["naam", "text", "bruiloft | zakelijk | diner | rondleiding"],
      ],
    },
    fact_sales_daily: {
      role: "feit",
      grain: "1 rij per dag × outlet",
      pk: "(datum, outlet_id)",
      columns: [
        ["datum", "date", "FK → dim_date"],
        ["outlet_id", "int", "FK → dim_outlet"],
        ["omzet", "decimal", "€ excl. banqueting"],
        ["gasten", "int", "covers"],
        ["transacties", "int", "aantal bonnen"],
      ],
    },
    fact_item_sales_daily: {
      role: "feit",
      grain: "1 rij per dag × menu-item",
      pk: "(datum, item_id)",
      columns: [
        ["datum", "date", ""],
        ["item_id", "int", "FK → dim_menu_item"],
        ["outlet_id", "int", "FK → dim_outlet"],
        ["aantal", "int", "verkochte stuks"],
        ["omzet", "decimal", "€"],
      ],
    },
    fact_labor_daily: {
      role: "feit",
      grain: "1 rij per dag × outlet",
      pk: "(datum, outlet_id)",
      columns: [
        ["datum", "date", ""],
        ["outlet_id", "int", "FK → dim_outlet"],
        ["uren", "decimal", "gewerkte uren"],
        ["loonkosten", "decimal", "€"],
      ],
    },
    fact_visitors_hourly: {
      role: "feit",
      grain: "1 rij per uur × outlet",
      pk: "(tijdstip, outlet_id)",
      columns: [
        ["tijdstip", "datetime", "uur-precisie"],
        ["outlet_id", "int", "FK → dim_outlet"],
        ["aanwezig", "int", "gasten in dat uur"],
        ["capaciteit", "int", "max plaatsen"],
      ],
    },
    fact_dwell_daily: {
      role: "feit",
      grain: "1 rij per dag × outlet",
      pk: "(datum, outlet_id)",
      columns: [
        ["datum", "date", ""],
        ["outlet_id", "int", "FK → dim_outlet"],
        ["omlooptijd_min", "decimal", "gem. verblijfsduur"],
        ["metingen", "int", "steekproef"],
      ],
    },
    fact_events: {
      role: "feit",
      grain: "1 rij per banqueting-event",
      pk: "event_id",
      columns: [
        ["event_id", "int", "PK"],
        ["datum", "date", ""],
        ["type_id", "int", "FK → dim_event_type"],
        ["gasten", "int", ""],
        ["omzet", "decimal", "€"],
        ["directe_kosten", "decimal", "€"],
      ],
    },
    fact_satisfaction_daily: {
      role: "feit",
      grain: "1 rij per dag × outlet",
      pk: "(datum, outlet_id)",
      columns: [
        ["datum", "date", ""],
        ["outlet_id", "int", "FK → dim_outlet"],
        ["score", "decimal", "gem. 1–5"],
        ["responses", "int", ""],
        ["aanbevelers", "int", "zou aanraden"],
      ],
    },
    fact_complaints: {
      role: "feit",
      grain: "1 rij per klacht",
      pk: "klacht_id",
      columns: [
        ["klacht_id", "int", "PK"],
        ["datum", "date", ""],
        ["outlet_id", "int", "FK → dim_outlet"],
        ["categorie", "text", "wachttijd | kwaliteit | prijs | netheid"],
        ["opgelost", "bool", ""],
      ],
    },
    fact_conversion_daily: {
      role: "feit",
      grain: "1 rij per dag",
      pk: "datum",
      columns: [
        ["datum", "date", ""],
        ["museumbezoekers", "int", "totaal museum"],
        ["horecabezoekers", "int", "naar horeca"],
      ],
    },
  };

  /* --------------------------------------------------------------------------
     Hulpfuncties: deterministische RNG + datums (reproduceerbare demo-data)
     ------------------------------------------------------------------------ */
  function mulberry32(seed) {
    return function () {
      seed |= 0;
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  const isoDate = (d) => d.toISOString().slice(0, 10);
  function addDays(d, n) {
    const x = new Date(d);
    x.setDate(x.getDate() + n);
    return x;
  }
  const round2 = (n) => Math.round(n * 100) / 100;

  /* --------------------------------------------------------------------------
     SEED  —  bouwt het volledige datawarehouse op met realistische patronen.
     ------------------------------------------------------------------------ */
  function seed() {
    const rnd = mulberry32(20250611);
    const today = new Date();
    today.setHours(0, 0, 0, 0);

    // ---- DIMENSIES ----
    const dim_outlet = [
      { outlet_id: 1, naam: "Grand Café Loo", type: "daghoreca", capaciteit: 120 },
      { outlet_id: 2, naam: "Tuinkiosk", type: "daghoreca", capaciteit: 60 },
      { outlet_id: 3, naam: "Bovenzaal Restaurant", type: "daghoreca", capaciteit: 80 },
      { outlet_id: 4, naam: "Stalhouderij (Banqueting)", type: "banqueting", capaciteit: 200 },
    ];
    const daghorecaOutlets = dim_outlet.filter((o) => o.type === "daghoreca");

    const menuSeed = [
      ["Koffie", "koffie", 1, 0.45, 3.2],
      ["Cappuccino", "koffie", 1, 0.6, 3.6],
      ["Thee", "koffie", 1, 0.3, 3.0],
      ["Appeltaart Oranje", "gebak", 1, 1.4, 5.5],
      ["Bossche bol", "gebak", 1, 1.1, 4.8],
      ["Loo-lunchbord", "lunch", 1, 4.8, 13.5],
      ["Tosti royaal", "lunch", 1, 2.2, 7.5],
      ["Soep van de tuin", "lunch", 2, 1.6, 6.5],
      ["Broodje kroket", "lunch", 2, 2.0, 6.8],
      ["Limonade", "dranken", 2, 0.4, 3.0],
      ["Wijn per glas", "dranken", 3, 2.1, 6.5],
      ["3-gangen diner", "diner", 3, 12.5, 38.5],
      ["Hoog tea", "diner", 3, 9.0, 29.5],
    ];
    const dim_menu_item = menuSeed.map((m, i) => ({
      item_id: i + 1,
      naam: m[0],
      categorie: m[1],
      outlet_id: m[2],
      inkoopprijs: m[3],
      verkoopprijs: m[4],
    }));

    const dim_event_type = [
      { type_id: 1, naam: "Bruiloft" },
      { type_id: 2, naam: "Zakelijk event" },
      { type_id: 3, naam: "Galadiner" },
      { type_id: 4, naam: "Rondleiding + lunch" },
    ];

    // ---- FEITEN ----
    const fact_sales_daily = [];
    const fact_item_sales_daily = [];
    const fact_labor_daily = [];
    const fact_visitors_hourly = [];
    const fact_dwell_daily = [];
    const fact_events = [];
    const fact_satisfaction_daily = [];
    const fact_complaints = [];
    const fact_conversion_daily = [];

    let eventId = 1;
    let klachtId = 1;

    for (let i = DAYS - 1; i >= 0; i--) {
      const date = addDays(today, -i);
      const ds = isoDate(date);
      const dow = date.getDay(); // 0=zo
      const weekend = dow === 0 || dow === 6;
      // seizoens-/drukteboost (sinusgolf over de periode + ruis)
      const seasonal = 1 + 0.18 * Math.sin((i / DAYS) * Math.PI * 1.5);
      const dayFactor = (weekend ? 1.55 : 1.0) * seasonal * (0.9 + rnd() * 0.2);

      // museumbezoekers van de dag
      const museumVisitors = Math.round((weekend ? 2600 : 1300) * seasonal * (0.85 + rnd() * 0.3));

      // horeca-conversie groeit licht over tijd (verbetering door sturen)
      const convRate = 0.24 + (DAYS - i) / DAYS * 0.06 + (rnd() - 0.5) * 0.04;
      const horecaVisitors = Math.round(museumVisitors * convRate);
      fact_conversion_daily.push({ datum: ds, museumbezoekers: museumVisitors, horecabezoekers: horecaVisitors });

      // verdeel horecabezoekers over daghoreca-outlets
      const split = [0.5, 0.22, 0.28]; // café, kiosk, restaurant
      daghorecaOutlets.forEach((o, idx) => {
        const covers = Math.max(8, Math.round(horecaVisitors * split[idx] * (0.9 + rnd() * 0.2)));
        const transacties = Math.max(5, Math.round(covers * (0.62 + rnd() * 0.12)));

        // item-verkoop per outlet bepaalt de omzet
        const items = dim_menu_item.filter((m) => m.outlet_id === o.outlet_id);
        let omzet = 0;
        items.forEach((it) => {
          const base = covers * (0.12 + rnd() * 0.5);
          const aantal = Math.max(0, Math.round(base * (it.categorie === "diner" ? 0.35 : 1)));
          if (aantal > 0) {
            const r = round2(aantal * it.verkoopprijs);
            omzet += r;
            fact_item_sales_daily.push({ datum: ds, item_id: it.item_id, outlet_id: o.outlet_id, aantal, omzet: r });
          }
        });
        omzet = round2(omzet);
        fact_sales_daily.push({ datum: ds, outlet_id: o.outlet_id, omzet, gasten: covers, transacties });

        // loonkosten: streef ~30%, met ruis. Outlet 3 (restaurant) iets hoger.
        const targetPct = (o.outlet_id === 3 ? 0.34 : 0.29) + (rnd() - 0.5) * 0.08;
        const loonkosten = round2(omzet * targetPct);
        const uren = round2(loonkosten / 18.5); // ~€18,50 all-in
        fact_labor_daily.push({ datum: ds, outlet_id: o.outlet_id, uren, loonkosten });

        // omlooptijd (verblijfsduur) — café korter, restaurant langer
        const baseDwell = o.outlet_id === 3 ? 78 : o.outlet_id === 2 ? 22 : 41;
        fact_dwell_daily.push({
          datum: ds,
          outlet_id: o.outlet_id,
          omlooptijd_min: round2(baseDwell * (0.9 + rnd() * 0.2)),
          metingen: Math.round(covers * 0.3),
        });

        // tevredenheid — verbetert licht over tijd
        const baseScore = 3.9 + (DAYS - i) / DAYS * 0.4 + (rnd() - 0.5) * 0.4;
        const score = Math.min(5, Math.max(3, round2(baseScore)));
        const responses = Math.max(3, Math.round(covers * 0.08));
        fact_satisfaction_daily.push({
          datum: ds,
          outlet_id: o.outlet_id,
          score,
          responses,
          aanbevelers: Math.round(responses * (score - 2.6) / 2.4),
        });

        // bezetting per uur (10:00–18:00), piek rond 13:00
        for (let h = 10; h <= 18; h++) {
          const peak = Math.exp(-Math.pow(h - 13, 2) / 6); // gaussiaan rond lunch
          const aanwezig = Math.max(0, Math.round(o.capaciteit * peak * (weekend ? 1.08 : 0.82) * (0.8 + rnd() * 0.4)));
          const t = new Date(date);
          t.setHours(h, 0, 0, 0);
          fact_visitors_hourly.push({
            tijdstip: t.toISOString(),
            outlet_id: o.outlet_id,
            aanwezig: Math.min(aanwezig, o.capaciteit),
            capaciteit: o.capaciteit,
          });
        }

        // klachten — zeldzaam, vaker bij lage score
        if (rnd() < (score < 4 ? 0.22 : 0.07)) {
          const cats = ["wachttijd", "kwaliteit", "prijs", "netheid"];
          fact_complaints.push({
            klacht_id: klachtId++,
            datum: ds,
            outlet_id: o.outlet_id,
            categorie: cats[Math.floor(rnd() * cats.length)],
            opgelost: rnd() < 0.8,
          });
        }
      });

      // banqueting-events — niet elke dag
      if (rnd() < (weekend ? 0.65 : 0.25)) {
        const type = dim_event_type[Math.floor(rnd() * dim_event_type.length)];
        const gasten = 40 + Math.floor(rnd() * 160);
        const perHead = type.type_id === 1 ? 95 : type.type_id === 3 ? 110 : 55;
        const omzet = round2(gasten * perHead * (0.9 + rnd() * 0.2));
        const marginPct = 0.42 + rnd() * 0.2;
        fact_events.push({
          event_id: eventId++,
          datum: ds,
          type_id: type.type_id,
          gasten,
          omzet,
          directe_kosten: round2(omzet * (1 - marginPct)),
        });
      }
    }

    return {
      _meta: { gegenereerd: new Date().toISOString(), dagen: DAYS, versie: STORAGE_KEY },
      dim_outlet,
      dim_menu_item,
      dim_event_type,
      fact_sales_daily,
      fact_item_sales_daily,
      fact_labor_daily,
      fact_visitors_hourly,
      fact_dwell_daily,
      fact_events,
      fact_satisfaction_daily,
      fact_complaints,
      fact_conversion_daily,
    };
  }

  /* --------------------------------------------------------------------------
     Persistentie-API (LocalStorage)
     ------------------------------------------------------------------------ */
  let _cache = null;

  function hasStorage() {
    try {
      const k = "__test__";
      global.localStorage.setItem(k, "1");
      global.localStorage.removeItem(k);
      return true;
    } catch (e) {
      return false;
    }
  }

  function load() {
    if (_cache) return _cache;
    if (hasStorage()) {
      const raw = global.localStorage.getItem(STORAGE_KEY);
      if (raw) {
        try {
          _cache = JSON.parse(raw);
          return _cache;
        } catch (e) {
          /* corrupte data → opnieuw seeden */
        }
      }
    }
    _cache = seed();
    persist();
    return _cache;
  }

  function persist() {
    if (!_cache) return { ok: false };
    if (hasStorage()) {
      try {
        global.localStorage.setItem(STORAGE_KEY, JSON.stringify(_cache));
        return { ok: true, mode: "localStorage" };
      } catch (e) {
        return { ok: false, error: e.message }; // bv. quota overschreden
      }
    }
    return { ok: true, mode: "memory" }; // valt terug op in-memory
  }

  function reset() {
    if (hasStorage()) global.localStorage.removeItem(STORAGE_KEY);
    _cache = seed();
    persist();
    return _cache;
  }

  function table(name) {
    return load()[name] || [];
  }

  function storageInfo() {
    const db = load();
    let bytes = 0;
    try {
      bytes = new Blob([JSON.stringify(db)]).size;
    } catch (e) {
      bytes = JSON.stringify(db).length;
    }
    return {
      mode: hasStorage() ? "LocalStorage" : "In-memory (geen LocalStorage beschikbaar)",
      key: STORAGE_KEY,
      bytes,
      gegenereerd: db._meta.gegenereerd,
      dagen: db._meta.dagen,
    };
  }

  global.MuseumDB = { SCHEMA, load, reset, persist, table, storageInfo, STORAGE_KEY };
})(typeof window !== "undefined" ? window : globalThis);
