/**
 * Modello e utility condivise per i contratti.
 *
 * Nota: questa logica era duplicata tra la pagina "Contratti"
 * (contracts.component.ts) e la vista pubblica "contract/:id"
 * (contract-view.component.ts). È stata centralizzata qui per evitare
 * disallineamenti, ad esempio nel testo delle clausole o nel CSS del PDF.
 */

export type ContractType = 'musicista' | 'dj' | 'insegnante';
export type ContractStatus = 'draft' | 'sent' | 'signed' | 'archived';

export type Contract = {
  id: string;
  contractType: ContractType;
  customerName: string;
  customerEmail: string;
  customerPhone: string;
  responsibleName?: string;
  eventTitle: string;
  eventDate: string;
  eventLocation: string;
  agreedFee: number;
  notes: string;
  contractText: string;
  signatureData: string | null;
  signedAt: string | null;
  createdAt: string;
  uniqueLink: string;
  status: ContractStatus;
  musicianName: string;
  musicianCode: string;
  djCode: string;
  workerType: string;
  taxRegime: string;
};

/**
 * Esegue l'escape dei caratteri HTML.
 * Necessario perché i dati del contratto (nome cliente, note, testo clausole...)
 * vengono interpolati in una stringa HTML inserita nel DOM: senza escape
 * un valore contenente markup verrebbe interpretato come HTML (HTML injection).
 */
