import { afterNextRender, Component, ElementRef, OnInit } from '@angular/core';
import { SharedModule } from '../../shared/shared.module';
import { AddressService } from '../../core/address.service';
import { NotificationService } from '../../core/notification.service';
import { EventDetail } from '../../models/event-detail';
import { Expense } from '../../models/expense';
import { ActivatedRoute } from '@angular/router';
import { readEventsWithBackfill } from '../../core/local-storage.service';

// Helper per parsing JSON sicuro da localStorage
function safeParse<T = any>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try { return JSON.parse(raw) as T; }
  catch { return fallback; }
}

type Period = { value: string; label: string };

type ConcertBandGroup = {
  key: string;
  name: string;
  paymentCadence: 'prestazione' | 'mensile';
  monthlySettlement: 'acconto' | 'bonifico';
  events: EventDetail[];
  agreed: number;
  received: number;
};

// ─── Payment types ──────────────────────────────────────────────────────────
export type PaymentMode   = 'pattuito_extra' | 'pattuito_fattura' | 'fattura_diretta';
export type PaymentMethod = 'contanti' | 'bonifico' | 'assegno' | 'pos';
export type PaymentType   = 'acconto' | 'saldo' | 'mensile';
export type PaymentCategory = 'concerto' | 'lezione';
export type CooperativeSettlementState = 'none' | 'pending_transfer_to_musician' | 'pending_transfer_to_coop' | 'settled';

export type ServicePayment = {
  id: string;
  category: PaymentCategory;
  eventId: string;
  serviceTitle: string;
  serviceDate: string;
  agreedFee: number;
  receivedAmount: number;
  paymentType: PaymentType;
  paymentMethod: PaymentMethod;
  paymentMode: PaymentMode;
  ivaPercent: number;
  ivaAmount: number;
  invoiceTotal: number;
  taxableBase: number;
  reimbursableExpenses: number;
  includeExpensesInInvoice: boolean;
  enpalsExempt: boolean;
  groupInvoiceNote: string;
  cooperativeManaged: boolean;
  cooperativeFeePercent: number;
  cooperativeFixedFee: number;
  cooperativeFeeAmount: number;
  cooperativeNetAmount: number;
  cooperativeSettlementState: CooperativeSettlementState;
  cooperativeSettledAt: string;
  confirmed: boolean;
  confirmedAt: string;
  notes: string;
  createdAt: string;
};

type PaymentDraft = {
  eventId: string;
  category: PaymentCategory;
  serviceTitle: string;
  serviceDate: string;
  agreedFee: number;
  receivedAmount: number;
  paymentType: PaymentType;
  paymentMethod: PaymentMethod;
  paymentMode: PaymentMode;
  ivaPercent: number;
  reimbursableExpenses: number;
  includeExpensesInInvoice: boolean;
  enpalsExempt: boolean;
  groupInvoiceNote: string;
  // Parametri trattenute di legge cooperativa (IRAP + INPS/INAIL a componente)
  componentCount: number;
  outsideResidenceComune: boolean;
  notes: string;
};

type SerataTaxInput = {
  imponibile: number;
  componentCount: number;
  exEnpalsRequired: boolean;
  outsideResidenceComune: boolean;
};

type IrpefInput = {
  annualTaxableIncome: number;
  regionalMunicipalRate: number;
};

type MiniTaxDraft = {
  gross: number;
  fiscalMode: 'cooperativa' | 'piva' | 'associazione';
  taxRegime: 'ordinario' | 'forfettario' | 'esente_eaps';
  irpefBracket: '23' | '33' | '43';
  substituteTaxPercent: number;
  irapPercent: number;
  inailPercent: number;
  cooperativeFeePercent: number;
  cooperativeTaxPercent: number;
  // Parametri trattenute di legge (modalità Cooperativa)
  componentCount: number;
  outsideResidenceComune: boolean;
  enpalsExempt: boolean;
};

// ─── Detrazioni / crediti d'imposta associati a un servizio ─────────────────
//  'detrazione' → abbassa la base imponibile/tasse dovute (aumenta il netto)
//  'credito'    → credito d'imposta riconosciuto (aumenta il netto disponibile)
export type TaxDeductionKind = 'detrazione' | 'credito';

export type TaxDeduction = {
  id: string;
  eventId: string;
  label: string;
  kind: TaxDeductionKind;
  amount: number;
  createdAt: string;
};

@Component({
  selector: 'app-accounting',
  standalone: true,
  imports: [SharedModule],
  templateUrl: './accounting.component.html',
  styleUrls: ['./accounting.component.scss', '../../shared/pending-panel.scss']
})
export class AccountingComponent implements OnInit {
  events: EventDetail[]  = [];
  expenses: Expense[]    = [];
  selectedPeriod         = '';
  periods: Period[]      = [];

  // ─── Payments ──────────────────────────────────────────────────────────────
  payments: ServicePayment[] = [];
  // Sezione attiva nella barra pulsanti in alto (una sola visibile alla volta)
  activeSection: 'pagamenti' | 'entrate' | 'uscite' | 'riepilogo' = 'pagamenti';
  paymentTab: 'concerti' | 'lezioni' | 'totali' = 'concerti';
  isTeacher             = false;
  comuneStatus: 'pending' | 'automatic' | 'manual' = 'manual';
  private comuneReference = '';
  get comuneHint(): string {
    if (this.comuneStatus === 'pending') return 'Verifica del Comune in corso…';
    if (this.comuneStatus === 'manual') return 'Comune da verificare: indica se il concerto è fuori Comune.';
    return `${this.draft.outsideResidenceComune ? 'Fuori Comune' : 'Stesso Comune'} · confronto con ${this.comuneReference}`;
  }
  showPaymentForm       = false;
  draft: PaymentDraft   = this.emptyDraft();
  selectedBandFilter = '';
  focusedEventId = '';
  showTaxTool = false;
  annualInvoicedConcertIncome = 0;
  cooperativeProfileForConcerts = false;
  private profileSnapshot: any = {};
  private concertCadenceByEventId = new Map<string, 'mensile' | 'prestazione'>();
  private concertBandByEventId = new Map<string, string>();
  private concertMonthlySettlementByEventId = new Map<string, 'acconto' | 'bonifico'>();
  private contactCadenceByBandName = new Map<string, 'mensile' | 'prestazione'>();
  private contactMonthlySettlementByBandName = new Map<string, 'acconto' | 'bonifico'>();
  showBandMonthlyPaymentForm = false;
  bandMonthlyBandName = '';
  bandMonthlyKind: 'acconto' | 'bonifico' = 'acconto';
  bandMonthlyAmount = 0;
  bandMonthlySaved = false;
  // Vista predefinita "elenco": mostra subito tutti i concerti in righe compatte apribili con un click
  concertViewMode: 'band' | 'list' = 'list';
  expandedConcertBandKey: string | null = null;
  // Evento attualmente espanso (accordion 1-click: mostra storico pagamenti, form e tasse insieme)
  expandedEventId = '';
  miniTaxEventId = '';
  miniTaxDraft: MiniTaxDraft = this.emptyMiniTaxDraft();
  // Detrazioni/crediti fiscali persistiti per singolo servizio (chiave mm_tax_deductions)
  taxDeductions: TaxDeduction[] = [];
  // Toggle visualizzazione chip "Band a prestazione" per evitare liste infinite
  showAllImmediateBands = false;
  showAllMonthlyAccontoBands = false;
  showAllMonthlyBonificoBands = false;
  readonly MAX_BAND_CHIPS_DEFAULT = 12;
  serataTaxInput: SerataTaxInput = {
    imponibile: 150,
    componentCount: 1,
    exEnpalsRequired: false,
    outsideResidenceComune: true
  };
  irpefInput: IrpefInput = {
    annualTaxableIncome: 0,
    regionalMunicipalRate: 0
  };

  trackByEventFn = (i: number, x: any) => x?.id ?? i;
  trackByGroupFn = (i: number, x: any) => x?.name ?? String(i);
  trackByDeductionFn = (i: number, x: any) => x?.id ?? i;

  constructor(private route: ActivatedRoute, private host: ElementRef<HTMLElement>, private addresses: AddressService, readonly notices: NotificationService) {
    afterNextRender(() => {
      const id = this.route.snapshot.queryParamMap.get('eventId');
      if (!id || id !== this.expandedEventId) return;
      const row = host.nativeElement.querySelector<HTMLButtonElement>('.ev-head[aria-expanded="true"]');
      row?.focus({ preventScroll: true });
      row?.scrollIntoView({ block: 'start', behavior: 'instant' });
    });
  }

  ngOnInit() {
    this.events   = readEventsWithBackfill();
    this.expenses = safeParse<any[]>(localStorage.getItem('mm_expenses'), []);
    this.payments = safeParse<any[]>(localStorage.getItem('mm_service_payments'), []);
    this.taxDeductions = this.normalizeTaxDeductions(safeParse<any[]>(localStorage.getItem('mm_tax_deductions'), []));

    const profile = safeParse<any>(localStorage.getItem('mm_profile_snapshot'), {});
    this.profileSnapshot = profile || {};
    this.isTeacher = profile?.isTeacher === true;
    this.cooperativeProfileForConcerts = this.detectCooperativeProfileForConcerts(profile);
    this.payments = this.normalizePayments(this.payments);
    this.annualInvoicedConcertIncome = this.computeAnnualInvoicedConcertIncome();
    this.irpefInput.annualTaxableIncome = this.annualInvoicedConcertIncome;
    this.loadConcertMetaMaps();

    const monthSet = new Set([
      ...this.events.map(e => e.date.substring(0, 7)),
      ...this.expenses.map(e => e.date.substring(0, 7)),
    ]);
    this.periods = Array.from(monthSet)
      .sort().reverse()
      .map(m => ({ value: m, label: this.formatMonth(m) }));
    this.selectedPeriod = this.periods[0]?.value || '';
    this.applyRouteContext();
  }

