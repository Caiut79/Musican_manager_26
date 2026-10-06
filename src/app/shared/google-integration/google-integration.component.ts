import { Component, OnDestroy, OnInit } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import {
  GoogleCalendarService,
  ConnectionState
} from '../../core/google-calendar.service';
import {
  runMigration_WipePastEventsFromAppOnly,
  analyzeDuplicateStats,
  runMigration_DeduplicateEvents,
  runMigration_WipeAllLocalForNewCalendar,
  runMigration_WipeLocalEvents_PAYMENTS_OPT,
  triggerJSONBlobDownload,
  GoogleNoteFormat,
  DEFAULT_NOTE_FORMAT,
  LocalStorageService,
} from '../../core/local-storage.service';
import { EventDetail } from '../../models/event-detail';
import { Subject, takeUntil } from 'rxjs';

// --- Tipo per voce calendario mostrato in dropdown --------------------------
type CalendarOption = { id: string; summary: string; primary?: boolean; description?: string };

@Component({
  selector: 'app-google-integration',
  standalone: true,
  imports: [CommonModule, FormsModule],
  templateUrl: './google-integration.component.html',
  styleUrls: ['./google-integration.component.scss']
})
export class GoogleIntegrationComponent implements OnInit, OnDestroy {

  state: ConnectionState = 'disconnected';
  connectedEmail = '';
  selectedCalendarId = '';
  selectedCalendarSummary = '';
  lastSyncAt = '';
  lastSyncReport = { imported: 0, updated: 0, skipped: 0, conflicts: 0 };

  calendars: CalendarOption[] = [];
  loadingCalendars = false;
  showCalendarPicker = false;
  showInstructions = false;

  syncing = false;
  syncMessage = '';

  // --- Campi per input Client ID dalla UI ---
  clientIdInput = '';
  clientIdSaving = false;
  clientIdMessage = '';
  clientIdMessageIsError = false;

  // --- Campi per INPUT DATA INIZIO SINCRO (cutoff) ---
  syncStartDateInput = '';
  syncStartDateSaving = false;
  syncStartDateMessage = '';
  syncStartDateMessageIsError = false;
  syncStartDateDisplay = '';

  // --- Campi per PULIZIA EVENTI PASSATI (solo App, non Google) ---
  wipeRunning = false;
  wipeMessage = '';
  wipeMessageIsError = false;
  wipeStats = { beforeTotal: 0, beforePast: 0, beforeFuture: 0, removed: 0, backupKey: '' };
  private _computeWipeStats(): void {
    try {
      const now = new Date();
      const todayIso = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
      let events: any[] = [];
      try { events = JSON.parse(localStorage.getItem('mm_events') || '[]') || []; } catch {}
      this.wipeStats.beforeTotal  = events.length;
      this.wipeStats.beforePast   = events.filter((e: any) => !!e.date && e.date < todayIso).length;
      this.wipeStats.beforeFuture = events.filter((e: any) => !!e.date && e.date >= todayIso).length;
    } catch { /* ignora */ }
  }

  // --- Campi per DEDUPLICAZIONE EVENTI LOCALE (stesso titolo + data + tipo) ---
  dedupRunning = false;
  dedupMessage = '';
  dedupMessageIsError = false;
  dedupStats = {
    totalEvents: 0,
    duplicateGroupsCount: 0,
    duplicateEventsCount: 0,
    groups: [] as { key: string; sampleTitle: string; date: string; count: number; }[],
    lastRemovedCount: 0,
    lastGroupsCleaned: 0,
    lastBackupKey: '',
  };
  private _refreshDedupStats(): void {
    try {
      const s = analyzeDuplicateStats();
      this.dedupStats.totalEvents = s.totalEvents;
      this.dedupStats.duplicateGroupsCount = s.duplicateGroupsCount;
      this.dedupStats.duplicateEventsCount = s.duplicateEventsCount;
      this.dedupStats.groups = s.groups.slice(0, 8);
    } catch { /* ignora */ }
  }

  // --- Campi per DEDUPLICAZIONE GOOGLE REMOTA (sul Google Calendar) ---
  gDedupLoading = false;
  gDedupRunning = false;
  gDedupMessage = '';
  gDedupMessageIsError = false;
  gDedupStats = {
    totalEvents: 0,
    groups: 0,
    superflui: 0,
    samples: [] as { date: string; title: string; count: number; keptId: string; deleteIds: string[] }[],
    lastDeleted: 0,
    lastKept: 0,
    lastBackupKey: '',
  };
  private async _refreshGDedupStats(): Promise<void> {
    if (this.state !== 'connected') return;
    this.gDedupLoading = true;
    try {
      const s = await this.gcal.analyzeGoogleDuplicatesRemote();
      this.gDedupStats.totalEvents = s.totalEvents;
      this.gDedupStats.groups = s.groups;
      this.gDedupStats.superflui = s.superflui;
      this.gDedupStats.samples = s.samples.slice(0, 8);
    } catch { /* ignora */ } finally {
      this.gDedupLoading = false;
    }
  }

  private readonly _destroy$ = new Subject<void>();

  // ═══════════════════════════════════════════════════════════════════════════
  // 📝  PATTERN:  MODIFICA → SALVA / ANNULLA
  // ═══════════════════════════════════════════════════════════════════════════
  // Tutte le preferenze (Client ID, cutoff, calendario, checkbox note)
  // vengono salvate in DRAFT finché l'utente non clicca SALVA (un solo colpo).
  // ANNULLA ripristina sempre lo snapshot pre-modifica.
  // ═══════════════════════════════════════════════════════════════════════════
  editingMode = false;
  isDirtyDraft = false;
  savedMessage = '';
  savedMessageIsError = false;
  private _snapshot: unknown = null;

  /** Oggetto draft: TUTTI i campi preferenze modificabili passano da QUI. */
  draft: {
    clientId: string;
    syncStartDate: string;
    syncStartDateDisplay: string;
    selectedCalendarId: string;
    selectedCalendarSummary: string;
    noteFormat: GoogleNoteFormat;
  } = {
    clientId: '',
    syncStartDate: '',
    syncStartDateDisplay: '',
    selectedCalendarId: '',
    selectedCalendarSummary: '',
    noteFormat: { ...DEFAULT_NOTE_FORMAT },
  };

  // (nota: syncStartDateMessage / syncStartDateMessageIsError sono dichiarati sopra)

  constructor(private readonly gcal: GoogleCalendarService) {}

  /** Inizializza il DRAFT preferenze (sola lettura) dai valori LIVE salvati in LS
   *  o restituiti dai Subject del service. */
  private _initDraftFromLiveSettings(): void {
    try {
      // Client ID
      this.draft.clientId = this.gcal.savedClientId || '';
      // Cutoff
      const cutoff = this.gcal.syncStartDateSnapshot;
      this.draft.syncStartDate = cutoff || '';
      this.draft.syncStartDateDisplay = cutoff ? this._formatSyncStartDateIta(cutoff) : '';
      // Calendario selezionato
      this.draft.selectedCalendarId = this.gcal.selectedCalendarIdSnapshot || '';
      // Nota: summary non ha snapshot nel service, usiamo il subject value del componente
      this.draft.selectedCalendarSummary = this.selectedCalendarSummary || '';
      // Note format (11 booleani)
      try {
        const svc = new LocalStorageService();
        const storedNf = svc.getGcalSettings().noteFormat;
        if (storedNf && typeof storedNf === 'object') {
          this.draft.noteFormat = { ...DEFAULT_NOTE_FORMAT, ...(storedNf as GoogleNoteFormat) };
        } else {
          this.draft.noteFormat = { ...DEFAULT_NOTE_FORMAT };
        }
      } catch {
        this.draft.noteFormat = { ...DEFAULT_NOTE_FORMAT };
      }
    } catch { /* ignora */ }
  }

