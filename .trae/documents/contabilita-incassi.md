# Contabilità e Gestione Incassi — Guida funzionale

Documento di riferimento della sezione **Contabilità** del gestionale per musicista
singolo. Descrive tutti i flussi operativi: dalla registrazione di un servizio
(lezioni, concerti, DJ set, eventi) fino alla registrazione definitiva dell'importo
nel bilancio.

---

## 1. Flusso completo di un incasso

```
① Servizio registrato (Dashboard/Concerti/Insegnamento)
        │  l'evento contiene: grossFee (pattuito), netFee, date, type
        ▼
② Servizio visibile in Contabilità → sezione "Pagamenti"
        │  riga evento con Pattuito + stato (Da pagare / Parziale / Pagato)
        ▼
③ Registrazione incasso (form) → salva in mm_service_payments
        │  importo, metodo, modalità (fuori fattura / fattura / cooperativa)
        ▼
④ Tracciamento automatico del residuo
        │  Ricevuto = Σ importi effettivi · In attesa = max(0, Pattuito − Ricevuto)
        ▼
⑤ Registrazione definitiva nel bilancio
        │  Riepilogo → "Bilancio di cassa" = Incassato totale − Uscite totali
        ▼
⑥ Notifiche in tempo reale + badge sul menu "Contabilità"
```

Ogni passaggio è persistito su `localStorage` (nessun dato "finto": i totali sono
sempre ricalcolati dalle righe salvate).

---

## 2. Struttura della pagina

In alto una **barra di navigazione a 4 sezioni** (con riepilogo live nel sottotitolo):

| Pulsante | Contenuto | Meta mostrata |
|---|---|---|
| **Pagamenti** | Registrazione e stato degli incassi per servizio | Incassato totale |
| **Entrate** | Tabella eventi del periodo (Lordo / Netto) | n° eventi · Netto |
| **Uscite** | Tabella spese del periodo (percorsi → totale) | n° spese · Totale |
| **Riepilogo** | Card di sintesi + totali pattuito/ricevuto/in attesa | Bilancio netto |

Il **selettore periodo** (in alto a destra) filtra le sezioni *Entrate*, *Uscite* e le
card di sintesi del *Riepilogo*. Di default è selezionato il mese più recente;
scegliendo **"Tutto il periodo"** si vede l'intero storico.

> Nota: i totali di cassa e i residui (Pattuito/Ricevuto/In attesa, Bilancio di cassa)
> sono **sempre sullo storico completo**, perché rappresentano lo stato reale degli
> incassi (ciò che è ancora dovuto non dipende dal filtro mese).

---

## 3. Sezione Pagamenti

### 3.1 Schede Concerti / Lezioni
- La scheda **Lezioni** compare solo se il profilo è impostato come **insegnante** (`isTeacher`).
- Il pulsante **"Apri/Chiudi tool fiscale"** mostra due simulatori (vedi §5).

### 3.2 Concerti — vista **Band** ed **Elenco**
Il toggle *Band / Elenco* cambia la raggruppazione:
- **Band**: eventi raggruppati per nome band. Ogni gruppo mostra cadenza
  (*A serata* / *Mensile - acconto|bonifico*), n° eventi e Incassato/Pattuito.
  Cliccando il gruppo si espandono gli eventi.
- **Elenco**: lista piatta di tutti i concerti.

In entrambe le viste ogni evento mostra: data, titolo, band, cadenza, **Pattuito**,
**Ricevuto** e un **badge di stato**.

### 3.3 Badge di stato (per evento)
| Stato | Condizione |
|---|---|
| **Da pagare** | Ricevuto = 0 |
| **Parziale** | 0 < Ricevuto < Pattuito |
| **Pagato** | Ricevuto ≥ Pattuito (e Pattuito > 0) |

### 3.4 Pulsanti per evento (tutti interattivi)
- **Mini tasse** → apre/chiude il mini tool fiscale dell'evento (vedi §5).
- **+** (solo concerti "a serata") → apre il form di registrazione incasso.
- **Acconto** / **Bonifico** (solo concerti mensili) → aprono il form nel rispettivo modo.
- **Rimuovi / Elimina** → elimina un pagamento registrato (con conferma).
- Azioni cooperativa: **"Netto pulito ricevuto"** / **"Costi inviati a cooperativa"**
  → segnano il pagamento come *Regolato con cooperativa*.

### 3.5 Credito mensile di band
Per le band con cadenza mensile il pulsante **"Aggiungi acconto/bonifico"** apre un box
che salva un **credito in esubero** (`mm_band_credits`), usato per coprire gli eventi
effettuati nella mensilità. Il pulsante **Salva** è disabilitato finché importo ≤ 0.

---

## 4. Form di registrazione pagamento

Campi e comportamento:

