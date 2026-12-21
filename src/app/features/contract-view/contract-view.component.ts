import { Component, OnInit, ViewChild, ElementRef } from '@angular/core';
import { SharedModule } from '../../shared/shared.module';
import { ActivatedRoute } from '@angular/router';
import { EventDetail } from '../../models/event-detail';
import { readEventsWithBackfill, persistEventsWithSync } from '../../core/local-storage.service';
import {
  Contract,
  buildContractPdfBody,
  contractPdfCss,
  escapeContractHtml,
  readStoredContracts
} from '../../models/contract';

// Helper per parsing JSON sicuro da localStorage
function safeParse<T = any>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try { return JSON.parse(raw) as T; }
  catch { return fallback; }
}

@Component({
  selector: 'app-contract-view',
  standalone: true,
  imports: [SharedModule],
  templateUrl: './contract-view.component.html',
  styleUrls: ['./contract-view.component.scss']
})
export class ContractViewComponent implements OnInit {
  contract: Contract | null = null;
  notFound = false;
  alreadySigned = false;
  signSuccess = false;
  private _sigCanvas?: ElementRef<HTMLCanvasElement>;
  private _sigCtx?: CanvasRenderingContext2D;
  private _signing = false;

  @ViewChild('sigCanvas')
  set sigCanvas(el: ElementRef<HTMLCanvasElement> | undefined) {
    this._sigCanvas = el;
    if (el) {
      setTimeout(() => this.initSignatureCanvas(el.nativeElement), 50);
    }
  }

  constructor(private route: ActivatedRoute) {}

  ngOnInit(): void {
    const id = this.route.snapshot.paramMap.get('id');
    if (!id) { this.notFound = true; return; }
    const contracts: Contract[] = readStoredContracts();
    this.contract = contracts.find(c => c.id === id) || null;
    if (!this.contract) { this.notFound = true; return; }
    if (this.contract.status === 'signed') {
      this.alreadySigned = true;
      this.upsertAgendaEventFromContract(this.contract);
    }
  }

  private initSignatureCanvas(canvas: HTMLCanvasElement) {
    this._sigCtx = canvas.getContext('2d') ?? undefined;
    if (!this._sigCtx) return;
    const ctx = this._sigCtx;
    ctx.lineWidth = 2;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = '#1e1b4b';
    this.drawSignatureLine(canvas);
    if (this.contract?.signatureData) {
      const img = new Image();
      img.onload = () => ctx.drawImage(img, 0, 0);
      img.src = this.contract?.signatureData ?? null;
    }
  }

  private drawSignatureLine(canvas: HTMLCanvasElement) {
    if (!this._sigCtx) return;
    const ctx = this._sigCtx;
    ctx.save();
    ctx.strokeStyle = '#d1d5db';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(24, canvas.height - 22);
    ctx.lineTo(canvas.width - 24, canvas.height - 22);
    ctx.stroke();
    ctx.restore();
  }

  private pos(canvas: HTMLCanvasElement, cX: number, cY: number) {
    const r = canvas.getBoundingClientRect();
    return { x: cX - r.left, y: cY - r.top };
  }

  onSigMouseDown(e: MouseEvent) {
    if (!this._sigCtx || !this._sigCanvas) return;
    this._signing = true;
    const p = this.pos(this._sigCanvas.nativeElement, e.clientX, e.clientY);
    this._sigCtx.beginPath();
    this._sigCtx.moveTo(p.x, p.y);
  }

  onSigMouseMove(e: MouseEvent) {
    if (!this._signing || !this._sigCtx || !this._sigCanvas) return;
    const p = this.pos(this._sigCanvas.nativeElement, e.clientX, e.clientY);
    this._sigCtx.lineTo(p.x, p.y);
    this._sigCtx.stroke();
  }

  onSigMouseUp() { this._signing = false; }

  onSigTouchStart(e: TouchEvent) {
    e.preventDefault();
    if (!this._sigCtx || !this._sigCanvas) return;
    this._signing = true;
    const t = e.touches[0];
    const p = this.pos(this._sigCanvas.nativeElement, t.clientX, t.clientY);
    this._sigCtx.beginPath();
    this._sigCtx.moveTo(p.x, p.y);
  }