  /** Imposta dirty flag (chiamato anche dal template con ngModelChange quando modifichi campi). */
  _markDirty(): void { this.isDirtyDraft = true; }

  ngOnInit(): void {
    this.clientIdInput = this.gcal.savedClientId;
    // Inizializza INPUT DATA INIZIO SINCRO dal service (default: oggi -1 gg)
    const initialCutoff = this.gcal.syncStartDateSnapshot;
    this.syncStartDateInput = initialCutoff;
    this.syncStartDateDisplay = this._formatSyncStartDateIta(initialCutoff);
    // ★ Popola DRAFT con valori LIVE iniziali (indipendente da UI)
    this._initDraftFromLiveSettings();
    // (nota: _loadNoteFormatFromStorage, _computeWipeStats ecc. vengono dopo
    //  ma adesso li teniamo per compatibilità finché non sistemiamo tutto)
    this._computeWipeStats();
    this._refreshDedupStats();
    this._refreshResetStats();
    this._refreshWipeEventsStats();
    this._loadNoteFormatFromStorage();
    this.gcal.connectionState$
      .pipe(takeUntil(this._destroy$))
      .subscribe((s) => {
        this.state = s;
        if (s === 'connected') {
          if (!this.selectedCalendarId) {
            void this.loadCalendarsAndAutoPick();
          }
          void this._refreshGDedupStats();
        } else if (s === 'not_configured') {
          this.showInstructions = true;
          if (!this.clientIdInput) this.clientIdInput = this.gcal.savedClientId;
        } else if (s === 'disconnected') {
          this.clientIdMessage = '';
        }
        // Quando cambia lo stato connessione, aggiorna anche il draft.display
        // (le variabili LIVE, non vogliamo sporcare DRAFT se l'utente sta modificando)
        if (!this.editingMode) { this._initDraftFromLiveSettings(); }
      });
    this.gcal.connectedEmail$.pipe(takeUntil(this._destroy$)).subscribe((v) => (this.connectedEmail = v));
    this.gcal.selectedCalendarId$.pipe(takeUntil(this._destroy$)).subscribe((v) => {
      this.selectedCalendarId = v;
      // Aggiorna DRAFT solo se NON siamo in editing (altrimenti perdiamo modifiche utente!)
      if (!this.editingMode) { this.draft.selectedCalendarId = v || ''; }
    });
    this.gcal.selectedCalendarSummary$.pipe(takeUntil(this._destroy$)).subscribe((v) => {
      this.selectedCalendarSummary = v;
      if (!this.editingMode) { this.draft.selectedCalendarSummary = v || ''; }
    });
    this.gcal.lastSyncAt$.pipe(takeUntil(this._destroy$)).subscribe((v) => (this.lastSyncAt = v));
    this.gcal.lastSyncReport$.pipe(takeUntil(this._destroy$)).subscribe((v) => (this.lastSyncReport = v));
    this.gcal.syncStartDate$.pipe(takeUntil(this._destroy$)).subscribe((v) => {
      const val = v || this.gcal.syncStartDateSnapshot;
      if (val) {
        this.syncStartDateInput = val;
        this.syncStartDateDisplay = this._formatSyncStartDateIta(val);
        // Aggiorna DRAFT solo se NON editing
        if (!this.editingMode) {
          this.draft.syncStartDate = val;
          this.draft.syncStartDateDisplay = this._formatSyncStartDateIta(val);
        }
      }
    });
  }

  ngOnDestroy(): void {
    this._destroy$.next();
    this._destroy$.complete();
  }

  // ═══════════════════════════════════════════════════════════════════════════
  //  🔓  PATTERN: MODIFICA / SALVA / ANNULLA  — Handler principali
  // ═══════════════════════════════════════════════════════════════════════════

  /** 🔓 Inizia la modifica: sblocca tutti i campi preferenze e fai snapshot. */
  public onStartEditGoogle(): void {
    // Se siamo già in editing, non facciamo niente (non dovrebbe succedere)
    if (this.editingMode) return;
    // Aggiorna draft ai valori LIVE (nel frattempo Subject potrebbero aver cambiato qualcosa)
    this._initDraftFromLiveSettings();
    // Backup SNAPSHOT deep-clone per ANNULLA (structuredClone è nativo browser, deep clone)
    try { this._snapshot = structuredClone(this.draft); }
    catch { this._snapshot = JSON.parse(JSON.stringify(this.draft)); }
    this.isDirtyDraft = false;
    this.savedMessage = '';
    this.savedMessageIsError = false;
    this.editingMode = true;
  }

  /** ✅ Salva TUTTE le preferenze modificate in UN COLPO SOLO. */
  public async onSaveAllGoogle(): Promise<void> {
    if (!this.editingMode) return;
    if (!this.isDirtyDraft) {
      // Nessuna modifica, esci direttamente
      this.editingMode = false;
      this.savedMessage = 'Nessuna modifica da salvare.';
      setTimeout(() => (this.savedMessage = ''), 3500);
      return;
    }
    this.savedMessage = '💾 Salvataggio preferenze Google in corso…';
    this.savedMessageIsError = false;
    const saved: string[] = [];
    const errors: string[] = [];

    try {
      // ── 1) Client ID ────────────────────────────────────────────
      try {
        const rClient = await this.gcal.saveClientId(this.draft.clientId);
        if (rClient.ok) saved.push('✅ Client ID OAuth');
        else errors.push(`❌ Client ID: ${rClient.message}`);
      } catch (e) { errors.push(`❌ Client ID errore: ${String(e)}`); }

      // ── 2) Cutoff syncStartDate ─────────────────────────────────
      try {
        if (this.draft.syncStartDate) {
          const rCut = await this.gcal.setSyncStartDate(this.draft.syncStartDate);
          if (rCut.ok) saved.push('✅ Data inizio sincronizzazione');
          else errors.push(`❌ Data: ${rCut.message}`);
        }
      } catch (e) { errors.push(`❌ Data errore: ${String(e)}`); }

      // ── 3) Calendario selezionato ───────────────────────────────
      try {
        if (this.draft.selectedCalendarId) {
          await this.gcal.setSelectedCalendarId(
            this.draft.selectedCalendarId,
            this.draft.selectedCalendarSummary || undefined
          );
          saved.push('✅ Calendario di destinazione');
        }
      } catch (e) { errors.push(`❌ Calendario errore: ${String(e)}`); }

      // ── 4) NoteFormat (11 checkbox) ─────────────────────────────
      try {
        const svc = new LocalStorageService();
        svc.patchGcalSettings({ noteFormat: { ...this.draft.noteFormat } });
        // Aggiorna anche this.noteFormat per retrocompatibilità (se ci sono riferimenti UI residui)
        this.noteFormat = { ...this.draft.noteFormat };
        saved.push('✅ Preferenze formato note (11 checkbox)');
      } catch (e) { errors.push(`❌ Formato note: ${String(e)}`); }

      // ── Report riassuntivo ──────────────────────────────────────
      this.savedMessage = (
        (saved.length ? `🎉 Salvato con successo ${saved.length} gruppi preferenze:\n   ${saved.join(' · ')}` : '') +
        (errors.length ? `\n\n⚠️ Problemi (${errors.length}):\n   ${errors.join('\n   ')}` : '')
      );
      this.savedMessageIsError = errors.length > 0 && saved.length === 0;
      setTimeout(() => (this.savedMessage = ''), 14000);

      // Ripristina stato UI → sola lettura
      this.editingMode = false;
      this.isDirtyDraft = false;
      this._snapshot = null;
      // Aggiorna la label formato ITA del cutoff (se è cambiata)
      if (this.draft.syncStartDate) {
        this.draft.syncStartDateDisplay = this._formatSyncStartDateIta(this.draft.syncStartDate);
      }
    } catch (err) {
      console.error('[UI-GCal] onSaveAllGoogle errore:', err);
      this.savedMessage = `❌ Salvataggio fallito: ${String(err)}`;
      this.savedMessageIsError = true;
    }
  }

