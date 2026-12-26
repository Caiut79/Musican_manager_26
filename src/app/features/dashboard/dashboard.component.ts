import { Component, OnDestroy, OnInit } from '@angular/core';
import { SharedModule } from '../../shared/shared.module';
import { EventPlaceFieldComponent } from '../../shared/event-place-field.component';
import { ConfirmDialogComponent } from '../../shared/confirm-dialog/confirm-dialog.component';
import { Router } from '@angular/router';
import { FormBuilder, FormGroup, FormArray, Validators } from '@angular/forms';
import { Subject } from 'rxjs';
import { EventDetail, BandMember, PaymentStatus } from '../../models/event-detail';
import { AppNotification } from '../../models/notification';
import { SupabaseService } from '../../core/supabase.service';
import { formatItalianAddressLabel, italianAddressTypeScore } from '../../core/italian-geo';
import { readEventsWithBackfill, persistEventsWithSync, runMigration_MarkPastEventsPaidZero, runMigration_DeduplicateEvents } from '../../core/local-storage.service';

// Helper parsing JSON sicuro da localStorage (pattern condiviso)
function safeParse<T = any>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try { return JSON.parse(raw) as T; }
  catch { return fallback; }
}

// Safe trim robusto: gestisce any (boxed String, null, number, object, undefined)
function safeTrim(v: unknown): string {
  if (typeof v === 'string') return v.trim();
  if (v == null) return '';
  try { return String(v).trim(); }
  catch { return ''; }
}

type CalendarCell = {
  date: string;
  day: number;
  currentMonth: boolean;
  events: EventDetail[];
};

type QuickCreateKind = 'concert' | 'lesson' | 'dj_set';

type QuickCreateDraft = {
  kind: QuickCreateKind;
  title: string;
  contactId: string;
  timeStart: string;
  timeEnd: string;
  venue: string;
  address: string;
  grossFee: number;
  netFee: number;
  compensoType: 'fuori_fattura' | 'in_fattura';
  paymentStatus: PaymentStatus;
  receivedAmount: number;
  invoiceIssuedAt: string;
  notes: string;
};

type ContactEntry = {
  id: string;
  type: 'band' | 'school' | 'student';
  displayName: string;
  priority: number;
  averageFee: number;
  billingMode?: 'in_fattura' | 'fuori_fattura';
  paymentCadence?: 'prestazione' | 'mensile';
  monthlySettlement?: 'acconto' | 'bonifico';
  notes: string;
  createdAt: string;
};

type SignedContractSnapshot = {
  id: string;
  contractType: 'musicista' | 'dj' | 'insegnante';
  eventTitle: string;
  eventDate: string;
  eventLocation: string;
  agreedFee: number;
  billingMode: 'in_fattura' | 'fuori_fattura';
  notes?: string;
  status: 'draft' | 'sent' | 'signed' | 'archived';
};

type BandCreditEntry = {
  id: string;
  bandKey: string;
  bandName: string;
  kind: 'acconto' | 'bonifico';
  amount: number;
  createdAt: string;
};

type ServicePayment = {
  id: string;
  createdAt: string;
  category: 'lezione' | 'concerto' | 'dj_set' | 'prestazione' | 'spesa';
  eventId: string;
  receivedAmount: number;
  paymentType: 'acconto' | 'saldo' | 'mensile';
  paymentMethod: 'contanti' | 'bonifico' | 'pos' | 'assegno' | 'satispay' | 'altro';
  paymentMode: 'pattuito_extra' | 'pattuito_fattura' | 'fattura_diretta' | 'cooperativa';
  reimbursableExpenses: number;
  taxableBase: number;
  ivaPercent: number;
  ivaAmount: number;
  invoiceTotal: number;
  cooperativeManaged: boolean;
  cooperativeSettlementAt: string | null;
  notes: string;
};

type OverduePrompt = {
  eventId: string;
  title: string;
  date: string;
  type: 'concert' | 'dj_set' | 'lesson';
  paymentCadence: 'prestazione' | 'mensile';
  monthlySettlement: 'acconto' | 'bonifico';
  bandName: string;
  bandKey: string;
  grossFee: number;
};

@Component({
  selector: 'app-dashboard',
  standalone: true,
  imports: [SharedModule, EventPlaceFieldComponent, ConfirmDialogComponent],
  templateUrl: './dashboard.component.html',
  styleUrls: ['./dashboard.component.scss', '../../shared/concert-sheet.scss']
})
export class DashboardComponent implements OnInit, OnDestroy {
  musicianName = '';
  todayEvents: EventDetail[] = [];
  upcomingEvents: EventDetail[] = [];
  allEvents: EventDetail[] = [];
  calendarView: 'table' | 'agenda' = 'table';
  calendarMonth = new Date(new Date().getFullYear(), new Date().getMonth(), 1);
  calendarWeeks: CalendarCell[][] = [];
  selectedDate: string | null = null;
  showCreateEvent = false;   // pop-up (modale) di inserimento nuovo evento
  quickCreateDone = false;
  quickCreateLabel = '';
  quickCreateError = '';
  draft: QuickCreateDraft = this.createDefaultDraft('concert');
  contacts: ContactEntry[] = [];
  showNewContactInline = false;
  newContactDraft = {
    type: 'band' as 'band' | 'school' | 'student',
    displayName: '',
    priority: 3,
    averageFee: 0,
    billingMode: 'fuori_fattura' as 'in_fattura' | 'fuori_fattura',
    paymentCadence: 'prestazione' as 'prestazione' | 'mensile',
    monthlySettlement: 'acconto' as 'acconto' | 'bonifico'
  };
  notifications: AppNotification[] = [];
  unreadCount = 0;
  today = this.toLocalIsoDate(new Date());
  isMusicianProfile = true;
  isTeacherProfile = false;
  isDjProfile = false;
  addressSuggestions: string[] = [];
  addressFocused = false;
  overduePrompts: OverduePrompt[] = [];
  overduePromptIndex = 0;
  showOverduePrompt = false;
  overdueStep: 'start' | 'statusAsk' | 'retainPercentAsk' | 'paymentAsk' | 'paymentAmount' | 'done' = 'start';
  overdueEventOutcome: 'effettuato' | 'annullato' | 'rimborsato' | 'da_fare' = 'effettuato';
  overduePaymentAmount = 0;
  overdueMonthlyKind: 'acconto' | 'bonifico' | 'contanti' = 'acconto';

  // Stato modale dettaglio evento (CRUD)
  showEventDetail = false;
  selectedEventId: string | null = null;
  selectedEventFull: EventDetail | null = null;
  editMode = false;
  detailForm!: FormGroup;

  // Stato modale di conferma eliminazione evento (stesso stile dell'Agenda)
  deleteConfirm = { open: false, id: '', label: '', fromDetail: false };

  /** Pulisci sottoscrizioni (eventsChanged$, ecc.) al cambio view */
  private readonly _destroy$ = new Subject<void>();

  // 🎨 Mappa id evento concerto → executionStatus letta da mm_concerts (FONTE VERITIERIA)
  //    valori possibili: 'effettuato' | 'annullato' | 'rimborsato' | 'da_fare'
  private concertExecutionStatusMap = new Map<string, 'effettuato' | 'annullato' | 'rimborsato' | 'da_fare'>();
  private overduePromptStateKey = 'mm_overdue_prompt_state_v3';
  private overduePromptProcessedKey = 'mm_overdue_prompt_processed_v1';
  private addressTimer: ReturnType<typeof setTimeout> | null = null;
  private addressAborter: AbortController | null = null;

  dayHeaders = ['Dom', 'Lun', 'Mar', 'Mer', 'Gio', 'Ven', 'Sab'];

  private baseQuickLinks = [
    { label: 'Nuovo Concerto', icon: 'ti-music',      route: '/concerts',  sub: 'Aggiungi serata', role: 'musician' as const },
    { label: 'Nuova Lezione',  icon: 'ti-school',     route: '/teaching',  sub: 'Agenda lezioni',  role: 'teacher'  as const },
    { label: 'Itinerari & Spese', icon: 'ti-map-pin', route: '/expenses',  sub: 'Percorsi e rimborsi', role: null as null },
    { label: 'Report',         icon: 'ti-chart-bar',  route: '/reports',   sub: 'Statistiche',     role: null as null },
    { label: 'Rubrica',        icon: 'ti-address-book', route: '/contacts', sub: 'Band e singoli',  role: null as null },
    { label: 'Archivio',       icon: 'ti-archive',    route: '/archive',   sub: 'Documenti',       role: null as null },
    { label: 'Contratti',     icon: 'ti-file-text',  route: '/contracts', sub: 'Preventivi e contratti', role: null as null }
  ];

  constructor(
    private router: Router,
    private supabase: SupabaseService,
    private fb: FormBuilder
  ) {
    // Inizializza il form di dettaglio/modifica evento (riutilizzato dal modale)
    this.detailForm = this.fb.group({
      title:        ['', Validators.required],
      date:         ['', Validators.required],
      timeStart:    ['', Validators.required],
      timeEnd:      [''],
      type:         ['concert', Validators.required],
      venue:        [''],
      address:      [''],
      grossFee:     [0, [Validators.min(0)]],
      netFee:       [0, [Validators.min(0)]],
      compensoType: ['fuori_fattura'],
      // Default "da incassare": il compenso non risulta incassato finché l'evento non si è svolto
      paymentStatus: ['da_incassare'],
      receivedAmount: [0, [Validators.min(0)]],
      invoiceIssuedAt: [''],
      collectedAt:  [''],
      status:       ['pending'],
      notes:        [''],
      band:         this.fb.array([]),
    });
  }

