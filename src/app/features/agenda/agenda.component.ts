import { Component, OnDestroy, OnInit } from '@angular/core';
import { FormBuilder, Validators, FormGroup, FormArray } from '@angular/forms';
import { Subject } from 'rxjs';
import { takeUntil } from 'rxjs/operators';
import { SupabaseService } from '../../core/supabase.service';
import { EventDetail, BandMember } from '../../models/event-detail';
import { readEventsWithBackfill, persistEventsWithSync, readEventsForDisplay } from '../../core/local-storage.service';
import { GoogleCalendarService } from '../../core/google-calendar.service';

// Helper parsing JSON sicuro da localStorage (pattern condiviso)
function safeParse<T = any>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try { return JSON.parse(raw) as T; }
  catch { return fallback; }
}

type EventItem = { id: string; title: string; date: string; timeStart: string; type: 'lesson' | 'concert' | 'dj_set' | 'rehearsal' | 'other'; counterpart: string };
type EventKind = 'lesson' | 'concert' | 'dj_set';

@Component({
  selector: 'app-agenda',
  templateUrl: './agenda.component.html',
  styleUrls: ['./agenda.component.scss']
})
export class AgendaComponent implements OnInit, OnDestroy {
  events: EventItem[] = [];
  fullEvents: EventDetail[] = [];
  formError = '';
  gcalQuickMsg = '';

  // Stato modale dettaglio evento (CRUD)
  showEventDetail = false;
  selectedEventId: string | null = null;
  selectedEventFull: EventDetail | null = null;
  editMode = false;
  detailForm!: FormGroup;

  // Pulisci sottoscrizioni a eventi GCal quando la view viene distrutta.
  private readonly _destroy$ = new Subject<void>();

  // Ruoli attivi del profilo (da mm_profile_snapshot)
  isMusicianProfile = true;
  isTeacherProfile = false;
  isDjProfile = false;

  // Stato connessione Google Calendar (snapshot leggibile dal template)
  gcalState: 'not_configured' | 'disconnected' | 'connecting' | 'connected' | 'expired' | 'error' = 'disconnected';

  // Tipi evento disponibili in base ai ruoli selezionati
  availableTypes: EventKind[] = [];
  defaultType: EventKind = 'concert';

  form = this.fb.group({
    title: ['', Validators.required],
    date: ['', Validators.required],
    timeStart: ['', Validators.required],
    type: ['concert' as EventKind, Validators.required]
  });

  lessonColor = localStorage.getItem('lessonColor') || '#2e7d32';
  concertColor = localStorage.getItem('concertColor') || '#1565c0';
  djColor = localStorage.getItem('djColor') || '#8b5cf6';

