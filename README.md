# Museumhoreca — Stuurdashboard (demo)

Een volledig lokaal draaiende demo die **Advies 1 ("Verbeter de data-inrichting en durf er op te sturen")** implementeert voor museumhoreca, met Paleis Het Loo als context.

## Starten

Geen installatie, geen server, geen internet nodig:

1. Pak de map uit.
2. Dubbelklik op **`index.html`** (opent in je browser).

De eerste keer bouwt de app automatisch een demo-datawarehouse op en bewaart dat in **LocalStorage**. Bij een volgende keer wordt diezelfde data hergebruikt. Via **Database → Hergenereer demo-data** maak je een verse set.

## Wat de demo laat zien

| Advies | Implementatie |
|---|---|
| Bouw dashboards waar keuzes op gemaakt kunnen worden | Filters voor **periode** (7/30/90 dagen) en **outlet** — alles herrekent live |
| Zorg dat hierbinnen deep-dives gemaakt kunnen worden | Klik op een KPI → **drawer** met definitie, formule, onderliggende query en trend |
| Stel integrale KPI's op | **Overzicht** met stuur-KPI's; status t.o.v. streefwaarde (groen/oranje/rood) |
| Daghoreca | Gem. besteding, personeelskosten % van omzet |
| Bezoekers | Bezettingsgraad, omlooptijd, drukte per uur |
| Menu | Bijdrage per item, bestsellers |
| Banqueting | Aantal events, omzet per event, marge per event |
| Gastbeleving | Tevredenheidsscores, conversie, klachten |
| Database-inrichting tonen | Aparte **Database**-weergave met het volledige star schema |

## Architectuur — drie gescheiden lagen

```
index.html
   │
   ├─ database.js   DATABASELAAG   star schema + seed-data + LocalStorage-persistentie
   │                                (dim_* / fact_* tabellen, SCHEMA-metadata)
   │
   ├─ backend.js    BACKEND/API    KPI-berekeningen met streefwaarden + filters
   │                                (de UI rekent zelf niets uit)
   │
   └─ frontend.js   FRONTEND       dashboards, deep-dives, SVG-grafieken
                                    (geen externe libraries)
```

### Database-inrichting (star schema)

Dimensies: `dim_outlet`, `dim_menu_item`, `dim_event_type`
Feiten: `fact_sales_daily`, `fact_item_sales_daily`, `fact_labor_daily`,
`fact_visitors_hourly`, `fact_dwell_daily`, `fact_events`,
`fact_satisfaction_daily`, `fact_complaints`, `fact_conversion_daily`

De meeste feiten staan op **dag-grain** (1 rij per dag × outlet); bezoekers staan op **uur-grain**. Daardoor blijft de hele dataset klein (~380 KB) én demonstreert ze dimensioneel modelleren. Elke KPI is herleidbaar tot precies één brontabel — de deep-dive toont die query.

## LocalStorage als database

LocalStorage is hier de lokale stand-in voor een echte database. De volledige inhoud staat onder de sleutel `museumhoreca_dwh_v1`. Knoppen in de Database-weergave: **Exporteer JSON** (download de hele dataset) en **Hergenereer demo-data** (reset). Is LocalStorage niet beschikbaar (bv. strikte privacymodus), dan valt de app automatisch terug op in-memory data.

## Voor in de les / als startpunt

Goede uitbreidingen om met studenten op door te bouwen:

- Streefwaarden instelbaar maken (de "durf te sturen"-knop letterlijk in de UI).
- Een echte database eronder: `database.js` vervangen door een SQLite-WASM- of API-laag, met dezelfde interface (`MuseumDB.table(...)`). De backend- en frontendlaag hoeven dan niet te veranderen.
- Drill-down van outlet naar individuele bonnen (transactie-grain toevoegen).
- Alerts/signalen wanneer een KPI in het rood schiet.