  openPendingEvent(id: string): void {
    const event = this.events.find(e => e.id === id);
    if (!event) return;
    this.activeSection = 'pagamenti';
    this.paymentTab = event.type === 'lesson' ? 'lezioni' : 'concerti';
    this.selectedBandFilter = '';
    this.concertViewMode = 'list';
    if (this.expandedEventId !== id) this.toggleEventExpanded(event);
    requestAnimationFrame(() => {
      const row = this.host.nativeElement.querySelector<HTMLButtonElement>('.ev-head[aria-expanded="true"]');
      row?.focus({ preventScroll: true });
      row?.scrollIntoView({ block: 'center' });
    });
  }

  // ─── Existing accounting getters ───────────────────────────────────────────
  private formatMonth(ym: string): string {
    const [y, m] = ym.split('-');
    const names = ['Gen','Feb','Mar','Apr','Mag','Giu','Lug','Ago','Set','Ott','Nov','Dic'];
    return `${names[+m - 1]} ${y}`;
  }

  get filteredEvents(): EventDetail[] {
    if (!this.selectedPeriod) return this.events;
    return this.events.filter(e => e.date.startsWith(this.selectedPeriod));
  }

  get filteredExpenses(): Expense[] {
    if (!this.selectedPeriod) return this.expenses;
    return this.expenses.filter(e => e.date.startsWith(this.selectedPeriod));
  }

  get totalGross(): number    { return this.filteredEvents.reduce((s, e) => s + (e.grossFee || 0), 0); }
  get totalNet(): number      { return this.filteredEvents.reduce((s, e) => s + (e.netFee || 0), 0); }
  get totalExpenses(): number { return this.filteredExpenses.reduce((s, e) => s + (e.totalExpense || 0), 0); }
  get balance(): number       { return this.totalNet - this.totalExpenses; }

  formatDate(d: string): string {
    return new Date(d + 'T00:00:00').toLocaleDateString('it-IT', { day: 'numeric', month: 'short' });
  }

  // ─── Payment: event lists ──────────────────────────────────────────────────
  get concertEvents(): EventDetail[] {
    return [...this.events]
      .filter(e => e.type === 'concert' || e.type === 'dj_set')
      .filter(e => !this.selectedBandFilter || this.eventBandLabel(e).toLowerCase().includes(this.selectedBandFilter.toLowerCase()))
      .sort((a, b) => b.date.localeCompare(a.date));
  }

  get concertBandGroups(): ConcertBandGroup[] {
    const byKey = new Map<string, EventDetail[]>();
    for (const ev of this.concertEvents) {
      const key = this.normalizeBandKey(this.eventBandLabel(ev)) || 'band-non-definita';
      const list = byKey.get(key) || [];
      list.push(ev);
      byKey.set(key, list);
    }
    const groups: ConcertBandGroup[] = [];
    for (const [key, events] of byKey.entries()) {
      const sorted = [...events].sort((a, b) => b.date.localeCompare(a.date));
      const name = this.eventBandLabel(sorted[0]) || key;
      const paymentCadence = sorted.some(e => this.isMonthlyConcert(e)) ? 'mensile' : 'prestazione';
      const monthlySettlement = paymentCadence === 'mensile'
        ? this.monthlySettlementForEvent((sorted.find(e => this.isMonthlyConcert(e)) || sorted[0]).id)
        : 'acconto';
      const agreed = sorted.reduce((sum, e) => sum + Number(e.grossFee || 0), 0);
      const received = sorted.reduce((sum, e) => sum + this.totalReceivedForEvent(e.id), 0);
      groups.push({
        key,
        name,
        paymentCadence,
        monthlySettlement,
        events: sorted,
        agreed: this.round2(agreed),
        received: this.round2(received)
      });
    }
    return groups.sort((a, b) => a.name.localeCompare(b.name));
  }

  get lessonEvents(): EventDetail[] {
    return [...this.events]
      .filter(e => e.type === 'lesson')
      .sort((a, b) => b.date.localeCompare(a.date));
  }

  get availableBandFilters(): string[] {
    const unique = new Set(this.events.filter(e => e.type === 'concert' || e.type === 'dj_set').map(e => this.eventBandLabel(e)));
    return [...unique].filter(Boolean).sort((a, b) => a.localeCompare(b));
  }

  /**
   * Lista COMPLETA (senza limite) band in saldo immediato — usata per il conteggio
   * e per quando l'utente clicca "Mostra tutte le band".
   * Applicato il filtro: SALTA eventi PIÙ VECCHI di 12 MESI con pagamento €0
   * (non interessano più nella legenda, Claudio li ha già marcati pagati tutti).
   */
  get immediateBandNamesFull(): string[] {
    const set = new Set<string>();
    for (const event of this.immediateConcertEvents) {
      if (this.isHistoricZeroEvent(event)) continue;
      set.add(this.eventBandLabel(event));
    }
    return [...set].filter(Boolean).sort((a, b) => a.localeCompare(b));
  }

  /** Lista chip VISIBILE (max 12) se non è stato attivato il toggle "Mostra tutte" */
  get immediateBandNames(): string[] {
    const full = this.immediateBandNamesFull;
    return this.showAllImmediateBands ? full : full.slice(0, this.MAX_BAND_CHIPS_DEFAULT);
  }

  /** Numero di band nascoste dal limite (per pulsante toggle) */
  get hiddenImmediateBandsCount(): number {
    const total = this.immediateBandNamesFull.length;
    return this.showAllImmediateBands ? 0 : Math.max(0, total - this.MAX_BAND_CHIPS_DEFAULT);
  }

  get monthlyBandNames(): string[] {
    const set = new Set<string>();
    for (const event of this.monthlyConcertEvents) set.add(this.eventBandLabel(event));
    return [...set].filter(Boolean).sort((a, b) => a.localeCompare(b));
  }

  // ─── Mensili Acconto ──────────────────────────────────────────────────────
  get monthlyAccontoBandNamesFull(): string[] {
    const set = new Set<string>();
    for (const event of this.monthlyConcertEvents) {
      if (this.isHistoricZeroEvent(event)) continue;
      if (this.monthlySettlementForEvent(event.id) === 'acconto') set.add(this.eventBandLabel(event));
    }
    return [...set].filter(Boolean).sort((a, b) => a.localeCompare(b));
  }
  get monthlyAccontoBandNames(): string[] {
    const full = this.monthlyAccontoBandNamesFull;
    return this.showAllMonthlyAccontoBands ? full : full.slice(0, this.MAX_BAND_CHIPS_DEFAULT);
  }
  get hiddenMonthlyAccontoBandsCount(): number {
    const total = this.monthlyAccontoBandNamesFull.length;
    return this.showAllMonthlyAccontoBands ? 0 : Math.max(0, total - this.MAX_BAND_CHIPS_DEFAULT);
  }

  // ─── Mensili Bonifico ──────────────────────────────────────────────────────
  get monthlyBonificoBandNamesFull(): string[] {
    const set = new Set<string>();
    for (const event of this.monthlyConcertEvents) {
      if (this.isHistoricZeroEvent(event)) continue;
      if (this.monthlySettlementForEvent(event.id) === 'bonifico') set.add(this.eventBandLabel(event));
    }
    return [...set].filter(Boolean).sort((a, b) => a.localeCompare(b));
  }
  get monthlyBonificoBandNames(): string[] {
    const full = this.monthlyBonificoBandNamesFull;
    return this.showAllMonthlyBonificoBands ? full : full.slice(0, this.MAX_BAND_CHIPS_DEFAULT);
  }
  get hiddenMonthlyBonificoBandsCount(): number {
    const total = this.monthlyBonificoBandNamesFull.length;
    return this.showAllMonthlyBonificoBands ? 0 : Math.max(0, total - this.MAX_BAND_CHIPS_DEFAULT);
  }

  get immediateConcertEvents(): EventDetail[] {
    return this.concertEvents.filter(event => this.isImmediateConcert(event));
  }

  get monthlyConcertEvents(): EventDetail[] {
    return this.concertEvents.filter(event => this.isMonthlyConcert(event));
  }

  get immediateConcertAgreed(): number {
    return this.immediateConcertEvents.reduce((sum, event) => sum + Number(event.grossFee || 0), 0);
  }

  get monthlyConcertAgreed(): number {
    return this.monthlyConcertEvents.reduce((sum, event) => sum + Number(event.grossFee || 0), 0);
  }

  get immediateConcertReceived(): number {
    return this.immediateConcertEvents.reduce((sum, event) => sum + this.totalReceivedForEvent(event.id), 0);
  }

