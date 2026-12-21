import { Component, Input, Output, EventEmitter, HostListener, OnDestroy } from '@angular/core';
import { ThemeService, Theme } from '../../services/theme.service';

// Helper per parsing JSON sicuro da localStorage
function safeParse<T = any>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try { return JSON.parse(raw) as T; }
  catch { return fallback; }
}

export type NavItem = {
  label: string;
  icon: string;
  route: string;
};

/** Gruppo di voci di menu con etichetta di sezione (per orientarsi a colpo d'occhio). */
export type NavGroup = {
  id: string;
  label: string;
  items: NavItem[];
};

@Component({
  selector: 'app-sidebar',
  templateUrl: './sidebar.component.html',
  styleUrls: ['./sidebar.component.scss']
})
export class SidebarComponent implements OnDestroy {
  @Input() collapsed = false;
  @Input() mobileOpen = false;
  @Input() badgeCounts: Record<string, number> = {};
  @Output() sidebarToggle = new EventEmitter<void>();
  @Output() sidebarClose = new EventEmitter<void>();
  @Output() logoutClick = new EventEmitter<void>();

  /** Navigazione raggruppata per contesto d'uso.
   *  Viene calcolata una sola volta (e al cambio di profilo) invece che ad
   *  ogni ciclo di change detection: evita letture ripetute da localStorage. */
  navGroups: NavGroup[] = [];

  private readonly baseGroups: NavGroup[] = [
    {
      id: 'panoramica', label: 'Panoramica',
      items: [
        { label: 'Dashboard', icon: 'ti-layout-dashboard', route: '/dashboard' },
        { label: 'Agenda',    icon: 'ti-calendar',         route: '/agenda' },
        { label: 'Report',    icon: 'ti-chart-bar',        route: '/reports' },
      ],
    },
    {
      id: 'lavoro', label: 'Lavoro',
      items: [
        { label: 'Concerti',      icon: 'ti-music',          route: '/concerts' },
        { label: 'Insegnamento',  icon: 'ti-school',         route: '/teaching' },
        { label: 'Comunicazione', icon: 'ti-message-circle', route: '/communication' },
        { label: 'Rubrica',       icon: 'ti-address-book',   route: '/contacts' },
      ],
    },
    {
      id: 'denaro', label: 'Denaro',
      items: [
        { label: 'Contabilità',       icon: 'ti-briefcase', route: '/accounting' },
        { label: 'Fatturazione',      icon: 'ti-receipt',   route: '/fatturazione' },
        { label: 'Itinerari & Spese', icon: 'ti-map-pin',   route: '/expenses' },
        { label: 'Contratti',         icon: 'ti-file-text', route: '/contracts' },
      ],
    },
    {
      id: 'archivio', label: 'Archivio',
      items: [
        { label: 'Storico',  icon: 'ti-clock',   route: '/history' },
        { label: 'Archivio', icon: 'ti-archive', route: '/archive' },
      ],
    },
    {
      id: 'account', label: 'Account',
      items: [
        { label: 'La mia vetrina', icon: 'ti-sparkles',    route: '/vetrina' },
        { label: 'Profilo',        icon: 'ti-user-circle', route: '/profile' },
      ],
    },
  ];

  constructor(public themeService: ThemeService) {
    this.refreshNav();
    window.addEventListener('storage', this.onStorageChange);
  }

  ngOnDestroy(): void {
    window.removeEventListener('storage', this.onStorageChange);
  }

  @HostListener('document:keydown.escape')
  onEscape(): void {
    if (this.mobileOpen) this.sidebarClose.emit();
  }

  get currentTheme(): Theme { return this.themeService.theme; }

  setTheme(t: Theme): void { this.themeService.apply(t); }

  trackByRoute = (_i: number, item: NavItem) => item.route;
  trackByGroup = (_i: number, group: NavGroup) => group.id;

  private onStorageChange = (e: StorageEvent): void => {
    if (e.key === 'mm_profile_snapshot') this.refreshNav();
  };

  /** Filtra le voci in base al profilo (es. Insegnamento solo se docente). */
  private refreshNav(): void {
    const profile = safeParse<any>(localStorage.getItem('mm_profile_snapshot'), {});
    const isTeacher = profile?.isTeacher === true;
    this.navGroups = this.baseGroups
      .map(g => ({ ...g, items: g.items.filter(i => i.route !== '/teaching' || isTeacher) }))
      .filter(g => g.items.length > 0);
  }
}