export function escapeContractHtml(value: unknown): string {
  return `${value ?? ''}`
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** Formatta una data ISO (YYYY-MM-DD) nel formato lungo italiano. */
export function formatContractDate(dateStr: string): string {
  if (!dateStr) return '—';
  return new Date(dateStr + 'T00:00:00').toLocaleDateString('it-IT', { day: '2-digit', month: 'long', year: 'numeric' });
}

/** Clausola contrattuale di default in base al tipo di contratto. */
export function defaultContractClause(type: ContractType | string): string {
  if (type === 'dj') {
    return `Il prestatore DJ si impegna a fornire agibilità INPS (Gestione Spettacolo) prima della data dell'evento. In assenza di agibilità valida il contratto è nullo. Il compenso sarà corrisposto secondo le modalità concordate. Entrambe le parti si rispettano le condizioni indicate e si impegnano alla discrezione reciproca.`;
  }
  if (type === 'insegnante') {
    return `Il docente si impegna a fornire l'attività di insegnamento secondo il programma concordato con il cliente. Il compenso sarà corrisposto secondo le modalità indicate. Entrambe le parti si impegnano al rispetto delle condizioni contrattuali.`;
  }
  return `Il presente contratto disciplina la prestazione musicale indicata. Il compenso sarà corrisposto secondo le modalità concordate tra le parti. Entrambe le parti si impegnano al rispetto delle condizioni indicate e alla discrezione reciproca.`;
}

/**
 * Genera il markup del corpo del contratto (senza CSS né wrapper <html>).
 * Tutti i campi di testo libero sono passati attraverso escapeContractHtml.
 */
export function buildContractPdfBody(c: Contract): string {
  const typeLabel: Record<string, string> = { musicista: 'Prestazione musicale', dj: 'Prestazione DJ', insegnante: 'Attività di insegnamento' };
  const today = new Date().toLocaleDateString('it-IT', { day: '2-digit', month: 'long', year: 'numeric' });
  const eventDate = formatContractDate(c.eventDate);
  const clauseText = escapeContractHtml(c.contractText || defaultContractClause(c.contractType)).replace(/\n/g, '<br>');

  const musicianName = escapeContractHtml(c.musicianName);
  const musicianCode = escapeContractHtml(c.musicianCode);
  const djCode = escapeContractHtml(c.djCode);
  const customerName = escapeContractHtml(c.customerName);
  const customerEmail = escapeContractHtml(c.customerEmail);
  const customerPhone = escapeContractHtml(c.customerPhone);
  const eventTitle = escapeContractHtml(c.eventTitle);
  const eventLocation = escapeContractHtml(c.eventLocation || '—');
  const notes = escapeContractHtml(c.notes);
  const responsibleName = `${c.responsibleName || c.customerName || 'Responsabile non specificato'}`.trim();

  const sigHtml = c.signatureData
    ? `<div class="sig-grid">
          <div class="sig-block">
            <div class="sig-label">Firma responsabile · ${escapeContractHtml(responsibleName)}</div>
            <div class="sig-line"><img src="${escapeContractHtml(c.signatureData)}" style="max-height:56px;max-width:220px;" /></div>
          </div>
        </div>`
    : `<div class="sig-grid">
          <div class="sig-block"><div class="sig-line"></div><div class="sig-label">Firma responsabile · ${escapeContractHtml(responsibleName)}</div></div>
        </div>`;

  return `<div class="pdf-shell">
  <div class="pdf-header">
    <div class="brand">Music Manager</div>
    <div class="chip">${escapeContractHtml(typeLabel[c.contractType] || 'Contratto')}</div>
  </div>
  <h1>Contratto professionale</h1>
  <div class="subtitle">Generato il ${today} · Codice ${escapeContractHtml(c.id.substring(0, 8).toUpperCase())}</div>

  <section class="panel">
    <h2>Parti coinvolte</h2>
    <table class="meta-table">
      <tr><td>Prestatore</td><td>${musicianName}${musicianCode ? ' · Cod. ' + musicianCode : ''}${djCode ? ' · DJ Cod. ' + djCode : ''}</td></tr>
      <tr><td>Cliente</td><td>${customerName}${customerEmail ? ' · ' + customerEmail : ''}${customerPhone ? ' · ' + customerPhone : ''}</td></tr>
      <tr><td>Responsabile firmatario</td><td>${escapeContractHtml(responsibleName)}</td></tr>
    </table>
  </section>

  <section class="panel">
    <h2>Dettagli evento</h2>
    <table class="meta-table">
      <tr><td>Evento</td><td>${eventTitle}</td></tr>
      <tr><td>Data</td><td>${eventDate}</td></tr>
      <tr><td>Location</td><td>${eventLocation}</td></tr>
      <tr><td>Compenso</td><td>€ ${(c.agreedFee || 0).toLocaleString('it-IT', { minimumFractionDigits: 0 })} + IVA</td></tr>
      ${notes ? `<tr><td>Note</td><td>${notes}</td></tr>` : ''}
    </table>
  </section>

  <section class="panel">
    <h2>Clausole contrattuali</h2>
    <div class="clause-box">${clauseText}</div>
  </section>

  <section class="panel signature-section">
    <h2>Firma</h2>
    ${sigHtml}
  </section>

  <div class="footer">Documento generato da Music Manager · Le parti dichiarano di aver letto e accettato le condizioni.</div>
</div>`;
}

/** CSS del documento di stampa del contratto. */
export function contractPdfCss(): string {
  return `@import url('https://fonts.googleapis.com/css2?family=Manrope:wght@400;500;600;700;800&display=swap');
*{margin:0;padding:0;box-sizing:border-box}
body{font-family:Manrope,Arial,sans-serif;background:#f5f3ff;color:#0f172a;padding:28px}
.pdf-shell{max-width:820px;margin:0 auto;background:#fff;border:1px solid #e9d5ff;border-radius:14px;padding:26px 28px}
.pdf-header{display:flex;justify-content:space-between;align-items:center;margin-bottom:12px}
.brand{font-weight:800;color:#5b21b6;font-size:18px;letter-spacing:.02em}
.chip{background:#ede9fe;color:#6d28d9;border:1px solid #ddd6fe;border-radius:999px;padding:4px 10px;font-size:11px;font-weight:600}
h1{font-size:22px;color:#1f1147;margin-bottom:4px}
.subtitle{color:#64748b;font-size:12px;margin-bottom:16px}
.panel{border:1px solid #e2e8f0;border-radius:10px;padding:12px 14px;margin-bottom:12px}
h2{font-size:12px;text-transform:uppercase;color:#5b21b6;letter-spacing:.08em;margin-bottom:8px}
.meta-table{width:100%;border-collapse:collapse}
.meta-table td{padding:6px 0;border-bottom:1px dashed #e2e8f0;font-size:12px;vertical-align:top}
.meta-table tr:last-child td{border-bottom:none}
.meta-table td:first-child{width:34%;color:#64748b}
.meta-table td:last-child{font-weight:600;color:#0f172a}
.clause-box{background:#faf5ff;border:1px solid #ddd6fe;border-radius:8px;padding:10px 12px;font-size:11px;line-height:1.7}
.signature-section{margin-top:2px}
.sig-grid{display:flex;gap:24px;margin-top:8px}
.sig-block{flex:1}
.sig-line{border-top:1px solid #a78bfa;height:58px;margin-top:34px}
.sig-label{font-size:10px;color:#6b7280;margin-top:4px}
.footer{margin-top:8px;padding-top:10px;border-top:1px solid #e2e8f0;font-size:10px;color:#64748b;text-align:center}
@media print{body{padding:10px;background:#fff}.pdf-shell{border:none;border-radius:0;padding:0}}`;
}

/** Legge i contratti da localStorage tollerando dati corrotti. */
export function readStoredContracts(): Contract[] {
  const raw = localStorage.getItem('mm_contracts');
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as Contract[]) : [];
  } catch {
    return [];
  }
}
