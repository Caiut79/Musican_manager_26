import { Component, OnInit } from '@angular/core';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { CommonModule } from '@angular/common';
import { SocialProfiles } from '../../models/musician';

/** Helper per parsing JSON sicuro da localStorage. */
function safeParse<T = any>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try { return JSON.parse(raw) as T; }
  catch { return fallback; }
}

/** Ruolo mostrato come chip nella scheda pubblica. */
type RoleChip = { id: string; label: string; icon: string };

/**
 * Pagina PUBBLICA del profilo musicista (vetrina condivisibile).
 *
 * Legge i dati dal browser locale (versione senza backend): funziona aprendo
 * il link dallo stesso device/browser. Non espone alcun dato economico —
 * solo presentazione, repertorio e contatti per essere contattato.
 */
@Component({
  selector: 'app-public-profile',
  standalone: true,
  imports: [CommonModule, RouterLink],
  templateUrl: './public-profile.component.html',
  styleUrls: ['./public-profile.component.scss']
})
export class PublicProfileComponent implements OnInit {
  musicianSlug = '';
  musicianName = 'Musicista';
  homeBase = '';
  instrument = '';
  level = '';
  bio = '';
  roles: RoleChip[] = [];
  musicStyles: string[] = [];
  djStyles: string[] = [];
  social: SocialProfiles = {};

  constructor(private route: ActivatedRoute) {}

  ngOnInit(): void {
    this.musicianSlug = this.route.snapshot.paramMap.get('slug') || '';

    const profile = safeParse<any>(localStorage.getItem('mm_profile_snapshot'), {});
    const firstName = `${profile?.firstName || localStorage.getItem('mm_firstName') || ''}`.trim();
    const lastName = `${profile?.lastName || localStorage.getItem('mm_lastName') || ''}`.trim();
    this.musicianName = `${firstName} ${lastName}`.trim() || 'Musicista';

    this.homeBase = `${profile?.homeBase || localStorage.getItem('mm_homeBase') || ''}`.trim();
    this.instrument = `${profile?.instrument || ''}`.trim();
    this.level = `${profile?.level || ''}`.trim();
    this.social = { ...(profile?.social || {}) };

    this.roles = this.buildRoles(profile);
    this.bio = this.pickBio(profile);
    this.musicStyles = this.pickStyles(profile?.stylesPlayed, profile?.searchableStyles);
    this.djStyles = this.pickStyles(profile?.djStylesPlayed, profile?.djSearchableStyles);
  }

  /** Ruoli attivi dedotti dal profilo. */
  private buildRoles(profile: Record<string, any>): RoleChip[] {
    const roles: RoleChip[] = [];
    if (profile?.['isMusician'] !== false) roles.push({ id: 'musician', label: 'Musicista', icon: 'ti-music' });
    if (profile?.['isDj'] === true)        roles.push({ id: 'dj',       label: 'DJ',        icon: 'ti-disc' });
    if (profile?.['isTeacher'] === true)   roles.push({ id: 'teacher',  label: 'Insegnante', icon: 'ti-school' });
    return roles;
  }

  /** Bio di presentazione dalla prima impostazione ruolo disponibile. */
  private pickBio(profile: Record<string, any>): string {
    const settings = profile?.['roleSettings'] || {};
    for (const role of ['musician', 'dj', 'teacher'] as const) {
      const value = `${settings?.[role]?.profileBio || ''}`.trim();
      if (value) return value;
    }
    return '';
  }

  /** Unisce e deduplica le liste di stili. */
  private pickStyles(primary?: string[], secondary?: string[]): string[] {
    const merged = [...(primary || []), ...(secondary || [])]
      .map(s => `${s || ''}`.trim())
      .filter(Boolean);
    return Array.from(new Set(merged));
  }

  /** Iniziali per l'avatar pubblico. */
  get initials(): string {
    const parts = this.musicianName.split(/\s+/).filter(Boolean);
    return parts.slice(0, 2).map(p => p.charAt(0).toUpperCase()).join('') || 'MM';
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
}