| Campo | Note |
|---|---|
| **Importo ricevuto (€)** | Obbligatorio (> 0), altrimenti **Salva** è disabilitato |
| **Tipo pagamento** | Acconto / Saldo / Mensile |
| **Metodo** | Contanti, Bonifico, Assegno, POS |
| **Modalità di pagamento** | Pattuito fuori fattura · In fattura diretta · (mensili) Pattuito in fattura gruppo |
| **IVA (%)** | Solo "In fattura diretta"; imponibile + IVA = totale fattura |
| **Includi spese in fattura** | Solo se esistono spese rimborsabili sull'evento |
| **Esente ENPALS/INPS** | Applica regime agevolato |
| **Commissione cooperativa %** + **Costo fisso (€)** | Visibili nel flusso cooperativa |
| **Note** | Testo libero |

**Regole automatiche di coerenza:**
- *Pattuito fuori fattura* → consente **solo** il metodo **Contanti**.
- Metodo **tracciato** (bonifico/assegno/POS) → forza la modalità **In fattura diretta**.
- Per i concerti **a serata** il pagamento è **Saldo immediato** (tipo non editabile).
- Se l'importo ricevuto è **inferiore** al pattuito, viene mostrata la *"Differenza
  fuori fattura"* ed è aggiunta automaticamente alle note del pagamento.

**Flusso cooperativa (bonifico/POS/assegno):** il lordo va alla cooperativa, il
musicista riceve il **netto pulito** = Lordo − Costi cooperativa.
**Flusso cooperativa (contanti):** il musicista incassa il lordo e versa alla
cooperativa solo i costi fattura.

---

## 5. Mini tool tasse (pulsante "Mini tasse")

Pannello a comparsa sulla destra di ogni evento. Mostra in tempo reale:

**Input:** Lordo, Modalità fiscale (`Cooperativa` / `Associazione` / `Partita IVA`).
- Se **non** P.IVA: Costo cooperativa % e Contributi/tasse coop %.
- Se **P.IVA**: Regime (`Ordinario` / `Forfettario` / `Esente EAPS`), Scaglione IRPEF
  (23/33/43%), Imposta sostitutiva %, IRAP %, INAIL %.

**Output calcolati:**
- *Costi ente/cooperativa* = Lordo × (Costo coop% + Contributi coop%) / 100
- *Accantonamento tasse* (solo P.IVA) = Lordo × (Aliquota diretta + IRAP% + INAIL%) / 100
  - aliquota diretta = sostitutiva (forfettario) · 0 (esente EAPS) · scaglione IRPEF (ordinario)
- *Netto immediato* = Lordo − Costi ente/cooperativa (P.IVA: Lordo)
- *Netto stimato finale* = Lordo − (Costi coop **oppure** Accantonamento tasse)

### 5.1 Detrazioni / crediti d'imposta e pulsante "+"
Sotto i risultati c'è il blocco **"Detrazioni / crediti d'imposta"** con il pulsante **"+"**.

- **Comportamento del "+"**: aggiunge una **riga di detrazione vuota** associata
  *permanentemente* a quel servizio (persistita in `mm_tax_deductions`).