  constructor(
    private fb: FormBuilder,
    private supabase: SupabaseService,
    private gcal: GoogleCalendarService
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
      status:       ['pending'],
      notes:        [''],
      band:         this.fb.array([]),
    });
  }

  ngOnInit(): void {
    // Stato connessione GCal (snapshot iniziale, rilegto ad ogni render click)
    this.gcalState = this.gcal.connectionStateSnapshot;

    // Quando GCal importa eventi remoti → ricarica lista + calendario in memoria
    this.gcal.eventsChanged$.pipe(takeUntil(this._destroy$)).subscribe(() => {
      this._reloadEventsFromStorage();
    });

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
    // Fallback: se nessun ruolo è attivo, mantieni almeno concert per sicurezza
    this.availableTypes = avail.length > 0 ? avail : ['concert'];
    this.defaultType = this.availableTypes[0];

    // Imposta il valore di default del select sul primo tipo disponibile
    const currentType = this.form.get('type')?.value;
    if (!currentType || !this.availableTypes.includes(currentType as EventKind)) {
      this.form.get('type')?.setValue(this.defaultType);
    }

    // Filtra gli eventi salvati mostrando solo quelli appartenenti ai ruoli attivi
    const allEvents: EventDetail[] = readEventsForDisplay();
    this.fullEvents = allEvents;
    const acceptedTypes = new Set<string>(this.availableTypes);
    this.events = allEvents
      .filter(event => acceptedTypes.has(event.type as string))
      .map(event => ({
        id: event.id,
        title: event.title,
        date: event.date,
        timeStart: `${event.timeStart || ''}`,
        type: event.type as EventItem['type'],
        counterpart: this.resolveCounterpart(event)
      } as EventItem))
      .sort((a, b) => b.date.localeCompare(a.date));
  }

  async add(): Promise<void> {
    if (this.form.invalid) return;
    const v = this.form.value;
    this.formError = '';
    if (this.hasScheduleConflict(v.date || '', v.timeStart || '')) {
      this.formError = 'Slot già occupato in agenda: cambia orario';
      return;
    }
    const created: EventItem = { id: crypto.randomUUID(), title: v.title ?? '', date: v.date ?? '', timeStart: v.timeStart ?? '', type: (v.type ?? 'other') as EventItem['type'], counterpart: '' };
    this.events = [created, ...this.events].sort((a, b) => b.date.localeCompare(a.date));
    const mmEvents: EventDetail[] = readEventsWithBackfill();
    mmEvents.unshift({
      id: created.id,
      title: created.title,
      date: created.date,
      timeStart: created.timeStart,
      venue: '',
      address: '',
      type: created.type,
      band: [],
      grossFee: 0,
      netFee: 0,
      status: 'pending',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    });
    persistEventsWithSync(mmEvents);
    const musicianId = localStorage.getItem('musicianId');
    if (musicianId) {
      try {
        await this.supabase.addEvent(musicianId, created.title, created.date, created.type as 'lesson' | 'concert' | 'dj_set');
      } catch {
      }
    }
    this.form.reset({ type: this.defaultType });
  }

  eventColor(type: EventItem['type']): string {
    if (type === 'lesson') return this.lessonColor;
    if (type === 'dj_set') return this.djColor;
    return this.concertColor;
  }

  eventTypeLabel(type: EventItem['type']): string {
    if (type === 'lesson') return 'Lezione';
    if (type === 'dj_set') return 'DJ Set';
    return 'Concerto';
  }

  private resolveCounterpart(event: EventDetail): string {
    if (event.type === 'concert' || event.type === 'dj_set') {
      const bandNames = Array.isArray(event.band) ? event.band.map(x => `${x?.name || ''}`.trim()).filter(Boolean) : [];
      if (bandNames.length) return bandNames.join(', ');
      const venue = `${event.venue || ''}`.trim();
      return venue;
    }
    const venue = `${event.venue || ''}`.trim();
    if (venue) return venue;
    const fromTitle = `${event.title || ''}`.match(/con\s+(.+)$/i);
    return fromTitle?.[1]?.trim() || '';
  }

  private hasScheduleConflict(date: string, timeStart: string): boolean {
    if (!date || !timeStart) return false;
    const allEvents: EventDetail[] = readEventsWithBackfill();
    return allEvents.some(event => {
      if (event.status === 'cancelled') return false;
      return event.date === date && `${event.timeStart || ''}` === timeStart;
    });
  }

  /** Sync manuale rapido da Google Calendar (header pulsante) */
  async quickSyncGcal(): Promise<void> {
    this.gcalQuickMsg = '';
    if (this.gcalState !== 'connected') {
      this.gcalQuickMsg = 'Connetti Google Calendar dal Profilo per sincronizzare';
      return;
    }
    try {
      this.gcalQuickMsg = 'Sincronizzazione in corso…';
      const report = await this.gcal.importGoogleEvents();
      if (report) {
        const msg = [
          report.imported ? `${report.imported} nuovi` : null,
          report.updated ? `${report.updated} aggiornati` : null,
          report.skipped ? `${report.skipped} invariati` : null,
          report.conflicts ? `${report.conflicts} conflitti` : null
        ].filter(Boolean).join(' · ');
        this.gcalQuickMsg = msg ? `Sync completato: ${msg}` : 'Sync completato, nessuna modifica';
        // Ricarica lista eventi nella pagina
        this._reloadEventsFromStorage();
      } else {
        this.gcalQuickMsg = 'Nessun report restituito';
      }
    } catch (err) {
      console.error('Agenda quickSyncGcal fallito:', err);
      this.gcalQuickMsg = 'Errore durante la sincronizzazione (vedi console)';
    }
  }

  /** Ricarica la lista eventi visualizzata dopo una sync */
  private _reloadEventsFromStorage(): void {
    const allEvents: EventDetail[] = readEventsForDisplay();
    this.fullEvents = allEvents;
    const acceptedTypes = new Set<string>(this.availableTypes);
    this.events = allEvents
      .filter(event => acceptedTypes.has(event.type as string) || event.type === 'other')
      .map(event => ({
        id: event.id,
        title: event.title,
        date: event.date,
        timeStart: `${event.timeStart || ''}`,
        type: (event.type === 'other' ? 'concert' : event.type) as EventItem['type'],
        counterpart: this.resolveCounterpart(event)
      } as EventItem))
      .sort((a, b) => b.date.localeCompare(a.date));
  }

  // ════════════════════════════════════════════════ DETTAGLIO / MODIFICA EVENTO (MODALE)

  /** Apre il modale con i dettagli di un evento cliccato nella lista */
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
      status:       found.status || 'pending',
      notes:        found.notes || '',
    });

    this.showEventDetail = true;
  }

  /** Chiude il modale dettaglio e pulisce lo stato */
  closeEventDetail(): void {
    this.showEventDetail = false;
    this.selectedEventId = null;
    this.selectedEventFull = null;
    this.editMode = false;
    this.detailForm.reset({ type: 'concert', status: 'pending', grossFee: 0, netFee: 0, compensoType: 'fuori_fattura' });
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

  /** Salva le modifiche dell'evento (update persistente in localStorage) */
  saveDetail(): void {
    if (this.detailForm.invalid) { this.detailForm.markAllAsTouched(); return; }
    if (!this.selectedEventId) return;

    const v = this.detailForm.value;
    const all: EventDetail[] = readEventsWithBackfill();
    const idx = all.findIndex(e => e.id === this.selectedEventId);
    if (idx === -1) return;

    const now = new Date().toISOString();
    const updatedBand: BandMember[] = (v.band as BandMember[] || []).filter(m => m && `${m.name || ''}`.trim());
    all[idx] = {
      ...all[idx],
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

  /** Elimina definitivamente l'evento dal modale dettaglio */
  deleteDetailEvent(): void {
    if (!this.selectedEventId) return;
    const ok = window.confirm('Eliminare definitivamente questo evento?');
    if (!ok) return;

    const all: EventDetail[] = readEventsWithBackfill();
    const filtered = all.filter(e => e.id !== this.selectedEventId);
    persistEventsWithSync(filtered);

    // Mantieni sincronizzato anche mm_concerts (come già fa EventsComponent)
    const concerts = JSON.parse(localStorage.getItem('mm_concerts') || '[]');
    if (Array.isArray(concerts)) {
      const nextConcerts = concerts.filter((c: any) => `${c?.id || ''}` !== `${this.selectedEventId || ''}`);
      localStorage.setItem('mm_concerts', JSON.stringify(nextConcerts));
    }

    void this.syncSupabaseAfterChange();
    this._reloadEventsFromStorage();
    this.closeEventDetail();
  }

  /** Label tipo evento da usare nel modale dettaglio */
  detailTypeLabel(type: string | undefined): string {
    const t = `${type || ''}`;
    if (t === 'lesson') return 'Lezione';
    if (t === 'dj_set') return 'DJ Set';
    if (t === 'concert') return 'Concerto';
    if (t === 'rehearsal') return 'Prova';
    if (t === 'other') return 'Altro';
    return t || '—';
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
    return ct === 'fuori_fattura' ? '💵 Fuori fattura' : '🧾 In fattura';
  }

  /** Formatta data in italiano per il modale dettaglio */
  detailFormatDate(dateStr: string | undefined): string {
    if (!dateStr) return '—';
    return new Date(dateStr + 'T00:00:00').toLocaleDateString('it-IT', {
      weekday: 'long', day: 'numeric', month: 'long', year: 'numeric'
    });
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