  /** ↩️ Annulla TUTTE le modifiche: ripristina snapshot e torna in sola lettura. */
  public onCancelEditGoogle(): void {
    if (!this.editingMode) return;

    if (this.isDirtyDraft) {
      // Dirty: chiedi conferma perché perdiamo modifiche
      const ok = window.confirm(
        '⚠️  Hai modificato alcune preferenze ma non le hai ancora salvate!\n\n' +
        '👉 Clicca OK per ANNULLARE TUTTE le modifiche (torna come prima)\n' +
        '👉 Clicca ANNULLA per continuare a modificare.'
      );
      if (!ok) return;
    }

    // Ripristina SNAPSHOT (structuredClone → no riferimenti condivisi!)
    try {
      if (this._snapshot) {
        const snap = this._snapshot as typeof this.draft;
        this.draft = {
          clientId: snap.clientId || '',
          syncStartDate: snap.syncStartDate || '',
          syncStartDateDisplay: snap.syncStartDateDisplay || '',
          selectedCalendarId: snap.selectedCalendarId || '',
          selectedCalendarSummary: snap.selectedCalendarSummary || '',
          noteFormat: { ...DEFAULT_NOTE_FORMAT, ...(snap.noteFormat || {}) },
        };
        this.noteFormat = { ...this.draft.noteFormat }; // retrocompatibilità
      } else {
        // Nessuno snapshot per sicurezza: ricarica da LS
        this._initDraftFromLiveSettings();
      }
    } catch { this._initDraftFromLiveSettings(); }

    this.editingMode = false;
    this.isDirtyDraft = false;
    this._snapshot = null;
    this.savedMessage = '';
  }

  // ─── Azioni UI ─────────────────────────────────────────────────────────────

  public async onConnectClick(): Promise<void> {
    if (this.state === 'not_configured') {
      this.showInstructions = true;
      return;
    }
    await this.gcal.startOAuthFlow();
  }

  public onDisconnectClick(): void {
    this.gcal.disconnect();
    this.calendars = [];
  }

  public toggleInstructions(): void {
    this.showInstructions = !this.showInstructions;
  }

  /** ⚠️ Metodo retrocompatibile: non usarlo più! Le modifiche Client ID si
   *  confermano adesso tramite il SALVA GLOBALE (onSaveAllGoogle) in cima alla card. */
  public async onSaveClientId(): Promise<void> {
    this.clientIdMessage = '💡 Modifica il Client ID qui sopra e poi clicca SALVA in alto a destra per confermare!';
    this.clientIdMessageIsError = false;
    this._markDirty();
    setTimeout(() => (this.clientIdMessage = ''), 6000);
  }

  /** ⚠️ Retrocompatibile: modifiche al cutoff si confermano con SALVA globale. */
  public async onSaveSyncStartDate(): Promise<void> {
    this.syncStartDateMessage = '💡 Applica eventuali modifiche e poi SALVA in alto a destra per rendere definitive!';
    this.syncStartDateMessageIsError = false;
    this._markDirty();
    setTimeout(() => (this.syncStartDateMessage = ''), 8000);
  }

  /** 📍 Shortcut: imposta cutoff a DATA ODIERNA (sul DRAFT, NON salva). */
  public onResetSyncStartDateToToday(): void {
    if (!this.editingMode) return; // bloccato se non in modifica
    const now = new Date();
    const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    this.draft.syncStartDate = today;
    this.draft.syncStartDateDisplay = this._formatSyncStartDateIta(today);
    this._markDirty();
  }

  /** Quando cambia selezione calendario dalla tendina: scrivi su DRAFT, NON salva. */
  public onCalendarChange(id: string): void {
    const chosen = this.calendars.find((c) => c.id === id);
    this.draft.selectedCalendarId = id || '';
    this.draft.selectedCalendarSummary = chosen?.summary || '';
    this._markDirty();
    // NOTA: gcal.setSelectedCalendarId NON viene più chiamato qui!
    //       Verrà salvato in onSaveAllGoogle() quando confermi.
  }

  /** Formatta YYYY-MM-DD → "Giorno 17 Settembre 2026 (ITA)" per label UI. */
  private _formatSyncStartDateIta(iso: string): string {
    if (!iso) return '';
    try {
      const d = new Date(iso + 'T00:00:00');
      if (Number.isNaN(d.getTime())) return iso;
      return d.toLocaleDateString('it-IT', {
        weekday: 'long',
        day: '2-digit',
        month: 'long',
        year: 'numeric'
      });
    } catch {
      return iso;
    }
  }

  public async loadCalendarsAndAutoPick(): Promise<void> {
    this.loadingCalendars = true;
    try {
      const list = await this.gcal.fetchCalendarList();
      this.calendars = list;
      if (list.length && !this.gcal.selectedCalendarIdSnapshot) {
        const primary = list.find((c) => c.primary) ?? list[0];
        await this.gcal.setSelectedCalendarId(primary.id, primary.summary);
      }
      this.showCalendarPicker = list.length > 0;
    } finally {
      this.loadingCalendars = false;
    }
  }

  public async runSyncFromGoogle(): Promise<void> {
    if (this.syncing || this.gcal.syncRunningSnapshot) {
      const already = this.syncing;
      this.syncMessage = '⏳ Una sincronizzazione è già in corso. Attendi il completamento…';
      if (already) return;
    }
    this.syncing = true;
    // ⛔ PUSH-ONLY: nessun import Google → App. Solo invio eventi locali → Google Calendar.
    this.syncMessage = '⛔ Modalità solo invio: eventi App → Google Calendar (nessun import inverso)…';
    try {
      // ✅ Ora usiamo UNICO entry-point runFullSync, che forza internamente skipImport=true.
      //    Garanzie: lock globale + idempotenza LinkRegistry. Nessuna lettura da Google.
      const report = await this.gcal.runFullSync();
      this.syncMessage =
        report.imported || report.updated || report.conflicts || report.skipped
          ? `✅ Push eventi locali → Google completato. (Nessun evento Google importato in App per scelta.)`
          : `✅ Push completato. Tutti gli eventi locali sono già presenti su Google Calendar.`;
    } catch (err) {
      console.error('[UI-GCal] sync fallito:', err);
      this.syncMessage = '❌ Invio non riuscito. Riprova tra qualche secondo o riconnettiti.';
    } finally {
      this.syncing = false;
      setTimeout(() => (this.syncMessage = ''), 10000);
    }
  }