  /** Tipi QuickCreate abilitati in base ai ruoli del profilo */
  private get activeQuickCreateKinds(): QuickCreateKind[] {
    const out: QuickCreateKind[] = [];
    if (this.isTeacherProfile) out.push('lesson');
    if (this.isMusicianProfile) out.push('concert');
    if (this.isDjProfile) out.push('dj_set');
    return out.length > 0 ? out : ['concert'];
  }

  private defaultQuickCreateKind(): QuickCreateKind {
    return this.activeQuickCreateKinds[0];
  }

  /** Filtra una lista eventi in base ai ruoli attivi (mostra solo gli eventi coerenti col profilo)
   *  + EVENTI IMPORTATI DA GOOGLE NON CATEGORIZZATI (type='other') NON vengono scartati,
   *    perché corrispondono a concerti/lezioni che non abbiamo ancora classificato. */
  private filterEventsByRoles<T extends { type: string }>(events: T[]): T[] {
    const accept = new Set<string>(this.activeQuickCreateKinds);
    return events.filter(e => accept.has(e.type) || e.type === 'other');
  }

  ngOnInit() {
    const firstName = localStorage.getItem('mm_firstName') || '';
    const lastName  = localStorage.getItem('mm_lastName') || '';
    this.musicianName = [firstName, lastName].filter(Boolean).join(' ');
    const profile = safeParse<any>(localStorage.getItem('mm_profile_snapshot'), {});
    this.isMusicianProfile = profile?.isMusician !== false;
    this.isTeacherProfile  = profile?.isTeacher  === true;
    this.isDjProfile       = profile?.isDj       === true;

    // Se il draft iniziale 'concert' non è valido, si allinea al ruolo corretto
    if (!this.activeQuickCreateKinds.includes(this.draft.kind)) {
      this.draft = this.createDefaultDraft(this.defaultQuickCreateKind());
    }

    // Per la Dashboard vogliamo TUTTO lo storico locale, non un filtro sulla data.
    const storedEvents: EventDetail[] = readEventsWithBackfill();
    const withSignedContracts = this.ensureSignedContractsInEvents(storedEvents);
    const cleanedEvents = this.cleanupDashboardDraftEvents(withSignedContracts);
    const normalizedImported = this.ensureBandLabelOnConcertEvents(cleanedEvents);
    const roleScoped = this.filterEventsByRoles(normalizedImported);
    const rawEventsForDebug = safeParse<any[]>(localStorage.getItem('mm_events'), []);
    const rawDupBucketsForDebug = new Map<string, number>();
    rawEventsForDebug.forEach((ev) => {
      const key = `${ev?.date || ''}|${safeTrim(ev?.title).toLowerCase()}|${ev?.type || ''}`;
      rawDupBucketsForDebug.set(key, (rawDupBucketsForDebug.get(key) || 0) + 1);
    });
    const filteredDupBucketsForDebug = new Map<string, number>();
    roleScoped.forEach((ev) => {
      const key = `${ev?.date || ''}|${safeTrim(ev?.title).toLowerCase()}|${ev?.type || ''}`;
      filteredDupBucketsForDebug.set(key, (filteredDupBucketsForDebug.get(key) || 0) + 1);
    });
    this.allEvents = [...roleScoped].sort((a, b) => a.date.localeCompare(b.date));
    const now = this.today;
    this.todayEvents    = roleScoped.filter(e => e.date === now);
    this.upcomingEvents = roleScoped
      .filter(e => e.date > now)
      .sort((a, b) => a.date.localeCompare(b.date))
      .slice(0, 5);
    this.buildCalendar();
    this.refreshConcertExecutionStatusMap();
    this.contacts = this.readContacts();

    // 🧹 MIGRAZIONE 1: DEDUPLICAZIONE EVENTI (una-tantum!)
    // Sostituisce la vecchia "wipe eventi passati" che invece nascondeva gli eventi dal calendario.
    // Backup automatico in localStorage mm_backup_pre_dedup_{data}. Rimuove SOLO i duplicati
    // (stessa data + titolo + tipo), tenendo la versione più recente o quella con googleEventId.
    try {
      const dedupeResult = runMigration_DeduplicateEvents();
      if (dedupeResult.removedCount > 0) {
        console.info(`[Dashboard] 🧹 Deduplicazione completata: rimossi ${dedupeResult.removedCount} eventi duplicati su ${dedupeResult.beforeCount} totali. Backup: ${dedupeResult.backupKey}`);
        // Ripopola tutti gli array del componente perché il conteggio è cambiato!
        let reloaded: EventDetail[] = readEventsWithBackfill();
        reloaded = this.ensureSignedContractsInEvents(reloaded);
        reloaded = this.cleanupDashboardDraftEvents(reloaded);
        reloaded = this.ensureBandLabelOnConcertEvents(reloaded);
        const rs2 = this.filterEventsByRoles(reloaded);
        this.allEvents = [...rs2].sort((a, b) => a.date.localeCompare(b.date));
        const now = this.today;
        this.todayEvents    = rs2.filter((e: EventDetail) => e.date === now);
        this.upcomingEvents = rs2.filter((e: EventDetail) => e.date > now).sort((a: EventDetail, b: EventDetail) => a.date.localeCompare(b.date)).slice(0, 5);
        this.refreshConcertExecutionStatusMap();
        this.buildCalendar();
      }
    } catch (err) {
      console.warn('[Dashboard] Deduplicazione eventi fallita (non bloccante):', err);
    }

    // 🚀 MIGRAZIONE STORICA 2/2: eventi PASSATI (eventuali NUOVI (se c'erano residui o bug)
    // vengono marcati PAGATI 0€ UNA SOLA VOLTA per popup non ne appaiano.
    try {
      const nMigrated = runMigration_MarkPastEventsPaidZero();
      if (nMigrated > 0) {
        console.info(`[Dashboard] Migrazione completata: ${nMigrated} eventi del passato marcati pagati a 0€`);
      }
    } catch (err) {
      console.warn('[Dashboard] Migrazione pagamenti storica fallita (non bloccante):', err);
    }
    this.initOverdueConcertPopup();

    const storedNotifications: AppNotification[] = safeParse<AppNotification[]>(localStorage.getItem('mm_notifications'), []);
    this.notifications = storedNotifications.slice(0, 5);
    this.unreadCount   = storedNotifications.filter(n => !n.read).length;
    this.applyExpenseReturnContext();
  }

  ngOnDestroy(): void {
    if (this.addressTimer) clearTimeout(this.addressTimer);
    this.addressAborter?.abort();
    this._destroy$.next();
    this._destroy$.complete();
  }

  /* ── trackBy: evita di ricreare il DOM quando i getter producono
   *  nuovi array ad ogni ciclo di change detection ── */
  trackByIndex   = (index: number): number => index;
  trackByRoute   = (_i: number, link: { route: string }): string => link.route;
  trackById      = (_i: number, item: { id: string }): string => item.id;
  trackByDate    = (_i: number, cell: CalendarCell): string => cell.date;
  trackByName    = (_i: number, item: { name: string }): string => item.name;
  trackByEventId = (_i: number, ev: { id: string }): string => ev.id;

  get quickLinks() {
    return this.baseQuickLinks.filter(link => {
      if (link.role === 'musician') return this.isMusicianProfile;
      if (link.role === 'teacher')  return this.isTeacherProfile;
      return true;
    });
  }

  markAllRead() {
    const all: AppNotification[] = safeParse<AppNotification[]>(localStorage.getItem('mm_notifications'), []);
    all.forEach(n => n.read = true);
    localStorage.setItem('mm_notifications', JSON.stringify(all));
    this.notifications.forEach(n => n.read = true);
    this.unreadCount = 0;
  }

  go(route: string) { this.router.navigate([route]); }

  openUnpaidAlert(alert: { id: string; type: string }): void {
    if (alert.type === 'concert' || alert.type === 'dj_set') {
      this.router.navigate(['/concerts'], { queryParams: { eventId: alert.id, source: 'dashboard' } });
      return;
    }
    this.router.navigate(['/accounting'], { queryParams: { eventId: alert.id, source: 'dashboard' } });
  }

  openCreatePicker(cell: CalendarCell): void {
    if (!cell.currentMonth) return;
    this.selectedDate = cell.date;
    this.showCreateEvent = true;
    this.quickCreateDone = false;
    this.quickCreateLabel = '';
    this.quickCreateError = '';
    this.draft = this.createDefaultDraft(this.defaultQuickCreateKind());
  }

  closeCreatePicker(): void {
    this.selectedDate = null;
    this.showCreateEvent = false;
  }

  chooseCreate(kind: QuickCreateKind): void {
    this.quickCreateDone = false;
    this.quickCreateLabel = '';
    this.quickCreateError = '';
    this.draft = this.createDefaultDraft(kind);
  }

  get contactsByPriority(): ContactEntry[] {
    return [...this.contacts].sort((a, b) => {
      if (b.priority !== a.priority) return b.priority - a.priority;
      return a.displayName.localeCompare(b.displayName);
    });
  }

  onContactChange(): void {
    const selected = this.contacts.find(x => x.id === this.draft.contactId);
    if (!selected) return;
    if (!this.draft.venue) this.draft.venue = selected.displayName;
    if (!this.draft.notes) this.draft.notes = selected.notes || '';
    if (!this.draft.grossFee && selected.averageFee > 0) this.draft.grossFee = selected.averageFee;
    if (!this.draft.netFee && selected.averageFee > 0) this.draft.netFee = selected.averageFee;
  }

