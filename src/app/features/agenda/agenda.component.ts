import { Component, OnDestroy, OnInit } from '@angular/core';
import { SharedModule } from '../../shared/shared.module';
import { Router } from '@angular/router';
import { FormBuilder, Validators, FormGroup, FormArray } from '@angular/forms';
import { Subject } from 'rxjs';
import { takeUntil } from 'rxjs/operators';
import { SupabaseService } from '../../core/supabase.service';
import { EventDetail, BandMember, PaymentStatus } from '../../models/event-detail';
import { readEventsWithBackfill, persistEventsWithSync } from '../../core/local-storage.service';
import { formatItalianAddressLabel, italianAddressTypeScore } from '../../core/italian-geo';
import { ConfirmDialogComponent } from '../../shared/confirm-dialog/confirm-dialog.component';

// Helper parsing JSON sicuro da localStorage (pattern condiviso)
function safeParse<T = any>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try { return JSON.parse(raw) as T; }
  catch { return fallback; }
}

// Safe trim robusto: gestisce any (boxed String, null, number, oggetto, undefined)
function safeTrim(v: unknown): string {
  if (typeof v === 'string') return v.trim();
  if (v == null) return '';
  try { return String(v).trim(); }
  catch { return ''; }
}

type EventKind = 'lesson' | 'concert' | 'dj_set';
type QuickCreateKind = 'concert' | 'lesson' | 'dj_set';

// Modalità di visualizzazione dell'agenda
type AgendaView = 'day' | 'week' | 'month' | 'year' | 'list';

// Bozza del pop-up di inserimento servizio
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

// Contatto della rubrica (sottoinsieme dei campi usati dal pop-up)
type ContactEntry = {
  id: string;
  type: 'band' | 'school' | 'student';
  displayName: string;
  priority: number;
  averageFee: number;
  notes: string;
  paymentCadence: 'prestazione' | 'mensile';
  monthlySettlement: 'acconto' | 'bonifico';
  createdAt: string;
};

// Cella del calendario (viste mese/settimana)
type AgendaDayCell = {
  date: string;
  day: number;
  inMonth: boolean;
  isToday: boolean;
  events: EventDetail[];
};

// Gruppo di eventi per la vista elenco (raggruppati per mese)
type AgendaMonthGroup = { label: string; events: EventDetail[] };

@Component({
  selector: 'app-agenda',
  standalone: true,
  imports: [SharedModule, ConfirmDialogComponent],
  templateUrl: './agenda.component.html',
  styleUrls: ['./agenda.component.scss']
})
export class AgendaComponent implements OnInit, OnDestroy {
  fullEvents: EventDetail[] = [];
  formError = '';

  // ── Viste agenda ──
  viewMode: AgendaView = 'month';
  cursor: Date = new Date();                    // data di riferimento per la navigazione del periodo
  today = this.toLocalIsoDate(new Date());
  dayHeaders = ['Lun', 'Mar', 'Mer', 'Gio', 'Ven', 'Sab', 'Dom'];

  // Stato modale dettaglio evento (CRUD)
  showEventDetail = false;
  selectedEventId: string | null = null;
  selectedEventFull: EventDetail | null = null;
  editMode = false;
  detailForm!: FormGroup;

  // Stato modale di conferma eliminazione evento (Agenda)
  deleteConfirm = { open: false, id: '', label: '' };

  // ── Pop-up inserimento servizio ──
  showCreateEvent = false;
  selectedDate: string | null = null;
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
  addressSuggestions: string[] = [];
  addressFocused = false;
  private addressTimer: ReturnType<typeof setTimeout> | null = null;
  private addressAborter: AbortController | null = null;

  // Pulisci sottoscrizioni al cambio view quando la view viene distrutta.
  private readonly _destroy$ = new Subject<void>();

  // Ruoli attivi del profilo (da mm_profile_snapshot)
  isMusicianProfile = true;
  isTeacherProfile = false;
  isDjProfile = false;