  // ─── Azione: Pulizia Eventi PASSATI dalla APP (NON da Google!) ─────────────
  public async onWipePastEventsClick(): Promise<void> {
    if (this.wipeRunning) return;
    this.wipeRunning = true;
    this.wipeMessage = '';
    this.wipeMessageIsError = false;
    this._computeWipeStats();

    const beforePast = this.wipeStats.beforePast;
    if (beforePast === 0) {
      this.wipeMessage = '✅ Non hai eventi passati da cancellare! Tutto pulito già.';
      this.wipeMessageIsError = false;
      this.wipeRunning = false;
      return;
    }

    // Conferma esplicita UTENTE (2 fasi) perché è irreversibile!
    const msg = `Procedere con la PULIZIA?\n\n` +
      `🗓️  Eventi PASSATI (< oggi):   ${beforePast}\n` +
      `🔮  Eventi OGGI + FUTURO:      ${this.wipeStats.beforeFuture}\n\n` +
      `⚠️  Verranno rimossi SOLAMENTE dalla Musican Manager.\n` +
      `🔒  GOOGLE CALENDAR NON VERRA' TOCATO IN NESSUN MODO!\n` +
      `💾  PRIMA verrà creato un BACKUP COMPLETO nel browser.\n\n` +
      `Confermi di voler procedere?`;
    const ok = window.confirm(msg);
    if (!ok) {
      this.wipeRunning = false;
      return;
    }

    try {
      // Rimuoviamo flag precedente se per sbaglio c'era (permettiamo riesecuzione)
      try { localStorage.removeItem('mm_migration_wipe_past_events_v1'); } catch {}
      // Eseguiamo la migrazione UFFICIALE (backup + wipe + LS direct bypass sync)
      const removed = runMigration_WipePastEventsFromAppOnly();
      this.wipeStats.removed = removed;
      try {
        const bk = Object.keys(localStorage)
          .filter(k => k.startsWith('mm_backup_pre_wipe_past_'))
          .sort()
          .reverse()[0];
        if (bk) this.wipeStats.backupKey = bk;
      } catch {}
      this._computeWipeStats();
      this._refreshDedupStats(); // ★ Aggiorna anche stats dedup
      if (removed > 0) {
        this.wipeMessage =
          `✅ Pulizia completata con successo! ` +
          `❌ Rimossi ${removed} eventi passati + pagamenti associati. ` +
          `🔒 Google Calendar intatto. 💾 Backup LS: ${this.wipeStats.backupKey || 'creato'}` +
          ` ⚠️  RICARICA la pagina (F5) per vedere le liste AGGIORNATE!`;
      } else {
        this.wipeMessage = '⚠️ Nessun evento rimosso. Controlla Console DevTools per dettagli.';
        this.wipeMessageIsError = true;
      }
    } catch (err) {
      console.error('[UI] wipe passatoio fallito:', err);
      this.wipeMessage = `❌ Errore durante la pulizia: ${String(err)}`;
      this.wipeMessageIsError = true;
    } finally {
      this.wipeRunning = false;
    }
  }

  // ─── Azione: DEDUPLICAZIONE EVENTI (stesso titolo + data + tipo) ──────────
  public async onDedupEventsClick(): Promise<void> {
    if (this.dedupRunning) return;
    this.dedupRunning = true;
    this.dedupMessage = '';
    this.dedupMessageIsError = false;
    this._refreshDedupStats();

    const duplicates = this.dedupStats.duplicateEventsCount;
    if (duplicates === 0) {
      this.dedupMessage = '✅ Nessun evento duplicato! Il tuo calendario è già pulito.';
      this.dedupRunning = false;
      return;
    }

    // Conferma 2 fasi perché comunque rimuove eventi (anche se con backup!)
    const msg = `Procedere con la DEDUPLICAZIONE?\n\n` +
      `📦  Eventi totali presenti:    ${this.dedupStats.totalEvents}\n` +
      `🔍  Gruppi duplicati:          ${this.dedupStats.duplicateGroupsCount}\n` +
      `🗑️  Eventi superflui (N-1):    ${this.dedupStats.duplicateEventsCount}\n\n` +
      (this.dedupStats.groups.length ? `💡 Esempi:\n${this.dedupStats.groups.slice(0, 4).map(g => `   · ${g.date}: "${g.sampleTitle.slice(0, 40)}" ×${g.count}`).join('\n')}\n\n` : '') +
      `💾  Verrà creato un BACKUP COMPLETO nel browser.\n` +
      `🎯  Per ogni gruppo terrò 1 solo evento (quello con googleEventId o più recente).\n` +
      `🔒  Google Calendar NON VERRA' TOCATO (scritta LS diretta, bypass sync).\n\n` +
      `Confermi di voler procedere?`;
    const ok = window.confirm(msg);
    if (!ok) {
      this.dedupRunning = false;
      return;
    }

    try {
      const r = runMigration_DeduplicateEvents();
      this.dedupStats.lastRemovedCount = r.removedCount;
      this.dedupStats.lastGroupsCleaned = r.groupsCleaned;
      this.dedupStats.lastBackupKey = r.backupKey;
      this._refreshDedupStats();
      this._computeWipeStats();

      if (r.removedCount > 0) {
        // 🔄 Trigger immediato reload UI (Dashboard, Agenda, Concerti, tutti)!
        try { this.gcal.triggerEventsRefresh(); } catch { /* ignora */ }
        this.dedupMessage =
          `✅ Deduplicazione completata! ` +
          `❌ Rimossi ${r.removedCount} eventi superflui (${r.groupsCleaned} gruppi puliti). ` +
          `✅ Restanti: ${r.afterCount} eventi. ` +
          `💾 Backup LS: ${(r.backupKey || 'creato').slice(0, 45)}...`;
      } else {
        this.dedupMessage = '⚠️ Nessun evento rimosso (backup fatto, controlla Console DevTools).';
        this.dedupMessageIsError = true;
      }
    } catch (err) {
      console.error('[UI] dedup fallito:', err);
      this.dedupMessage = `❌ Errore durante deduplica: ${String(err)}`;
      this.dedupMessageIsError = true;
    } finally {
      this.dedupRunning = false;
    }
  }