  onDraftAddressInput(rawValue: string): void {
    const value = safeTrim(rawValue);
    if (this.addressTimer) clearTimeout(this.addressTimer);
    if (value.length < 2) {
      this.addressSuggestions = [];
      return;
    }
    this.addressTimer = setTimeout(() => {
      void this.fetchDraftAddressSuggestions(value);
    }, 220);
  }

  onDraftAddressFocus(): void {
    this.addressFocused = true;
    const value = safeTrim(this.draft.address);
    if (value.length >= 2) this.onDraftAddressInput(value);
  }

  onDraftAddressBlur(): void {
    setTimeout(() => {
      this.addressFocused = false;
      this.addressSuggestions = [];
    }, 160);
  }

  selectDraftAddressSuggestion(value: string): void {
    this.draft.address = value;
    this.addressFocused = false;
    this.addressSuggestions = [];
  }

  launchExpenseCalculatorFromDraft(): void {
    const destination = safeTrim(this.draft.address || this.draft.venue);
    if (!destination) {
      this.quickCreateError = 'Inserisci prima almeno indirizzo o venue';
      return;
    }
    if (!this.selectedDate) {
      this.quickCreateError = 'Seleziona prima il giorno evento nel calendario';
      return;
    }
    localStorage.setItem('mm_dashboard_expense_context', JSON.stringify({
      from: 'dashboard',
      selectedDate: this.selectedDate,
      draft: this.draft,
      createdAt: new Date().toISOString()
    }));
    this.router.navigate(['/expenses'], { queryParams: { fromDashboard: '1' } });
  }

  toggleInlineContact(): void {
    this.showNewContactInline = !this.showNewContactInline;
  }

  saveInlineContact(): void {
    const name = safeTrim(this.newContactDraft.displayName);
    if (!name) {
      this.quickCreateError = 'Inserisci nome contatto rubrica';
      return;
    }
    const all = safeParse<any[]>(localStorage.getItem('mm_contacts'), []);
    const created = {
      id: crypto.randomUUID(),
      type: this.newContactDraft.type,
      displayName: name,
      positionCity: '',
      positionAddress: '',
      phone: '',
      email: '',
      priority: Math.max(1, Math.min(5, Number(this.newContactDraft.priority || 3))),
      averageFee: Number(this.newContactDraft.averageFee || 0),
      billingMode: this.newContactDraft.billingMode,
      paymentCadence: this.newContactDraft.paymentCadence,
      monthlySettlement: this.newContactDraft.monthlySettlement,
      billingName: '',
      billingVatNumber: '',
      billingFiscalCode: '',
      billingSdi: '',
      billingPec: '',
      billingAddress: '',
      billingCity: '',
      billingZip: '',
      billingCountry: 'Italia',
      billingNotes: '',
      isMinor: false,
      billedToParent: false,
      parentName: '',
      parentPhone: '',
      parentEmail: '',
      privacyConsentAccepted: false,
      consentDocumentName: '',
      consentDocumentDataUrl: '',
      notes: '',
      createdAt: new Date().toISOString()
    };
    all.unshift(created);
    localStorage.setItem('mm_contacts', JSON.stringify(all));
    this.contacts = this.readContacts();
    this.draft.contactId = created.id;
    this.onContactChange();
    this.showNewContactInline = false;
    this.newContactDraft = {
      type: 'band',
      displayName: '',
      priority: 3,
      averageFee: 0,
      billingMode: 'fuori_fattura',
      paymentCadence: 'prestazione',
      monthlySettlement: 'acconto'
    };
    this.quickCreateError = '';
  }

  saveQuickCreate(): void {
    if (!this.selectedDate) return;
    const title = safeTrim(this.draft.title);
    if (!title) {
      this.quickCreateError = 'Inserisci un titolo';
      return;
    }
    if (!this.draft.timeStart) {
      this.quickCreateError = 'Inserisci ora inizio';
      return;
    }
    if (this.hasScheduleConflict(this.selectedDate, this.draft.timeStart)) {
      this.quickCreateError = 'Slot già occupato: scegli un altro orario';
      return;
    }
    const now = new Date().toISOString();
    const isLesson = this.draft.kind === 'lesson';
    const isDjSet = this.draft.kind === 'dj_set';
    const isInFattura = this.draft.compensoType === 'in_fattura';
    const event: EventDetail = {
      id: crypto.randomUUID(),
      title,
      date: this.selectedDate,
      timeStart: this.draft.timeStart,
      timeEnd: this.draft.timeEnd || undefined,
      venue: this.draft.venue,
      address: this.draft.address,
      type: isLesson ? 'lesson' : (isDjSet ? 'dj_set' : 'concert'),
      band: [],
      grossFee: Number(this.draft.grossFee || 0),
      netFee: Number(this.draft.netFee || 0),
      compensoType: this.draft.compensoType,
      paymentStatus: this.draft.paymentStatus,
      receivedAmount: Number(this.draft.receivedAmount || 0),
      // La fattura è "emessa" di default il giorno stesso dell'evento (modificabile dopo)
      invoiceIssuedAt: isInFattura ? (this.draft.invoiceIssuedAt || this.selectedDate) : null,
      // Se già incassato (es. contanti fuori fattura) registriamo la data di incasso
      collectedAt: this.draft.paymentStatus === 'incassato' ? this.selectedDate : null,
      notes: this.draft.notes || '',
      status: 'pending',
      createdAt: now,
      updatedAt: now
    };
    const selected = this.contacts.find(x => x.id === this.draft.contactId);
    if (selected) {
      const stamp = `[Rubrica: ${selected.displayName} | Priorità ${selected.priority} | Medio €${selected.averageFee}]`;
      event.notes = `${event.notes ? `${event.notes} • ` : ''}${stamp}`;
      const paymentStamp = selected.paymentCadence === 'mensile'
        ? `Pagamento: mensile (${selected.monthlySettlement === 'bonifico' ? 'bonifico' : 'acconti'})`
        : 'Pagamento: a prestazione (saldo immediato)';
      event.notes = `${event.notes ? `${event.notes} • ` : ''}${paymentStamp}`;
    }
    event.notes = `${event.notes ? `${event.notes} • ` : ''}Fatturazione: ${isInFattura ? 'in fattura' : 'fuori fattura'}`;
    const all: EventDetail[] = readEventsWithBackfill();
    all.push(event);
    persistEventsWithSync(all);
    void this.syncSupabaseEvents();
    this.refreshEventCollections(all);
    this.buildCalendar();
    this.quickCreateDone = true;
    this.quickCreateLabel = isLesson ? 'Lezione inserita' : (isDjSet ? 'DJ set inserito' : 'Concerto inserito');
    this.quickCreateError = '';
    setTimeout(() => {
      this.closeCreatePicker();
    }, 900);
  }

  eventsForSelectedDate(): EventDetail[] {
    if (!this.selectedDate) return [];
    return this.allEvents.filter(e => e.date === this.selectedDate);
  }

  /** Esegue l'eliminazione effettiva dell'evento e dei record collegati */
  deleteEventFromDashboard(eventId: string): void {
    const all = readEventsWithBackfill();
    const filtered = all.filter(e => e.id !== eventId);
    persistEventsWithSync(filtered);
    const concerts = safeParse<any[]>(localStorage.getItem('mm_concerts'), []);
    if (Array.isArray(concerts)) {
      const nextConcerts = concerts.filter((concert: any) => `${concert?.id || ''}` !== `${eventId || ''}`);
      localStorage.setItem('mm_concerts', JSON.stringify(nextConcerts));
    }
    void this.syncSupabaseEvents();
    this.refreshEventCollections(filtered);
    this.buildCalendar();
  }

  goToday(): void {
    this.calendarMonth = new Date(new Date().getFullYear(), new Date().getMonth(), 1);
    this.buildCalendar();
  }

  chipClasses(event: EventDetail): string[] {
    // 🎯 PRIORITA' 1 (più precisa): stato del concerto ESPLICITO da mm_concerts
    const exec = this.concertExecutionStatusMap.get(event.id);
    if (exec === 'annullato')  return ['chip-cancelled', this.typeClass(event)]; // ROSSO
    if (exec === 'rimborsato') return ['chip-refunded',  this.typeClass(event)]; // ARANCIO/GIALLO
    if (exec === 'effettuato') return ['chip-done',      this.typeClass(event)]; // VERDE

    // Fallback: stato generico EventDetail (per eventi non-concerto o concerti senza mm_concerts)
    if (event.status === 'cancelled') return ['chip-cancelled', this.typeClass(event)];
    if (this.isEventCompleted(event)) return ['chip-done', this.typeClass(event)];
    return ['chip-todo', this.typeClass(event)];
  }

  private isEventCompleted(event: EventDetail): boolean {
    if (event.status === 'cancelled') return false;
    if (event.date >= this.today) return false;
    if (!this.hasAnyPaymentForEvent(event)) return false;
    return event.status === 'confirmed' || event.status === 'pending';
  }

  /** 📖 Carica TUTTI gli executionStatus da mm_concerts (annullato / rimborsato / effettuato / da_fare)
   *  in una mappa: è la fonte più veritiera per i colori dei chip sul calendario. */
  private refreshConcertExecutionStatusMap(): void {
    const raw = safeParse<any[]>(localStorage.getItem('mm_concerts'), []);
    const concerts = Array.isArray(raw) ? raw : [];
    const map = new Map<string, 'effettuato' | 'annullato' | 'rimborsato' | 'da_fare'>();
    for (const c of concerts) {
      const id = safeTrim(c?.id);
      if (!id) continue;
      const status = `${c?.executionStatus || ''}` as any;
      if (status === 'annullato' || status === 'rimborsato' || status === 'effettuato' || status === 'da_fare') {
        map.set(id, status);
      }
    }
    this.concertExecutionStatusMap = map;
  }