  onSigTouchMove(e: TouchEvent) {
    e.preventDefault();
    if (!this._signing || !this._sigCtx || !this._sigCanvas) return;
    const t = e.touches[0];
    const p = this.pos(this._sigCanvas.nativeElement, t.clientX, t.clientY);
    this._sigCtx.lineTo(p.x, p.y);
    this._sigCtx.stroke();
  }

  onSigTouchEnd() { this._signing = false; }

  clearSignature() {
    if (!this._sigCtx || !this._sigCanvas) return;
    const c = this._sigCanvas.nativeElement;
    this._sigCtx.clearRect(0, 0, c.width, c.height);
    this.drawSignatureLine(c);
  }

  signContract() {
    if (!this._sigCanvas || !this.contract) return;
    const sigData = this._sigCanvas.nativeElement.toDataURL('image/png');
    const contracts: Contract[] = readStoredContracts();
    const idx = contracts.findIndex(c => c.id === this.contract?.id);
    if (idx < 0) return;
    contracts[idx].signatureData = sigData;
    contracts[idx].signedAt = new Date().toISOString();
    contracts[idx].status = 'signed';
    localStorage.setItem('mm_contracts', JSON.stringify(contracts));
    this.upsertAgendaEventFromContract(contracts[idx]);
    this.contract = { ...contracts[idx] };
    this.signSuccess = true;
  }

  private upsertAgendaEventFromContract(contract: Contract): void {
    const events: EventDetail[] = readEventsWithBackfill();
    const marker = `contract:${contract.id}`;
    const existing = events.find(event => `${event.notes || ''}`.includes(marker));
    if (existing) {
      if (existing.status !== 'pending' && !this.hasAnyPayment(existing.id)) {
        existing.status = 'pending';
        persistEventsWithSync(events);
      }
      return;
    }

    const eventType: EventDetail['type'] = contract.contractType === 'insegnante'
      ? 'lesson'
      : (contract.contractType === 'dj' ? 'dj_set' : 'concert');
    const fallbackTitle = contract.contractType === 'insegnante'
      ? 'Lezione da contratto'
      : (contract.contractType === 'dj' ? 'DJ Set da contratto' : 'Concerto da contratto');
    const now = new Date().toISOString();

    const newEvent: EventDetail = {
      id: crypto.randomUUID(),
      title: contract.eventTitle || fallbackTitle,
      date: contract.eventDate || new Date().toISOString().slice(0, 10),
      timeStart: '',
      timeEnd: '',
      venue: contract.eventLocation || '',
      address: contract.eventLocation || '',
      type: eventType,
      band: [],
      grossFee: Number(contract.agreedFee || 0),
      netFee: Number(contract.agreedFee || 0),
      compensoType: 'in_fattura',
      notes: `${contract.notes ? contract.notes + ' · ' : ''}${marker}`,
      status: 'pending',
      createdAt: now,
      updatedAt: now,
    };

    events.push(newEvent);
    persistEventsWithSync(events);
  }

  private hasAnyPayment(eventId: string): boolean {
    const payments = safeParse<{ eventId?: string }[]>(localStorage.getItem('mm_service_payments'), []);
    return payments.some(payment => payment.eventId === eventId);
  }

  formatDate(dateStr: string): string {
    if (!dateStr) return '—';
    return new Date(dateStr + 'T00:00:00').toLocaleDateString('it-IT', { day: '2-digit', month: 'long', year: 'numeric' });
  }

  contractTypeLabel(): string {
    const map: Record<string, string> = { musicista: 'Musicista', dj: 'DJ', insegnante: 'Insegnante' };
    return this.contract ? (map[this.contract.contractType] || this.contract.contractType) : '';
  }

  downloadPdf(): void {
    if (!this.contract) return;
    const c = this.contract;
    const body = buildContractPdfBody(c);
    const win = window.open('', '_blank');
    if (!win) return;
    win.document.title = `Contratto ${escapeContractHtml(c.eventTitle)}`;
    win.document.head.innerHTML = `<meta charset="utf-8"><style>${contractPdfCss()}</style>`;
    win.document.body.innerHTML = body;
    setTimeout(() => win.print(), 250);
  }
}
