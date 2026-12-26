import { Component, Input, OnDestroy } from '@angular/core';
import { FormGroup } from '@angular/forms';
import { SharedModule } from './shared.module';
import { searchItalianPlaces } from '../core/italian-place-search';

@Component({
  standalone: true,
  selector: 'app-event-place-field',
  imports: [SharedModule],
  template: `
    <label [formGroup]="group">Paese o indirizzo
      <input type="text" formControlName="address" placeholder="Es. Mestre, Venezia"
             (input)="clear()" (keydown.enter)="$event.preventDefault(); search()">
    </label>
    <button type="button" (click)="search()">Cerca località</button>
    <small aria-live="polite">{{ message }}</small>
    <button type="button" *ngFor="let place of places" (click)="select(place)">{{ place }}</button>
  `,
  styles: [`
    :host, label { display:grid; gap:6px; min-width:0; align-content:start; }
    label { font-size:11px; font-weight:700; text-transform:uppercase; color:var(--text-muted); }
    input, button { min-width:0; padding:8px 10px; border:1px solid var(--border); border-radius:9px; font:inherit; font-size:13px; color:var(--text); }
    input { background:var(--input-bg); font-weight:500; }
    button { justify-self:start; background:var(--surface); cursor:pointer; max-width:100%; text-align:start; }
    :is(input,button):focus-visible { outline:2px solid var(--clr-primary); }
    small { color:var(--text-muted); } small:empty { display:none; }
  `]
})
export class EventPlaceFieldComponent implements OnDestroy {
  @Input({ required: true }) group!: FormGroup;
  places: string[] = [];
  message = '';
  private request?: AbortController;

  clear(): void {
    this.request?.abort();
    this.places = [];
    this.message = '';
  }

  async search(): Promise<void> {
    this.clear();
    const query = String(this.group.get('address')?.value || '').trim();
    if (!query) { this.message = 'Inserisci un paese, una frazione o una via.'; return; }
    const request = this.request = new AbortController();
    this.message = 'Ricerca località in corso…';
    try {
      const places = await searchItalianPlaces(query, request.signal);
      if (request.signal.aborted) return;
      this.places = places;
      this.message = places.length ? 'Seleziona la località corretta:' : 'Nessun risultato. Prova ad aggiungere la provincia oppure salva il testo inserito.';
    } catch {
      if (!request.signal.aborted) this.message = 'Ricerca non disponibile. Puoi salvare il testo inserito.';
    }
  }

  select(place: string): void {
    this.clear();
    this.group.get('address')?.setValue(place);
    this.message = 'Località selezionata.';
  }

  ngOnDestroy(): void { this.request?.abort(); }
}
