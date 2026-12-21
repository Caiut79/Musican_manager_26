export type BandMember = {
  name: string;
  instrument?: string;
};

/**
 * Stato di incasso del compenso di un evento:
 *  - 'da_incassare' → fattura/compenso predisposti ma denaro NON ancora arrivato
 *  - 'parziale'     → incassata solo una parte (acconto)
 *  - 'incassato'    → netto effettivamente arrivato sul conto / contanti in mano
 */
export type PaymentStatus = 'da_incassare' | 'parziale' | 'incassato';

export type EventDetail = {
  id: string;
  title: string;
  date: string;
  timeStart: string;
  timeEnd?: string;
  venue: string;
  address: string;
  type: 'concert' | 'lesson' | 'dj_set' | 'rehearsal' | 'other';
  band: BandMember[];
  grossFee: number;
  netFee: number;
  compensoType?: 'fuori_fattura' | 'in_fattura';
  // ── Tracciamento incasso compenso ──
  paymentStatus?: PaymentStatus;   // stato incasso (default deriva da compensoType)
  receivedAmount?: number;         // importo già incassato (utile per lo stato 'parziale')
  invoiceIssuedAt?: string | null; // data emissione fattura (ISO YYYY-MM-DD)
  collectedAt?: string | null;     // data incasso effettivo (ISO YYYY-MM-DD)
  notes?: string;
  status: 'confirmed' | 'pending' | 'cancelled';
  createdAt: string;
  updatedAt: string;
  googleEventId?: string;
  // Soft delete: se valorizzata l'evento è eliminato e nascosto dalle viste attive
  deletedAt?: string;
};
