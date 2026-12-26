import { Injectable, NgZone } from '@angular/core';
import { BehaviorSubject, Subject, map } from 'rxjs';
import { AppNotification } from '../models/notification';
import { readEventsWithBackfill } from './local-storage.service';

// Helper per parsing JSON sicuro da localStorage
function safeParse<T = any>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try { return JSON.parse(raw) as T; }
  catch { return fallback; }
}

const MS_PER_DAY = 24 * 60 * 60 * 1000;
// Finestra (in giorni) entro cui un servizio non ancora incassato è "in scadenza"
const UPCOMING_DUE_DAYS = 7;

@Injectable({ providedIn: 'root' })
export class NotificationService {

  readonly notification$ = new Subject<AppNotification>();
  readonly unreadCount$ = new BehaviorSubject<number>(0);
  /** Conteggio servizi con incasso in attesa → badge sezione Contabilità */
  readonly pendingPayments$ = new BehaviorSubject<{ id: string; title: string; date: string; residual: number }[]>([]);
  readonly accountingBadge$ = this.pendingPayments$.pipe(map(items => items.length));

  private lastSeenCount = 0;
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private storageHandler = (e: StorageEvent) => this.onStorageChange(e);

  // ─── Stato per il monitoraggio degli incassi ───
  private seenPaymentIds = new Set<string>();
  private remindedKeys = new Set<string>();

  constructor(private zone: NgZone) {}

  /** Call once from AppComponent.ngOnInit */
  start(): void {
    this.lastSeenCount = this.readBookingRequests().length;
    this.emitUnread();

    // Inizializza lo stato di monitoraggio incassi SENZA generare notifiche
    // per i pagamenti già presenti (evita di "spammare" all'avvio).
    this.seenPaymentIds = new Set(this.readPayments().map(p => `${p?.id || ''}`));
    this.remindedKeys = this.buildAccountingReminderKeys();
    this.emitAccountingBadge();

    // Riepilogo giornaliero del bilancio (al massimo una volta al giorno)
    this.maybeEmitDailySummary();

    // Cross-tab detection via StorageEvent
    window.addEventListener('storage', this.storageHandler);

    // Same-tab polling (StorageEvent only fires in OTHER tabs)
    this.zone.runOutsideAngular(() => {
      this.pollTimer = setInterval(() => {
        this.zone.run(() => this.checkForNew());
      }, 5_000);
    });
  }

  stop(): void {
    window.removeEventListener('storage', this.storageHandler);
    if (this.pollTimer) { clearInterval(this.pollTimer); this.pollTimer = null; }
  }

  markAllRead(): void {
    this.lastSeenCount = this.readBookingRequests().length;
    localStorage.setItem('mm_notif_last_seen', `${this.lastSeenCount}`);
    this.emitUnread();
  }

  /** Number of pending (status=new) booking requests */
  get pendingCount(): number {
    return this.readBookingRequests().filter(r => `${r?.status || ''}` === 'new').length;
  }

  private onStorageChange(e: StorageEvent): void {
    if (e.key === 'mm_booking_requests') {
      this.zone.run(() => this.checkForNew());
    }
    if (e.key === 'mm_service_payments' || e.key === 'mm_events') {
      this.zone.run(() => this.checkAccounting());
    }
  }

  private checkForNew(): void {
    // Legge localStorage una sola volta per ciclo di polling
    const requests = this.readBookingRequests();
    const current = requests.length;
    if (current > this.lastSeenCount) {
      const diff = current - this.lastSeenCount;
      const sorted = [...requests].sort((a, b) => `${b?.createdAt || ''}`.localeCompare(`${a?.createdAt || ''}`));
      for (let i = 0; i < diff; i++) {
        const newest = sorted[i] || sorted[0];
        this.notification$.next({
          id: crypto.randomUUID(),
          type: 'booking_request',
          title: 'Nuova richiesta!',
          message: newest
            ? `${newest.customerName || 'Cliente'} — ${newest.eventType || 'Evento'} · ${this.formatDate(newest.eventDate)}`
            : 'Hai ricevuto una nuova richiesta di disponibilità',
          read: false,
          createdAt: new Date().toISOString(),
          data: newest ? { requestId: newest.id, route: '/communication' } : { route: '/communication' }
        });
      }
      this.lastSeenCount = current;
      localStorage.setItem('mm_notif_last_seen', `${current}`);
    }
    // Emette il conteggio non letti riutilizzando i dati già letti
    this.unreadCount$.next(requests.filter(r => `${r?.status || ''}` === 'new').length);

    // Monitoraggio incassi e bilancio
    this.checkAccounting();
  }

  emitUnread(): void {
    this.unreadCount$.next(this.pendingCount);
  }