  // Tipi evento disponibili in base ai ruoli selezionati
  availableTypes: EventKind[] = [];
  defaultType: EventKind = 'concert';

  lessonColor = localStorage.getItem('lessonColor') || '#2e7d32';
  concertColor = localStorage.getItem('concertColor') || '#1565c0';
  djColor = localStorage.getItem('djColor') || '#8b5cf6';

  // Messaggio di feedback dopo la copia del link di condivisione calendario
  shareCalendarMsg = '';

  constructor(
    private fb: FormBuilder,
    private supabase: SupabaseService,
    private router: Router
  ) {
    // Inizializza il form di dettaglio/modifica evento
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
      paymentStatus: ['da_incassare'],
      receivedAmount: [0, [Validators.min(0)]],
      invoiceIssuedAt: [''],
      collectedAt:  [''],
      status:       ['pending'],
      notes:        [''],
      band:         this.fb.array([]),
    });
  }

  ngOnInit(): void {
    // Carica i ruoli dal profilo salvato
    const profile = safeParse<any>(localStorage.getItem('mm_profile_snapshot'), {});
    this.isMusicianProfile = profile?.isMusician !== false;
    this.isTeacherProfile  = profile?.isTeacher  === true;
    this.isDjProfile       = profile?.isDj       === true;

    // Calcola i tipi evento disponibili e il default coerente
    const avail: EventKind[] = [];
    if (this.isTeacherProfile) avail.push('lesson');
    if (this.isMusicianProfile) avail.push('concert');
    if (this.isDjProfile) avail.push('dj_set');
    this.availableTypes = avail.length > 0 ? avail : ['concert'];
    this.defaultType = this.availableTypes[0];

    // Rubrica contatti per il pop-up
    this.contacts = this.readContacts();

    // Posiziona il cursore sul mese corrente
    this.cursor = new Date();

    // Ripristina il contesto se si torna dal calcolo spese
    this.applyExpenseReturnContext();

    // Carica gli eventi
    this._reloadEventsFromStorage();
  }

  // ════════════════════════════════════════════════ VISTE & NAVIGAZIONE

  /** Cambia la modalità di visualizzazione dell'agenda */
  setViewMode(mode: AgendaView): void {
    this.viewMode = mode;
  }

  /** Etichetta del periodo corrente, in base alla vista attiva */
  get periodLabel(): string {
    const d = this.cursor;
    if (this.viewMode === 'day') {
      return d.toLocaleDateString('it-IT', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
    }
    if (this.viewMode === 'week') {
      const start = this.startOfWeek(d);
      const end = new Date(start.getFullYear(), start.getMonth(), start.getDate() + 6);
      const s = start.toLocaleDateString('it-IT', { day: 'numeric', month: 'short' });
      const e = end.toLocaleDateString('it-IT', { day: 'numeric', month: 'short', year: 'numeric' });
      return `${s} – ${e}`;
    }
    if (this.viewMode === 'month') {
      return d.toLocaleDateString('it-IT', { month: 'long', year: 'numeric' });
    }
    if (this.viewMode === 'year') {
      return `${d.getFullYear()}`;
    }
    return 'Tutti gli eventi';
  }

  /** Sposta il periodo indietro di una unità, in base alla vista attiva */
  prevPeriod(): void {
    const d = new Date(this.cursor);
    if (this.viewMode === 'day') d.setDate(d.getDate() - 1);
    else if (this.viewMode === 'week') d.setDate(d.getDate() - 7);
    else if (this.viewMode === 'month') d.setMonth(d.getMonth() - 1);
    else if (this.viewMode === 'year') d.setFullYear(d.getFullYear() - 1);
    this.cursor = d;
  }

  /** Sposta il periodo avanti di una unità, in base alla vista attiva */
  nextPeriod(): void {
    const d = new Date(this.cursor);
    if (this.viewMode === 'day') d.setDate(d.getDate() + 1);
    else if (this.viewMode === 'week') d.setDate(d.getDate() + 7);
    else if (this.viewMode === 'month') d.setMonth(d.getMonth() + 1);
    else if (this.viewMode === 'year') d.setFullYear(d.getFullYear() + 1);
    this.cursor = d;
  }

  /** Torna al periodo corrente (oggi) */
  goToday(): void {
    this.cursor = new Date();
  }

  /** Apre la vista giornaliera su una data specifica (click su una cella) */
  focusDay(isoDate: string): void {
    this.cursor = new Date(`${isoDate}T00:00:00`);
    this.viewMode = 'day';
  }

  /** Apre la vista mensile su un mese specifico (click su un mese nella vista annuale) */
  focusMonth(monthIndex: number): void {
    this.cursor = new Date(this.cursor.getFullYear(), monthIndex, 1);
    this.viewMode = 'month';
  }

  /** Eventi visibili all'utente (filtrati sui ruoli del profilo) */
  get visibleEvents(): EventDetail[] {
    const accepted = new Set<string>(this.availableTypes);
    return this.fullEvents.filter(e => accepted.has(e.type as string) || e.type === 'other');
  }

  /** Eventi di un determinato giorno, ordinati per ora di inizio */
  private eventsOn(isoDate: string): EventDetail[] {
    return this.visibleEvents
      .filter(e => e.date === isoDate)
      .sort((a, b) => `${a.timeStart || ''}`.localeCompare(`${b.timeStart || ''}`));
  }

  /** Vista giornaliera: eventi del giorno selezionato */
  get dayEvents(): EventDetail[] {
    return this.eventsOn(this.toLocalIsoDate(this.cursor));
  }

  /** Vista settimanale: 7 celle (lunedì → domenica) */
  get weekCells(): AgendaDayCell[] {
    const start = this.startOfWeek(this.cursor);
    return Array.from({ length: 7 }, (_, i) => {
      const d = new Date(start.getFullYear(), start.getMonth(), start.getDate() + i);
      const iso = this.toLocalIsoDate(d);
      return { date: iso, day: d.getDate(), inMonth: true, isToday: iso === this.today, events: this.eventsOn(iso) };
    });
  }

  /** Vista mensile: griglia 6×7 (lunedì → domenica) */
  get monthCells(): AgendaDayCell[][] {
    const y = this.cursor.getFullYear();
    const m = this.cursor.getMonth();
    const first = new Date(y, m, 1);
    const startIdx = (first.getDay() + 6) % 7; // lunedì = colonna 0
    const firstCell = new Date(y, m, 1 - startIdx);
    const rows: AgendaDayCell[][] = [];
    for (let w = 0; w < 6; w++) {
      const row: AgendaDayCell[] = [];
      for (let d = 0; d < 7; d++) {
        const cur = new Date(firstCell.getFullYear(), firstCell.getMonth(), firstCell.getDate() + (w * 7 + d));
        const iso = this.toLocalIsoDate(cur);
        row.push({
          date: iso,
          day: cur.getDate(),
          inMonth: cur.getMonth() === m,
          isToday: iso === this.today,
          events: this.eventsOn(iso)
        });
      }
      rows.push(row);
    }
    return rows;
  }

  /** Vista annuale: 12 mesi con i rispettivi eventi */
  get yearMonths(): { monthIndex: number; label: string; count: number; events: EventDetail[] }[] {
    const y = this.cursor.getFullYear();
    return Array.from({ length: 12 }, (_, mi) => {
      const events = this.visibleEvents
        .filter(e => {
          const d = new Date(`${e.date}T00:00:00`);
          return d.getFullYear() === y && d.getMonth() === mi;
        })
        .sort((a, b) => a.date.localeCompare(b.date));
      return { monthIndex: mi, label: new Date(y, mi, 1).toLocaleDateString('it-IT', { month: 'long' }), count: events.length, events };
    });
  }

  /** Vista elenco: eventi raggruppati per mese (dal più recente) */
  get listGroups(): AgendaMonthGroup[] {
    const sorted = [...this.visibleEvents].sort((a, b) => b.date.localeCompare(a.date));
    const map = new Map<string, EventDetail[]>();
    for (const e of sorted) {
      const d = new Date(`${e.date}T00:00:00`);
      const key = d.toLocaleDateString('it-IT', { month: 'long', year: 'numeric' });
      if (!map.has(key)) map.set(key, []);
      map.get(key)!.push(e);
    }
    return [...map.entries()].map(([label, events]) => ({ label, events }));
  }

  /** Numero totale di eventi visibili (badge vista elenco) */
  get visibleCount(): number {
    return this.visibleEvents.length;
  }

  // ════════════════════════════════════════════════ POP-UP NUOVO SERVIZIO

  /** Tipi di servizio abilitati in base ai ruoli del profilo */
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

  /** Apre il pop-up di inserimento servizio (pulsante "Aggiungi Servizio") */
  openAddService(): void {
    const date = this.viewMode === 'day' ? this.toLocalIsoDate(this.cursor) : this.today;
    this.openCreatePicker(date);
  }

  /** Costruisce il link pubblico del calendario e lo copia negli appunti. */
  async shareCalendar(): Promise<void> {
    const firstName = localStorage.getItem('mm_firstName') || '';
    const lastName = localStorage.getItem('mm_lastName') || '';
    const slug = this.slugify(`${firstName}-${lastName}`);
    const url = `${window.location.origin}/calendar/${slug}`;
    try {
      await navigator.clipboard.writeText(url);
      this.shareCalendarMsg = '🔗 Link calendario copiato negli appunti!';
    } catch {
      // Fallback: mostra il link da copiare a mano (es. browser senza permessi clipboard)
      this.shareCalendarMsg = `Link calendario: ${url}`;
    }
    window.setTimeout(() => { this.shareCalendarMsg = ''; }, 6000);
  }

  private slugify(value: string): string {
    return value
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '');
  }

  /** Apre il pop-up precompilato su una data */
  openCreatePicker(isoDate: string): void {
    this.selectedDate = isoDate;
    this.showCreateEvent = true;
    this.quickCreateDone = false;
    this.quickCreateLabel = '';
    this.quickCreateError = '';
    this.addressSuggestions = [];
    this.addressFocused = false;
    this.showNewContactInline = false;
    this.draft = this.createDefaultDraft(this.defaultQuickCreateKind());
  }

  closeCreatePicker(): void {
    this.showCreateEvent = false;
    this.quickCreateError = '';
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

  /** Apre il calcolatore spese passando il contesto del draft corrente */
  launchExpenseCalculatorFromDraft(): void {
    const destination = safeTrim(this.draft.address || this.draft.venue);
    if (!destination) {
      this.quickCreateError = 'Inserisci prima almeno indirizzo o venue';
      return;
    }
    if (!this.selectedDate) {
      this.quickCreateError = 'Seleziona prima la data del servizio';
      return;
    }
    localStorage.setItem('mm_agenda_expense_context', JSON.stringify({
      from: 'agenda',
      selectedDate: this.selectedDate,
      draft: this.draft,
      createdAt: new Date().toISOString()
    }));
    this.router.navigate(['/expenses'], { queryParams: { fromAgenda: '1' } });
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

  /** Salva il nuovo servizio dal pop-up */
  saveQuickCreate(): void {
    if (!this.selectedDate) { this.quickCreateError = 'Seleziona una data'; return; }
    const title = safeTrim(this.draft.title);
    if (!title) { this.quickCreateError = 'Inserisci un titolo'; return; }
    if (!this.draft.timeStart) { this.quickCreateError = 'Inserisci ora inizio'; return; }
    if (this.hasScheduleConflict(this.selectedDate, this.draft.timeStart)) {
      this.quickCreateError = 'Slot già occupato: scegli un altro orario';
      return;
    }
    if (!window.confirm('Salvare questo nuovo servizio in agenda?')) return;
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
    void this.syncSupabaseAfterChange();
    this._reloadEventsFromStorage();
    this.quickCreateDone = true;
    this.quickCreateLabel = isLesson ? 'Lezione inserita' : (isDjSet ? 'DJ set inserito' : 'Concerto inserito');
    this.quickCreateError = '';
    setTimeout(() => {
      this.closeCreatePicker();
    }, 900);
  }

  /** Eventi già presenti nella data selezionata (mostrati nel pop-up) */
  eventsForSelectedDate(): EventDetail[] {
    if (!this.selectedDate) return [];
    return this.fullEvents
      .filter(e => e.date === this.selectedDate)
      .sort((a, b) => `${a.timeStart || ''}`.localeCompare(`${b.timeStart || ''}`));
  }

  /** Apre la modale di conferma per eliminare un evento dalla lista "già in agenda" del pop-up */
  deleteEventQuick(eventId: string): void {
    const target = this.fullEvents.find(e => e.id === eventId);
    this.deleteConfirm = {
      open: true,
      id: eventId,
      label: target ? `"${target.title}"` : 'questo evento'
    };
  }

  /** Apre il dettaglio di un evento dalla lista dentro il pop-up */
  openDetailFromPopup(eventId: string): void {
    this.closeCreatePicker();
    this.openEventDetail(eventId);
  }

  /** Applica i valori di default per fatturazione/incasso quando cambia il tipo compenso */
  onDraftCompensoTypeChange(): void {
    this.draft.paymentStatus = this.defaultPaymentStatus(this.draft.compensoType);
    if (this.draft.paymentStatus === 'incassato' && !this.draft.receivedAmount) {
      this.draft.receivedAmount = Number(this.draft.netFee || this.draft.grossFee || 0);
    }
  }

  /** Aggiorna lo stato incasso quando si inserisce un acconto nel pop-up nuovo servizio.
   *  Senza acconto → "da incassare"; con acconto parziale → "parziale";
   *  acconto pari/tale al lordo → "incassato". */
  onDraftAccontoChange(): void {
    const received = Number(this.draft.receivedAmount || 0);
    const gross = Number(this.draft.grossFee || 0);
    if (received <= 0) {
      this.draft.paymentStatus = 'da_incassare';
    } else if (gross > 0 && received >= gross) {
      this.draft.paymentStatus = 'incassato';
    } else {
      this.draft.paymentStatus = 'parziale';
    }
  }

  // ════════════════════════════════════════════════ DETTAGLIO / MODIFICA EVENTO (MODALE)

  /** Apre il modale con i dettagli di un evento cliccato */
  openEventDetail(eventId: string): void {
    const found = this.fullEvents.find(e => e.id === eventId);
    if (!found) return;
    this.selectedEventId = eventId;
    this.selectedEventFull = { ...found };
    this.editMode = false;

    // Popola il form di modifica con i dati dell'evento (per quando entreremo in edit)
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

  /** Chiude il pop-up nuovo servizio solo se il click è iniziato sul backdrop */
  onCreateBackdropClick(): void {
    if (this.backdropPressedOnSelf) this.closeCreatePicker();
  }

  /** Chiude il modale dettaglio e pulisce lo stato */
  closeEventDetail(): void {
    this.showEventDetail = false;
    this.selectedEventId = null;
    this.selectedEventFull = null;
    this.editMode = false;
    this.detailForm.reset({
      type: 'concert', status: 'pending', grossFee: 0, netFee: 0, compensoType: 'fuori_fattura',
      paymentStatus: 'incassato', receivedAmount: 0, invoiceIssuedAt: '', collectedAt: ''
    });
    const bandArr = this.detailForm.get('band') as FormArray;
    while (bandArr.length) { bandArr.removeAt(0); }
  }

  /** Passa dalla visualizzazione alla modalità di modifica (o viceversa) */
  toggleEdit(): void {
    this.editMode = !this.editMode;
  }

  /** Getter comodo per il FormArray della band nel modale dettaglio */
  get detailBandArray(): FormArray {
    return this.detailForm.get('band') as FormArray;
  }

  /** Aggiunge un musicista vuoto alla band nel form di modifica */
  addDetailBandMember(): void {
    this.detailBandArray.push(this.fb.group({
      name:       ['', Validators.required],
      instrument: [''],
    }));
  }

  /** Rimuove un musicista dalla band nel form di modifica */
  removeDetailBandMember(i: number): void {
    this.detailBandArray.removeAt(i);
  }

  /** Applica i valori di default per l'incasso quando cambia il tipo compenso nel dettaglio */
  onDetailCompensoTypeChange(): void {
    const ct = this.detailForm.get('compensoType')?.value;
    this.detailForm.get('paymentStatus')?.setValue(this.defaultPaymentStatus(ct));
  }

  /** Aggiorna lo stato incasso nel dettaglio quando si inserisce/modifica un acconto. */
  onDetailAccontoChange(): void {
    const received = Number(this.detailForm.get('receivedAmount')?.value || 0);
    const gross = Number(this.detailForm.get('grossFee')?.value || 0);
    if (received <= 0) {
      this.detailForm.get('paymentStatus')?.setValue('da_incassare');
    } else if (gross > 0 && received >= gross) {
      this.detailForm.get('paymentStatus')?.setValue('incassato');
    } else {
      this.detailForm.get('paymentStatus')?.setValue('parziale');
    }
  }

  /** Salva le modifiche dell'evento (update persistente in localStorage) */
  saveDetail(): void {
    if (this.detailForm.invalid) { this.detailForm.markAllAsTouched(); return; }
    if (!this.selectedEventId) return;
    if (!window.confirm('Confermare le modifiche a questo evento?')) return;

    const v = this.detailForm.value;
    const all: EventDetail[] = readEventsWithBackfill();
    const idx = all.findIndex(e => e.id === this.selectedEventId);
    if (idx === -1) return;

    const now = new Date().toISOString();
    const existing = all[idx];
    const updatedBand: BandMember[] = (v.band as BandMember[] || []).filter(m => m && `${m.name || ''}`.trim());
    const isInFattura = (v.compensoType || 'fuori_fattura') === 'in_fattura';
    const payStatus: PaymentStatus = v.paymentStatus === 'parziale' || v.paymentStatus === 'incassato' ? v.paymentStatus : 'da_incassare';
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
      invoiceIssuedAt: isInFattura ? (v.invoiceIssuedAt || existing.invoiceIssuedAt || v.date || null) : null,
      collectedAt: payStatus === 'incassato' ? (v.collectedAt || existing.collectedAt || v.date || null) : null,
      status:       v.status || 'pending',
      notes:        v.notes || '',
      band:         updatedBand,
      updatedAt:    now,
    };

    persistEventsWithSync(all);
    void this.syncSupabaseAfterChange();
    this._reloadEventsFromStorage();

    // Ricarica i dati nel modale con l'evento aggiornato e torna in modalità visualizzazione
    this.selectedEventFull = { ...all[idx] };
    this.editMode = false;
  }

  /** Apre la modale di conferma per eliminare l'evento dal modale dettaglio */
  deleteDetailEvent(): void {
    if (!this.selectedEventId) return;
    const label = this.selectedEventFull ? `"${this.selectedEventFull.title}"` : 'questo evento';
    this.deleteConfirm = { open: true, id: this.selectedEventId, label };
  }

  /** Annulla l'eliminazione evento */
  cancelDeleteEvent(): void {
    this.deleteConfirm = { open: false, id: '', label: '' };
  }

  /** Conferma ed esegue il soft-delete dell'evento e dei record collegati */
  confirmDeleteEvent(): void {
    const id = this.deleteConfirm.id;
    if (!id) { this.cancelDeleteEvent(); return; }

    // Rimuove l'evento dall'agenda
    const all: EventDetail[] = readEventsWithBackfill();
    const filtered = all.filter(e => e.id !== id);
    persistEventsWithSync(filtered);

    // Soft delete dei record collegati (mm_concerts / mm_teaching_sessions) per la reportistica
    this.markLinkedRecordsDeleted(id);

    void this.syncSupabaseAfterChange();
    this._reloadEventsFromStorage();

    // Se l'evento eliminato era aperto nel dettaglio, chiude il modale
    if (this.selectedEventId === id) {
      this.closeEventDetail();
    }
    this.cancelDeleteEvent();
  }

  /** Marca come eliminati (soft delete) i record collegati all'evento, mantenendoli in reportistica */
  private markLinkedRecordsDeleted(eventId: string): void {
    const stamp = new Date().toISOString();
    const concerts = safeParse<any[]>(localStorage.getItem('mm_concerts'), []);
    if (Array.isArray(concerts) && concerts.some(c => `${c?.id || ''}` === eventId)) {
      const next = concerts.map(c => `${c?.id || ''}` === eventId ? { ...c, deletedAt: stamp } : c);
      localStorage.setItem('mm_concerts', JSON.stringify(next));
    }
    const sessions = safeParse<any[]>(localStorage.getItem('mm_teaching_sessions'), []);
    if (Array.isArray(sessions) && sessions.some(s => `${s?.id || ''}` === eventId)) {
      const next = sessions.map(s => `${s?.id || ''}` === eventId ? { ...s, deletedAt: stamp } : s);
      localStorage.setItem('mm_teaching_sessions', JSON.stringify(next));
    }
  }

  /** Ricarica la lista eventi visualizzata (tutto lo storico, come la Dashboard) */
  private _reloadEventsFromStorage(): void {
    this.fullEvents = readEventsWithBackfill();
  }

  // ════════════════════════════════════════════════ HELPERS DI PRESENTAZIONE

  /** Colore identificativo del tipo evento */
  eventColor(type: string): string {
    if (type === 'lesson') return this.lessonColor;
    if (type === 'dj_set') return this.djColor;
    return this.concertColor;
  }

  /** Etichetta del tipo evento */
  eventTypeLabel(type: string): string {
    if (type === 'lesson') return 'Lezione';
    if (type === 'dj_set') return 'DJ Set';
    if (type === 'rehearsal') return 'Prova';
    if (type === 'other') return 'Altro';
    return 'Concerto';
  }

  /** Controparte (band/venue) per la card evento */
  eventCounterpart(event: EventDetail): string {
    const venue = safeTrim(event.venue);
    if (venue) return venue;
    const firstBand = safeTrim(event.band?.[0]?.name);
    if (firstBand) return firstBand;
    return event.type === 'lesson' ? 'allievo da definire' : 'destinazione da definire';
  }

  /** Località dell'evento (venue, altrimenti indirizzo) per i chip del calendario */
  eventLocation(event: EventDetail): string {
    return safeTrim(event.venue) || safeTrim(event.address);
  }

  /** Classe colore per il pallino di stato nel pop-up */
  chipClasses(event: EventDetail): string {
    if (event.status === 'cancelled') return 'chip-cancelled';
    if (event.date < this.today) return 'chip-done';
    return 'chip-todo';
  }

  /** Formatta una data ISO in italiano esteso */
  formatDayLabel(dateStr: string): string {
    return new Date(`${dateStr}T00:00:00`).toLocaleDateString('it-IT', {
      day: '2-digit', month: '2-digit', year: 'numeric'
    });
  }

  /** Formatta una data ISO in forma compatta (giorno + mese breve) */
  formatShortDate(dateStr: string): string {
    return new Date(`${dateStr}T00:00:00`).toLocaleDateString('it-IT', {
      day: 'numeric', month: 'short'
    });
  }

  /** Formatta una data ISO in forma estesa per il modale dettaglio */
  detailFormatDate(dateStr: string | undefined): string {
    if (!dateStr) return '—';
    return new Date(dateStr + 'T00:00:00').toLocaleDateString('it-IT', {
      weekday: 'long', day: 'numeric', month: 'long', year: 'numeric'
    });
  }

  /** Label tipo evento da usare nel modale dettaglio */
  detailTypeLabel(type: string | undefined): string {
    return this.eventTypeLabel(`${type || ''}`);
  }

  /** Label stato da usare nel modale dettaglio */
  detailStatusLabel(status: string | undefined): string {
    const s = `${status || ''}`;
    if (s === 'confirmed') return 'Confermato';
    if (s === 'pending') return 'In attesa';
    if (s === 'cancelled') return 'Annullato';
    return s || '—';
  }

  /** Label tipo compenso da usare nel modale dettaglio */
  detailCompensoLabel(ct: string | undefined): string {
    if (!ct) return '';
    return ct === 'fuori_fattura' ? 'Fuori fattura' : 'In fattura';
  }

  /** Stato incasso di default: parte SEMPRE "da incassare".
   *  Il compenso non risulta incassato finché l'evento non si è svolto
   *  (verrà confermato dal pop-up post-evento nella Dashboard). */
  private defaultPaymentStatus(_ct: string | undefined): PaymentStatus {
    return 'da_incassare';
  }

  paymentStatusLabel(ps: string | undefined): string {
    if (ps === 'incassato') return 'Incassato';
    if (ps === 'parziale') return 'Parziale';
    return 'Da incassare';
  }

  paymentStatusClass(ps: string | undefined): string {
    if (ps === 'incassato') return 'ps-incassato';
    if (ps === 'parziale') return 'ps-parziale';
    return 'ps-da-incassare';
  }

  paymentStatusIcon(ps: string | undefined): string {
    if (ps === 'incassato') return 'ti-circle-check';
    if (ps === 'parziale') return 'ti-hourglass-high';
    return 'ti-clock-hour-4';
  }

  /** Helper per aprire navigazione verso l'indirizzo dell'evento */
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

  // ════════════════════════════════════════════════ HELPERS INTERNI

  /** Costruisce la bozza di default per il pop-up, in base al tipo servizio */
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
      // Il compenso non risulta incassato finché l'evento non si è svolto:
      // si conferma (parziale/incassato) dal pop-up post-evento o inserendo un acconto.
      paymentStatus: 'da_incassare',
      receivedAmount: 0,
      invoiceIssuedAt: '',
      notes: ''
    };
  }

  /** Determina il tipo di fatturazione di default in base al profilo salvato */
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

  private hasScheduleConflict(date: string, timeStart: string): boolean {
    if (!date || !timeStart) return false;
    return this.fullEvents.some(event => {
      if (event.status === 'cancelled') return false;
      return event.date === date && `${event.timeStart || ''}` === timeStart;
    });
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

  /** Primo giorno (lunedì) della settimana che contiene la data passata */
  private startOfWeek(date: Date): Date {
    const d = new Date(date.getFullYear(), date.getMonth(), date.getDate());
    const idx = (d.getDay() + 6) % 7; // lunedì = 0
    d.setDate(d.getDate() - idx);
    return d;
  }

  /** Ripristina il contesto del pop-up quando si torna dal calcolo spese */
  private applyExpenseReturnContext(): void {
    const contextRaw = localStorage.getItem('mm_agenda_expense_context');
    if (!contextRaw) return;
    const resultRaw = localStorage.getItem('mm_agenda_expense_result');
    const context = safeParse<any>(contextRaw, {});
    const draft = context?.draft || {};
    const date = `${context?.selectedDate || this.today}`;
    this.selectedDate = date;
    this.cursor = new Date(`${date}T00:00:00`);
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
    localStorage.removeItem('mm_agenda_expense_context');
    localStorage.removeItem('mm_agenda_expense_result');
  }

  /** Sync minimo verso Supabase dopo update/delete (non bloccante) */
  private async syncSupabaseAfterChange(): Promise<void> {
    const profile = safeParse<any>(localStorage.getItem('mm_profile_snapshot'), {});
    const musicianId = `${profile.id || localStorage.getItem('musicianId') || ''}`.trim();
    if (!musicianId) return;
    try {
      await this.supabase.syncEventsFromLocalStorage(musicianId);
    } catch {
      // Non bloccante per UI locale
    }
  }

  ngOnDestroy(): void {
    this._destroy$.next();
    this._destroy$.complete();
  }
}