  get monthlyConcertReceived(): number {
    return this.monthlyConcertEvents.reduce((sum, event) => sum + this.totalReceivedForEvent(event.id), 0);
  }

  paymentsForEvent(eventId: string): ServicePayment[] {
    return this.payments.filter(p => p.eventId === eventId);
  }

  paymentStatusClass(eventId: string): string {
    const due = this.eventAgreedAmount(eventId);
    const received = this.totalReceivedForEvent(eventId);
    if (received <= 0) return 'status-none';
    if (due > 0 && received >= due) return 'status-paid';
    return 'status-acconto';
  }

  paymentStatusLabel(eventId: string): string {
    const due = this.eventAgreedAmount(eventId);
    const received = this.totalReceivedForEvent(eventId);
    if (received <= 0) return 'Da pagare';
    if (due > 0 && received >= due) return 'Pagato';
    return 'Parziale';
  }

  /** Icona associata allo stato pagamento: rende il badge leggibile anche senza colore */
  paymentStatusIcon(eventId: string): string {
    const state = this.paymentStatusClass(eventId);
    if (state === 'status-paid') return 'ti-circle-check';
    if (state === 'status-acconto') return 'ti-progress';
    return 'ti-alert-circle';
  }

  totalReceivedForEvent(eventId: string): number {
    return this.round2(this.paymentsForEvent(eventId).reduce((s, p) => s + this.effectiveReceivedAmount(p), 0));
  }

  /** Residuo ancora da incassare per un servizio (mai negativo) */
  paymentResidualForEvent(eventId: string): number {
    return this.round2(Math.max(0, this.eventAgreedAmount(eventId) - this.totalReceivedForEvent(eventId)));
  }

  /** Cambia la sezione visibile dalla barra pulsanti in alto */
  setSection(section: 'pagamenti' | 'entrate' | 'uscite' | 'riepilogo'): void {
    this.activeSection = section;
  }

  // ─── Payment form ──────────────────────────────────────────────────────────
  openPaymentForm(event: EventDetail): void {
    const category: PaymentCategory = event.type === 'lesson' ? 'lezione' : 'concerto';
    const roleSetup = this.getRoleSetupForEvent(event);
    const roleFiscalMode = `${roleSetup?.fiscalMode || ''}`.toLowerCase();
    const roleIsCoopManaged = roleFiscalMode === 'cooperativa' || roleFiscalMode === 'associazione';
    const defaultMode: PaymentMode = roleIsCoopManaged
      ? 'pattuito_fattura'
      : (event.compensoType === 'in_fattura' ? 'fattura_diretta' : 'pattuito_extra');
    this.draft = {
      eventId: event.id,
      category,
      serviceTitle: event.title,
      serviceDate:  event.date,
      agreedFee:    event.grossFee || 0,
      receivedAmount: event.grossFee || 0,
      paymentType:  'saldo',
      paymentMethod: 'contanti',
      paymentMode:  defaultMode,
      ivaPercent:   22,
      reimbursableExpenses: Math.max(0, Number((event.netFee || 0) - (event.grossFee || 0))),
      includeExpensesInInvoice: !this.eventExtraExpensesOutsideInvoice(event),
      enpalsExempt: this.profileExemption(event),
      groupInvoiceNote: '',
      // Trattenute di legge cooperativa: n° componenti e località (il rimborso 46€ è solo fuori Comune)
      componentCount: 1,
      outsideResidenceComune: false,
      notes: ''
    };
    this.showPaymentForm = true;
    this.focusedEventId = event.id;
    this.expandedEventId = event.id;
    if (event.type !== 'lesson' && this.miniTaxEventId !== event.id) {
      this.initMiniTaxForEvent(event);
    }
    if (event.type !== 'lesson') void this.resolveConcertComune(event);
  }

  setConcertOutside(value: boolean): void {
    this.draft.outsideResidenceComune = value;
    if (this.miniTaxEventId === this.draft.eventId) this.miniTaxDraft.outsideResidenceComune = value;
  }

  private async resolveConcertComune(event: EventDetail): Promise<void> {
    const draft = this.draft;
    const departure = localStorage.getItem('mm_homeBase')?.trim() || this.profileSnapshot?.homeBase?.trim();
    const origin = departure || this.profileSnapshot?.residence?.trim();
    this.comuneReference = departure ? 'il luogo di partenza' : 'la residenza';
    const destination = event.address?.trim();
    this.comuneStatus = 'manual';
    if (!origin || !destination) return;
    this.comuneStatus = 'pending';
    const home = await this.addresses.municipalityKey(origin);
    if (this.draft !== draft) return;
    const venue = home ? await this.addresses.municipalityKey(destination) : null;
    // Ignora risposte tardive se nel frattempo è stato aperto un altro incasso.
    if (this.draft !== draft) return;
    if (home && venue) this.setConcertOutside(home !== venue);
    this.comuneStatus = home && venue ? 'automatic' : 'manual';
  }

  /** Espande o richiude l'evento con un solo click, preparando subito form pagamento e mini tool tasse */
  toggleEventExpanded(event: EventDetail): void {
    if (this.expandedEventId === event.id) {
      this.closePaymentForm();
      return;
    }
    this.expandedEventId = event.id;
    if (event.type === 'lesson') {
      this.openPaymentForm(event);
      return;
    }
    if (this.isMonthlyConcert(event)) {
      this.openMonthlyConcertPaymentForm(event, this.monthlySettlementForEvent(event.id));
    } else {
      this.openImmediateConcertPaymentForm(event);
    }
    this.initMiniTaxForEvent(event);
  }

  openImmediateConcertPaymentForm(event: EventDetail): void {
    if (this.isMonthlyConcert(event)) {
      this.openMonthlyConcertPaymentForm(event, 'acconto');
      return;
    }
    this.openPaymentForm(event);
    this.draft.paymentType = 'saldo';
    this.draft.paymentMethod = 'contanti';
    this.enforceImmediateConcertRules();
  }

  openMonthlyConcertPaymentForm(event: EventDetail, mode: 'acconto' | 'bonifico'): void {
    this.openPaymentForm(event);
    this.draft.receivedAmount = 0;
    this.draft.includeExpensesInInvoice = false;
    if (mode === 'acconto') {
      this.draft.paymentType = 'acconto';
      this.draft.paymentMethod = 'contanti';
      this.draft.paymentMode = 'pattuito_extra';
      return;
    }
    this.draft.paymentType = 'mensile';
    this.draft.paymentMethod = 'bonifico';
    this.draft.paymentMode = 'pattuito_fattura';
  }

  toggleConcertBandExpanded(key: string): void {
    this.expandedConcertBandKey = this.expandedConcertBandKey === key ? null : key;
  }

  openBandMonthlyCreditForm(bandName: string, kind: 'acconto' | 'bonifico'): void {
    this.paymentTab = 'concerti';
    this.showBandMonthlyPaymentForm = true;
    this.bandMonthlyBandName = bandName;
    this.bandMonthlyKind = kind;
    this.bandMonthlyAmount = 0;
    this.bandMonthlySaved = false;
  }

  isMonthlyConcert(event: EventDetail): boolean {
    if (event.type !== 'concert' && event.type !== 'dj_set') return false;
    const bandCadence = this.contactCadenceByBandName.get(this.normalizeBandKey(this.eventBandLabel(event)));
    if (bandCadence) return bandCadence === 'mensile';
    const mappedCadence = this.concertCadenceByEventId.get(`${event.id || ''}`);
    if (mappedCadence) return mappedCadence === 'mensile';
    const notes = `${event.notes || ''}`.toLowerCase();
    if (notes.includes('[paymentcadence:mensile]')) return true;
    if (notes.includes('pagamento mensile')) return true;
    return false;
  }

  isImmediateConcert(event: EventDetail): boolean {
    return (event.type === 'concert' || event.type === 'dj_set') && !this.isMonthlyConcert(event);
  }

  isDraftMonthlyConcert(): boolean {
    const event = this.events.find(e => e.id === this.draft.eventId);
    return !!event && this.isMonthlyConcert(event);
  }

  isImmediateTrackedMethod(): boolean {
    if (this.isDraftMonthlyConcert()) return false;
    return this.draft.paymentMethod !== 'contanti';
  }

  isPattuitoExtraOnlyCash(): boolean {
    return this.draft.paymentMode === 'pattuito_extra';
  }

  isCooperativeProfileInCurrentDraft(): boolean {
    if (this.isDraftMonthlyConcert()) return true;
    return this.currentDraftUsesCooperativeProfile();
  }

  onPaymentModeChanged(): void {
    this.enforceImmediateConcertRules();
  }

  onConcertPaymentMethodChanged(): void {
    this.enforceImmediateConcertRules();
  }

  private enforceImmediateConcertRules(): void {
    if (this.isDraftMonthlyConcert()) return;
    if (this.draft.paymentMode === 'pattuito_extra') {
      this.draft.paymentMethod = 'contanti';
      return;
    }
    if (this.draft.paymentMethod !== 'contanti') {
      this.draft.paymentMode = 'fattura_diretta';
      return;
    }
    if (this.draft.paymentMode !== 'fattura_diretta') {
      this.draft.paymentMode = 'fattura_diretta';
    }
  }