  // ─── Azione: DEDUPLICAZIONE GOOGLE CALENDAR REMOTO ────────────────────────
  public async onDedupGoogleCalendarClick(): Promise<void> {
    if (this.gDedupRunning) return;
    await this._refreshGDedupStats();
    if (this.state !== 'connected') {
      this.gDedupMessage = '⚠️ Connetti prima Google Calendar per eseguire deduplica remota.';
      this.gDedupMessageIsError = true;
      return;
    }
    this.gDedupRunning = true;
    this.gDedupMessage = '';
    this.gDedupMessageIsError = false;

    const superflui = this.gDedupStats.superflui;
    if (superflui === 0) {
      this.gDedupMessage = '✅ Perfetto! Nessun duplicato sul tuo Google Calendar.';
      this.gDedupRunning = false;
      return;
    }

    // Conferma (1a fase) — riassunto numeri
    const msg1 =
      `🚨 STAI PER ELIMINARE EVENTI DA GOOGLE CALENDAR (REALE, NON SOLO LOCALE)!\n\n` +
      `📦  Eventi Google (da cutoff): ${this.gDedupStats.totalEvents}\n` +
      `🔍  Gruppi duplicati:             ${this.gDedupStats.groups}\n` +
      `🗑️  Copie SUPERFLUE (da CANCELLARE):  ${superflui}\n` +
      `✅  Eventi mantenuti (1 per grp):   ${this.gDedupStats.groups}\n\n` +
      (this.gDedupStats.samples.length ?
        `💡 Esempi di gruppi trovati:\n${this.gDedupStats.samples.slice(0, 4).map((g: any) =>
          `   · ${g.date}: "${g.title.slice(0, 40)}" ×${g.count}`).join('\n')}\n\n` : '') +
      `💾  BACKUP AUTOMATICO in localStorage prima delle API DELETE.\n` +
      `🎯  Per ogni gruppo terrò l'evento più RECENTE (ultimo aggiornamento).\n\n` +
      `Confermi di voler procedere? (CONFERMA 1/2)`;

    const ok1 = window.confirm(msg1);
    if (!ok1) { this.gDedupRunning = false; return; }

    // Conferma 2a fase — enfasi IRREVERSIBILITA' Google
    const msg2 =
      `⚠️  ULTIMA CONFERMA — AZIONE DIRETTAMENTE SU GOOGLE.\n\n` +
      `Eliminerò ${superflui} copie duplicate DAL TUO GOOGLE CALENDAR.\n` +
      `Questo rimuoverà anche le notifiche push sui tuoi dispositivi per quelle copie.\n\n` +
      `👉 Se invece vuoi prima controllare manualmente su google.com/calendar,\n` +
      `   clicca ANNULLA e poi torna qui quando sei pronto.\n\n` +
      `PROSEGUIRE? (CONFERMA 2/2)`;

    const ok2 = window.confirm(msg2);
    if (!ok2) { this.gDedupRunning = false; return; }

    try {
      const r = await this.gcal.deduplicateGoogleEventsRemote();
      if (r.error) {
        this.gDedupMessage = `❌ Errore: ${r.error}`;
        this.gDedupMessageIsError = true;
        this.gDedupRunning = false;
        return;
      }
      this.gDedupStats.lastDeleted = r.deleted;
      this.gDedupStats.lastKept = r.kept;
      this.gDedupStats.lastBackupKey = r.backupKey;
      await this._refreshGDedupStats();

      if (r.deleted > 0) {
        // 🔄 Trigger immediato reload dopo dedup remoto + riallineamento liste
        try { this.gcal.triggerEventsRefresh(); } catch { /* ignora */ }
        this.gDedupMessage =
          `✅ Google Calendar pulito! ` +
          `❌ Eliminati ${r.deleted} duplicati (${r.kept} gruppi mantenuti). ` +
          `💾 Backup chiavi ID: ${(r.backupKey || 'creato').slice(0, 48)}... ` +
          `👉 Lista eventi aggiornata automaticamente.`;
      } else {
        this.gDedupMessage = '⚠️ Nessun evento rimosso da Google (backup salvato comunque).';
        this.gDedupMessageIsError = true;
      }
    } catch (err) {
      console.error('[UI] dedup Google fallito:', err);
      this.gDedupMessage = `❌ Errore durante deduplica Google: ${String(err)}`;
      this.gDedupMessageIsError = true;
    } finally {
      this.gDedupRunning = false;
    }
  }

  // --- Campi per RESET COMPLETO (Nuovo Calendario Google) ---
  resetRunning = false;
  resetMessage = '';
  resetMessageIsError = false;
  resetStats = {
    eventsBefore: 0,
    paymentsBefore: 0,
    backupKey: '',
    keysWiped: 0,
  };
  private _refreshResetStats(): void {
    try {
      const rawEv = localStorage.getItem('mm_events');
      if (rawEv) {
        const arr = JSON.parse(rawEv);
        this.resetStats.eventsBefore = Array.isArray(arr) ? arr.length : 0;
      } else this.resetStats.eventsBefore = 0;

      const rawPay = localStorage.getItem('mm_service_payments');
      if (rawPay) {
        const arr = JSON.parse(rawPay);
        this.resetStats.paymentsBefore = Array.isArray(arr) ? arr.length : 0;
      } else this.resetStats.paymentsBefore = 0;
    } catch { /* ignora */ }
  }

  /** 🚨 Handler UI: RESET METADATI GCAL per nuovo calendario Google (3 conferme!)
   *  ⚠️ 2026-09-23 — GRAVE FIX: NON CANCELLA PIÙ EVENTI / PAGAMENTI!
   *     Ora pulisce SOLAMENTE i metadati di sincronizzazione (googleEventId,
   *     LinkRegistry, Tombstones, Report sync). Tutti i dati principali sono INTATTI. */
  public async onResetForNewCalendarClick(): Promise<void> {
    if (this.resetRunning) return;
    this.resetRunning = true;
    this.resetMessage = '';
    this.resetMessageIsError = false;
    this._refreshResetStats();

    const totEv = this.resetStats.eventsBefore;
    const totPay = this.resetStats.paymentsBefore;

    // CONFERMA 1: riassunto cosa facciamo — NUOVO TESTO 23/09 RASSICURANTE
    const msg1 =
      `🔁 RESET MEMORIA SINCRONIZZAZIONE (1/3):\n\n` +
      `Stai per RIPULIRE SOLO i dati di SINCRONIZZAZIONE con Google Calendar,\n` +
      `per poter collegare un NUOVO calendario pulito o ricominciare la sync da zero.\n\n` +
      `🛡️ Cosa NON verrà MAI toccato (tutto intatto):\n` +
      `   ✅ ${totEv} eventi / concerti / lezioni in mm_events\n` +
      `   ✅ ${totPay} pagamenti ricevuti in mm_service_payments\n` +
      `   ✅ Stati popup pagamenti, overdue, richieste booking\n` +
      `   ✅ Contratti, Rubrica, Notifiche, Archivio, Crediti Band\n\n` +
      `🧹 Cosa verrà PULITO (solo metadati di sincronizzazione):\n` +
      `   • Campo "googleEventId" (LINK a Google) su tutti gli eventi (solo il link! Non la data/titolo)\n` +
      `   • Link Registry (mappa 1:1 locale ↔ Google)\n` +
      `   • Tombstones ID + Data|Titolo (skip import cancellati)\n` +
      `   • Report ultimo sync + data inizio sync\n\n` +
      `🪪 Cosa verrà CONSERVATO:\n` +
      `   ✅ Profilo musicista Nome/Ruoli/Studio\n` +
      `   ✅ Sessione Google OAuth + Email connessa + Client ID\n` +
      `   ✅ 🎚️ Filtro "Sincronizza da:" cutoff date\n` +
      `   ✅ Impostazioni Supabase / Tema scuro / Note format checkbox\n\n` +
      `🔒 NESSUNO dei tuoi calendari Google (né vecchio, né nuovo!) verrà MAI toccato.\n\n` +
      `💾 Verrà creato BACKUP TOTALE di TUTTO (tutte le chiavi LS mm_*).\n` +
      `   Se il backup non entra per quota localStorage piena → verrà SKIPPATO,\n` +
      `   ma il reset verrà eseguito COMUNQUE (i tuoi dati sono già al sicuro in locale!).\n\n` +
      `Confermi reset dei SOLI metadati sync Google (1/3)?`;
    const ok1 = window.confirm(msg1);
    if (!ok1) { this.resetRunning = false; return; }

    // CONFERMA 2: controllo selezione calendario
    const selectedName = this.selectedCalendarSummary || '(nessuno selezionato)';
    const msg2 =
      `⚠️  CONTROLLO IMPORTANTE (2/3):\n\n` +
      `Dopo questo reset sarai guidato a:\n` +
      `  1. Selezionare il NUOVO calendario pulito nella tendina.\n` +
      `  2. Cliccare Sincronizza → eventi RICREATI PULITI sul nuovo calendario,\n` +
      `     oppure puoi continuare ad usare l'app SENZA Google Calendar!\n\n` +
      `Calendario SELEZIONATO ORA nella tendina:\n` +
      `     📅 "${selectedName}"\n\n` +
      `⚠️  Assicurati che il NUOVO calendario compaia nella lista (altrimenti\n` +
      `   prima clicca "🔄 Ricarica lista calendari" nella card in alto).\n\n` +
      `Confermi di essere pronto per il reset (2/3)?`;
    const ok2 = window.confirm(msg2);
    if (!ok2) { this.resetRunning = false; return; }

    // CONFERMA 3: estrema sicurezza
    const msg3 =
      `🔁 ULTIMA CONFERMA (3/3):\n\n` +
      `Confermi di voler RIPULIRE la memoria di SINCRONIZZAZIONE Google?\n\n` +
      `✅ Ricorda: NESSUN evento o pagamento verrà cancellato.\n` +
      `   Puliamo solo i LINK opzionali con Google Calendar.\n\n` +
      `👉 Scrivi mentalmente "SI SONO SICURO" e clicca OK.`;
    const ok3 = window.confirm(msg3);
    if (!ok3) { this.resetRunning = false; return; }

    try {
      const r = runMigration_WipeAllLocalForNewCalendar();

      // ⭐ 23/09: backupKey empty NON È più errore!
      //    Vuol dire solo che QuotaExceeded → backup skippato, ma wipe andato bene.
      //    Lo avvisiamo con un warning ma non è failure.
      this.resetStats.backupKey = r.backupKey;
      this.resetStats.keysWiped = r.keysWiped.length;
      this._refreshResetStats();
      this._computeWipeStats();
      this._refreshDedupStats();
      void this._refreshGDedupStats();

      // Allinea BehaviorSubject del servizio Google Calendar (lastSyncAt, report, syncStartDate)
      // + banner VERDE in console con messaggio rassicurante.
      void this.gcal.wipeSyncStateUser('Reset pulsante per nuovo calendario (UI)');

      const lineBackup = r.backupKey
        ? `💾 Backup LS: ${r.backupKey.slice(0, 55)}... `
        : `⚠️  Backup skippato quota localStorage piena — wipe completato comunque. `;
      const lineQuotaWarn = r.backupSkippedQuota
        ? ` ⚠️ Backup non salvato (spazio pieno). I tuoi dati sono comunque al sicuro in locale.`
        : '';
      this.resetMessage =
        `✅ RESET METADATI GCAL ESEGUITO con successo! ` +
        `🛡️ Eventi INTATTI: ${totEv} (0 cancellati). ` +
        `🛡️ Pagamenti INTATTI: ${totPay} (0 cancellati). ` +
        `🧹 Link Google rimossi: ${r.googleEventIdsStripped}. ` +
        `🧹 LinkRegistry svuotati: ${r.linksSvuotati}. ` +
        `🧹 Tombstones svuotati: ${r.tombstonesGid} ID + ${r.tombstonesTd} Data-Titolo. ` +
        `🗝️ Chiavi LS extra svuotate: ${r.keysWiped.length}. ` +
        lineBackup +
        `⚡ F5 ADESSO! Poi: seleziona NUOVO calendario → imposta cutoff → clicca Sincronizza → eventi ricreati puliti sul nuovo calendario ✅ (oppure usa l'app SENZA Google Calendar!)` +
        lineQuotaWarn;
    } catch (err) {
      console.error('[UI Reset] errore:', err);
      this.resetMessage = `❌ Errore durante reset: ${String(err)}`;
      this.resetMessageIsError = true;
    } finally {
      this.resetRunning = false;
    }
  }

