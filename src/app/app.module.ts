import { NgModule } from '@angular/core';
import { BrowserModule } from '@angular/platform-browser';
import { RouterModule, Routes } from '@angular/router';
import { HttpClientModule } from '@angular/common/http';
import { LOCALE_ID } from '@angular/core';
import { registerLocaleData } from '@angular/common';
import localeIt from '@angular/common/locales/it';

import { AppComponent }     from './app.component';
import { SidebarComponent } from './shared/sidebar/sidebar.component';

registerLocaleData(localeIt);

// Rotte con lazy loading: ogni feature viene caricata on-demand con loadComponent
const routes: Routes = [
  { path: '',              redirectTo: 'register', pathMatch: 'full' },
  { path: 'register',     loadComponent: () => import('./features/register/register.component').then(m => m.RegisterComponent) },
  { path: 'p/:slug',      loadComponent: () => import('./features/public-profile/public-profile.component').then(m => m.PublicProfileComponent) },
  { path: 'book/:slug',   loadComponent: () => import('./features/booking-request/booking-request.component').then(m => m.BookingRequestComponent) },
  { path: 'calendar/:slug', loadComponent: () => import('./features/public-calendar/public-calendar.component').then(m => m.PublicCalendarComponent) },
  { path: 'confirm/:id',  loadComponent: () => import('./features/concert-confirmation/concert-confirmation.component').then(m => m.ConcertConfirmationComponent) },
  { path: 'school/:code', loadComponent: () => import('./features/school-portal/school-portal.component').then(m => m.SchoolPortalComponent) },
  { path: 'privacy-consent/:id', loadComponent: () => import('./features/privacy-consent/privacy-consent.component').then(m => m.PrivacyConsentComponent) },
  { path: 'dashboard',    loadComponent: () => import('./features/dashboard/dashboard.component').then(m => m.DashboardComponent) },
  { path: 'profile',      loadComponent: () => import('./features/musician-form/musician-form.component').then(m => m.MusicianFormComponent) },
  { path: 'vetrina',      loadComponent: () => import('./features/showcase/showcase.component').then(m => m.ShowcaseComponent) },
  { path: 'agenda',       loadComponent: () => import('./features/agenda/agenda.component').then(m => m.AgendaComponent) },
  { path: 'concerts',     loadComponent: () => import('./features/concerts/concerts.component').then(m => m.ConcertsComponent) },
  { path: 'teaching',     loadComponent: () => import('./features/teaching/teaching.component').then(m => m.TeachingComponent) },
  { path: 'reports',      loadComponent: () => import('./features/reports/reports.component').then(m => m.ReportsComponent) },
  { path: 'contacts',     loadComponent: () => import('./features/contacts/contacts.component').then(m => m.ContactsComponent) },
  { path: 'events',       loadComponent: () => import('./features/events/events.component').then(m => m.EventsComponent) },
  { path: 'expenses',     loadComponent: () => import('./features/expenses/expenses.component').then(m => m.ExpensesComponent) },
  { path: 'communication',loadComponent: () => import('./features/communication/communication.component').then(m => m.CommunicationComponent) },
  { path: 'archive',      loadComponent: () => import('./features/archive/archive.component').then(m => m.ArchiveComponent) },
  { path: 'history',      loadComponent: () => import('./features/history/history.component').then(m => m.HistoryComponent) },
  { path: 'accounting',   loadComponent: () => import('./features/accounting/accounting.component').then(m => m.AccountingComponent) },
  { path: 'fatturazione', loadComponent: () => import('./features/invoicing/invoicing.component').then(m => m.InvoicingComponent) },
  { path: 'contracts',    loadComponent: () => import('./features/contracts/contracts.component').then(m => m.ContractsComponent) },
  { path: 'contract/:id', loadComponent: () => import('./features/contract-view/contract-view.component').then(m => m.ContractViewComponent) },
  { path: '**',           redirectTo: 'dashboard' },
];

@NgModule({
  declarations: [
    AppComponent,
    SidebarComponent,
  ],
  imports: [
    BrowserModule,
    RouterModule.forRoot(routes),
    HttpClientModule,
  ],
  providers: [
    { provide: LOCALE_ID, useValue: 'it-IT' }
  ],
  bootstrap: [AppComponent]
})
export class AppModule {}
