import { Component, OnInit } from '@angular/core';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { CommonModule } from '@angular/common';
import { readEventsForDisplay } from '../../core/local-storage.service';

/** Singolo evento mostrato nel calendario pubblico (senza dati economici). */
type PublicEvent = {
  id: string;
  title: string;
  date: string;
  dayLabel: string;
  timeLabel: string;
  venue: string;
  typeLabel: string;
  typeKey: string;
};

/** Gruppo di eventi raggruppati per mese. */
type PublicMonthGroup = {
  key: string;
  label: string;
  events: PublicEvent[];
};

/**
 * Pagina PUBBLICA di condivisione del calendario (sola lettura).
 * Legge gli eventi CONFERMATI dal browser locale (versione semplice):
 * funziona aprendo il link dallo stesso device/browser, senza backend.
 * Non mostra alcun dato economico: solo disponibilità + pulsante di richiesta.
 */
@Component({
  selector: 'app-public-calendar',
  standalone: true,
  imports: [CommonModule, RouterLink],
  templateUrl: './public-calendar.component.html',
  styleUrls: ['./public-calendar.component.scss']
})
export class PublicCalendarComponent implements OnInit {
  musicianSlug = '';
  musicianName = 'Musicista';
  monthGroups: PublicMonthGroup[] = [];
  totalEvents = 0;

  constructor(private route: ActivatedRoute) {}

  ngOnInit(): void {
    this.musicianSlug = this.route.snapshot.paramMap.get('slug') || '';
    const firstName = localStorage.getItem('mm_firstName') || '';
    const lastName = localStorage.getItem('mm_lastName') || '';
    this.musicianName = `${firstName} ${lastName}`.trim() || 'Musicista';
    this.loadEvents();
  }

  /** Legge gli eventi confermati da oggi in poi e li raggruppa per mese. */
  private loadEvents(): void {
    const todayIso = this.toIsoDate(new Date());
    let events: any[] = [];
    try {
      events = readEventsForDisplay() || [];
    } catch {
      events = [];
    }

    const publicEvents: PublicEvent[] = events
      .filter((e: any) => e && `${e.status || ''}` === 'confirmed')
      .filter((e: any) => !!e.date && e.date >= todayIso)
      .sort((a: any, b: any) => `${a.date}${a.timeStart || ''}`.localeCompare(`${b.date}${b.timeStart || ''}`))
      .map((e: any) => ({
        id: `${e.id || ''}`,
        title: `${e.title || 'Evento'}`,
        date: `${e.date}`,
        dayLabel: this.formatDayLabel(`${e.date}`),
        timeLabel: this.formatTimeRange(e.timeStart, e.timeEnd),
        venue: `${e.venue || ''}`.trim(),
        typeLabel: this.typeLabel(`${e.type || ''}`),
        typeKey: `${e.type || 'other'}`,
      }));

    this.totalEvents = publicEvents.length;
    this.monthGroups = this.groupByMonth(publicEvents);
  }

  private groupByMonth(events: PublicEvent[]): PublicMonthGroup[] {
    const map = new Map<string, PublicMonthGroup>();
    for (const ev of events) {
      const key = ev.date.slice(0, 7); // YYYY-MM
      if (!map.has(key)) {
        map.set(key, { key, label: this.formatMonthLabel(ev.date), events: [] });
      }
      map.get(key)!.events.push(ev);
    }
    return Array.from(map.values());
  }

  private toIsoDate(d: Date): string {
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }

  private formatDayLabel(iso: string): string {
    const parts = iso.split('-').map(Number);
    if (parts.length !== 3 || parts.some(n => Number.isNaN(n))) return iso;
    const d = new Date(parts[0], parts[1] - 1, parts[2]);
    return new Intl.DateTimeFormat('it-IT', { weekday: 'long', day: 'numeric', month: 'long' }).format(d);
  }

  private formatMonthLabel(iso: string): string {
    const parts = iso.split('-').map(Number);
    if (parts.length < 2 || Number.isNaN(parts[0]) || Number.isNaN(parts[1])) return iso;
    const d = new Date(parts[0], parts[1] - 1, 1);
    const label = new Intl.DateTimeFormat('it-IT', { month: 'long', year: 'numeric' }).format(d);
    return label.charAt(0).toUpperCase() + label.slice(1);
  }

  private formatTimeRange(start?: string, end?: string): string {
    const s = `${start || ''}`.trim();
    const e = `${end || ''}`.trim();
    if (s && e) return `${s} – ${e}`;
    if (s) return `dalle ${s}`;
    return '';
  }

  private typeLabel(type: string): string {
    switch (type) {
      case 'concert': return 'Concerto';
      case 'lesson': return 'Lezione';
      case 'dj_set': return 'DJ set';
      case 'rehearsal': return 'Prova';
      default: return 'Evento';
    }
  }
}
