import { Component, OnInit } from '@angular/core';
import { SharedModule } from '../../shared/shared.module';
import { FormBuilder, Validators } from '@angular/forms';
import {
  Contract,
  ContractStatus,
  ContractType,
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
  selector: 'app-contracts',
  standalone: true,
  imports: [SharedModule],
  templateUrl: './contracts.component.html',
  styleUrls: ['./contracts.component.scss']
})
export class ContractsComponent implements OnInit {
  contracts: Contract[] = [];
  activeTab: ContractType = 'musicista';
  showCreateForm = false;
  searchQuery = '';
  copiedId: string | null = null;

  form = this.fb.group({
    contractType: ['musicista' as ContractType, Validators.required],
    customerName: ['', Validators.required],
    customerEmail: ['', [Validators.required, Validators.email]],
    customerPhone: [''],
    responsibleName: ['', Validators.required],
    eventTitle: ['', Validators.required],
    eventDate: ['', Validators.required],
    eventLocation: [''],
    agreedFee: [0, [Validators.required, Validators.min(0)]],
    notes: [''],
    contractText: ['']
  });

  contractTypes: { value: ContractType; label: string; icon: string }[] = [
    { value: 'musicista', label: 'Musicista', icon: '🎵' },
    { value: 'dj', label: 'DJ', icon: '🎧' },
    { value: 'insegnante', label: 'Insegnante', icon: '🎓' }
  ];

  statusLabels: Record<ContractStatus, string> = {
    draft: 'Bozza',
    sent: 'Inviato',
    signed: 'Firmato',
    archived: 'Archiviato'
  };

  statusIcons: Record<ContractStatus, string> = {
    draft: '📝',
    sent: '📧',
    signed: '✅',
    archived: '📁'
  };

  constructor(private fb: FormBuilder) {}

  ngOnInit(): void {
    this.loadContracts();
    this.form.patchValue({ contractType: this.activeTab });
  }

  private loadContracts(): void {
    this.contracts = readStoredContracts();
  }

  private persistContracts(): void {
    localStorage.setItem('mm_contracts', JSON.stringify(this.contracts));
  }

  get musicianName(): string {
    return `${localStorage.getItem('mm_firstName') || ''} ${localStorage.getItem('mm_lastName') || ''}`.trim() || 'Musicista';
  }

  get musicianCode(): string {
    return localStorage.getItem('mm_musician_role_code') || localStorage.getItem('mm_affiliation_code') || localStorage.getItem('musicianCode') || '';
  }

  get djCode(): string {
    return localStorage.getItem('mm_dj_code') || '';
  }

  get workerType(): string {
    const profile = safeParse<any>(localStorage.getItem('mm_profile_snapshot'), {});
    return profile.workerType || '';
  }

  get taxRegime(): string {
    const profile = safeParse<any>(localStorage.getItem('mm_profile_snapshot'), {});
    return profile.taxRegime || 'ordinario';
  }

  get filteredContracts(): Contract[] {
    let list = this.contracts.filter(c => c.contractType === this.activeTab);
    if (this.searchQuery.trim()) {
      const q = this.searchQuery.toLowerCase();
      list = list.filter(c =>
        c.customerName.toLowerCase().includes(q) ||
        c.eventTitle.toLowerCase().includes(q) ||
        c.eventLocation.toLowerCase().includes(q)
      );
    }
    return [...list].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  setActiveTab(tab: ContractType): void {
    this.activeTab = tab;
    this.form.patchValue({ contractType: tab });
    this.showCreateForm = false;
  }

  openCreateForm(): void {
    this.form.patchValue({ contractType: this.activeTab });
    this.showCreateForm = true;
  }

  closeCreateForm(): void {
    this.showCreateForm = false;
    this.form.reset({ contractType: this.activeTab, agreedFee: 0, responsibleName: '' });
  }

  createContract(): void {
    if (this.form.invalid) { this.form.markAllAsTouched(); return; }
    const v = this.form.value;
    const id = crypto.randomUUID();
    const contract: Contract = {
      id,
      contractType: v.contractType as ContractType,
      customerName: v.customerName ?? '',
      customerEmail: v.customerEmail ?? '',
      customerPhone: v.customerPhone || '',
      responsibleName: v.responsibleName || v.customerName || '',
      eventTitle: v.eventTitle ?? '',
      eventDate: v.eventDate ?? '',
      eventLocation: v.eventLocation || '',
      agreedFee: Number(v.agreedFee) || 0,
      notes: v.notes || '',
      contractText: v.contractText || '',
      signatureData: null,
      signedAt: null,
      createdAt: new Date().toISOString(),
      uniqueLink: `${window.location.origin}/contract/${id}`,
      status: 'draft',
      musicianName: this.musicianName,
      musicianCode: this.musicianCode,
      djCode: this.djCode,
      workerType: this.workerType,
      taxRegime: this.taxRegime
    };
    this.contracts.unshift(contract);
    this.persistContracts();
    this.closeCreateForm();
  }

  deleteContract(id: string): void {
    this.contracts = this.contracts.filter(c => c.id !== id);
    this.persistContracts();
  }

  copyLink(id: string): void {
    const contract = this.contracts.find(c => c.id === id);
    if (!contract) return;
    navigator.clipboard.writeText(contract.uniqueLink).then(() => {
      this.copiedId = id;
      setTimeout(() => this.copiedId = null, 1800);
    }).catch(err => {
      console.warn('[Contracts] copia link contratto fallita:', err);
    });
  }

  sendContract(id: string): void {
    const contract = this.contracts.find(c => c.id === id);
    if (!contract) return;
    contract.status = 'sent';
    this.persistContracts();
  }

  archiveContract(id: string): void {
    const contract = this.contracts.find(c => c.id === id);
    if (!contract) return;
    contract.status = 'archived';
    this.persistContracts();
  }

  viewContract(id: string): void {
    // Allineato alla route reale definita in app.module.ts ("contract/:id").
    window.open(`/contract/${id}`, '_blank');
  }

  formatDate(dateStr: string): string {
    if (!dateStr) return '—';
    return new Date(dateStr + 'T00:00:00').toLocaleDateString('it-IT', { day: '2-digit', month: 'short', year: 'numeric' });
  }

  isInvalid(name: string): boolean {
    const c = this.form.get(name);
    return !!(c?.invalid && c?.touched);
  }

  contractTypeLabel(type: ContractType): string {
    return this.contractTypes.find(t => t.value === type)?.label || type;
  }

  contractIcon(type: ContractType): string {
    return this.contractTypes.find(t => t.value === type)?.icon || '📄';
  }

  totalDrafts(): number { return this.contracts.filter(c => c.status === 'draft').length; }
  totalSent(): number { return this.contracts.filter(c => c.status === 'sent').length; }
  totalSigned(): number { return this.contracts.filter(c => c.status === 'signed').length; }
  totalArchived(): number { return this.contracts.filter(c => c.status === 'archived').length; }

  downloadContractPdf(id: string): void {
    const c = this.contracts.find(x => x.id === id);
    if (!c) return;
    const body = buildContractPdfBody(c);
    const win = window.open('', '_blank');
    if (!win) return;
    win.document.title = `Contratto ${escapeContractHtml(c.eventTitle)}`;
    win.document.head.innerHTML = `<meta charset="utf-8"><style>${contractPdfCss()}</style>`;
    win.document.body.innerHTML = body;
    setTimeout(() => { win.print(); }, 250);
  }
}