  closePaymentForm(): void {
    this.showPaymentForm = false;
    this.focusedEventId = '';
    this.expandedEventId = '';
    this.miniTaxEventId = '';
    this.draft = this.emptyDraft();
  }

  toggleMiniTaxTool(event: EventDetail): void {
    if (this.miniTaxEventId === event.id) {
      this.miniTaxEventId = '';
      return;
    }
    this.initMiniTaxForEvent(event);
  }

  /** Prepara lo stato del mini tool tasse per l'evento appena aperto */
  private initMiniTaxForEvent(event: EventDetail): void {
    this.miniTaxEventId = event.id;
    const roleSetup = this.getRoleSetupForEvent(event) || {};
    this.miniTaxDraft = {
      gross: Math.max(0, Number(event.grossFee || 0)),
      fiscalMode: this.resolveMiniFiscalMode(`${roleSetup?.fiscalMode || ''}`),
      taxRegime: this.resolveMiniTaxRegime(`${roleSetup?.taxRegime || ''}`),
      irpefBracket: this.resolveMiniIrpefBracket(`${roleSetup?.irpefBracket || ''}`),
      substituteTaxPercent: Number(roleSetup?.substituteTaxPercent || 15),
      irapPercent: Number(roleSetup?.irapPercent || 3.9),
      inailPercent: Number(roleSetup?.inailPercent || 0),
      cooperativeFeePercent: Number(roleSetup?.cooperativeFeePercent || 12),
      cooperativeTaxPercent: Number(roleSetup?.cooperativeTaxPercent || 9.19),
      // Parametri trattenute di legge per la modalità Cooperativa
      componentCount: 1,
      outsideResidenceComune: false,
      enpalsExempt: this.profileExemption(event)
    };
  }

  /** Trattenute di legge (modalità Cooperativa) sul lordo del mini tool */
  get miniTaxTrattenute(): ReturnType<AccountingComponent['computeTrattenute']> {
    return this.computeTrattenute({
      imponibile: Math.max(0, Number(this.miniTaxDraft.gross || 0)),
      componentCount: this.miniTaxDraft.componentCount,
      outsideResidenceComune: this.miniTaxDraft.outsideResidenceComune,
      enpalsExempt: this.miniTaxDraft.enpalsExempt
    });
  }

  get miniTaxCooperativeCosts(): number {
    if (this.miniTaxDraft.fiscalMode === 'piva') return 0;
    // Modalità Cooperativa: trattenute di legge (IRAP + INPS/INAIL)
    if (this.miniTaxDraft.fiscalMode === 'cooperativa') return this.miniTaxTrattenute.trattenuteTotal;
    // Associazione: costo a percentuale come da configurazione
    const gross = Math.max(0, Number(this.miniTaxDraft.gross || 0));
    const fee = Math.max(0, Number(this.miniTaxDraft.cooperativeFeePercent || 0));
    const coopTax = Math.max(0, Number(this.miniTaxDraft.cooperativeTaxPercent || 0));
    return this.round2(gross * (fee + coopTax) / 100);
  }

  get miniTaxDirectReserve(): number {
    if (this.miniTaxDraft.fiscalMode !== 'piva') return 0;
    const gross = Math.max(0, Number(this.miniTaxDraft.gross || 0));
    const irap = Math.max(0, Number(this.miniTaxDraft.irapPercent || 0));
    const inail = Math.max(0, Number(this.miniTaxDraft.inailPercent || 0));
    const directTax = this.miniTaxDraft.taxRegime === 'forfettario'
      ? Math.max(0, Number(this.miniTaxDraft.substituteTaxPercent || 0))
      : (this.miniTaxDraft.taxRegime === 'esente_eaps' ? 0 : Number(this.miniTaxDraft.irpefBracket || '23'));
    return this.round2(gross * (directTax + irap + inail) / 100);
  }

  get miniTaxImmediateNet(): number {
    const gross = Math.max(0, Number(this.miniTaxDraft.gross || 0));
    if (this.miniTaxDraft.fiscalMode === 'piva') return gross;
    return this.round2(Math.max(0, gross - this.miniTaxCooperativeCosts));
  }

  get miniTaxEstimatedNet(): number {
    const gross = Math.max(0, Number(this.miniTaxDraft.gross || 0));
    if (this.miniTaxDraft.fiscalMode !== 'piva') return this.miniTaxImmediateNet;
    return this.round2(Math.max(0, gross - this.miniTaxDirectReserve));
  }

  // ─── Detrazioni fiscali del mini tool tasse ────────────────────────────────

  /** Detrazioni/crediti registrati per un singolo servizio */
  deductionsForEvent(eventId: string): TaxDeduction[] {
    return this.taxDeductions.filter(d => d.eventId === eventId);
  }

  /** Somma delle detrazioni/crediti di un servizio (sempre >= 0) */
  totalDeductionsForEvent(eventId: string): number {
    return this.round2(
      this.deductionsForEvent(eventId).reduce((sum, d) => sum + Math.max(0, Number(d.amount || 0)), 0)
    );
  }

  /** Totale detrazioni del servizio attualmente aperto nel mini tool */
  get miniTaxDeductionsTotal(): number {
    return this.totalDeductionsForEvent(this.miniTaxEventId);
  }

  /** Netto stimato finale, maggiorato di detrazioni e crediti d'imposta */
  get miniTaxNetAfterDeductions(): number {
    return this.round2(this.miniTaxEstimatedNet + this.miniTaxDeductionsTotal);
  }

  /** Aggiunge una riga di detrazione vuota per il servizio indicato */
  addTaxDeduction(event: EventDetail): void {
    const deduction: TaxDeduction = {
      id: crypto.randomUUID(),
      eventId: event.id,
      label: '',
      kind: 'detrazione',
      amount: 0,
      createdAt: new Date().toISOString()
    };
    this.taxDeductions = [...this.taxDeductions, deduction];
    this.persistTaxDeductions();
  }

  /** Rimuove una riga di detrazione */
  removeTaxDeduction(id: string): void {
    this.taxDeductions = this.taxDeductions.filter(d => d.id !== id);
    this.persistTaxDeductions();
  }

  /** Persiste l'elenco detrazioni su localStorage */
  persistTaxDeductions(): void {
    localStorage.setItem('mm_tax_deductions', JSON.stringify(this.taxDeductions));
  }

  get draftIvaAmount(): number {
    if (this.draft.paymentMode !== 'fattura_diretta') return 0;
    return Math.round(this.draftTaxableBase * (this.draft.ivaPercent / 100) * 100) / 100;
  }

  get draftInvoiceTotal(): number {
    if (this.draft.paymentMode !== 'fattura_diretta') return 0;
    return this.draftTaxableBase + this.draftIvaAmount;
  }

  get draftTaxableBase(): number {
    const amount = Number(this.draft.receivedAmount || 0);
    if (this.draft.paymentMode !== 'fattura_diretta') return amount;
    const expenses = this.draft.includeExpensesInInvoice ? Number(this.draft.reimbursableExpenses || 0) : 0;
    return amount + expenses;
  }

  /** Ripartizione trattenute di legge per il pagamento cooperativa in corso */
  get draftSerataTrattenute(): ReturnType<AccountingComponent['computeTrattenute']> {
    return this.computeTrattenute({
      imponibile: this.draftTaxableBase,
      componentCount: this.draft.componentCount,
      outsideResidenceComune: this.draft.outsideResidenceComune,
      enpalsExempt: this.draft.enpalsExempt
    });
  }

  get draftCooperativeFeeAmount(): number {
    if (!this.isCooperativeManagedDraft()) return 0;
    return this.draftSerataTrattenute.trattenuteTotal;
  }

  get draftCooperativeNetAmount(): number {
    if (!this.isCooperativeManagedDraft()) return Number(this.draft.receivedAmount || 0);
    return this.draftSerataTrattenute.netto;
  }

  /** Avviso se l'imponibile per componente è sotto il minimo fatturabile (60€ + IVA) */
  get draftMinInvoiceWarning(): string {
    if (!this.isCooperativeManagedDraft()) return '';
    const imponibile = Number(this.draftTaxableBase || 0);
    if (imponibile <= 0) return '';
    const components = Math.max(1, Math.floor(Number(this.draft.componentCount || 1)));
    return (imponibile / components) < 60 ? 'Attenzione: importo minimo fatturabile 60,00€ + IVA per persona.' : '';
  }

  get draftOutsideInvoiceDifference(): number {
    if (this.isDraftMonthlyConcert()) return 0;
    if (this.draft.paymentMethod !== 'contanti' && this.draft.paymentMethod !== 'bonifico') return 0;
    const agreed = Number(this.draft.agreedFee || 0);
    const received = Number(this.draft.receivedAmount || 0);
    if (!Number.isFinite(agreed) || !Number.isFinite(received) || agreed <= 0) return 0;
    return this.round2(Math.max(0, agreed - received));
  }

  isCooperativeManagedDraft(): boolean {
    if (this.draft.category !== 'concerto') return false;
    if (this.draft.paymentMode === 'pattuito_fattura') return true;
    return this.draft.paymentMode === 'fattura_diretta' && this.currentDraftUsesCooperativeProfile();
  }

  get invoiced5000Counter(): number {
    return this.annualInvoicedConcertIncome;
  }

  get invoiced5000Residual(): number {
    return Math.max(0, 5000 - this.invoiced5000Counter);
  }