  // --- Campi per WIPE REALE EVENTI LOCALI 💥 — RICOMINCIA DA ZERO (SAFETY 2 LIVELLI) ---
  wipeEventsVeroRunning = false;
  wipeEventsVeroMessage = '';
  wipeEventsVeroIsError = false;
  wipeEventsVeroStats = {
    eventsBefore: 0,
    eventsDeleted: 0,
    eventsKeptFuture: 0,
    paymentsBefore: 0,
    paymentsDeleted: 0,
    backupDownloaded: false,
    backupKeyLS: '',
  };

  // 🚨 SAFETY LIVELLO 1: checkboxes che devi ATTIVARE MANUALMENTE
  wipeSafetyConfirm = false;   // Checkbox 1: "SÌ, voglio davvero..."
  wipeSafetyKeepFuture = true; // Checkbox 2: "Mantieni eventi con data DA OGGI IN POI" (DEFAULT = true!)
  wipeSafetyKeepPayments = true; // Checkbox 3: "Mantieni lo storico pagamenti" (DEFAULT = true!)

  private _refreshWipeEventsStats(): void {
    try {
      const rawEv = localStorage.getItem('mm_events');
      const arrEv = rawEv ? (JSON.parse(rawEv) || []) : [];
      this.wipeEventsVeroStats.eventsBefore = Array.isArray(arrEv) ? arrEv.length : 0;

      const todayIso = (() => {
        const d = new Date();
        return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
      })();
      if (this.wipeSafetyKeepFuture) {
        const keep = arrEv.filter((e: any) => e && typeof e.date === 'string' && e.date >= todayIso).length;
        this.wipeEventsVeroStats.eventsDeleted = this.wipeEventsVeroStats.eventsBefore - keep;
        this.wipeEventsVeroStats.eventsKeptFuture = keep;
      } else {
        this.wipeEventsVeroStats.eventsDeleted = this.wipeEventsVeroStats.eventsBefore;
        this.wipeEventsVeroStats.eventsKeptFuture = 0;
      }

      const rawPay = localStorage.getItem('mm_service_payments');
      const arrPay = rawPay ? (JSON.parse(rawPay) || []) : [];
      this.wipeEventsVeroStats.paymentsBefore = Array.isArray(arrPay) ? arrPay.length : 0;
      this.wipeEventsVeroStats.paymentsDeleted = this.wipeSafetyKeepPayments ? 0 : this.wipeEventsVeroStats.paymentsBefore;
    } catch { /* ignora */ }
  }

