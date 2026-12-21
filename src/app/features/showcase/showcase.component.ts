import { Component, OnInit } from '@angular/core';
import { SharedModule } from '../../shared/shared.module';
import { SocialProfiles } from '../../models/musician';

/** Helper per parsing JSON sicuro da localStorage. */
function safeParse<T = any>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try { return JSON.parse(raw) as T; }
  catch { return fallback; }
}

/** Ruolo attivo mostrato come chip nella vetrina. */
type RoleChip = {
  id: 'musician' | 'dj' | 'teacher';
  label: string;
  icon: string;
};

/** Singolo requisito della checklist di completezza profilo. */
type ChecklistItem = {
  id: string;
  label: string;
  hint: string;
  done: boolean;
};

/**
 * Sezione interna "La mia vetrina".
 *
 * Mostra all'utente come appare il proprio profilo pubblico, fornisce il link
 * da condividere (con QR e pulsanti social) e un cruscotto di completezza che
 * guida al riempimento dei dati. Nessun dato economico viene mai esposto qui.
 */
@Component({
  selector: 'app-showcase',
  standalone: true,
  imports: [SharedModule],
  templateUrl: './showcase.component.html',
  styleUrls: ['./showcase.component.scss']
})
export class ShowcaseComponent implements OnInit {
  musicianName = '';
  slug = '';
  homeBase = '';
  instrument = '';
  level = '';
  code = '';
  phone = '';
  bio = '';
  roles: RoleChip[] = [];
  musicStyles: string[] = [];
  djStyles: string[] = [];
  social: SocialProfiles = {};

  checklist: ChecklistItem[] = [];
  completeness = 0;
  missingCount = 0;

  publicLink = '';
  calendarLink = '';
  bookingLink = '';
  qrUrl = '';

  /** Chiave dell'ultimo elemento copiato, per il feedback "Copiato!". */
  copiedKey = '';

  ngOnInit(): void {
    const profile = safeParse<any>(localStorage.getItem('mm_profile_snapshot'), {});
    const storedSocial = safeParse<any>(localStorage.getItem('mm_settings'), {});

    const firstName = `${profile?.firstName || localStorage.getItem('mm_firstName') || ''}`.trim();
    const lastName = `${profile?.lastName || localStorage.getItem('mm_lastName') || ''}`.trim();
    this.musicianName = `${firstName} ${lastName}`.trim() || 'Musicista';
    this.slug = this.slugify(`${firstName}-${lastName}`);

    this.homeBase = `${profile?.homeBase || localStorage.getItem('mm_homeBase') || ''}`.trim();
    this.instrument = `${profile?.instrument || ''}`.trim();
    this.level = `${profile?.level || ''}`.trim();
    this.code = `${profile?.code || profile?.djCode || localStorage.getItem('mm_affiliation_code') || ''}`.trim();
    this.phone = `${profile?.phone || localStorage.getItem('mm_phone') || ''}`.trim();
    this.social = { ...(storedSocial?.social || {}), ...(profile?.social || {}) };

    this.roles = this.buildRoles(profile);
    this.bio = this.pickBio(profile);
    this.musicStyles = this.pickStyles(profile?.stylesPlayed, profile?.searchableStyles);
    this.djStyles = this.pickStyles(profile?.djStylesPlayed, profile?.djSearchableStyles);

    this.buildLinks();
    this.buildChecklist();

    // Anteprima sul pubblico: il QR usa i colori sobri del tema chiaro per restare leggibile.
    this.qrUrl = `https://api.qrserver.com/v1/create-qr-code/?size=240x240&margin=10&data=${encodeURIComponent(this.publicLink)}`;
  }

  /** Ruoli attivi dedotti dal profilo (musicista attivo salvo disattivazione esplicita). */
  private buildRoles(profile: Record<string, any>): RoleChip[] {
    const roles: RoleChip[] = [];
    if (profile?.['isMusician'] !== false) roles.push({ id: 'musician', label: 'Musicista', icon: 'ti-music' });
    if (profile?.['isDj'] === true)        roles.push({ id: 'dj',       label: 'DJ',        icon: 'ti-disc' });
    if (profile?.['isTeacher'] === true)   roles.push({ id: 'teacher',  label: 'Insegnante', icon: 'ti-school' });
    return roles;
  }

  /** Bio di presentazione: usa la prima disponibile tra i ruoli attivi. */
  private pickBio(profile: Record<string, any>): string {
    const settings = profile?.['roleSettings'] || {};
    const order: Array<'musician' | 'dj' | 'teacher'> = ['musician', 'dj', 'teacher'];
    for (const role of order) {
      const value = `${settings?.[role]?.profileBio || ''}`.trim();
      if (value) return value;
    }
    return '';
  }

  /** Unisce due liste di stili rimuovendo i duplicati vuoti. */
  private pickStyles(primary?: string[], secondary?: string[]): string[] {
    const merged = [...(primary || []), ...(secondary || [])]
      .map(s => `${s || ''}`.trim())
      .filter(Boolean);
    return Array.from(new Set(merged));
  }