  eventGroupLabel(event: EventDetail): string {
    if (event.type === 'dj_set') return safeTrim(event.venue || event.address);
    if (event.type !== 'concert') return '';
    const notes = `${event.notes || ''}`;
    const extracted = this.sanitizeBandName(this.extractRubricaName(notes));
    if (extracted) return extracted;
    const names = Array.isArray(event.band) ? event.band.map(x => safeTrim(x?.name)).filter(Boolean) : [];
    if (!names.length) return '';
    return names[0];
  }

  private ensureBandLabelOnConcertEvents(events: EventDetail[]): EventDetail[] {
    let changed = false;
    const next = events.map(ev => {
      if (ev.type !== 'concert') return ev;
      const names = Array.isArray(ev.band) ? ev.band.map(x => safeTrim(x?.name)).filter(Boolean) : [];
      if (names.length) return ev;
      const extracted = this.sanitizeBandName(this.extractRubricaName(`${ev.notes || ''}`));
      if (!extracted) return ev;
      changed = true;
      return { ...ev, band: [{ name: extracted }] };
    });
    if (changed) {
      persistEventsWithSync(next);
      void this.syncSupabaseEvents();
    }
    return next;
  }

  notifIconClass(type: string): string {
    const map: Record<string, string> = {
      booking_request: 'ni-orange', booking_accepted: 'ni-green',
      booking_rejected: 'ni-red', event_reminder: 'ni-blue', info: 'ni-gray'
    };
    return map[type] || 'ni-gray';
  }

  get monthLabel(): string {
    return this.calendarMonth.toLocaleDateString('it-IT', { month: 'long', year: 'numeric' });
  }

  get agendaEvents(): EventDetail[] {
    const m = this.calendarMonth.getMonth();
    const y = this.calendarMonth.getFullYear();
    return this.allEvents.filter(e => {
      const d = new Date(`${e.date}T00:00:00`);
      return d.getMonth() === m && d.getFullYear() === y;
    });
  }

  prevMonth(): void {
    this.calendarMonth = new Date(this.calendarMonth.getFullYear(), this.calendarMonth.getMonth() - 1, 1);
    this.buildCalendar();
  }

  nextMonth(): void {
    this.calendarMonth = new Date(this.calendarMonth.getFullYear(), this.calendarMonth.getMonth() + 1, 1);
    this.buildCalendar();
  }

  formatDate(dateStr: string): string {
    return new Date(dateStr + 'T00:00:00').toLocaleDateString('it-IT', {
      weekday: 'short', day: 'numeric', month: 'short'
    });
  }