  get invoiced5000Over(): number {
    return Math.max(0, this.invoiced5000Counter - 5000);
  }

  /**
   * Trattenute di legge sull'imponibile fatturato per prestazioni in cooperativa.
   * - IRAP = imponibile × 3,90%
   * - INPS/INAIL a componente = ((imponibile − IRAP) / n° componenti − rimborso 46€) × aliquota
   *   aliquota 4,0122864% se esente INPS ex ENPALS, altrimenti 27,1030763%
   * - Minimi: 2,40€ (esente) oppure 21,61€ (con versamento ex ENPALS)
   * - Il rimborso forfettario di 46€ è proporzionale fino a 120€ di imponibile e si
   *   applica solo quando la prestazione avviene fuori dal Comune di residenza.
   */
  private computeTrattenute(params: {
    imponibile: number;
    componentCount: number;
    outsideResidenceComune: boolean;
    enpalsExempt: boolean;
  }): {
    irap: number;
    deductionPerComponent: number;
    contributionPerComponent: number;
    contributionTotal: number;
    trattenuteTotal: number;
    netto: number;
  } {
    const imponibile = Math.max(0, Number(params.imponibile || 0));
    const components = Math.max(1, Math.floor(Number(params.componentCount || 1)));
    const rate = params.enpalsExempt ? 0.040122864 : 0.271030763;
    const min = params.enpalsExempt ? 2.4 : 21.61;

    const irap = this.round2(imponibile * 0.039);
    // Rimborso spese forfettario giornaliero: max 46€, proporzionale fino a 120€ di imponibile
    const deductionPerComponent = !params.outsideResidenceComune
      ? 0
      : this.round2(Math.max(0, Math.min(46, imponibile >= 120 ? 46 : (imponibile / 120) * 46)));

    const basePerComponent = ((imponibile - irap) / components) - deductionPerComponent;
    const rawContribution = this.round2(Math.max(0, basePerComponent) * rate);
    const contributionPerComponent = Math.max(min, rawContribution);
    const contributionTotal = this.round2(contributionPerComponent * components);
    const trattenuteTotal = this.round2(irap + contributionTotal);
    const netto = this.round2(Math.max(0, imponibile - trattenuteTotal));
    return { irap, deductionPerComponent, contributionPerComponent, contributionTotal, trattenuteTotal, netto };
  }

  // Il simulatore serata usa gli stessi parametri del calcolo cooperativa:
  // l'esenzione ENPALS è l'inverso di "versamento ex ENPALS dovuto".
  private serataTrattenuteParams() {
    return {
      imponibile: this.serataTaxInput.imponibile,
      componentCount: this.serataTaxInput.componentCount,
      outsideResidenceComune: this.serataTaxInput.outsideResidenceComune,
      enpalsExempt: !this.serataTaxInput.exEnpalsRequired
    };
  }

  get serataIrap(): number {
    return this.computeTrattenute(this.serataTrattenuteParams()).irap;
  }

  get serataDeductionPerComponent(): number {
    return this.computeTrattenute(this.serataTrattenuteParams()).deductionPerComponent;
  }

  get serataContributionPerComponent(): number {
    return this.computeTrattenute(this.serataTrattenuteParams()).contributionPerComponent;
  }

  get serataContributionTotalBand(): number {
    return this.computeTrattenute(this.serataTrattenuteParams()).contributionTotal;
  }

  get serataTotalTaxesBand(): number {
    return this.computeTrattenute(this.serataTrattenuteParams()).trattenuteTotal;
  }

  get serataImponibilePerComponent(): number {
    return this.round2(this.serataTaxInput.imponibile / Math.max(1, Number(this.serataTaxInput.componentCount || 1)));
  }

  get serataMinInvoiceWarning(): string {
    if (this.serataImponibilePerComponent >= 60) return '';
    return 'Attenzione: imponibile per componente sotto 60,00€ + IVA';
  }

  get irpefLorda(): number {
    let income = Math.max(0, Number(this.irpefInput.annualTaxableIncome || 0));
    let tax = 0;
    const brackets = [
      { limit: 28000, rate: 0.23 },
      { limit: 50000, rate: 0.33 },
      { limit: Infinity, rate: 0.43 }
    ];
    let previous = 0;
    for (const bracket of brackets) {
      const taxable = Math.max(0, Math.min(income, bracket.limit) - previous);
      tax += taxable * bracket.rate;
      previous = bracket.limit;
      if (income <= bracket.limit) break;
    }
    return this.round2(tax);
  }

  get irpefRegionalMunicipal(): number {
    const rate = Math.max(0, Number(this.irpefInput.regionalMunicipalRate || 0)) / 100;
    return this.round2(Math.max(0, Number(this.irpefInput.annualTaxableIncome || 0)) * rate);
  }

  get irpefTotalEstimated(): number {
    return this.round2(this.irpefLorda + this.irpefRegionalMunicipal);
  }

  get irpefBracketAmounts(): { first: number; second: number; third: number } {
    const income = Math.max(0, Number(this.irpefInput.annualTaxableIncome || 0));
    const first = Math.max(0, Math.min(income, 28000));
    const second = Math.max(0, Math.min(income, 50000) - 28000);
    const third = Math.max(0, income - 50000);
    return {
      first: this.round2(first * 0.23),
      second: this.round2(second * 0.33),
      third: this.round2(third * 0.43)
    };
  }

  savePayment(): void {
    if (this.draft.category === 'concerto' && this.isCooperativeManagedDraft() && this.comuneStatus === 'pending') return;
    if (!this.draft.receivedAmount || this.draft.receivedAmount <= 0) return;
    const outsideInvoiceDifference = this.draftOutsideInvoiceDifference;
    const outsideInvoiceNote = outsideInvoiceDifference > 0
      ? `Differenza fuori fattura: ${outsideInvoiceDifference.toFixed(2)} €`
      : '';
    const mergedNotes = [this.draft.notes, outsideInvoiceNote].filter(x => `${x || ''}`.trim().length > 0).join(' • ');
    const cooperativeManaged = this.isCooperativeManagedDraft();
    const cooperativeSettlementState: CooperativeSettlementState = !cooperativeManaged
      ? 'none'
      : (this.draft.paymentMethod === 'contanti' ? 'pending_transfer_to_coop' : 'pending_transfer_to_musician');
    const payment: ServicePayment = {
      id:              crypto.randomUUID(),
      category:        this.draft.category,
      eventId:         this.draft.eventId,
      serviceTitle:    this.draft.serviceTitle,
      serviceDate:     this.draft.serviceDate,
      agreedFee:       this.draft.agreedFee,
      receivedAmount:  this.draft.receivedAmount,
      paymentType:     this.draft.paymentType,
      paymentMethod:   this.draft.paymentMethod,
      paymentMode:     this.draft.paymentMode,
      ivaPercent:      this.draft.ivaPercent,
      ivaAmount:       this.draftIvaAmount,
      invoiceTotal:    this.draftInvoiceTotal,
      taxableBase:     this.draftTaxableBase,
      reimbursableExpenses: this.draft.reimbursableExpenses,
      includeExpensesInInvoice: this.draft.includeExpensesInInvoice,
      enpalsExempt:    this.draft.enpalsExempt,
      groupInvoiceNote: this.draft.groupInvoiceNote,
      cooperativeManaged,
      cooperativeFeePercent: 0,
      cooperativeFixedFee: 0,
      cooperativeFeeAmount: cooperativeManaged ? this.draftCooperativeFeeAmount : 0,
      cooperativeNetAmount: cooperativeManaged ? this.draftCooperativeNetAmount : Number(this.draft.receivedAmount || 0),
      cooperativeSettlementState,
      cooperativeSettledAt: '',
      confirmed:       true,
      confirmedAt:     new Date().toISOString(),
      notes:           mergedNotes,
      createdAt:       new Date().toISOString()
    };
    this.payments = [...this.payments, payment];
    localStorage.setItem('mm_service_payments', JSON.stringify(this.payments));
    this.notices.emitAccountingBadge();
    this.closePaymentForm();
  }

  markCooperativeSettled(paymentId: string): void {
    this.payments = this.payments.map(payment => {
      if (payment.id !== paymentId) return payment;
      if (!payment.cooperativeManaged || payment.cooperativeSettlementState === 'settled') return payment;
      return {
        ...payment,
        cooperativeSettlementState: 'settled',
        cooperativeSettledAt: new Date().toISOString()
      };
    });
    localStorage.setItem('mm_service_payments', JSON.stringify(this.payments));
    this.notices.emitAccountingBadge();
  }

  /** Compatta le azioni cooperativa: segna regolato (usato nella vista a band) */
  toggleCoopSettlement(payment: ServicePayment): void {
    this.markCooperativeSettled(payment.id);
  }

  /**
   * Rimozione pagamento usata nella vista a band.
   * Il template passa l'oggetto pagamento: inoltriamo solo il suo id a deletePayment,
   * altrimenti il confronto `p.id !== id` fallirebbe e non eliminerebbe nulla.
   */
  removePayment(payment: ServicePayment): void {
    this.deletePayment(payment.id);
  }

  deletePayment(id: string): void {
    if (!window.confirm('Eliminare questo pagamento?')) return;
    this.payments = this.payments.filter(p => p.id !== id);
    localStorage.setItem('mm_service_payments', JSON.stringify(this.payments));
    this.notices.emitAccountingBadge();
  }