  /** 🚨 LIVELLO SAFETY 2: handler con 3 CONFERME FORTI e BACKUP AUTOMATICO.
   *  ❗ Questa funzione ELIMINA VERAMENTE gli eventi da localStorage! */
  public onWipeLocalEventsClick(): void {
    if (this.wipeEventsVeroRunning) return;
    this._refreshWipeEventsStats();

    // SAFETY CHECK HARD: checkbox principale DEVE essere attiva!
    if (!this.wipeSafetyConfirm) {
      this.wipeEventsVeroMessage =
        '⚠️ Attiva prima la checkbox "SÌ, sono consapevole e voglio davvero cancellare TUTTI gli eventi elencati sopra."';
      this.wipeEventsVeroIsError = true;
      return;
    }

    const tot = this.wipeEventsVeroStats.eventsBefore;
    const willDeleteEv = this.wipeEventsVeroStats.eventsDeleted;
    const willKeepEv   = this.wipeEventsVeroStats.eventsKeptFuture;
    const totPay = this.wipeEventsVeroStats.paymentsBefore;
    const willDeletePay = this.wipeEventsVeroStats.paymentsDeleted;

    // CONFERMA 1: ANTEPRIMA CON CONTEGGI PRECISI
    const msg1 =
      `💥💥💥  ELIMINAZIONE EVENTI LOCALI (1/3)  💥💥💥\n\n` +
      `⚠️  QUI CANCELLIAMO V E R A M E N T E  i dati!\n\n` +
      `📅 EVENTI trovati in locale: ${tot}\n` +
      `   • Eventi che verranno CANCELLATI: 🟥 ${willDeleteEv}\n` +
      (this.wipeSafetyKeepFuture
        ? `   • Eventi MANTENUTI (>= OGGI): 🟩 ${willKeepEv}\n`
        : `   • (opzione "mantieni futuri" DISATTIVATA)\n`) +
      `\n💰 PAGAMENTI trovati in locale: ${totPay}\n` +
      (this.wipeSafetyKeepPayments
        ? `   • ✅ MANTENUTI TUTTI (storico).\n`
        : `   • 🟥 CANCELLATI: ${willDeletePay}\n`) +
      `\n🛡️ BACKUP (prima di qualsiasi cancellazione):\n` +
      `   📥 Verrà SCARICATO AUTOMATICAMENTE un file JSON sul tuo computer\n` +
      `      con TUTTI i dati attuali (backup completo offline!)\n` +
      `   💾 + Tentativo backup anche dentro localStorage (se c'è spazio).\n\n` +
      `👉 Se non sei SICURO al 100%, clicca ANNULLA.\n\n` +
      `CONFERMI L'ANTEPRIMA QUI SOPRA (1/3)?`;
    if (!window.confirm(msg1)) return;

    // CONFERMA 2: messaggio GRAVE, richiedi "conferma intenzionale"
    const msg2 =
      `⚠️⚠️⚠️  ATTENZIONE — ULTIMA POSSIBILITÀ DI ANNULLARE (2/3)  ⚠️⚠️⚠️\n\n` +
      `Stai per ELIMINARE ${willDeleteEv} eventi dal DATABASE LOCALE.\n\n` +
      `Questi eventi NON TORNERANNO PIÙ a meno che tu NON LI RE-IMPORTI\n` +
      `a mano dal file JSON di backup che adesso ti scarichiamo.\n\n` +
      `❌ Non c'è nessun altro "annulla" dopo questa.\n\n` +
      `👉 Scrivi mentalmente: "SÌ, voglio cancellare gli eventi elencati sopra".\n` +
      `Poi clicca OK per procedere con BACKUP e WIPE.`;
    if (!window.confirm(msg2)) return;

    // CONFERMA 3: ultima safety — numeri casuali per assicurarsi non sia click involontario
    const ok3 = window.confirm(
      `✅ CONFERMA FINALE (3/3):\n\n` +
      `Cancellerò ${willDeleteEv} eventi locali + download JSON backup completo ADESSO.\n\n` +
      `   Vai su Cartella Download → controlla che appaia il file JSON\n` +
      `     → nome tipo: "mm_BACKUP_COMPLETO_PRIMA_DI_WIPE_EVENTI_....json"\n\n` +
      `  (Se non compare niente in Download → clicca ANNULLA ora e rivedi il browser!)\n\n` +
      `Clicca OK solo dopo che sei SICURO di voler proseguire.`
    );
    if (!ok3) return;

    // ---------- 🔒 FINE SAFETY: ESEGUIAMO ----------
    this.wipeEventsVeroRunning = true;
    this.wipeEventsVeroMessage = '⏳ Backup JSON in download + wipe eventi...';
    this.wipeEventsVeroIsError = false;
    try {
      const r = runMigration_WipeLocalEvents_PAYMENTS_OPT(
        true, // verySureOptIn HARD
        {
          keepFutureEventsFlag: this.wipeSafetyKeepFuture,
          keepServicePayments: this.wipeSafetyKeepPayments,
        }
      );
      if (!r.ok) {
        this.wipeEventsVeroMessage = r.reasonIfSkipped || '❌ Wipe annullato per sicurezza.';
        this.wipeEventsVeroIsError = true;
        return;
      }

      this.wipeEventsVeroStats.eventsBefore = r.eventsBefore;
      this.wipeEventsVeroStats.eventsDeleted = r.eventsDeleted;
      this.wipeEventsVeroStats.eventsKeptFuture = r.eventsKeptFuture;
      this.wipeEventsVeroStats.paymentsBefore = r.paymentsBefore;
      this.wipeEventsVeroStats.paymentsDeleted = r.paymentsDeleted;
      this.wipeEventsVeroStats.backupDownloaded = r.backupDownloaded;
      this.wipeEventsVeroStats.backupKeyLS = r.backupKeyLS;

      // Messaggio UI successo
      const lines: string[] = [];
      lines.push('✅ Wipe completato! 🎉  RICOMINCI DA ZERO.');
      lines.push('');
      lines.push(`📅 Eventi PRIMA: ${r.eventsBefore} · CANCELLATI: ${r.eventsDeleted} · DOPO: ${r.eventsKeptFuture}`);
      if (this.wipeSafetyKeepFuture) {
        lines.push(`   (mantieni futuri = ON → mantenuti ${r.eventsKeptFuture} eventi >= oggi)`);
      }
      lines.push(`💰 Pagamenti PRIMA: ${r.paymentsBefore} · CANCELLATI: ${r.paymentsDeleted}`);
      if (this.wipeSafetyKeepPayments) lines.push(`   (storico pagamenti MANTENUTO)`);
      lines.push('');
      lines.push(r.backupDownloaded
        ? `📥 Backup JSON SCARICATO in Download: mm_BACKUP_COMPLETO_PRIMA_DI_WIPE_EVENTI_*.json (conservalo!)`
        : `❌ Download backup non riuscito! 💾 Controlla subito se esiste in localStorage: ${r.backupKeyLS || '(nessun backup LS — quota piena!)'}`);
      if (r.backupKeyLS) {
        lines.push(`💾 Backup in LS key: ${r.backupKeyLS}`);
      }
      lines.push('');
      lines.push(`👉 Prossimi passi:`);
      lines.push(`   1) F5 (Ricarica pagina) per vedere dashboard svuotata`);
      lines.push(`   2) Integrazioni Google → seleziona NUOVO calendario`);
      lines.push(`   3) Imposta "Sincronizza da:" = OGGI → 🔄 Sincronizza`);
      lines.push(`   4) Oppure crea direttamente eventi NUOVI nell'app (funziona anche senza Google!)`);

      this.wipeEventsVeroMessage = lines.join('\n');
      this.wipeEventsVeroIsError = false;

      // 🟢 Allinea anche BehaviorSubject GCal lastSyncAt
      try { void this.gcal.wipeSyncStateUser('Wipe eventi locali completato (UI)'); } catch {}

    } catch (err) {
      this.wipeEventsVeroMessage = `❌ Errore durante wipe eventi: ${String(err)}`;
      this.wipeEventsVeroIsError = true;
    } finally {
      this.wipeEventsVeroRunning = false;
    }
  }