  formatDayLabel(dateStr: string): string {
    return new Date(`${dateStr}T00:00:00`).toLocaleDateString('it-IT', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric'
    });
  }

  eventTypeLabel(type: string): string {
    const map: Record<string, string> = {
      concert: 'Concerto', lesson: 'Lezione',
      dj_set: 'DJ Set',
      rehearsal: 'Prova', other: 'Altro'
    };
    return map[type] || type;
  }

  private buildCalendar(): void {
    const y = this.calendarMonth.getFullYear();
    const m = this.calendarMonth.getMonth();
    const first = new Date(y, m, 1);
    const startDay = first.getDay(); // Sunday=0 first column
    const firstCellDate = new Date(y, m, 1 - startDay);
    const weeks: CalendarCell[][] = [];
    for (let w = 0; w < 6; w++) {
      const row: CalendarCell[] = [];
      for (let d = 0; d < 7; d++) {
        const cur = new Date(firstCellDate.getFullYear(), firstCellDate.getMonth(), firstCellDate.getDate() + (w * 7 + d));
        const iso = this.toLocalIsoDate(cur);
        row.push({
          date: iso,
          day: cur.getDate(),
          currentMonth: cur.getMonth() === m,
          events: this.allEvents.filter(e => e.date === iso)
        });
      }
      weeks.push(row);
    }
    // Remove trailing all-out-of-month rows
    while (weeks.length > 1 && weeks[weeks.length - 1].every(c => !c.currentMonth)) {
      weeks.pop();
    }
    this.calendarWeeks = weeks;
  }

  private refreshEventCollections(storedEvents: EventDetail[]): void {
    this.refreshConcertExecutionStatusMap();
    const roleScoped = this.filterEventsByRoles(storedEvents);
    const sorted = [...roleScoped].sort((a, b) => a.date.localeCompare(b.date));
    this.allEvents = sorted;
    this.todayEvents = sorted.filter(e => e.date === this.today);
    this.upcomingEvents = sorted
      .filter(e => e.date > this.today)
      .slice(0, 5);
  }

  private createDefaultDraft(kind: QuickCreateKind): QuickCreateDraft {
    const billing = this.resolveBillingForDraft(kind);
    return {
      kind,
      title: kind === 'lesson' ? 'Lezione' : (kind === 'dj_set' ? 'DJ Set' : 'Concerto'),
      contactId: '',
      timeStart: kind === 'lesson' ? '16:00' : '21:00',
      timeEnd: '',
      venue: '',
      address: '',
      grossFee: 0,
      netFee: 0,
      compensoType: billing.compensoType,
      // Il compenso parte SEMPRE "da incassare": diventa "incassato" solo
      // dopo la serata (confermato dal pop-up post-evento in Dashboard).
      paymentStatus: 'da_incassare',
      receivedAmount: 0,
      invoiceIssuedAt: '',
      notes: ''
    };
  }

  private resolveBillingForDraft(kind: QuickCreateKind): { compensoType: 'fuori_fattura' | 'in_fattura'; note: string } {
    const snapshot = safeParse<any>(localStorage.getItem('mm_profile_snapshot'), {});
    const lessonMode = snapshot.lessonBillingMode === 'in_fattura' ? 'in_fattura' : 'fuori_fattura';
    const musicMode = snapshot.musicBillingMode === 'in_fattura' ? 'in_fattura' : 'fuori_fattura';
    const workerType = `${snapshot.workerType || ''}`;
    if (kind === 'lesson') {
      return {
        compensoType: lessonMode,
        note: lessonMode === 'in_fattura' ? 'Fatturazione lezioni: in fattura' : 'Fatturazione lezioni: fuori fattura'
      };
    }
    const mixed = workerType === 'misto_piva_lezioni_cooperativa_musica';
    const note = mixed
      ? 'Fatturazione musica: cooperativa'
      : (musicMode === 'in_fattura' ? 'Fatturazione musica: in fattura' : 'Fatturazione musica: fuori fattura');
    return { compensoType: musicMode, note };
  }

  private readContacts(): ContactEntry[] {
    const parsed = safeParse<any[]>(localStorage.getItem('mm_contacts'), []);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map((x: any): ContactEntry => ({
        id: `${x.id || ''}`,
        type: x.type === 'school' || x.type === 'student' ? x.type : 'band',
        displayName: safeTrim(x.displayName),
        priority: Number(x.priority || 3),
        averageFee: Number(x.averageFee || 0),
        notes: safeTrim(x.notes),
        paymentCadence: x.paymentCadence === 'mensile' ? 'mensile' : 'prestazione',
        monthlySettlement: x.monthlySettlement === 'bonifico' ? 'bonifico' : 'acconto',
        createdAt: `${x.createdAt || ''}`
      }))
      .filter(x => !!x.id && !!x.displayName);
  }

  // ─── Payment alerts ────────────────────────────────────────────────────────
  /** Eventi degli ultimi 7 giorni senza pagamento registrato */
  get unpaidAlerts(): { id: string; title: string; date: string; type: string; counterpart: string }[] {
    const payments: { eventId: string }[] = safeParse<{ eventId: string }[]>(localStorage.getItem('mm_service_payments'), []);
    const paidIds = new Set(payments.map(p => p.eventId));
    const past7  = new Date(); past7.setDate(past7.getDate() - 7);
    const from = this.toLocalIsoDate(past7);
    return this.allEvents
      .filter(e => e.type === 'concert' || e.type === 'lesson' || e.type === 'dj_set')
      .filter(e => e.date >= from && e.date <= this.today)
      .filter(e => !paidIds.has(e.id))
      .map(e => ({
        id: e.id,
        title: e.title,
        date: e.date,
        type: e.type,
        counterpart: this.eventCounterpartLabel(e)
      }));
  }

  /** Events that have only acconto payments (saldo still pending) */
  get pendingBalanceAlerts(): { id: string; title: string; date: string; acconto: number; agreed: number; counterpart: string }[] {
    const payments: { eventId: string; paymentType: string; receivedAmount: number }[] =
      safeParse<{ eventId: string; paymentType: string; receivedAmount: number }[]>(localStorage.getItem('mm_service_payments'), []);
    const byEvent: Record<string, typeof payments> = {};
    for (const p of payments) {
      if (!byEvent[p.eventId]) byEvent[p.eventId] = [];
      byEvent[p.eventId].push(p);
    }
    const results: { id: string; title: string; date: string; acconto: number; agreed: number; counterpart: string }[] = [];
    for (const [eventId, evPayments] of Object.entries(byEvent)) {
      const onlyAcconto = evPayments.every(p => p.paymentType === 'acconto');
      const event = this.allEvents.find(e => e.id === eventId);
      if (onlyAcconto && event) {
        if (event.date > this.today) continue;
        const acconto = evPayments.reduce((s, p) => s + p.receivedAmount, 0);
        results.push({
          id: event.id,
          title: event.title,
          date: event.date,
          acconto,
          agreed: event.grossFee,
          counterpart: this.eventCounterpartLabel(event)
        });
      }
    }
    return results;
  }

  private applyExpenseReturnContext(): void {
    const contextRaw = localStorage.getItem('mm_dashboard_expense_context');
    if (!contextRaw) return;
    const resultRaw = localStorage.getItem('mm_dashboard_expense_result');
    const context = safeParse<any>(contextRaw, {});
    const draft = context?.draft || {};
    this.selectedDate = `${context?.selectedDate || this.today}`;
    this.quickCreateError = '';
    this.quickCreateDone = false;
    this.quickCreateLabel = '';
    this.draft = {
      kind: draft.kind === 'lesson' ? 'lesson' : (draft.kind === 'dj_set' ? 'dj_set' : 'concert'),
      title: `${draft.title || (draft.kind === 'lesson' ? 'Lezione' : (draft.kind === 'dj_set' ? 'DJ Set' : 'Concerto'))}`,
      contactId: `${draft.contactId || ''}`,
      timeStart: `${draft.timeStart || (draft.kind === 'lesson' ? '16:00' : '21:00')}`,
      timeEnd: `${draft.timeEnd || ''}`,
      venue: `${draft.venue || ''}`,
      address: `${draft.address || ''}`,
      grossFee: Number(draft.grossFee || 0),
      netFee: Number(draft.netFee || 0),
      compensoType: draft.compensoType === 'in_fattura' ? 'in_fattura' : 'fuori_fattura',
      paymentStatus: draft.paymentStatus === 'parziale' || draft.paymentStatus === 'incassato' ? draft.paymentStatus : 'da_incassare',
      receivedAmount: Number(draft.receivedAmount || 0),
      invoiceIssuedAt: `${draft.invoiceIssuedAt || ''}`,
      notes: `${draft.notes || ''}`
    };
    // Riapriamo il pop-up con i dati ripristinati dal calcolo spese
    this.showCreateEvent = true;
    if (resultRaw) {
      const result = safeParse<any>(resultRaw, {});
      const totalExpense = Number(result?.totalExpense || 0);
      if (Number.isFinite(totalExpense) && totalExpense > 0) {
        const gross = Number(this.draft.grossFee || 0);
        const currentNet = Number(this.draft.netFee || gross);
        this.draft.netFee = +(currentNet + totalExpense).toFixed(2);
        const currentNotes = safeTrim(`${this.draft.notes || ''}`.replace(/\s*\[Spese viaggio:[^\]]+\]/gi, ''));
        const routeText = safeTrim(`${result?.origin || ''} → ${result?.destination || ''}`);
        const noteAddon = `[Spese viaggio: ${totalExpense.toFixed(2)}€${routeText ? ` • ${routeText}` : ''}]`;
        this.draft.notes = safeTrim(`${currentNotes}${currentNotes ? ' ' : ''}${noteAddon}`);
      }
    }
    localStorage.removeItem('mm_dashboard_expense_context');
    localStorage.removeItem('mm_dashboard_expense_result');
  }

  private eventCounterpartLabel(event: EventDetail): string {
    const venue = safeTrim(event.venue);
    if (venue) return venue;
    const firstBand = safeTrim(event.band?.[0]?.name);
    if (firstBand) return firstBand;
    return event.type === 'lesson' ? 'allievo da definire' : 'destinazione da definire';
  }

  private hasScheduleConflict(date: string, timeStart: string): boolean {
    if (!date || !timeStart) return false;
    return this.allEvents.some(event => {
      if (event.status === 'cancelled') return false;
      return event.date === date && `${event.timeStart || ''}` === timeStart;
    });
  }

  private typeClass(event: EventDetail): string {
    if (event.type === 'lesson') return 'chip-lesson';
    if (event.type === 'dj_set') return 'chip-dj';
    if (event.type === 'concert') return 'chip-concert';
    return 'chip-other';
  }

  private async fetchDraftAddressSuggestions(query: string): Promise<void> {
    this.addressAborter?.abort();
    const controller = new AbortController();
    this.addressAborter = controller;
    try {
      const url = `https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(query)}&format=json&limit=7&countrycodes=it&addressdetails=1`;
      const res = await fetch(url, {
        headers: { 'Accept-Language': 'it' },
        signal: controller.signal
      });
      if (!res.ok) return;
      const rows = await res.json();
      const current = safeTrim(this.draft.address);
      if (this.normalizeAddress(current) !== this.normalizeAddress(query)) return;
      this.addressSuggestions = this.rankAddressRows(rows, query).slice(0, 7).map(x => x.label);
    } catch (error: any) {
      if (error?.name !== 'AbortError') this.addressSuggestions = [];
    }
  }

  private rankAddressRows(rows: any[], query: string): Array<{ label: string; score: number }> {
    const normalizedQuery = this.normalizeAddress(query);
    const seen = new Set<string>();
    const ranked: Array<{ label: string; score: number }> = [];
    for (const row of rows) {
      const label = this.formatAddressLabel(row);
      const key = this.normalizeAddress(label);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      const addresstype = `${row?.addresstype || row?.type || ''}`.toLowerCase();
      const importance = Number(row?.importance || 0);
      let score = this.addressTypeScore(addresstype) + Math.max(0, Math.min(30, importance * 30));
      if (key.startsWith(normalizedQuery)) score += 40;
      else if (key.includes(normalizedQuery)) score += 20;
      ranked.push({ label, score });
    }
    return ranked.sort((a, b) => b.score - a.score);
  }

  private formatAddressLabel(row: any): string {
    return formatItalianAddressLabel(row, value => this.normalizeAddress(value));
  }

  private normalizeAddress(value: string): string {
    return safeTrim(value.toLowerCase()).normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  }

  private addressTypeScore(addresstype: string): number {
    return italianAddressTypeScore(addresstype);
  }

  private toLocalIsoDate(date: Date): string {
    const y = date.getFullYear();
    const m = `${date.getMonth() + 1}`.padStart(2, '0');
    const d = `${date.getDate()}`.padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  private hasAnyPayment(eventId: string): boolean {
    const payments: { eventId?: string }[] = safeParse<{ eventId?: string }[]>(localStorage.getItem('mm_service_payments'), []);
    return payments.some(payment => payment.eventId === eventId);
  }

  private hasAnyPaymentForEvent(event: EventDetail): boolean {
    if (this.hasAnyPayment(event.id)) return true;
    if (event.type !== 'concert' && event.type !== 'dj_set') return false;
    const info = this.resolvePaymentInfoForEvent(event);
    if (info.paymentCadence !== 'mensile') return false;
    if (!info.bandKey) return false;
    return this.hasAnyMonthlyCreditForBandSince(info.bandKey, event.date);
  }

  private initOverdueConcertPopup(): void {
    const state = this.readOverduePromptState();
    const dismissed = new Set(state.date === this.today ? state.dismissedEventIds : []);
    const processed = this.readOverdueProcessedEventIds();
    const nowMinutes = this.currentMinutesOfDay();
    const candidates = this.allEvents
      .filter(e => e.status !== 'cancelled')
      .filter(e => {
        // Concerti / DJ set: solo se sono in un giorno PASSATO
        if (e.type === 'concert' || e.type === 'dj_set') return e.date < this.today;
        // Lezioni: solo se sono già finite OGGI (dopo l'orario di fine)
        if (e.type === 'lesson') {
          return e.date === this.today && nowMinutes >= this.lessonEndMinutes(e);
        }
        return false;
      })
      .filter(e => !dismissed.has(e.id))
      .filter(e => !processed.has(e.id))
      .filter(e => {
        // Salta gli eventi GIA' marcati Annullati o Rimborsati (non serve chiedere come é andata!)
        const exec = this.concertExecutionStatusMap.get(e.id);
        return exec !== 'rimborsato' && exec !== 'annullato' && exec !== 'effettuato';
      });

    const prompts: OverduePrompt[] = [];
    for (const ev of candidates) {
      const info = this.resolvePaymentInfoForEvent(ev);
      if (info.paymentCadence === 'prestazione' && this.hasAnyPayment(ev.id)) {
        this.markOverdueEventProcessed(ev.id);
        continue;
      }
      prompts.push({
        eventId: ev.id,
        title: `${ev.title || (ev.type === 'lesson' ? 'Lezione' : 'Concerto')}`,
        date: ev.date,
        type: ev.type === 'dj_set' ? 'dj_set' : (ev.type === 'lesson' ? 'lesson' : 'concert'),
        paymentCadence: info.paymentCadence,
        monthlySettlement: info.monthlySettlement,
        bandName: info.bandName,
        bandKey: info.bandKey,
        grossFee: Number(ev.grossFee || 0)
      });
    }

    prompts.sort((a, b) => a.date.localeCompare(b.date));
    if (!prompts.length) return;
    this.overduePrompts = prompts;
    this.overduePromptIndex = 0;
    this.openCurrentOverduePrompt();
  }

  private openCurrentOverduePrompt(): void {
    const p = this.currentOverduePrompt;
    if (!p) return;
    this.overduePaymentAmount = Math.max(0, Number(p.grossFee || 0));
    this.overdueMonthlyKind = p.paymentCadence === 'mensile'
      ? (p.monthlySettlement === 'bonifico' ? 'bonifico' : 'acconto')
      : 'contanti';
    this.overdueEventOutcome = 'effettuato';
    this.overdueStep = 'statusAsk';
    this.showOverduePrompt = true;
  }

  get currentOverduePrompt(): OverduePrompt | null {
    return this.overduePrompts[this.overduePromptIndex] || null;
  }

  closeOverduePrompt(): void {
    this.showOverduePrompt = false;
    this.overdueStep = 'start';
  }

  skipOverduePrompt(): void {
    const p = this.currentOverduePrompt;
    if (!p) return;
    this.markOverdueEventProcessed(p.eventId);
    this.nextOverduePrompt();
  }

  selectOverdueOutcome(outcome: 'effettuato' | 'annullato' | 'rimborsato' | 'da_fare'): void {
    const p = this.currentOverduePrompt;
    if (!p) return;
    this.overdueEventOutcome = outcome;
    this.applyOverdueOutcome(p.eventId, outcome);

    // ⛔ Annullato/Rimborsato → chiedo SUBITO la % trattenuta con dei pulsanti rapidi
    if (outcome === 'annullato' || outcome === 'rimborsato') {
      this.overdueStep = 'retainPercentAsk';
      return;
    }

    this.overdueStep = 'paymentAsk';
  }

  /** Percentuale del compenso effettivamente incassata/trattenuta
   *  per un evento Annullato o Rimborsato (0/25/50/75/100%).
   *  0% → nulla incassato; > 0% → registra un pagamento pari alla % del lordo. */
  selectOverdueRetainedPercent(percent: number): void {
    const p = this.currentOverduePrompt;
    if (!p) return;
    const safePercent = Math.min(100, Math.max(0, Number(percent) || 0));
    const isRefund = this.overdueEventOutcome === 'rimborsato';

    if (safePercent > 0) {
      const amount = this.round2(Number(p.grossFee || 0) * safePercent / 100);
      if (amount > 0) {
        const all: ServicePayment[] = safeParse<ServicePayment[]>(localStorage.getItem('mm_service_payments'), []);
        all.unshift({
          id: crypto.randomUUID(),
          createdAt: new Date().toISOString(),
          category: p.type === 'dj_set' ? 'dj_set' : (p.type === 'lesson' ? 'lezione' : 'concerto'),
          eventId: p.eventId,
          receivedAmount: amount,
          paymentType: 'saldo',
          paymentMethod: 'contanti',
          paymentMode: this.resolvePaymentModeForEvent(p.eventId),
          reimbursableExpenses: 0,
          taxableBase: amount,
          ivaPercent: 0,
          ivaAmount: 0,
          invoiceTotal: amount,
          cooperativeManaged: false,
          cooperativeSettlementAt: null,
          notes: `Evento ${isRefund ? 'rimborsato' : 'annullato'}: trattenuto ${safePercent}% del compenso`
        } satisfies ServicePayment);
        localStorage.setItem('mm_service_payments', JSON.stringify(all));
      }
    }

    this.markOverdueEventProcessed(p.eventId);
    this.dismissOverduePrompt(p.eventId);
    this.nextOverduePrompt();
  }

  overduePaymentAnswered(choice: 'no' | 'acconto' | 'bonifico' | 'contanti'): void {
    const p = this.currentOverduePrompt;
    if (!p) return;
    if (choice === 'no') {
      this.markOverdueEventProcessed(p.eventId);
      this.dismissOverduePrompt(p.eventId);
      this.nextOverduePrompt();
      return;
    }
    this.overdueMonthlyKind = choice;
    this.overdueStep = 'paymentAmount';
  }

  saveOverduePayment(): void {
    const p = this.currentOverduePrompt;
    if (!p) return;
    const amount = Number(this.overduePaymentAmount || 0);
    if (!Number.isFinite(amount) || amount <= 0) return;
    if (p.paymentCadence === 'mensile') {
      this.saveOverdueMonthlyPayment();
      return;
    }
    const all: ServicePayment[] = safeParse<ServicePayment[]>(localStorage.getItem('mm_service_payments'), []);
    const mode = this.resolvePaymentModeForEvent(p.eventId);
    const createdAt = new Date().toISOString();
    const method: ServicePayment['paymentMethod'] = this.overdueMonthlyKind === 'bonifico' ? 'bonifico' : 'contanti';
    const paymentType: ServicePayment['paymentType'] = 'saldo';
    const outsideInvoiceDiff = this.currentOverdueOutsideInvoiceDifference;
    const diffNote = outsideInvoiceDiff > 0 ? `Differenza fuori fattura: ${outsideInvoiceDiff.toFixed(2)} €` : '';
    const payment: ServicePayment = {
      id: crypto.randomUUID(),
      createdAt,
      category: p.type === 'dj_set' ? 'dj_set' : 'concerto',
      eventId: p.eventId,
      receivedAmount: this.round2(amount),
      paymentType,
      paymentMethod: method,
      paymentMode: mode,
      reimbursableExpenses: 0,
      taxableBase: this.round2(amount),
      ivaPercent: 0,
      ivaAmount: 0,
      invoiceTotal: this.round2(amount),
      cooperativeManaged: false,
      cooperativeSettlementAt: null,
      notes: ['Inserito da popup post-evento', diffNote].filter(Boolean).join(' • ')
    };
    all.unshift(payment);
    localStorage.setItem('mm_service_payments', JSON.stringify(all));
    this.markOverdueEventProcessed(p.eventId);
    this.dismissOverduePrompt(p.eventId);
    this.nextOverduePrompt();
  }

  get currentOverdueOutsideInvoiceDifference(): number {
    const p = this.currentOverduePrompt;
    if (!p || p.paymentCadence === 'mensile') return 0;
    const amount = Number(this.overduePaymentAmount || 0);
    const gross = Number(p.grossFee || 0);
    if (!Number.isFinite(amount) || !Number.isFinite(gross) || gross <= 0) return 0;
    return this.round2(Math.max(0, gross - amount));
  }

  saveOverdueMonthlyPayment(): void {
    const p = this.currentOverduePrompt;
    if (!p) return;
    const amount = Number(this.overduePaymentAmount || 0);
    if (!Number.isFinite(amount) || amount <= 0) return;
    if (!p.bandKey || !p.bandName) {
      this.skipOverduePrompt();
      return;
    }
    const raw = safeParse<any[]>(localStorage.getItem('mm_band_credits'), []);
    const list = Array.isArray(raw) ? raw : [];
    list.unshift({
      id: crypto.randomUUID(),
      bandKey: p.bandKey,
      bandName: p.bandName,
      kind: this.overdueMonthlyKind === 'bonifico' ? 'bonifico' : 'acconto',
      amount: this.round2(amount),
      createdAt: new Date().toISOString()
    } satisfies BandCreditEntry);
    localStorage.setItem('mm_band_credits', JSON.stringify(list));
    this.markOverdueEventProcessed(p.eventId);
    this.dismissOverduePrompt(p.eventId);
    this.nextOverduePrompt();
  }

  private applyOverdueOutcome(eventId: string, outcome: 'effettuato' | 'annullato' | 'rimborsato' | 'da_fare'): void {
    const events = readEventsWithBackfill();
    if (Array.isArray(events)) {
      const mappedStatus = outcome === 'annullato'
        ? 'cancelled'
        : (outcome === 'da_fare' ? 'pending' : 'confirmed');
      const nextEvents = events.map((event: any) =>
        `${event?.id || ''}` === `${eventId || ''}`
          ? { ...event, status: mappedStatus }
          : event
      );
      persistEventsWithSync(nextEvents);
      this.allEvents = [...nextEvents].sort((a, b) => `${a?.date || ''}`.localeCompare(`${b?.date || ''}`));
      const now = this.today;
      this.todayEvents = this.allEvents.filter(e => e.date === now);
      this.upcomingEvents = this.allEvents.filter(e => e.date > now).sort((a, b) => a.date.localeCompare(b.date)).slice(0, 5);
      this.buildCalendar();
    }

    const concerts = safeParse<any[]>(localStorage.getItem('mm_concerts'), []);
    if (!Array.isArray(concerts)) return;
    const executionStatus =
      outcome === 'annullato' ? 'annullato'
      : (outcome === 'rimborsato' ? 'rimborsato'
      : (outcome === 'effettuato' ? 'effettuato' : 'da_fare'));
    const nextConcerts = concerts.map((concert: any) =>
      `${concert?.id || ''}` === `${eventId || ''}`
        ? { ...concert, executionStatus }
        : concert
    );
    localStorage.setItem('mm_concerts', JSON.stringify(nextConcerts));
  }

  private nextOverduePrompt(): void {
    this.closeOverduePrompt();
    const next = this.overduePromptIndex + 1;
    if (next >= this.overduePrompts.length) {
      this.overduePrompts = [];
      this.overduePromptIndex = 0;
      return;
    }
    this.overduePromptIndex = next;
    this.openCurrentOverduePrompt();
  }

  private dismissOverduePrompt(eventId: string): void {
    const state = this.readOverduePromptState();
    const dismissed = new Set(state.date === this.today ? state.dismissedEventIds : []);
    dismissed.add(eventId);
    localStorage.setItem(this.overduePromptStateKey, JSON.stringify({ date: this.today, dismissedEventIds: [...dismissed] }));
  }

  private readOverduePromptState(): { date: string; dismissedEventIds: string[] } {
    const raw = safeParse<any>(localStorage.getItem(this.overduePromptStateKey), {});
    const date = safeTrim(raw?.date);
    const ids = Array.isArray(raw?.dismissedEventIds) ? raw.dismissedEventIds.map((x: any) => safeTrim(x)).filter(Boolean) : [];
    return { date, dismissedEventIds: ids };
  }

  private readOverdueProcessedEventIds(): Set<string> {
    const raw = safeParse<any[]>(localStorage.getItem(this.overduePromptProcessedKey), []);
    const ids = Array.isArray(raw) ? raw.map((x: any) => safeTrim(x)).filter(Boolean) : [];
    return new Set(ids);
  }

  private markOverdueEventProcessed(eventId: string): void {
    const processed = this.readOverdueProcessedEventIds();
    processed.add(safeTrim(eventId));
    localStorage.setItem(this.overduePromptProcessedKey, JSON.stringify([...processed]));
  }

  private resolvePaymentInfoForEvent(event: EventDetail): { paymentCadence: 'prestazione' | 'mensile'; monthlySettlement: 'acconto' | 'bonifico'; bandName: string; bandKey: string } {
    const notes = `${event.notes || ''}`;
    const extracted = this.sanitizeBandName(this.extractRubricaName(notes));
    const contact = extracted ? this.contacts.find(c => c.type === 'band' && this.normalizeBandKey(c.displayName) === this.normalizeBandKey(extracted)) : undefined;
    const cadence = contact?.paymentCadence === 'mensile' ? 'mensile' : (notes.toLowerCase().includes('pagamento mensile') ? 'mensile' : 'prestazione');
    const monthlySettlement = contact?.monthlySettlement === 'bonifico' ? 'bonifico' : (notes.toLowerCase().includes('bonifico') ? 'bonifico' : 'acconto');
    const bandName = this.sanitizeBandName(safeTrim(contact?.displayName || extracted));
    const bandKey = this.normalizeBandKey(bandName);
    return { paymentCadence: cadence, monthlySettlement, bandName, bandKey };
  }

  private extractRubricaName(notes: string): string {
    const match = `${notes || ''}`.match(/\[Rubrica:([^\]]+)\]/i);
    return safeTrim(match?.[1]);
  }

  private normalizeBandKey(value: string): string {
    return safeTrim(value.toLowerCase().replace(/\s+/g, ' '));
  }

  private sanitizeBandName(value: string): string {
    return safeTrim(`${value || ''}`
      .replace(/\|.*$/g, '')
      .replace(/•\s*priorit[aà].*$/gi, '')
      .replace(/-\s*priorit[aà].*$/gi, '')
      .replace(/·\s*pri\s*\d+/gi, '')
      .replace(/·\s*medio.*$/gi, '')
      .replace(/·\s*mensile/gi, '')
      .replace(/·\s*a\s*serata/gi, ''));
  }

  private hasAnyMonthlyCreditForBandSince(bandKey: string, sinceDate: string): boolean {
    const raw = safeParse<any[]>(localStorage.getItem('mm_band_credits'), []);
    const list: BandCreditEntry[] = Array.isArray(raw) ? raw : [];
    const key = this.normalizeBandKey(bandKey);
    if (!key) return false;
    const since = safeTrim(sinceDate);
    return list.some(x => this.normalizeBandKey(x.bandKey) === key && `${x.createdAt || ''}`.slice(0, 10) >= since);
  }

  private resolvePaymentModeForEvent(eventId: string): ServicePayment['paymentMode'] {
    const ev = this.allEvents.find(e => e.id === eventId);
    if (!ev) return 'pattuito_extra';
    return ev.compensoType === 'in_fattura' ? 'fattura_diretta' : 'pattuito_extra';
  }

  private round2(value: number): number {
    return Math.round((Number(value) || 0) * 100) / 100;
  }

  /** Minuti trascorsi da mezzanotte dell'ora corrente (per capire se una lezione è finita) */
  private currentMinutesOfDay(): number {
    const d = new Date();
    return d.getHours() * 60 + d.getMinutes();
  }

  /** Converte "HH:MM" in minuti da mezzanotte; NaN se non valido */
  private timeToMinutes(value: string | undefined): number {
    const m = `${value || ''}`.match(/^(\d{1,2}):(\d{2})/);
    if (!m) return Number.NaN;
    return Number(m[1]) * 60 + Number(m[2]);
  }

  /** Orario di fine lezione in minuti: usa timeEnd, in mancanza usa timeStart */
  private lessonEndMinutes(e: EventDetail): number {
    const end = this.timeToMinutes(e.timeEnd);
    if (Number.isFinite(end)) return end;
    const start = this.timeToMinutes(e.timeStart);
    return Number.isFinite(start) ? start : 0;
  }

  private ensureSignedContractsInEvents(events: EventDetail[]): EventDetail[] {
    const contracts: SignedContractSnapshot[] = safeParse<SignedContractSnapshot[]>(localStorage.getItem('mm_contracts'), []);
    if (!Array.isArray(contracts) || contracts.length === 0) return events;
    const merged = [...events];
    let changed = false;
    for (const contract of contracts) {
      if (contract.status !== 'signed') continue;
      if (!safeTrim(contract.eventDate)) continue;
      const marker = `contract:${contract.id}`;
      const existing = merged.find(event => `${event.notes || ''}`.includes(marker));
      if (existing) {
        if (existing.status !== 'pending' && !this.hasAnyPayment(existing.id)) {
          existing.status = 'pending';
          changed = true;
        }
        continue;
      }
      const eventType: EventDetail['type'] = contract.contractType === 'insegnante'
        ? 'lesson'
        : (contract.contractType === 'dj' ? 'dj_set' : 'concert');
      const now = new Date().toISOString();
      merged.push({
        id: crypto.randomUUID(),
        title: `${contract.eventTitle || (eventType === 'lesson' ? 'Lezione da contratto' : (eventType === 'dj_set' ? 'DJ Set da contratto' : 'Concerto da contratto'))}`,
        date: `${contract.eventDate || ''}`,
        timeStart: '',
        timeEnd: '',
        venue: `${contract.eventLocation || ''}`,
        address: `${contract.eventLocation || ''}`,
        type: eventType,
        band: [],
        grossFee: Number(contract.agreedFee || 0),
        netFee: Number(contract.agreedFee || 0),
        compensoType: contract.billingMode,
        notes: `${contract.notes ? contract.notes + ' · ' : ''}${marker}`,
        status: 'pending',
        createdAt: now,
        updatedAt: now
      });
      changed = true;
    }
    if (changed) {
      persistEventsWithSync(merged);
      void this.syncSupabaseEvents();
    }
    return merged;
  }

  private cleanupDashboardDraftEvents(events: EventDetail[]): EventDetail[] {
    const filtered = events.filter(event => {
      const title = safeTrim(event.title).toLowerCase();
      const notes = `${event.notes || ''}`.toLowerCase();
      const isDashboardDraftTitle = title === 'nuovo concerto' || title === 'proposta concerto (bozza)';
      const isDraftNote = notes.includes('bozza creata da calendario dashboard') || notes.includes('bozza da dashboard');
      return !(isDashboardDraftTitle || isDraftNote);
    });
    if (filtered.length !== events.length) {
      persistEventsWithSync(filtered);
      void this.syncSupabaseEvents();
    }
    return filtered;
  }

  private async syncSupabaseEvents(): Promise<void> {
    const profile = safeParse<any>(localStorage.getItem('mm_profile_snapshot'), {});
    const musicianId = safeTrim(profile.id || localStorage.getItem('musicianId'));
    if (!musicianId) return;
    try {
      await this.supabase.syncEventsFromLocalStorage(musicianId);
    } catch {}
  }

  // ════════════════════════════════════════════════ DETTAGLIO / MODIFICA EVENTO (MODALE)

  /** Apre il modale dettaglio di un evento (da chip calendario o lista)
   *  IMPORTANTE: gli passo l'evento $event in modo da fare stopPropagation()
   *  quando clicco il chip dentro una cella (evita che si apra anche il create picker) */
  openEventDetail(eventId: string, domEvent?: MouseEvent): void {
    if (domEvent) {
      domEvent.stopPropagation();
      domEvent.preventDefault();
    }
    const found = this.allEvents.find(e => e.id === eventId);
    if (!found) return;

    // Chiudo il pop-up di inserimento (o l'eventuale pannello giorno) per evitare sovrapposizioni
    this.selectedDate = null;
    this.showCreateEvent = false;

    this.selectedEventId = eventId;
    this.selectedEventFull = { ...found };
    this.editMode = false;

    const bandArr = this.detailForm.get('band') as FormArray;
    while (bandArr.length) { bandArr.removeAt(0); }
    (found.band || []).forEach(m => {
      bandArr.push(this.fb.group({
        name:       [m.name || '', Validators.required],
        instrument: [m.instrument || ''],
      }));
    });

    this.detailForm.patchValue({
      title:        found.title || '',
      date:         found.date || '',
      timeStart:    found.timeStart || '',
      timeEnd:      found.timeEnd || '',
      type:         found.type || 'concert',
      venue:        found.venue || '',
      address:      found.address || '',
      grossFee:     found.grossFee ?? 0,
      netFee:       found.netFee ?? 0,
      compensoType: found.compensoType || 'fuori_fattura',
      paymentStatus: found.paymentStatus || this.defaultPaymentStatus(found.compensoType),
      receivedAmount: found.receivedAmount ?? 0,
      invoiceIssuedAt: found.invoiceIssuedAt || '',
      collectedAt:  found.collectedAt || '',
      status:       found.status || 'pending',
      notes:        found.notes || '',
    });

    this.showEventDetail = true;
  }

  // Traccia se il mouse è stato premuto direttamente sul backdrop del modale.
  // Evita la chiusura del pop-up quando si trascina una selezione di testo fuori dalla finestra.
  private backdropPressedOnSelf = false;

  onBackdropMouseDown(event: MouseEvent): void {
    this.backdropPressedOnSelf = event.target === event.currentTarget;
  }

  /** Chiude il modale dettaglio solo se il click è iniziato sul backdrop */
  onEventDetailBackdropClick(): void {
    if (this.backdropPressedOnSelf) this.closeEventDetail();
  }

  /** Chiude il pop-up nuovo evento solo se il click è iniziato sul backdrop */
  onCreateBackdropClick(): void {
    if (this.backdropPressedOnSelf) this.closeCreatePicker();
  }

  closeEventDetail(): void {
    this.showEventDetail = false;
    this.selectedEventId = null;
    this.selectedEventFull = null;
    this.editMode = false;
    this.detailForm.reset({ type: 'concert', status: 'pending', grossFee: 0, netFee: 0, compensoType: 'fuori_fattura', paymentStatus: 'da_incassare', receivedAmount: 0, invoiceIssuedAt: '', collectedAt: '' });
    const bandArr = this.detailForm.get('band') as FormArray;
    while (bandArr.length) { bandArr.removeAt(0); }
  }

  toggleEdit(): void {
    this.editMode = !this.editMode;
  }

  get detailBandArray(): FormArray {
    return this.detailForm.get('band') as FormArray;
  }

  addDetailBandMember(): void {
    this.detailBandArray.push(this.fb.group({
      name:       ['', Validators.required],
      instrument: [''],
    }));
  }

  removeDetailBandMember(i: number): void {
    this.detailBandArray.removeAt(i);
  }

  saveDetail(): void {
    if (this.detailForm.invalid) { this.detailForm.markAllAsTouched(); return; }
    if (!this.selectedEventId) return;

    const v = this.detailForm.value;
    const all: EventDetail[] = readEventsWithBackfill();
    const idx = all.findIndex(e => e.id === this.selectedEventId);
    if (idx === -1) return;
    const now = new Date().toISOString();
    const updatedBand: BandMember[] = (v.band as BandMember[] || []).filter(m => m && safeTrim(m.name));
    const existing = all[idx];
    const isInFattura = (v.compensoType || 'fuori_fattura') === 'in_fattura';
    const payStatus: PaymentStatus = v.paymentStatus === 'parziale' || v.paymentStatus === 'incassato'
      ? v.paymentStatus
      : 'da_incassare';
    all[idx] = {
      ...existing,
      title:        v.title ?? '',
      date:         v.date ?? '',
      timeStart:    v.timeStart ?? '',
      timeEnd:      v.timeEnd || undefined,
      type:         v.type || 'concert',
      venue:        v.venue || '',
      address:      v.address || '',
      grossFee:     Number(v.grossFee || 0),
      netFee:       Number(v.netFee || 0),
      compensoType: v.compensoType || 'fuori_fattura',
      paymentStatus: payStatus,
      receivedAmount: Number(v.receivedAmount || 0),
      // Fattura: se è in fattura mantengo/valorizzo la data di emissione, altrimenti la azzero
      invoiceIssuedAt: isInFattura
        ? (v.invoiceIssuedAt || existing.invoiceIssuedAt || v.date || null)
        : null,
      // Incasso: valorizzo la data solo quando lo stato è "incassato"
      collectedAt: payStatus === 'incassato'
        ? (v.collectedAt || existing.collectedAt || v.date || null)
        : null,
      status:       v.status || 'pending',
      notes:        v.notes || '',
      band:         updatedBand,
      updatedAt:    now,
    };

    persistEventsWithSync(all);
    void this.syncSupabaseEvents();
    this.refreshEventCollections(all);
    this.buildCalendar();
    this.selectedEventFull = { ...all[idx] };
    this.editMode = false;
  }

  /** Apre la modale di conferma per eliminare un evento dalla lista (stessa UX dell'Agenda) */
  deleteEventQuick(eventId: string): void {
    const target = this.allEvents.find(e => e.id === eventId);
    this.deleteConfirm = {
      open: true,
      id: eventId,
      label: target ? `"${target.title}"` : 'questo evento',
      fromDetail: false
    };
  }

  /** Apre la modale di conferma per eliminare l'evento aperto nel dettaglio */
  deleteDetailEvent(): void {
    if (!this.selectedEventId) return;
    const label = this.selectedEventFull ? `"${this.selectedEventFull.title}"` : 'questo evento';
    this.deleteConfirm = { open: true, id: this.selectedEventId, label, fromDetail: true };
  }

  /** Annulla l'eliminazione evento */
  cancelDeleteEvent(): void {
    this.deleteConfirm = { open: false, id: '', label: '', fromDetail: false };
  }

  /** Conferma ed esegue l'eliminazione dell'evento e dei record collegati */
  confirmDeleteEvent(): void {
    const { id, fromDetail } = this.deleteConfirm;
    if (!id) { this.cancelDeleteEvent(); return; }
    if (fromDetail) this.closeEventDetail();
    this.cancelDeleteEvent();
    // Riusa il metodo già esistente che gestisce anche mm_concerts
    this.deleteEventFromDashboard(id);
  }

  detailTypeLabel(type: string | undefined): string {
    return this.eventTypeLabel(type || '');
  }

  detailStatusLabel(status: string | undefined): string {
    const s = `${status || ''}`;
    if (s === 'confirmed') return 'Confermato';
    if (s === 'pending') return 'In attesa';
    if (s === 'cancelled') return 'Annullato';
    return s || '—';
  }

  detailCompensoLabel(ct: string | undefined): string {
    if (!ct) return '';
    return ct === 'fuori_fattura' ? '💵 Fuori fattura' : '🧾 In fattura';
  }

  /** Stato incasso di default: parte SEMPRE "da incassare".
   *  Il compenso non risulta incassato finché l'evento non si è svolto
   *  (verrà confermato dal pop-up post-evento). */
  private defaultPaymentStatus(_ct: string | undefined): PaymentStatus {
    return 'da_incassare';
  }

  /** Etichetta leggibile dello stato incasso compenso */
  paymentStatusLabel(ps: string | undefined): string {
    if (ps === 'incassato') return 'Incassato';
    if (ps === 'parziale') return 'Parziale';
    return 'Da incassare';
  }

  /** Classe CSS del badge stato incasso */
  paymentStatusClass(ps: string | undefined): string {
    if (ps === 'incassato') return 'ps-incassato';
    if (ps === 'parziale') return 'ps-parziale';
    return 'ps-da-incassare';
  }

  /** Icona Tabler dello stato incasso */
  paymentStatusIcon(ps: string | undefined): string {
    if (ps === 'incassato') return 'ti-circle-check';
    if (ps === 'parziale') return 'ti-hourglass-high';
    return 'ti-clock-hour-4';
  }

  /** Al cambio del tipo compenso nel pop-up di creazione allineo lo stato incasso */
  onDraftCompensoTypeChange(): void {
    this.draft.paymentStatus = this.defaultPaymentStatus(this.draft.compensoType);
    if (this.draft.paymentStatus === 'incassato' && !this.draft.receivedAmount) {
      this.draft.receivedAmount = Number(this.draft.netFee || this.draft.grossFee || 0);
    }
  }

  /** Al cambio del tipo compenso in modale dettaglio allineo lo stato incasso */
  onDetailCompensoTypeChange(): void {
    const ct = this.detailForm.get('compensoType')?.value;
    this.detailForm.get('paymentStatus')?.setValue(this.defaultPaymentStatus(ct));
  }

  /** Acconto nel pop-up di creazione: 0 → da incassare, >= lordo → incassato, altrimenti parziale */
  onDraftAccontoChange(): void {
    const received = Number(this.draft.receivedAmount || 0);
    const gross = Number(this.draft.grossFee || 0);
    if (received <= 0) { this.draft.paymentStatus = 'da_incassare'; }
    else if (gross > 0 && received >= gross) { this.draft.paymentStatus = 'incassato'; }
    else { this.draft.paymentStatus = 'parziale'; }
  }

  /** Acconto nel modale dettaglio: allinea automaticamente lo stato incasso */
  onDetailAccontoChange(): void {
    const received = Number(this.detailForm.get('receivedAmount')?.value || 0);
    const gross = Number(this.detailForm.get('grossFee')?.value || 0);
    if (received <= 0) { this.detailForm.get('paymentStatus')?.setValue('da_incassare'); }
    else if (gross > 0 && received >= gross) { this.detailForm.get('paymentStatus')?.setValue('incassato'); }
    else { this.detailForm.get('paymentStatus')?.setValue('parziale'); }
  }

  detailFormatDate(dateStr: string | undefined): string {
    if (!dateStr) return '—';
    return new Date(dateStr + 'T00:00:00').toLocaleDateString('it-IT', {
      weekday: 'long', day: 'numeric', month: 'long', year: 'numeric'
    });
  }

  detailOpenNav(app: 'waze' | 'google' | 'apple'): void {
    if (!this.selectedEventFull) return;
    const dest = this.selectedEventFull.address || this.selectedEventFull.venue;
    if (!dest) return;
    const enc = encodeURIComponent(dest);
    const urls: Record<string, string> = {
      waze:   `https://waze.com/ul?q=${enc}&navigate=yes`,
      google: `https://www.google.com/maps/search/?api=1&query=${enc}`,
      apple:  `http://maps.apple.com/?q=${enc}`,
    };
    window.open(urls[app], '_blank');
  }
}