  // ════════════════════════════════════════════════════════════════════════════
  //  MONITORAGGIO INCASSI / BILANCIO
  // ════════════════════════════════════════════════════════════════════════════

  /**
   * Confronta lo stato attuale di pagamenti/eventi con quello già notificato ed
   * emette notifiche in tempo reale per:
   *  • pagamenti ricevuti (nuovo pagamento in mm_service_payments)
   *  • incassi in attesa (servizio passato e non saldato)
   *  • scadenze imminenti (servizio nei prossimi giorni non saldato)
   */
  private checkAccounting(): void {
    const payments = this.readPayments();

    // 1) Pagamenti ricevuti — nuovi id rispetto all'ultimo controllo
    for (const p of payments) {
      const id = `${p?.id || ''}`;
      if (!id || this.seenPaymentIds.has(id)) continue;
      this.seenPaymentIds.add(id);
      const amount = this.effectivePaymentAmount(p);
      this.notification$.next({
        id: crypto.randomUUID(),
        type: 'payment_received',
        title: 'Pagamento ricevuto',
        message: `${p?.serviceTitle || 'Servizio'} — ${this.formatCurrency(amount)}`,
        read: false,
        createdAt: new Date().toISOString(),
        data: { route: '/accounting' }
      });
    }

    // 2) Incassi in attesa / scadenze imminenti
    const events = this.readEvents();
    const receivedByEvent = new Map<string, number>();
    for (const p of payments) {
      const key = `${p?.eventId || ''}`;
      receivedByEvent.set(key, (receivedByEvent.get(key) || 0) + this.effectivePaymentAmount(p));
    }

    const today = this.startOfToday();
    for (const ev of events) {
      const type = `${ev?.type || ''}`;
      if (type !== 'concert' && type !== 'dj_set' && type !== 'lesson') continue;
      if (`${ev?.status || ''}` === 'cancelled') continue;
      const agreed = Number(ev?.grossFee || 0);
      if (agreed <= 0) continue;

      const received = receivedByEvent.get(`${ev?.id || ''}`) || 0;
      const residual = Math.round((agreed - received) * 100) / 100;
      if (residual <= 0) continue;

      const date = this.parseDate(`${ev?.date || ''}`);
      if (!date) continue;
      const diffDays = Math.round((date.getTime() - today.getTime()) / MS_PER_DAY);

      const overdueKey = `overdue:${ev.id}`;
      const dueKey = `due:${ev.id}`;

      if (diffDays < 0 && !this.remindedKeys.has(overdueKey)) {
        this.remindedKeys.add(overdueKey);
        this.notification$.next({
          id: crypto.randomUUID(),
          type: 'payment_pending',
          title: 'Incasso in attesa',
          message: `${ev.title || 'Servizio'} — ${this.formatCurrency(residual)} da incassare`,
          read: false,
          createdAt: new Date().toISOString(),
          data: { route: '/accounting', eventId: `${ev.id || ''}` }
        });
      } else if (diffDays >= 0 && diffDays <= UPCOMING_DUE_DAYS && !this.remindedKeys.has(dueKey)) {
        this.remindedKeys.add(dueKey);
        this.notification$.next({
          id: crypto.randomUUID(),
          type: 'payment_due',
          title: 'Scadenza imminente',
          message: `${ev.title || 'Servizio'} — ${this.formatDate(`${ev.date || ''}`)} · ${this.formatCurrency(residual)} da incassare`,
          read: false,
          createdAt: new Date().toISOString(),
          data: { route: '/accounting', eventId: `${ev.id || ''}` }
        });
      }
    }

    this.emitAccountingBadge();
  }

  /** Riepilogo del bilancio al massimo una volta al giorno */
  private maybeEmitDailySummary(): void {
    const today = new Date().toISOString().slice(0, 10);
    if (localStorage.getItem('mm_notif_accounting_summary') === today) return;

    const items = this.pendingPayments$.value;
    if (!items.length) return;

    localStorage.setItem('mm_notif_accounting_summary', today);
    this.notification$.next({
      id: crypto.randomUUID(),
      type: 'payment_pending',
      title: 'Bilancio — incassi in attesa',
      message: `${items.length} servizi non saldati · ${this.formatCurrency(items.reduce((sum, item) => sum + item.residual, 0))} da incassare`,
      read: false,
      createdAt: new Date().toISOString(),
      data: { route: '/accounting' }
    });
  }

