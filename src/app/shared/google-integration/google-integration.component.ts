import { Component, OnInit } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import {
  runMigration_WipePastEventsFromAppOnly,
  analyzeDuplicateStats,
  runMigration_DeduplicateEvents,
  runMigration_WipeLocalEvents_PAYMENTS_OPT,
  triggerJSONBlobDownload,
} from '../../core/local-storage.service';

/**
 * Componente di MANUTENZIONE DATI locale.
 * Contiene solo strumenti che agiscono sul browser (localStorage):
 *  - Backup completo JSON
 *  - Pulizia eventi passati
 *  - Deduplica eventi locali
 *  - Svuota tutti gli eventi (con safety)
 * La sincronizzazione con Google Calendar è stata rimossa: tutto resta in-app.
 */
@Component({
  selector: 'app-google-integration',
  standalone: true,
  imports: [CommonModule, FormsModule],
  templateUrl: './google-integration.component.html',
  styleUrls: ['./google-integration.component.scss']
})
export class GoogleIntegrationComponent implements OnInit {

  // --- Campi per PULIZIA EVENTI PASSATI (solo App) ---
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

  // --- Campi per WIPE REALE EVENTI LOCALI 💥 (safety 2 livelli) ---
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

  // 🚨 SAFETY LIVELLO 1: checkboxes da attivare manualmente
  wipeSafetyConfirm = false;      // Checkbox 1: "SÌ, voglio davvero..."
  wipeSafetyKeepFuture = true;    // Checkbox 2: mantieni eventi da oggi in poi (DEFAULT ON)
  wipeSafetyKeepPayments = true;  // Checkbox 3: mantieni storico pagamenti (DEFAULT ON)

  // Pubblico: è richiamato dal template quando cambiano le checkbox di sicurezza
  _refreshWipeEventsStats(): void {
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

  ngOnInit(): void {
    this._computeWipeStats();
    this._refreshDedupStats();
    this._refreshWipeEventsStats();
  }

  // ─── Azione: Pulizia Eventi PASSATI dalla APP ─────────────────────────────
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

    // Conferma esplicita UTENTE perché è irreversibile
    const msg = `Procedere con la PULIZIA?\n\n` +
      `🗓️  Eventi PASSATI (< oggi):   ${beforePast}\n` +
      `🔮  Eventi OGGI + FUTURO:      ${this.wipeStats.beforeFuture}\n\n` +
      `⚠️  Verranno rimossi SOLAMENTE gli eventi passati.\n` +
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
      // Eseguiamo la migrazione UFFICIALE (backup + wipe + LS direct)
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
      this._refreshDedupStats();
      this._refreshWipeEventsStats();
      if (removed > 0) {
        this.wipeMessage =
          `✅ Pulizia completata! ` +
          `❌ Rimossi ${removed} eventi passati + pagamenti associati. ` +
          `💾 Backup LS: ${this.wipeStats.backupKey || 'creato'}` +
          ` ⚠️  RICARICA la pagina (F5) per vedere le liste AGGIORNATE!`;
      } else {
        this.wipeMessage = '⚠️ Nessun evento rimosso. Controlla Console DevTools per dettagli.';
        this.wipeMessageIsError = true;
      }
    } catch (err) {
      console.error('[UI] wipe passato fallito:', err);
      this.wipeMessage = `❌ Errore durante la pulizia: ${String(err)}`;
      this.wipeMessageIsError = true;
    } finally {
      this.wipeRunning = false;
    }
  }

  // ─── Azione: DEDUPLICAZIONE EVENTI LOCALI (stesso titolo + data + tipo) ───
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

    // Conferma perché rimuove eventi (anche se con backup!)
    const msg = `Procedere con la DEDUPLICAZIONE?\n\n` +
      `📦  Eventi totali presenti:    ${this.dedupStats.totalEvents}\n` +
      `🔍  Gruppi duplicati:          ${this.dedupStats.duplicateGroupsCount}\n` +
      `🗑️  Eventi superflui (N-1):    ${this.dedupStats.duplicateEventsCount}\n\n` +
      (this.dedupStats.groups.length ? `💡 Esempi:\n${this.dedupStats.groups.slice(0, 4).map(g => `   · ${g.date}: "${g.sampleTitle.slice(0, 40)}" ×${g.count}`).join('\n')}\n\n` : '') +
      `💾  Verrà creato un BACKUP COMPLETO nel browser.\n` +
      `🎯  Per ogni gruppo terrò 1 solo evento (quello più recente).\n\n` +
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
      this._refreshWipeEventsStats();

      if (r.removedCount > 0) {
        this.dedupMessage =
          `✅ Deduplicazione completata! ` +
          `❌ Rimossi ${r.removedCount} eventi superflui (${r.groupsCleaned} gruppi puliti). ` +
          `✅ Restanti: ${r.afterCount} eventi. ` +
          `💾 Backup LS: ${(r.backupKey || 'creato').slice(0, 45)}... ` +
          `⚠️  RICARICA la pagina (F5) per vedere le liste aggiornate.`;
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

  /** 🚨 Handler con 3 CONFERME FORTI e BACKUP AUTOMATICO. ELIMINA gli eventi da localStorage! */
  public onWipeLocalEventsClick(): void {
    if (this.wipeEventsVeroRunning) return;
    this._refreshWipeEventsStats();

    // SAFETY CHECK HARD: checkbox principale DEVE essere attiva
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

    // CONFERMA 2: messaggio GRAVE
    const msg2 =
      `⚠️⚠️⚠️  ATTENZIONE — ULTIMA POSSIBILITÀ DI ANNULLARE (2/3)  ⚠️⚠️⚠️\n\n` +
      `Stai per ELIMINARE ${willDeleteEv} eventi dal DATABASE LOCALE.\n\n` +
      `Questi eventi NON TORNERANNO PIÙ a meno che tu NON LI RE-IMPORTI\n` +
      `a mano dal file JSON di backup che adesso ti scarichiamo.\n\n` +
      `❌ Non c'è nessun altro "annulla" dopo questa.\n\n` +
      `👉 Scrivi mentalmente: "SÌ, voglio cancellare gli eventi elencati sopra".\n` +
      `Poi clicca OK per procedere con BACKUP e WIPE.`;
    if (!window.confirm(msg2)) return;

    // CONFERMA 3: ultima safety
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
      lines.push(`👉 F5 (Ricarica pagina) per vedere le liste aggiornate.`);

      this.wipeEventsVeroMessage = lines.join('\n');
      this.wipeEventsVeroIsError = false;
    } catch (err) {
      this.wipeEventsVeroMessage = `❌ Errore durante wipe eventi: ${String(err)}`;
      this.wipeEventsVeroIsError = true;
    } finally {
      this.wipeEventsVeroRunning = false;
    }
  }

  /** 🛟 Esporta TUTTO ora (senza cancellare niente) per crearti un backup JSON quando vuoi. */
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
}