  // ─── Totali (tracciamento automatico pattuito / incassato / in attesa) ──────
  get totalConcertiAgreed(): number   { return this.round2(this.concertEvents.reduce((s, e) => s + Number(e.grossFee || 0), 0)); }
  get totalConcertiReceived(): number { return this.round2(this.payments.filter(p => p.category === 'concerto').reduce((s, p) => s + this.effectiveReceivedAmount(p), 0)); }
  get totalLezioniAgreed(): number    { return this.round2(this.lessonEvents.reduce((s, e) => s + Number(e.grossFee || 0), 0)); }
  get totalLezioniReceived(): number  { return this.round2(this.payments.filter(p => p.category === 'lezione').reduce((s, p) => s + this.effectiveReceivedAmount(p), 0)); }
  get totalAllAgreed(): number        { return this.round2(this.totalConcertiAgreed + this.totalLezioniAgreed); }
  get totalAllReceived(): number      { return this.round2(this.totalConcertiReceived + this.totalLezioniReceived); }
  get totalAllPending(): number       { return this.round2(this.totalAllAgreed - this.totalAllReceived); }
  // ─── Residui da incassare (mai negativi, per il bilancio) ───────────────────
  get totalConcertiOutstanding(): number { return this.round2(Math.max(0, this.totalConcertiAgreed - this.totalConcertiReceived)); }
  get totalLezioniOutstanding(): number  { return this.round2(Math.max(0, this.totalLezioniAgreed - this.totalLezioniReceived)); }
  get totalAllOutstanding(): number      { return this.round2(Math.max(0, this.totalAllPending)); }

  // ─── Bilancio di cassa (incassi reali − uscite) ─────────────────────────────
  /** Somma di tutti gli importi effettivamente incassati (storico completo) */
  get totalReceivedAllTime(): number {
    return this.round2(this.payments.reduce((s, p) => s + this.effectiveReceivedAmount(p), 0));
  }
  /** Somma di tutte le uscite registrate (storico completo) */
  get totalExpensesAllTime(): number {
    return this.round2(this.expenses.reduce((s, e) => s + Number(e.totalExpense || 0), 0));
  }
  /** Saldo di cassa reale = incassato − uscite (registrazione definitiva nel bilancio) */
  get cashBalance(): number {
    return this.round2(this.totalReceivedAllTime - this.totalExpensesAllTime);
  }
  /** Totale detrazioni/crediti fiscali registrati su tutti i servizi */
  get totalTaxDeductions(): number {
    return this.round2(this.taxDeductions.reduce((s, d) => s + Math.max(0, Number(d.amount || 0)), 0));
  }

  // ─── Label helpers ─────────────────────────────────────────────────────────
  paymentModeLabel(mode: PaymentMode): string {
    const map: Record<PaymentMode, string> = {
      pattuito_extra:    'Fuori fattura',
      pattuito_fattura:  'Gestione cooperativa',
      fattura_diretta:   'In fattura diretta'
    };
    return map[mode] || mode;
  }

  paymentModeBadgeClass(mode: PaymentMode): string {
    const map: Record<PaymentMode, string> = {
      pattuito_extra:   'mode-extra',
      pattuito_fattura: 'mode-group',
      fattura_diretta:  'mode-fattura'
    };
    return map[mode] || '';
  }

  paymentTypeLabel(type: PaymentType): string {
    const map: Record<PaymentType, string> = { acconto: 'Acconto', saldo: 'Saldo', mensile: 'Mensile' };
    return map[type] || type;
  }

  paymentMethodLabel(method: PaymentMethod): string {
    const map: Record<PaymentMethod, string> = {
      contanti: 'Contanti', bonifico: 'Bonifico', assegno: 'Assegno', pos: 'POS'
    };
    return map[method] || method;
  }