  /** Il menu e la lista operativa usano gli stessi incassi ancora aperti. */
  emitAccountingBadge(): void {
    const payments = this.readPayments();
    const receivedByEvent = new Map<string, number>();
    for (const p of payments) {
      const key = `${p?.eventId || ''}`;
      receivedByEvent.set(key, (receivedByEvent.get(key) || 0) + this.effectivePaymentAmount(p));
    }
    const items = [];
    const teacher = safeParse<{ isTeacher?: boolean }>(localStorage.getItem('mm_profile_snapshot'), {})?.isTeacher === true;
    for (const ev of this.readEvents()) {
      const type = `${ev?.type || ''}`;
      if (type !== 'concert' && type !== 'dj_set' && !(teacher && type === 'lesson')) continue;
      if (ev.deletedAt || !ev.id) continue;
      if (`${ev?.status || ''}` === 'cancelled') continue;
      const agreed = Number(ev?.grossFee || 0);
      if (agreed <= 0) continue;
      const received = receivedByEvent.get(`${ev?.id || ''}`) || 0;
      const residual = Math.round((agreed - received) * 100) / 100;
      if (residual <= 0) continue;
      items.push({ id: ev.id as string, title: String(ev.title || 'Servizio'), date: String(ev.date || ''), residual });
    }
    this.pendingPayments$.next(items.sort((a, b) => a.date.localeCompare(b.date)));
  }

  /** Chiavi delle condizioni già "in stato" all'avvio (per non notificarle subito) */
  private buildAccountingReminderKeys(): Set<string> {
    const keys = new Set<string>();
    const payments = this.readPayments();
    const receivedByEvent = new Map<string, number>();
    for (const p of payments) {
      const key = `${p?.eventId || ''}`;
      receivedByEvent.set(key, (receivedByEvent.get(key) || 0) + this.effectivePaymentAmount(p));
    }
    const today = this.startOfToday();
    for (const ev of this.readEvents()) {
      const type = `${ev?.type || ''}`;
      if (type !== 'concert' && type !== 'dj_set' && type !== 'lesson') continue;
      const agreed = Number(ev?.grossFee || 0);
      if (agreed <= 0) continue;
      const received = receivedByEvent.get(`${ev?.id || ''}`) || 0;
      if (received >= agreed) continue;
      const date = this.parseDate(`${ev?.date || ''}`);
      if (!date) continue;
      const diffDays = Math.round((date.getTime() - today.getTime()) / MS_PER_DAY);
      if (diffDays < 0) keys.add(`overdue:${ev.id}`);
      else if (diffDays <= UPCOMING_DUE_DAYS) keys.add(`due:${ev.id}`);
    }
    return keys;
  }

  // ─── Lettura dati ───────────────────────────────────────────────────────────

  /** Elenco delle richieste di prenotazione memorizzate (tollerante a dati corrotti). */
  private readBookingRequests(): any[] {
    const parsed = safeParse<any[]>(localStorage.getItem('mm_booking_requests'), []);
    return Array.isArray(parsed) ? parsed : [];
  }

  /** Pagamenti registrati in Contabilità. */
  private readPayments(): any[] {
    const parsed = safeParse<any[]>(localStorage.getItem('mm_service_payments'), []);
    return Array.isArray(parsed) ? parsed : [];
  }

  /**
   * Eventi/servizi registrati.
   * Usa `readEventsWithBackfill()` (stessa sorgente della pagina Contabilità) così
   * le notifiche di incasso restano coerenti con i totali mostrati all'utente.
   */
  private readEvents(): any[] {
    return readEventsWithBackfill();
  }

  /**
   * Importo effettivamente incassato per un pagamento (gestione cooperativa inclusa).
   * Stessa identica logica di `AccountingComponent.effectiveReceivedAmount`:
   *  - non gestito da cooperativa → importo ricevuto
   *  - gestito da cooperativa in attesa del netto dalla coop → 0 (ancora non incassato)
   *  - altrimenti → netto pulito spettante al musicista
   */
  private effectivePaymentAmount(payment: any): number {
    const received = Number(payment?.receivedAmount || 0);
    if (!payment?.cooperativeManaged) return received;
    if (`${payment?.cooperativeSettlementState || ''}` === 'pending_transfer_to_musician') return 0;
    return Number(payment?.cooperativeNetAmount || received);
  }

  private startOfToday(): Date {
    const now = new Date();
    return new Date(now.getFullYear(), now.getMonth(), now.getDate());
  }

  private parseDate(value: string): Date | null {
    if (!value) return null;
    const d = new Date(`${value}T00:00:00`);
    return Number.isNaN(d.getTime()) ? null : d;
  }

  private formatDate(d: string): string {
    if (!d) return '';
    try {
      const [y, m, day] = d.split('-');
      return `${day}/${m}/${y}`;
    } catch {
      return d;
    }
  }

  private formatCurrency(value: number): string {
    const v = Number(value) || 0;
    return v.toLocaleString('it-IT', { style: 'currency', currency: 'EUR', maximumFractionDigits: 2 });
  }
}
