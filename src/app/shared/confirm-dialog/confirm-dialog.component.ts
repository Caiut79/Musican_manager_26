import { Component, EventEmitter, Input, Output } from '@angular/core';
import { CommonModule } from '@angular/common';

/**
 * Modale di conferma riutilizzabile.
 * Stile coerente in tutta l'app (stessa struttura della conferma della Rubrica).
 * Il contenuto del messaggio può contenere markup semplice (es. <strong>).
 */
@Component({
  selector: 'app-confirm-dialog',
  standalone: true,
  imports: [CommonModule],
  templateUrl: './confirm-dialog.component.html',
  styleUrls: ['./confirm-dialog.component.scss']
})
export class ConfirmDialogComponent {
  @Input() open = false;
  @Input() title = 'Conferma';
  // Testo principale (può contenere markup semplice)
  @Input() message = '';
  // Nota aggiuntiva facoltativa mostrata sotto il messaggio
  @Input() hint = '';
  @Input() confirmLabel = 'Conferma';
  @Input() cancelLabel = 'Annulla';
  // Se true il pulsante di conferma è rosso (azione distruttiva)
  @Input() danger = true;

  @Output() confirmed = new EventEmitter<void>();
  @Output() cancelled = new EventEmitter<void>();
}
