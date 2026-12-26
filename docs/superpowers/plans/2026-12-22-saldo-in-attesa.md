# Piano di implementazione: dall'avviso al saldo

> Esecuzione: usare `executing-plans` per il lavoro in questa sessione oppure `subagent-driven-development` per attività delegate.

**Obiettivo:** dall'avviso di saldo al modulo dell'evento con una sola attivazione, senza una nuova ricerca.

**Architettura:** la Dashboard trasmette l'identità dell'evento. Contabilità sceglie il modulo appropriato con i propri metodi; la Dashboard non calcola né registra il pagamento.

**Tecnologie:** Angular 17, Router, SCSS del componente, Nx.

**Specifica:** [Lavorare nelle singole sezioni](../specs/2026-12-22-sezioni-operative-design.md).

## Vincoli

Non cambiare le condizioni che generano gli avvisi, le formule, il salvataggio né il database. Conservare i percorsi da Concerti con parametri espliciti e il credito mensile per band senza un singolo evento.

## Casi da verificare

Concerto a serata con acconto; concerto mensile senza cadenza nell'URL; lezione per un docente; identificativo non disponibile; evento lontano dall'inizio dell'elenco su smartphone.

## 1. Collegamento corretto dalla Dashboard

- [ ] Preparare due eventi con lo stesso titolo ma ID diversi in dati locali isolati. Verificare che l'avviso del secondo, prima della modifica, non apra il suo modulo.
- [ ] In `src/app/features/dashboard/dashboard.component.html`, sostituire il contenitore cliccabile di `pendingBalanceAlerts` con un link a `/accounting` con `eventId: a.id` e `source: 'dashboard'`. Mantenere importi, titolo e controparte. Adeguare solo gli stili locali necessari per focus e leggibilità.
- [ ] Con tastiera e puntatore verificare che l'URL identifichi il secondo evento. Non modificare il percorso degli altri tipi di avvisi.

## 2. Apertura nella sezione competente

- [ ] In `src/app/features/accounting/accounting.component.ts`, verificare `applyRouteContext()` con un concerto mensile senza `paymentCadence`: non deve impostare per errore il saldo immediato. Riutilizzare la selezione di cadenza e modulo dell'apertura manuale, mantenendo la precedenza dei parametri espliciti da Concerti.
- [ ] Rendere la riga aperta raggiungibile e visibile dopo il rendering, senza cambiare lo scroll delle normali visite a Contabilità. Per le lezioni rispettare `isTeacher`; per ID non disponibili non selezionare eventi alternativi.
- [ ] Su desktop e smartphone verificare i cinque casi sopra, il ritorno con Indietro e il percorso mensile già esistente da Concerti. Confrontare i pagamenti prima e dopo la sola navigazione: nessuna nuova registrazione.
- [ ] Eseguire `npm run lint` e `npm run build`. Riportare separatamente i risultati del browser e quelli di compilazione.