- Ogni riga è composta da:
  - **Tipo** → `Detrazione` (abbassa le tasse dovute) o `Credito` (credito d'imposta riconosciuto)
  - **Descrizione** (testo libero, es. "spese strumenti", "previdenza")
  - **Importo (€)**
  - **Cestino** → rimuove la riga
- Ogni modifica viene salvata **subito** su localStorage (nessun pulsante "salva" separato).
- Il totale alimenta i campi **"Con detrazioni/crediti"** e **"Netto stimato con
  detrazioni"** = Netto stimato finale + Σ detrazioni.
- Il totale complessivo di tutti i servizi compare nella card **"Detrazioni / crediti
  fiscali"** del Riepilogo.

---

## 6. Tracciamento automatico degli importi

Per ogni servizio il sistema calcola automaticamente (senza intervento manuale):

| Grandezza | Formula |
|---|---|
| **Pattuito** | `grossFee` dell'evento |
| **Ricevuto** | Σ importi **effettivi** dei pagamenti dell'evento |
| **Residuo (In attesa)** | `max(0, Pattuito − Ricevuto)` |
| **Stato** | Da pagare / Parziale / Pagato (vedi §3.3) |

**Importo effettivo** (gestione cooperativa inclusa):
- pagamento normale → `receivedAmount`
- cooperativa, in attesa del netto dalla coop → **0** (non ancora incassato)
- cooperativa, altrimenti → `cooperativeNetAmount` (netto pulito)

Totali aggregati (Riepilogo → tabella *Pattuito / Ricevuto / In attesa*):
- **Concerti**, **Lezioni** e **Totale generale**, ognuno con Pattuito, Ricevuto e In attesa.

---

## 7. Notifiche in tempo reale

Il servizio di notifica controlla i dati ogni 5 secondi (stessa scheda) e reagisce
immediatamente alle modifiche di `mm_service_payments` / `mm_events` (altre schede).

| Tipo notifica | Quando scatta | Azione al clic |
|---|---|---|
| **Pagamento ricevuto** | Viene registrato un nuovo pagamento | Apre Contabilità |
| **Incasso in attesa** | Servizio passato con residuo > 0 | Apre Contabilità **sull'evento** |
| **Scadenza imminente** | Servizio entro **7 giorni** con residuo > 0 | Apre Contabilità **sull'evento** |
| **Bilancio — incassi in attesa** | Riepilogo giornaliero (max 1/giorno) se esistono residui | Apre Contabilità |
| **Nuova richiesta** | Nuova richiesta di prenotazione (preesistente) | Apre Comunicazione |

- **Badge sul menu "Contabilità"**: numero di servizi con incasso in attesa
  (concerti, DJ set, lezioni non annullati con residuo > 0).
- **Toast**: compare in-app, è **cliccabile** e naviga alla destinazione.
- **Notifica browser**: se l'utente concede il permesso; anche il suo clic naviga.
- Le notifiche per pagamenti/scadenze **già presenti all'avvio** non vengono
  ripetute (nessuno spam): il sistema memorizza lo stato già notificato.

Sorgenti dati allineate alla pagina Contabilità: gli eventi sono letti con la stessa
funzione (`readEventsWithBackfill`) e gli importi con la stessa logica, così badge e
notifiche **coincidono** con i numeri mostrati nel Riepilogo.

---

## 8. Riepilogo e bilancio

### 8.1 Card di sintesi
| Card | Valore | Base |
|---|---|---|
| Totale lordo | Σ `grossFee` eventi | periodo |
| Totale netto | Σ `netFee` eventi | periodo |
| Totale spese | Σ `totalExpense` spese | periodo |
| Bilancio netto | Netto − Spese | periodo |
| **Bilancio di cassa** | **Incassato totale − Uscite totali** | storico |
| Detrazioni / crediti fiscali | Σ detrazioni | storico |
| Fatturato concerti (soglia 5.000€) | Fatturato in fattura dell'anno + residuo | anno |

- **Bilancio di cassa** è la "registrazione definitiva": quanto è realmente entrato
  meno quanto è realmente uscito. Verde se ≥ 0, rosso se < 0.
- **Soglia 5.000€**: somma delle basi imponibili dei concerti fatturati
  (fattura diretta o cooperativa) nell'anno corrente, con **residuo** fino a 5.000€.

### 8.2 Simulatori fiscali (tool fiscale dei Pagamenti)
- **Trattenute serata fatturata**: IRAP, trattenuta per componente (con minimo e
  deduzione forfettaria), totale trattenute, imponibile per componente e avviso se
  < 60€.
- **IRPEF (scaglioni)**: carico 23% / 33% / 43% (soglie 28k / 50k), addizionali
  regionali/comunali, totale imposte stimate.

---

## 9. Formule di calcolo (riferimento)

```
Lordo evento            = event.grossFee
Netto evento            = event.netFee
Ricevuto evento         = Σ effectiveReceivedAmount(pagamenti dell'evento)
Residuo evento          = max(0, Lordo − Ricevuto)

effectiveReceivedAmount = receivedAmount                              (non cooperativa)
                        = 0                                           (coop. in attesa netto)
                        = cooperativeNetAmount                        (coop. altro)

Costi cooperativa %     = receivedAmount × (coopFee% + coopTax%) / 100
Accantonamento tasse %  = receivedAmount × (aliquota diretta + IRAP% + INAIL%) / 100
Netto cooperativa       = receivedAmount − Costi cooperativa
Netto stimato mini tool = gross − (Costi coop | Accantonamento tasse)
Netto con detrazioni    = Netto stimato + Σ detrazioni/crediti

Bilancio netto          = Σ netFee (periodo) − Σ totalExpense (periodo)
Bilancio di cassa       = Σ incassato effettivo (storico) − Σ uscite (storico)

IVA                     = imponibile × IVA% / 100
Totale fattura          = imponibile + IVA
```

Tutti i valori monetari sono arrotondati a 2 decimali (`round2`) prima di essere
sommati/mostrati, per evitare errori di virgola mobile.

---

## 10. Dati persistiti (localStorage)

| Chiave | Contenuto |
|---|---|
| `mm_events` | Servizi (concerti, DJ set, lezioni) |
| `mm_expenses` | Uscite / itinerari |
| `mm_service_payments` | Pagamenti registrati |
| `mm_tax_deductions` | **Detrazioni/crediti fiscali per servizio** |
| `mm_band_credits` | Crediti mensili di band |
| `mm_contacts` / `mm_concerts` | Anagrafica band (cadenza, nome) |
| `mm_profile_snapshot` | Profilo/ruoli (cooperativa, esenzioni) |
| `mm_notif_accounting_summary` | Data ultimo riepilogo bilancio inviato |

---

## 11. Verifiche eseguite

- **Build**: `npx nx build musicista --skip-nx-cache` → **OK** (nessun errore).
- **Lint**: `npx nx lint musicista` → **"All files pass linting."**.
- **Interattività**: tutti i pulsanti/select/checkbox della sezione hanno un handler;
  nessun elemento non interattivo.
- **Calcoli**: verificate le formule di §9 (casi: pattuito pieno, acconto parziale,
  pagamento cooperativa, detrazioni, scaglioni IRPEF, IVA, bilancio di cassa).
- **Coerenza notifiche ↔ pagina**: badge, notifiche e totali usano la stessa sorgente
  eventi e la stessa logica di importo effettivo.
