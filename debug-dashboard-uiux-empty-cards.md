# Debug Session: dashboard-uiux-empty-cards
**Session ID**: `dashboard-uiux-empty-cards`
**Status**: [OPEN]
**Data**: 2026-09-22
**Browser**: Integrated Browser MCP (Chrome)
**Bug fornito da utente (screenshot)**:
- Card **Accesso Rapido**: 6 rettangoli arrotondati TUTTI VUOTI (nessuna icona, testo, numero)
- **Calendario Eventi** settembre 2026: celle (30 ago-4 set) vuote — nessun chip nonostante Hero Stats mostri **163 EVENTI TOTALI**
- Card **Notifiche & Alert**: "PAGAMENTI DA CONFERMARE" con pallino blu ma contenuto vuoto
- Oggi 22/09 ma la view mostra ultima settimana di agosto / prima di settembre

## 🧪 Ipotesi Falsificabili (3-5)
| ID | Ipotesi | Previsione verificabile |
|----|---------|--------------------------|
| H-A | Accesso Rapido: proprietà TS `quickAccessItems` array vuoto / undefined / `*ngFor` non renderizza per condizione falsy | `quickAccessItems.length === 0` || `!!quickAccessItems === false` |
| H-B | Accesso Rapido: CSS bug (skeleton loading, `color:transparent`, `opacity:0`, testo bianco su sfondo bianco) | Evaluate `getComputedStyle` testo contenuto nei rettangoli: `color == background` o `display:none`. HTML innerHTML è popolato ma non visibile. |
| H-C | Calendario: `buildCalendar()` riempie `calendarWeeks` ma `cell.events.length = 0` per bug in `filterEventsByRoles()` o match date (ISO string vs Date, timezone) | `allEvents.length === 163` ma `sum(cell.events.length over calendarWeeks) === 0` |
| H-D | Calendario: eventi ci sono ma `.cal-chip` ha CSS rotto da ultima modifica `cursor:pointer` (indentazione nested sbagliata in `.cal-day` → regole non applicate / override `display:none`) | Evaluate `document.querySelectorAll('.cal-chip').length === 0` oppure `display === 'none'` / `height === 0` |
| H-E | Notifiche & Alert: array `pendingNotifications` o `pendingPaymentsToConfirm` null/undefined oppure la card mostra scheletro ma contenuto non ancora bindato | `document.querySelector('.notifche-alert-body').innerText.length < 3` e proprietà TS ha 0 elementi |

## Strumenti usati
- Integrated Browser MCP: snapshot, evaluate, click
- Grep / Read sorgenti dashboard.component.html / .scss / .ts
- Debug Server POST log

## Stato evidenze
| Ipotesi | Stato | Evidenza |
|---------|-------|----------|
| H-A | [pending] | — |
| H-B | [pending] | — |
| H-C | [pending] | — |
| H-D | [pending] | — |
| H-E | [pending] | — |