  eventBandLabel(event: EventDetail): string {
    const mapped = this.bandNameFromValue(this.concertBandByEventId.get(`${event.id || ''}`));
    if (mapped) return mapped;
    const notes = `${event.notes || ''}`;
    const match = notes.match(/\[Rubrica:([^\]]+)\]/i);
    const contactName = this.bandNameFromValue(match?.[1]);
    if (contactName) return contactName;
    const venue = this.bandNameFromValue(event.venue);
    if (venue) return venue;
    // Se arriviamo al titolo: PULIAMOLO per estrarre solo il vero nome band
    // invece di avere 150 chip diversi tipo "L.R. Aquarius Sant'Andrea Pd"
    return this.smartCleanTitleForBandLabel(this.bandNameFromValue(event.title));
  }

  /**
   * Pulisce un titolo evento importato da Google Calendar (scritto grezzo su iPhone/Mac)
   * ed estrae solo il nome VEROSIMILE della band/locale.
   * Elimina: comune, provincia (2 lettere maiuscole finali), orari tipo 16;45,
   * "pom XX", "sera", "mattina", parole geografiche tipo "via", "piazza", ecc.
   */
  private smartCleanTitleForBandLabel(rawTitle: string): string {
    let t = `${rawTitle || ''}`.trim();
    if (!t) return '';

    // ── 1. Pattern spazzatura: orari (16;45 ..) + parole controllo/prova ──────
    if (this.looksLikeGarbageTitle(t)) return 'Eventi senza band';

    // ── 2. Rimuovi orari tipo "16;45", "18.30", "h21", "ore 20", "pom 15" ────
    t = t.replace(/\b(?:ore|h)\s*\d{1,2}(?:[:.;,]\d{1,2})?\b/gi, ' ');
    t = t.replace(/\b\d{1,2}[:.;,]\d{2}\b/g, ' ');
    t = t.replace(/\b(?:pomeriggio|pom|sera|mattina|notte|mattutino)\b/gi, ' ');

    // ── 3. Rimuovi provincia alla fine (2 lettere maiuscole isolate) ─────────
    t = t.replace(/\s[A-Z]{2}\s*$/, '');

    // ── 4. Rimuovi pattern geografici/comuni noti (via/piazza/città + suffissi)
    const geoStopWords = [
      'via','piazza','piazzale','corso','viale','largo','localita','località',
      'frazione','borgo','paese','citta','città','comune','provincia',
      'di','sul','al','alla','alle','del','della','dei','delle','da','in','su','per','tra','fra'
    ];
    // Split in token, scorri dal fondo e rimuovi finché trovi parole geo/comuni/province
    const tokens = t.split(/\s+/).filter(Boolean);
    // Taglia finale: scarta token che ASSOMIGLIANO a comuni/province/indirizzi
    // (parole corte <4 lettere o suffissi tipici italiani: -ano, -ena, -esco, -ella, -etto, ecc.)
    let cutIndex = tokens.length;
    const provinceIt = new Set([
      'AG','AL','AN','AO','AP','AQ','AR','AS','AT','AV','BA','BG','BI','BL','BN','BO','BR','BS','BT','BV','CA','CB','CE','CH','CI','CL','CN','CO','CR','CS','CT','CZ','EN','FC','FE','FG','FI','FM','FR','GE','GO','GR','IM','IS','KR','LC','LE','LI','LO','LT','LU','MB','MC','ME','MI','MN','MO','MS','MT','NA','NO','NU','OG','OR','OT','PA','PC','PD','PE','PG','PI','PN','PO','PR','PT','PU','PV','PZ','RA','RC','RE','RG','RI','RM','RN','RO','SA','SI','SO','SP','SR','SS','SU','SV','TA','TE','TN','TO','TP','TR','TS','TV','UD','VA','VB','VC','VE','VI','VR','VS','VT','VV'
    ]);
    for (let i = tokens.length - 1; i >= Math.max(1, Math.floor(tokens.length / 2)); i--) {
      const tok = tokens[i];
      const up = tok.toUpperCase().replace(/[^A-Z]/g,'');
      // È una provincia o comune? stop
      if (up.length === 2 && provinceIt.has(up)) { cutIndex = i; continue; }
      // Parola "VI", "PD", "UD", "BL", "TV", ecc. o token con accento finale tipo città (-tà, -ù, -à)
      if (tok.length <= 3 && /^[A-ZÀÈÉÌÒÙa-zàèéìòù']{1,4}$/.test(tok)) { cutIndex = i; continue; }
      if (geoStopWords.includes(tok.toLowerCase())) { cutIndex = i; continue; }
      // Sembra un numero civico?
      if (/^\d+$/.test(tok)) { cutIndex = i; continue; }
      break;
    }
    let cleaned = tokens.slice(0, cutIndex).join(' ').trim();

    // ── 5. Se finisce con prefisso conosciuto, tronca ulteriormente ───────────
    // Es. "Fonico Anni Ruggenti Mortegliano" → "Fonico Anni Ruggenti"
    // "Bruno e i Belli dentro Calalzo" → "Bruno e i Belli dentro"
    const bandPrefixes = [
      /\bL\.R\.\s+.+$/i,          // L.R. ...  (Locale Rock)
      /\bFonico\s+.+$/i,          // Fonico ...
      /\bAnni\s+ruggenti\b.*$/i,  // Anni ruggenti ...
      /\bBruno\s+e\s+i\s+Belli\s+dentro\b.*$/i,
      /\bBand\s+.+$/i,
      /\bGruppo\s+.+$/i,
      /\bMusica\s+.+$/i,
      /\bLive\s+.+$/i,
      /\bConcerto\s+.*$/i,
    ];
    for (const re of bandPrefixes) {
      const m = cleaned.match(re);
      if (m) {
        // Prendi il primo match ma taglia parole finali che assomigliano a città
        let sub = m[0].trim();
        const st = sub.split(/\s+/);
        if (st.length > 2) {
          let subCut = st.length;
          for (let i = st.length - 1; i >= 2; i--) {
            const tok = st[i];
            const up = tok.toUpperCase().replace(/[^A-Z]/g,'');
            if (up.length === 2 && provinceIt.has(up)) { subCut = i; continue; }
            if (geoStopWords.includes(tok.toLowerCase())) { subCut = i; continue; }
            if (tok.length <= 3 && /^[A-Za-zÀ-ÿ']{1,4}$/.test(tok)) { subCut = i; continue; }
            break;
          }
          sub = st.slice(0, subCut).join(' ').trim();
        }
        // Verifica lunghezza minima
        if (sub.length >= 3) cleaned = sub;
        break;
      }
    }

    // ── 6. Pulizia finale spazi/punteggiatura superflua ───────────────────────
    cleaned = cleaned.replace(/\s{2,}/g, ' ').replace(/^[,\s]+|[,\s]+$/g, '').trim();

    // Se dopo la pulizia è troppo corto o è rimasta spazzatura, accorpa
    if (cleaned.length < 3 || this.looksLikeGarbageTitle(cleaned)) return 'Eventi senza band';

    // Massimo 5 parole per un nome band (altrimenti è ancora un indirizzo!)
    const finalTokens = cleaned.split(/\s+/);
    if (finalTokens.length > 6) return finalTokens.slice(0, 4).join(' ') + ' …';

    return cleaned;
  }

  /**
   * Riconosce titoli che NON sono nomi band: orari, controlli, "prova", "controllo Betty",
   * date generiche, indirizzi puri ecc.
   */
  private looksLikeGarbageTitle(title: string): boolean {
    const t = `${title || ''}`.trim().toLowerCase();
    if (!t) return true;
    // Orario all'inizio tipo "16;45 ..." o "ore 20:30 ..."
    if (/^\s*\d{1,2}[:.;,]\d{2}\b/.test(title)) return true;
    const garbageKeywords = [
      'controllo','controlli','prova','prove sound','sound check','soundcheck',
      'ripasso','meeting','riunione','cena dei musicisti','pranzo','party privato',
      'compleanno','matrimonio','cena','prova generale','setup','allestimento'
    ];
    for (const kw of garbageKeywords) {
      if (t.includes(kw)) return true;
    }
    // Titolo fatto solo di numeri + brevi token tipo indirizzo
    const tokens = t.split(/\s+/);
    if (tokens.length <= 2 && /\d/.test(t)) return true;
    return false;
  }

  /**
   * Evento da considerare "troppo vecchio" per comparire nell'elenco CHIP band
   * (non viene rimosso dai gruppi dettaglio, solo dalla legenda a chip).
   * Condizione: data > 12 mesi fa E importo ricevuto === 0
   */
  private isHistoricZeroEvent(ev: EventDetail): boolean {
    const now = new Date();
    const cutoff = new Date(now.getFullYear() - 1, now.getMonth(), now.getDate());
    const evDate = new Date(`${ev.date || '1900-01-01'}T00:00:00`);
    if (evDate > cutoff) return false;
    // Calcola importo ricevuto (solo pagamenti confermati?)
    const totalReceived = Number(this.totalReceivedForEvent(ev.id) || 0);
    return totalReceived <= 0;
  }

  eventExtraExpensesOutsideInvoice(event: EventDetail): boolean {
    const notes = `${event.notes || ''}`.toLowerCase();
    if (notes.includes('[spese extra:in_fattura]')) return false;
    return true;
  }

  eventAgreedAmount(eventId: string): number {
    return Number(this.events.find(e => e.id === eventId)?.grossFee || 0);
  }

  cooperativeSettlementLabel(payment: ServicePayment): string {
    if (!payment.cooperativeManaged) return '';
    if (payment.cooperativeSettlementState === 'pending_transfer_to_musician') return 'In attesa netto pulito da cooperativa';
    if (payment.cooperativeSettlementState === 'pending_transfer_to_coop') return 'Da versare a cooperativa (costi fattura)';
    if (payment.cooperativeSettlementState === 'settled') return 'Regolato con cooperativa';
    return '';
  }

  cooperativeActionLabel(payment: ServicePayment): string {
    if (payment.cooperativeSettlementState === 'pending_transfer_to_musician') return 'Netto pulito ricevuto';
    if (payment.cooperativeSettlementState === 'pending_transfer_to_coop') return 'Costi inviati a cooperativa';
    return '';
  }

  private applyRouteContext(): void {
    // Arrivando da Dashboard/Concerti con un evento nei query param apro la sezione Pagamenti
    this.activeSection = 'pagamenti';
    const qp = this.route.snapshot.queryParamMap;
    const eventId = `${qp.get('eventId') || ''}`.trim();
    const band = `${qp.get('band') || ''}`.trim();
    const paymentCadence = `${qp.get('paymentCadence') || ''}`.trim();
    const monthlyAction = `${qp.get('monthlyAction') || ''}`.trim();
    const extraExpensesOutsideInvoice = `${qp.get('extraExpensesOutsideInvoice') || ''}`.trim();
    if (band) this.selectedBandFilter = band;
    if (!eventId && band && paymentCadence === 'mensile') {
      this.paymentTab = 'concerti';
      this.showBandMonthlyPaymentForm = true;
      this.bandMonthlyBandName = band;
      this.bandMonthlyKind = monthlyAction === 'bonifico' ? 'bonifico' : 'acconto';
      this.bandMonthlyAmount = 0;
      this.bandMonthlySaved = false;
      return;
    }
    this.showBandMonthlyPaymentForm = false;
    if (!eventId) return;
    this.paymentTab = 'concerti';
    const target = this.events.find(e => e.id === eventId && (e.type === 'concert' || e.type === 'dj_set'));
    if (!target) {
      // Servizio di tipo lezione: apri il tab Lezioni (se docente) e il form di incasso
      const lesson = this.events.find(e => e.id === eventId && e.type === 'lesson');
      if (lesson && this.isTeacher) {
        this.paymentTab = 'lezioni';
        this.openPaymentForm(lesson);
      }
      return;
    }
    this.expandedConcertBandKey = this.normalizeBandKey(this.eventBandLabel(target)) || 'band-non-definita';
    if (paymentCadence === 'mensile') {
      this.openMonthlyConcertPaymentForm(target, monthlyAction === 'bonifico' ? 'bonifico' : 'acconto');
    } else if (!paymentCadence && this.isMonthlyConcert(target)) {
      this.openMonthlyConcertPaymentForm(target, this.monthlySettlementForEvent(target.id));
    } else {
      this.openImmediateConcertPaymentForm(target);
    }
    if (extraExpensesOutsideInvoice === '1') this.draft.includeExpensesInInvoice = false;
    if (extraExpensesOutsideInvoice === '0') this.draft.includeExpensesInInvoice = true;
  }

  saveBandMonthlyCredit(): void {
    const bandName = `${this.bandMonthlyBandName || ''}`.trim();
    const amount = Number(this.bandMonthlyAmount || 0);
    if (!bandName) return;
    if (!Number.isFinite(amount) || amount <= 0) return;
    const raw = safeParse<any[]>(localStorage.getItem('mm_band_credits'), []);
    const list = Array.isArray(raw) ? raw : [];
    list.unshift({
      id: crypto.randomUUID(),
      bandKey: this.normalizeBandKey(bandName),
      bandName,
      kind: this.bandMonthlyKind,
      amount: this.round2(amount),
      createdAt: new Date().toISOString()
    });
    localStorage.setItem('mm_band_credits', JSON.stringify(list));
    this.bandMonthlySaved = true;
    this.bandMonthlyAmount = 0;
  }

  private computeAnnualInvoicedConcertIncome(): number {
    const year = new Date().getFullYear();
    return this.payments
      .filter(p => p.category === 'concerto' && `${p.serviceDate || ''}`.startsWith(`${year}-`))
      .filter(p => p.paymentMode === 'fattura_diretta' || p.paymentMode === 'pattuito_fattura')
      .reduce((sum, p) => sum + Number(p.taxableBase || p.receivedAmount || 0), 0);
  }

  private round2(value: number): number {
    return Math.round((Number(value) || 0) * 100) / 100;
  }

  private resolveMiniFiscalMode(value: string): MiniTaxDraft['fiscalMode'] {
    const mode = value.toLowerCase();
    if (mode === 'piva') return 'piva';
    if (mode === 'associazione') return 'associazione';
    return 'cooperativa';
  }

  private resolveMiniTaxRegime(value: string): MiniTaxDraft['taxRegime'] {
    const regime = value.toLowerCase();
    if (regime === 'forfettario') return 'forfettario';
    if (regime === 'esente_eaps') return 'esente_eaps';
    return 'ordinario';
  }

  private resolveMiniIrpefBracket(value: string): MiniTaxDraft['irpefBracket'] {
    if (value === '33') return '33';
    if (value === '43') return '43';
    return '23';
  }

  private effectiveReceivedAmount(payment: ServicePayment): number {
    if (!payment.cooperativeManaged) return Number(payment.receivedAmount || 0);
    if (payment.cooperativeSettlementState === 'pending_transfer_to_musician') return 0;
    return Number(payment.cooperativeNetAmount || 0);
  }

  private normalizePayments(payments: ServicePayment[]): ServicePayment[] {
    return (payments || []).map(payment => {
      const cooperativeManaged = !!payment.cooperativeManaged || payment.paymentMode === 'pattuito_fattura';
      const feePercent = Number(payment.cooperativeFeePercent || 0);
      const fixed = Number(payment.cooperativeFixedFee || 0);
      const feeAmount = cooperativeManaged
        ? Number(payment.cooperativeFeeAmount || this.round2(Number(payment.receivedAmount || 0) * (feePercent / 100) + fixed))
        : 0;
      const net = cooperativeManaged
        ? Number(payment.cooperativeNetAmount || this.round2(Math.max(0, Number(payment.receivedAmount || 0) - feeAmount)))
        : Number(payment.receivedAmount || 0);
      const settlement = (payment.cooperativeSettlementState || (cooperativeManaged ? 'settled' : 'none')) as CooperativeSettlementState;
      return {
        ...payment,
        cooperativeManaged,
        cooperativeFeePercent: cooperativeManaged ? feePercent : 0,
        cooperativeFixedFee: cooperativeManaged ? fixed : 0,
        cooperativeFeeAmount: cooperativeManaged ? feeAmount : 0,
        cooperativeNetAmount: net,
        cooperativeSettlementState: cooperativeManaged ? settlement : 'none',
        cooperativeSettledAt: `${payment.cooperativeSettledAt || ''}`
      };
    });
  }

  /** Normalizza (e rende tollerante a dati corrotti) l'elenco detrazioni letto da localStorage */
  private normalizeTaxDeductions(raw: any[]): TaxDeduction[] {
    if (!Array.isArray(raw)) return [];
    return raw
      .filter(d => d && typeof d === 'object')
      .map(d => ({
        id: `${d.id || crypto.randomUUID()}`,
        eventId: `${d.eventId || ''}`,
        label: `${d.label || ''}`,
        kind: (d.kind === 'credito' ? 'credito' : 'detrazione') as TaxDeductionKind,
        amount: Math.max(0, this.round2(Number(d.amount || 0))),
        createdAt: `${d.createdAt || new Date().toISOString()}`
      }))
      .filter(d => d.eventId.length > 0);
  }

  private detectCooperativeProfileForConcerts(profile: any): boolean {
    const roleSettings = profile?.roleSettings || {};
    const musicianMode = `${roleSettings?.musician?.fiscalMode || ''}`.toLowerCase();
    const djMode = `${roleSettings?.dj?.fiscalMode || ''}`.toLowerCase();
    if (musicianMode || djMode) {
      const musicianCoop = musicianMode === 'cooperativa' || musicianMode === 'associazione';
      const djCoop = djMode === 'cooperativa' || djMode === 'associazione';
      return musicianCoop || djCoop;
    }
    const workerType = `${profile?.workerType || ''}`.toLowerCase();
    return workerType.includes('cooperativa');
  }

  private loadConcertMetaMaps(): void {
    this.concertCadenceByEventId.clear();
    this.concertBandByEventId.clear();
    this.concertMonthlySettlementByEventId.clear();
    this.contactCadenceByBandName.clear();
    this.contactMonthlySettlementByBandName.clear();

    const contacts = safeParse<any[]>(localStorage.getItem('mm_contacts'), []);
    if (Array.isArray(contacts)) {
      for (const contact of contacts) {
        if (`${contact?.type || ''}` !== 'band') continue;
        const display = this.bandNameFromValue(contact?.displayName);
        if (!display) continue;
        const key = this.normalizeBandKey(display);
        const cadence = `${contact?.paymentCadence || ''}`.toLowerCase() === 'mensile' ? 'mensile' : 'prestazione';
        const settlement = `${contact?.monthlySettlement || ''}`.toLowerCase() === 'bonifico' ? 'bonifico' : 'acconto';
        this.contactCadenceByBandName.set(key, cadence);
        this.contactMonthlySettlementByBandName.set(key, settlement);
      }
    }

    const concerts = safeParse<any[]>(localStorage.getItem('mm_concerts'), []);
    if (!Array.isArray(concerts)) return;
    for (const concert of concerts) {
      const id = `${concert?.id || ''}`.trim();
      if (!id) continue;
      const cadence = `${concert?.paymentCadence || ''}`.toLowerCase() === 'mensile' ? 'mensile' : 'prestazione';
      this.concertCadenceByEventId.set(id, cadence);
      const monthlySettlement = `${concert?.monthlySettlement || ''}`.toLowerCase() === 'bonifico' ? 'bonifico' : 'acconto';
      this.concertMonthlySettlementByEventId.set(id, monthlySettlement);
      const band = this.resolveBandFromConcertRecord(concert);
      if (band) this.concertBandByEventId.set(id, band);
    }
  }

  private monthlySettlementForEvent(eventId: string): 'acconto' | 'bonifico' {
    const event = this.events.find(x => `${x?.id || ''}` === `${eventId || ''}`);
    if (event) {
      const byBand = this.contactMonthlySettlementByBandName.get(this.normalizeBandKey(this.eventBandLabel(event)));
      if (byBand) return byBand;
    }
    return this.concertMonthlySettlementByEventId.get(`${eventId || ''}`) || 'acconto';
  }

  private resolveBandFromConcertRecord(concert: any): string {
    const fromBands = Array.isArray(concert?.bands)
      ? concert.bands.map((x: any) => this.bandNameFromValue(x)).filter(Boolean)
      : [];
    if (fromBands.length) return fromBands.join(', ');
    const venue = this.bandNameFromValue(concert?.venue);
    if (venue) return venue;
    return this.bandNameFromValue(concert?.title);
  }

  private bandNameFromValue(value: any): string {
    if (typeof value === 'string' || typeof value === 'number') {
      const name = `${value}`.trim();
      return name === '[object Object]' ? '' : name;
    }
    if (!value || typeof value !== 'object') return '';
    const candidates = [
      value.displayName,
      value.display_name,
      value.name,
      value.bandName,
      value.band_name,
      value.title,
      value.label
    ];
    for (const candidate of candidates) {
      const name = this.bandNameFromValue(candidate);
      if (name) return name;
    }
    return '';
  }

  private normalizeBandKey(value: string): string {
    return `${value || ''}`.toLowerCase().replace(/\s+/g, ' ').trim();
  }

  // ─── Toggle visualizzazione lista chip band (Mostra tutte / Nascondi) ───
  toggleImmediateShowAll(): void {
    this.showAllImmediateBands = !this.showAllImmediateBands;
  }
  toggleMonthlyAccontoShowAll(): void {
    this.showAllMonthlyAccontoBands = !this.showAllMonthlyAccontoBands;
  }
  toggleMonthlyBonificoShowAll(): void {
    this.showAllMonthlyBonificoBands = !this.showAllMonthlyBonificoBands;
  }

  private profileExemption(event: EventDetail): boolean {
    return (this.getRoleSetupForEvent(event)?.inpsExempt ?? this.profileSnapshot?.inpsExempt) === true;
  }

  private getRoleSetupForEvent(event: EventDetail): any {
    const roleSettings = this.profileSnapshot?.roleSettings || {};
    if (event.type === 'lesson') return roleSettings.teacher || null;
    if (event.type === 'dj_set') return roleSettings.dj || null;
    return roleSettings.musician || null;
  }

  private currentDraftUsesCooperativeProfile(): boolean {
    const event = this.events.find(e => e.id === this.draft.eventId);
    if (!event) return this.cooperativeProfileForConcerts;
    const roleSetup = this.getRoleSetupForEvent(event);
    const roleFiscalMode = `${roleSetup?.fiscalMode || ''}`.toLowerCase();
    if (!roleFiscalMode) return this.cooperativeProfileForConcerts;
    return roleFiscalMode === 'cooperativa' || roleFiscalMode === 'associazione';
  }

  private emptyDraft(): PaymentDraft {
    return {
      eventId: '', category: 'concerto', serviceTitle: '', serviceDate: '',
      agreedFee: 0, receivedAmount: 0,
      paymentType: 'saldo', paymentMethod: 'contanti', paymentMode: 'pattuito_extra',
      ivaPercent: 22, reimbursableExpenses: 0, includeExpensesInInvoice: false, enpalsExempt: false, groupInvoiceNote: '',
      componentCount: 1, outsideResidenceComune: false, notes: ''
    };
  }

  private emptyMiniTaxDraft(): MiniTaxDraft {
    return {
      gross: 0,
      fiscalMode: 'cooperativa',
      taxRegime: 'ordinario',
      irpefBracket: '23',
      substituteTaxPercent: 15,
      irapPercent: 3.9,
      inailPercent: 0,
      cooperativeFeePercent: 12,
      cooperativeTaxPercent: 9.19,
      componentCount: 1,
      outsideResidenceComune: false,
      enpalsExempt: false
    };
  }
}