  /** Costruisce i link pubblici condivisibili a partire dallo slug. */
  private buildLinks(): void {
    const origin = window.location.origin;
    const slugPart = this.slug || 'nome-cognome';
    this.publicLink = `${origin}/p/${slugPart}`;
    this.calendarLink = `${origin}/calendar/${slugPart}`;
    this.bookingLink = `${origin}/book/${slugPart}`;
  }

  /** Calcola la checklist di completezza e la percentuale complessiva. */
  private buildChecklist(): void {
    const hasSocial = Object.values(this.social || {}).some(v => `${v || ''}`.trim().length > 0);
    this.checklist = [
      { id: 'name',     label: 'Nome e cognome',  hint: 'Serve per generare il link pubblico', done: this.musicianName !== 'Musicista' && !!this.slug },
      { id: 'role',     label: 'Almeno un ruolo', hint: 'Musicista, DJ o insegnante',          done: this.roles.length > 0 },
      { id: 'base',     label: 'Città base',      hint: 'La zona da cui ti sposti',            done: !!this.homeBase },
      { id: 'bio',      label: 'Bio di presentazione', hint: 'Raccontati in poche righe',      done: !!this.bio },
      { id: 'tails',    label: 'Strumento o stili', hint: 'Repertorio con cui ti presenti',    done: !!this.instrument || this.musicStyles.length > 0 || this.djStyles.length > 0 },
      { id: 'contact',  label: 'Un contatto',     hint: 'Email o telefono raggiungibile',      done: !!this.phone },
      { id: 'social',   label: 'Almeno un social', hint: 'Instagram, YouTube, sito…',          done: hasSocial },
    ];
    const done = this.checklist.filter(i => i.done).length;
    this.completeness = Math.round((done / this.checklist.length) * 100);
    this.missingCount = this.checklist.length - done;
  }

  /** True quando tutti i requisiti della checklist sono soddisfatti. */
  get isComplete(): boolean { return this.missingCount === 0; }

  /** Iniziali mostrate nell'avatar dell'anteprima. */
  get initials(): string {
    const parts = this.musicianName.split(/\s+/).filter(Boolean);
    return parts.slice(0, 2).map(p => p.charAt(0).toUpperCase()).join('') || 'MM';
  }

  /** True se almeno un profilo social è compilato. */
  get hasSocial(): boolean {
    return Object.values(this.social || {}).some(v => `${v || ''}`.trim().length > 0);
  }

  /** Elenco dei social compilati, pronto per il rendering. */
  get socialLinks(): Array<{ id: string; label: string; icon: string; url: string }> {
    const s = this.social || {};
    const entries: Array<{ id: string; label: string; icon: string; url: string }> = [];
    const push = (id: string, label: string, icon: string, raw?: string, prefix = 'https://') => {
      const value = `${raw || ''}`.trim();
      if (!value) return;
      const url = /^https?:\/\//i.test(value) ? value : `${prefix}${value.replace(/^@/, '')}`;
      entries.push({ id, label, icon, url });
    };
    push('instagram', 'Instagram', 'ti-brand-instagram', s.instagram, 'https://instagram.com/');
    push('facebook', 'Facebook', 'ti-brand-facebook', s.facebook, 'https://facebook.com/');
    push('youtube', 'YouTube', 'ti-brand-youtube', s.youtube, 'https://youtube.com/');
    push('tiktok', 'TikTok', 'ti-brand-tiktok', s.tiktok, 'https://tiktok.com/@');
    push('website', 'Sito', 'ti-world', s.website);
    return entries;
  }

  /** Messaggio sintetico sullo stato della vetrina. */
  get statusLabel(): string {
    if (this.isComplete) return 'Vetrina completa: sei pronto a farti trovare';
    if (this.completeness >= 60) return `Quasi pronto — mancano ${this.missingCount} dettagli`;
    return `Vetrina da completare — mancano ${this.missingCount} dettagli`;
  }

  /** Apre la pagina pubblica in una nuova scheda. */
  openPreview(): void {
    window.open(this.publicLink, '_blank', 'noopener');
  }

  /** Copia un link negli appunti con feedback temporaneo. */
  copyLink(link: string, key: string): void {
    this.copiedKey = key;
    setTimeout(() => { if (this.copiedKey === key) this.copiedKey = ''; }, 2200);
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(link).catch(() => {});
    }
  }

  /** Condivisione nativa (Web Share API) con fallback alla copia del link. */
  async shareNative(): Promise<void> {
    const shareData = {
      title: `${this.musicianName} — Musican Manager`,
      text: `Guarda il profilo di ${this.musicianName} e richiedi una serata.`,
      url: this.publicLink
    };
    if (navigator.share) {
      try { await navigator.share(shareData); return; }
      catch { /* annullato dall'utente: si prosegue con la copia */ }
    }
    this.copyLink(this.publicLink, 'native');
  }

  /** Apre WhatsApp con un messaggio precompilato verso la vetrina. */
  shareWhatsApp(): void {
    const text = encodeURIComponent(`Ciao! Ti condivido la mia vetrina: ${this.publicLink}`);
    window.open(`https://wa.me/?text=${text}`, '_blank', 'noopener');
  }

  /** Costruisce lo slug pubblico normalizzato (stessa regola del resto dell'app). */
  private slugify(value: string): string {
    return `${value || ''}`
      .trim()
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '');
  }
}
