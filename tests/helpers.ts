import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadObec, loadSpolecna } from '../scripts/build-data';
import { keStavu, type StavDat } from '../src/core/stav';
import { vychoziVstupy } from '../src/core/vstupy';
import type { MonitorObec, Vstupy } from '../src/core/types';

/** Aktuální data (data/) – pro testy, které nesmí záviset na konkrétních číslech. */
export const spolecnaPlna = loadSpolecna();
export const drinovPlne = loadObec('534773');

/**
 * Testy s konkrétními čísly Dřínova počítají ve stavu dat „listopad 2026“ (Monitor za říjen 2026,
 * zmrazený v tests/data). Pravidelná aktualizace dat (nové měsíce Monitoru, vyhlášky, predikce)
 * tak testy nerozbije a výsledky jsou stále srovnatelné s referenčním Excelem.
 */
export const STAV_TESTU: StavDat = { rok: 2026, mesic: 11 };
const monitorTestu: MonitorObec = JSON.parse(readFileSync(join(import.meta.dirname, 'data', 'monitor-00236802-2026-11.json'), 'utf8'));
// Jen verze predikcí MF známé při vytvoření testů (později zveřejněná verze s dřívějším datem by čísla změnila).
const PREDIKCE_TESTU = ['2024-08-29', '2025-04-17', '2025-08-28', '2026-01-16', '2026-04-09', '2026-08-21'];
const MAKRO_TESTU = ['2024-08-29', '2025-04-10', '2025-08-21', '2026-01-16', '2026-04-09', '2026-08-20', '2026-11-06'];
const spolecnaZmrazena = {
  ...spolecnaPlna,
  // Plná predikce bez sloučení s pozdějšími verzemi (loadSpolecna je slučuje k dnešku).
  makro: JSON.parse(readFileSync(join(import.meta.dirname, '..', 'data', 'mf-makro.json'), 'utf8')),
  predikceVerze: spolecnaPlna.predikceVerze?.filter((x) => PREDIKCE_TESTU.includes(x.datum)),
  makroVerze: spolecnaPlna.makroVerze?.filter((x) => MAKRO_TESTU.includes(x.datum)),
};
export const { sp: spolecna, obec: drinov } = keStavu(spolecnaZmrazena, { ...drinovPlne, monitor: monitorTestu }, STAV_TESTU);

/** Vstupy odpovídající referenčnímu Excelu (Vstupy!C16:C22, G29:K29). */
export function excelVstupy(over: Partial<Vstupy> = {}): Vstupy {
  return {
    ...vychoziVstupy(drinov),
    horizont: 2030,
    scenar: 'MF',
    kalibrace: true,
    detiMS: 15,
    zaciZS: 0,
    // Excel zadává „domy zdaněné poprvé“ 2027–2030: 0/2/5/6 = dokončené 2026–2029.
    domyDokoncene: { 2026: 0, 2027: 2, 2028: 5, 2029: 6 },
    obyvatelNaDum: 3,
    prepocetSumyZaku: false,
    ...over,
  };
}

/** Skutečnost sdílených daní tak, jak je v Excelu (Overeni!C4:F4, celé Kč). */
export const EXCEL_SKUTECNOST = { 2022: 7187897, 2023: 8410271, 2024: 8512533, 2025: 8759226 };
