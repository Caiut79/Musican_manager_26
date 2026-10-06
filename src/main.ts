import { platformBrowserDynamic } from '@angular/platform-browser-dynamic';
import { AppModule } from './app/app.module';

const installRandomUuidFallback = (): void => {
  const globalCrypto = (globalThis as any).crypto;
  if (globalCrypto?.randomUUID) return;

  const createUuid = (): string => {
    const bytes = new Uint8Array(16);
    if (globalCrypto?.getRandomValues) {
      globalCrypto.getRandomValues(bytes);
    } else {
      for (let i = 0; i < bytes.length; i++) {
        bytes[i] = Math.floor(Math.random() * 256);
      }
    }

    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;

    const hex = Array.from(bytes, value => value.toString(16).padStart(2, '0'));
    return `${hex.slice(0, 4).join('')}-${hex.slice(4, 6).join('')}-${hex.slice(6, 8).join('')}-${hex.slice(8, 10).join('')}-${hex.slice(10, 16).join('')}`;
  };

  if (globalCrypto) {
    globalCrypto.randomUUID = createUuid;
    return;
  }

  (globalThis as any).crypto = {
    randomUUID: createUuid,
    getRandomValues<T extends ArrayBufferView>(array: T): T {
      const bytes = new Uint8Array(array.buffer, array.byteOffset, array.byteLength);
      for (let i = 0; i < bytes.length; i++) {
        bytes[i] = Math.floor(Math.random() * 256);
      }
      return array;
    }
  };
};

installRandomUuidFallback();

const installSafeTrimGlobal = (): void => {
  const origTrim = String.prototype.trim as () => string;
  const origTrimStart = (String.prototype as any).trimStart?.bind(String.prototype) as () => string;
  const origTrimEnd = (String.prototype as any).trimEnd?.bind(String.prototype) as () => string;

  const safeCoerce = (v: unknown): string => {
    if (typeof v === 'string') return v;
    if (v == null) return '';
    try { return String(v); } catch { return ''; }
  };

  String.prototype.trim = function safeTrim(): string {
    try { return origTrim.call(safeCoerce(this)); }
    catch { return ''; }
  };

  if (origTrimStart) {
    (String.prototype as any).trimStart = function safeTrimStart(): string {
      try { return origTrimStart.call(safeCoerce(this)); }
      catch { return ''; }
    };
  }
  if (origTrimEnd) {
    (String.prototype as any).trimEnd = function safeTrimEnd(): string {
      try { return origTrimEnd.call(safeCoerce(this)); }
      catch { return ''; }
    };
  }
};

installSafeTrimGlobal();

platformBrowserDynamic()
  .bootstrapModule(AppModule)
  .catch((err: unknown) => console.error(err));