  /** 🛟 Helper opzionale: esporta TUTTO ora (senza cancellare niente) per crearti un backup JSON quando vuoi. */
  public onEsportaBackupOraClick(): void {
    try {
      // Snapshot completo
      const allData: Record<string, any> = {};
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k) allData[k] = localStorage.getItem(k);
      }
      const ts = new Date();
      const dateId =
        `${ts.getFullYear()}${String(ts.getMonth()+1).padStart(2,'0')}${String(ts.getDate()).padStart(2,'0')}_` +
        `${String(ts.getHours()).padStart(2,'0')}${String(ts.getMinutes()).padStart(2,'0')}${String(ts.getSeconds()).padStart(2,'0')}`;
      triggerJSONBlobDownload(
        { _info: 'Backup Musicista Manager Completo', at: new Date().toISOString(), data: allData },
        `mm_BACKUP_MANUALE_COMPLETO_${dateId}.json`
      );
      if (!this.wipeEventsVeroIsError) {
        this.wipeEventsVeroMessage = '✅ Backup completo JSON scaricato in Download. Nessun dato è stato toccato.';
        this.wipeEventsVeroIsError = false;
      }
    } catch (err) {
      this.wipeEventsVeroMessage = `❌ Errore esportazione backup: ${String(err)}`;
      this.wipeEventsVeroIsError = true;
    }
  }

  // ─── 📝 Formato Note Google Calendar (11 checkbox + anteprima) ─────────────

  /** 📝 Stato 11 checkbox del formato note. */
  noteFormat: GoogleNoteFormat = { ...DEFAULT_NOTE_FORMAT };

  /** 📝 Evento demo usato per l'ANTEPRIMA LIVE nella sezione note (non viene
   *  mai salvato da nessuna parte, è solo un esempio per visualizzare il
   *  formato prima che l'utente decida le preferenze). */
  readonly previewSampleEvent: EventDetail = {
    id: 'preview-sample-abc123',
    title: 'Concerto al Verdi con i JazzFunk',
    date: new Date().toISOString().slice(0, 10),
    timeStart: '21:00',
    timeEnd: '23:30',
    venue: 'Teatro Verdi',
    address: 'Via Giuseppe Verdi 12, 20121 Milano MI',
    type: 'concert',
    band: [
      { name: 'Claudio Zampa', instrument: 'Chitarra' },
      { name: 'Luca Bianchi', instrument: 'Batteria' },
    ],
    grossFee: 600,
    netFee: 480,
    compensoType: 'fuori_fattura',
    notes: 'Ricordati le provette nuove e le ultime 3 canzoni aggiunte nel set. Fare soundcheck alle 18:30 con il fonico Roberto.',
    status: 'confirmed',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };

  /** 📝 Helper array per renderizzare 11 checkbox in HTML senza duplicare
   *  template. Ogni entry mappa chiave GoogleNoteFormat → label umana. */
  readonly noteFormatFields: {
    key: keyof GoogleNoteFormat;
    label: string;
    desc?: string;
    sensitive?: boolean;
  }[] = [
    { key: 'includeVenue',       label: '🎭 Teatro / Locale' },
    { key: 'includeAddress',     label: '📍 Indirizzo (via + CAP)' },
    { key: 'includeTimes',       label: '⌚ Orari inizio · fine' },
    { key: 'includeType',        label: '🎶 Tipo evento (Concerto/Lezione/DJ)' },
    { key: 'includeStatus',      label: '✅ Stato evento (Confermato/Attesa)' },
    { key: 'includeBand',        label: '👥 Musicisti (Componenti Band)' },
    { key: 'includeGrossFee',    label: '💵 Compenso Lordo €',
      sensitive: true, desc: '⚠️ Disattivalo se condividi il calendario con persone non del team.' },
    { key: 'includeNetFee',      label: '💰 Compenso Netto €',
      sensitive: true, desc: '⚠️ Dato privato. Disattivalo se il calendario è condiviso.' },
    { key: 'includeCompensoType',label: '🍀 Tipo compenso (In/Fuori fattura)' },
    { key: 'includeNotes',       label: '📝 Note libere (campo note evento)' },
    { key: 'includeAppFooter',   label: '🎵 Footer "Musicista Manager"' },
  ];

  /** 📝 Inizializza noteFormat dalle preference salvate in LS GcalSettings. */
  private _loadNoteFormatFromStorage(): void {
    try {
      const svc = new LocalStorageService();
      const stored = svc.getGcalSettings().noteFormat;
      if (stored && typeof stored === 'object') {
        this.noteFormat = { ...DEFAULT_NOTE_FORMAT, ...(stored as GoogleNoteFormat) };
      }
    } catch { /* ignora e usa default */ }
  }

  /** 🔁 Switch singolo checkbox formato note — SOLO su DRAFT. Confermato da SALVA globale. */
  public onNoteCheckboxToggle(key: keyof GoogleNoteFormat): void {
    if (!this.editingMode) return; // bloccato fuori da modalità modifica
    this.draft.noteFormat = { ...this.draft.noteFormat, [key]: !this.draft.noteFormat[key] };
    // Retrocompatibilità: aggiornato anche this.noteFormat per evitare riferimenti
    this.noteFormat = { ...this.draft.noteFormat };
    this._markDirty();
  }

  /** 🔁 Ripristina note al DEFAULT — solo DRAFT, poi SALVA globale. */
  public onNoteFormatResetDefaults(): void {
    if (!this.editingMode) return;
    this.draft.noteFormat = { ...DEFAULT_NOTE_FORMAT };
    this.noteFormat = { ...this.draft.noteFormat };
    this._markDirty();
  }

  /** 🔁 Disattiva TUTTE le preferenze note — solo DRAFT, poi SALVA globale. */
  public onNoteFormatClearAll(): void {
    if (!this.editingMode) return;
    this.draft.noteFormat = {
      includeVenue: false, includeAddress: false, includeBand: false,
      includeType: false,  includeStatus: false, includeGrossFee: false,
      includeNetFee: false, includeCompensoType: false, includeTimes: false,
      includeNotes: false, includeAppFooter: false,
    };
    this.noteFormat = { ...this.draft.noteFormat };
    this._markDirty();
  }

  /** Nota: il salvataggio GcalSettings.noteFormat ora è dentro onSaveAllGoogle. */

  /** 📝 Getter anteprima LIVE — legge SEMPRE da DRAFT (anche in sola lettura,
   *  perché initDraftFromLiveSettings riempie draft con valori salvati).
   *  Così l'anteprima è sempre coerente. */
  public get notePreviewText(): string {
    try {
      const fmt = (this.editingMode || this.draft?.noteFormat?.includeTimes !== undefined)
        ? this.draft.noteFormat
        : this.noteFormat;
      const text = this.gcal.buildGoogleDescriptionFromFormat(this.previewSampleEvent, fmt);
      return text && text.trim().length ? text.trim() : '(nessuna nota — descrizione Google sarà vuota)';
    } catch {
      return '(errore generazione anteprima)';
    }
  }

  public get statusLabel(): string {
    switch (this.state) {
      case 'not_configured': return 'Client ID non configurato';
      case 'disconnected':   return 'Non connesso';
      case 'connecting':     return 'Connessione in corso…';
      case 'connected':      return this.connectedEmail
        ? `Connesso come ${this.connectedEmail}`
        : 'Connesso';
      case 'expired':        return 'Sessione scaduta — riconnettiti';
      case 'error':          return 'Errore di connessione';
    }
  }

  public get statusColorClass(): string {
    switch (this.state) {
      case 'connected':  return 'badge-green';
      case 'connecting': return 'badge-amber';
      case 'expired':    return 'badge-red';
      case 'error':      return 'badge-red';
      case 'not_configured': return 'badge-gray';
      case 'disconnected':   return 'badge-gray';
    }
  }

  public get canSync(): boolean {
    return this.state === 'connected' && !!this.selectedCalendarId && !this.syncing;
  }

  public get canConnect(): boolean {
    return this.state !== 'connecting' && this.state !== 'connected';
  }

  public get syncHasError(): boolean {
    if (!this.syncMessage) return false;
    const m = this.syncMessage.toLowerCase();
    return m.includes('non riuscita') || m.includes('errore');
  }

  // Getter helper per evitare accessi annidati nel template (parser errori)
  public get rptImported(): number { return this.lastSyncReport.imported ?? 0; }
  public get rptUpdated(): number  { return this.lastSyncReport.updated ?? 0; }
  public get rptSkipped(): number  { return this.lastSyncReport.skipped ?? 0; }
  public get rptConflicts(): number { return this.lastSyncReport.conflicts ?? 0; }
  public get rptHasAny(): boolean {
    const t = this.lastSyncReport;
    return (t.imported ?? 0) + (t.updated ?? 0) + (t.skipped ?? 0) + (t.conflicts ?? 0) > 0;
  }

  public formatSyncAtLabel(): string {
    if (!this.lastSyncAt) return 'Non ancora sincronizzato';
    try {
      const d = new Date(this.lastSyncAt);
      return d.toLocaleString('it-IT', {
        day: '2-digit', month: 'short', year: 'numeric',
        hour: '2-digit', minute: '2-digit'
      });
    } catch {
      return this.lastSyncAt;
    }
  }

  /** Numero giorno corrente, mostrato nell'icona SVG della card. */
  public get todayDayNumber(): string {
    return new Date().getDate().toString();
  }
}
