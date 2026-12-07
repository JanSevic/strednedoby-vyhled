// Predikce MF z podkladů pro Výbor pro rozpočtové prognózy (PDF, vycházejí několikrát ročně):
//  - daňová („Tabulka II Příjmy“): celostátní DPH, DPFO, DPPO v hotovostní metodice → data/mf-predikce-verze.json,
//    nejnovější verze se propíše do data/mf-predikce.json,
//  - makroekonomická („Tabulka I Makro“): inflace a růst mezd → data/mf-makro-verze.json.
// Výhled k dřívějšímu datu (paměť) použije verzi, která tehdy byla zveřejněná.
//
//   npm run data:predikce                     – hledá nové tabulky po dnech za posledních 45 dní
//   npm run data:predikce -- 2025-08-28 ...   – zkusí zadaná data
//
// Vyžaduje pdftotext (poppler-utils).
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const URL0 = 'https://mf.gov.cz/assets/attachments';
const DANE = { soubor: 'data/mf-predikce-verze.json', nazvy: ['VRP-Tabulka-II-Prijmy', 'VRP-Tabulka-Prijmy'] };
const MAKRO = { soubor: 'data/mf-makro-verze.json', nazvy: ['VRP-Tabulka-I-Makro', 'VRP-Tabulka-makro', 'Tabulka-makro'] };
const AKTUALNI = 'data/mf-predikce.json';

export interface VerzeDani { datum: string; url: string; roky: Record<string, { dph: number; dpfo: number; dppo: number }> }
/** Mzdy = růst objemu mezd a platů / růst zaměstnanosti (VRP tabulka průměrnou mzdu neuvádí). */
export interface VerzeMakro { datum: string; url: string; nazev?: string; cpi: Record<string, number>; mzdy: Record<string, number> }
interface Soubor<T> { popis: string; verze: T[] }

const czNum = (s: string) => Number(s.replace(/\s/g, '').replace(',', '.'));
const CISLO = /-?\d{1,3}(?: \d{3})*,\d/g;

function tabulka(text: string) {
  const radky = text.split('\n');
  const hlavicka = radky.find((r) => /Jednotka/.test(r) && /20\d\d/.test(r));
  if (!hlavicka) throw new Error('Záhlaví tabulky (Jednotka, roky) nenalezeno');
  const roky = [...hlavicka.matchAll(/\b(20\d\d)\b/g)].map((m) => Number(m[1]));
  const hodnoty = (r: string, za: RegExp) => {
    const cisla = [...r.split(za)[1].matchAll(CISLO)].map((m) => czNum(m[0]));
    if (cisla.length !== roky.length) throw new Error(`Řádek „${r.trim().slice(0, 40)}…“: ${cisla.length} hodnot, ${roky.length} let`);
    return cisla;
  };
  return { radky, roky, hodnoty };
}

/** Řádky „hotovostní“ pod DPFO, DPPO (bez DPPO obcí a krajů, vč. daně z neočekávaných zisků) a DPH. */
export function parsujDane(text: string): VerzeDani['roky'] {
  const { radky, roky, hodnoty } = tabulka(text);
  const hotovost = (re: RegExp) => {
    const i = radky.findIndex((r) => re.test(r));
    if (i < 0) throw new Error(`Řádek ${re} nenalezen`);
    const r = radky.slice(i, i + 3).find((x) => /hotovostní/.test(x));
    if (!r) throw new Error(`Hotovostní řádek pro ${re} nenalezen`);
    return hodnoty(r, /mld\. Kč/);
  };
  const dpfo = hotovost(/^Daň z příjmu fyzických osob/);
  const dppo = hotovost(/^Daň z příjmu právnických osob/);
  const dph = hotovost(/^Daň z přidané hodnoty/);
  const out: VerzeDani['roky'] = {};
  roky.forEach((y, i) => (out[y] = { dph: dph[i], dpfo: dpfo[i], dppo: dppo[i] }));
  return out;
}

/** Datum uzávěrky datových zdrojů predikce (ISO), pokud ho tabulka uvádí. */
export function uzaverkaMakro(text: string): string | null {
  const m = /uzávěrky datových zdrojů predikce:\s*(\d{1,2})\.\s*(\d{1,2})\.\s*(\d{4})/.exec(text);
  return m ? `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}` : null;
}

export function parsujMakro(text: string): Pick<VerzeMakro, 'cpi' | 'mzdy'> {
  const { radky, roky, hodnoty } = tabulka(text);
  const zmena = (re: RegExp) => {
    const r = radky.find((x) => re.test(x) && /změna v %/.test(x));
    if (!r) throw new Error(`Řádek ${re} (změna v %) nenalezen`);
    return hodnoty(r, /změna v %/).map((x) => x / 100);
  };
  const cpi = zmena(/^Index spotřebitelských cen/);
  const objem = zmena(/^Objem mezd a platů/);
  const zam = zmena(/^Zaměstnanost/);
  const out: Pick<VerzeMakro, 'cpi' | 'mzdy'> = { cpi: {}, mzdy: {} };
  roky.forEach((y, i) => {
    out.cpi[y] = Math.round(cpi[i] * 10000) / 10000;
    out.mzdy[y] = Math.round(((1 + objem[i]) / (1 + zam[i]) - 1) * 10000) / 10000;
  });
  return out;
}

async function pdf(datum: string, nazvy: string[]): Promise<{ url: string; text: string } | null> {
  const dir = join('.tmp', 'predikce');
  mkdirSync(dir, { recursive: true });
  for (const n of nazvy) {
    const url = `${URL0}/${datum}_${n}.pdf`;
    const f = join(dir, `${datum}_${n}.pdf`);
    if (!existsSync(f)) {
      // Chyba sítě nebo serveru ukončí běh (nesmí se tvářit jako „tabulka nevyšla“); 404 = není.
      // Šetrně: jeden požadavek najednou s pauzou (stejně jako scripts/http.ts).
      await new Promise((ok) => setTimeout(ok, Number(process.env.FETCH_DELAY_MS ?? 700)));
      const r = await fetch(url, { signal: AbortSignal.timeout(120_000), headers: { 'User-Agent': 'strednedoby-vyhled (open-source data job)' } });
      if (r.status === 404) continue;
      if (!r.ok) throw new Error(`HTTP ${r.status} ${url}`);
      if (!/pdf/.test(r.headers.get('content-type') ?? '')) continue;
      writeFileSync(f, Buffer.from(await r.arrayBuffer()));
    }
    return { url, text: execFileSync('pdftotext', ['-layout', f, '-'], { encoding: 'utf8' }) };
  }
  return null;
}

/** JSON s vnitřními objekty (bez vnoření) na jednom řádku – čitelné rozdíly v gitu. */
const kompaktni = (x: unknown) =>
  JSON.stringify(x, null, 2).replace(/\{\n\s+([^{}\[\]]*?)\n\s+\}/g, (_, t: string) => `{ ${t.replace(/,\n\s+/g, ', ')} }`) + '\n';

const dalsiDen = (d: string) => new Date(Date.parse(d) + 864e5).toISOString().slice(0, 10);

function nacti<T>(soubor: string, popis: string): Soubor<T> {
  return existsSync(soubor) ? JSON.parse(readFileSync(soubor, 'utf8')) : { popis, verze: [] };
}

async function main() {
  const dane = nacti<VerzeDani>(DANE.soubor, 'Verze predikce celostátních daní MF (hotovostní metodika, mld. Kč) podle data zveřejnění. Výhled k dřívějšímu datu použije poslední verzi zveřejněnou do toho data.');
  const makro = nacti<VerzeMakro>(MAKRO.soubor, 'Verze makroekonomické predikce MF (podklad pro Výbor pro rozpočtové prognózy): inflace (CPI) a růst průměrné mzdy odvozený jako růst objemu mezd a platů / růst zaměstnanosti. Výhled k dřívějšímu datu použije poslední verzi zveřejněnou do toho data; aktuální predikce je v mf-makro.json.');
  const zadane = process.argv.slice(2).filter((a) => /^\d{4}-\d{2}-\d{2}$/.test(a));
  const dnes = new Date().toISOString().slice(0, 10);
  let dny = zadane;
  if (!dny.length) {
    // Okno 45 dní: týdenní běh projde každý den víckrát (soubor může přibýt později se starším datem).
    dny = [];
    for (let d = new Date(Date.now() - 45 * 864e5).toISOString().slice(0, 10); d <= dnes; d = dalsiDen(d)) dny.push(d);
  }
  // Plná makroekonomická predikce (mf-makro.json, data:makro) se archivuje jako další verze.
  const m = JSON.parse(readFileSync('data/mf-makro.json', 'utf8'));
  const z = m.zdroj?.[0];
  const plne = [...makro.verze.filter((v) => v.nazev).map((v) => v.datum), z?.datum].filter(Boolean) as string[];
  let noveDane = 0;
  for (const d of dny) {
    if (!dane.verze.some((v) => v.datum === d)) {
      const p = await pdf(d, DANE.nazvy);
      if (p) {
        dane.verze.push({ datum: d, url: p.url, roky: parsujDane(p.text) });
        noveDane++;
        console.log(`Daňová predikce MF ${d}`);
      }
    }
    if (!makro.verze.some((v) => v.datum === d)) {
      const p = await pdf(d, MAKRO.nazvy);
      const uz = p && uzaverkaMakro(p.text);
      // Podklad pro výbor se stejnou uzávěrkou jako už zveřejněná plná predikce je tatáž predikce
      // bez průměrné mzdy: plná zůstává.
      if (p && uz && plne.some((x) => x >= uz)) {
        console.log(`Podklad pro výbor ${d} (uzávěrka ${uz}) = již zveřejněná plná predikce, přeskočeno.`);
      } else if (p) {
        makro.verze.push({ datum: d, url: p.url, ...parsujMakro(p.text) });
        console.log(`Makroekonomická predikce MF ${d}`);
      }
    }
  }
  if (z?.datum && !makro.verze.some((v) => v.datum === z.datum)) {
    makro.verze.push({ datum: z.datum, url: z.url, nazev: z.nazev, cpi: m.cpi, mzdy: m.mzdy });
    console.log(`Archivována makroekonomická predikce ${z.datum} (mf-makro.json)`);
  }
  for (const s of [dane, makro] as Soubor<{ datum: string }>[]) s.verze.sort((a, b) => a.datum.localeCompare(b.datum));
  writeFileSync(DANE.soubor, kompaktni(dane));
  writeFileSync(MAKRO.soubor, kompaktni(makro));
  if (!noveDane) return console.log('Žádná nová daňová predikce MF.');
  // Nejnovější daňová verze → aktuální predikce (starší roky a daň z neočekávaných zisků zůstávají).
  const posl = dane.verze[dane.verze.length - 1];
  const a = JSON.parse(readFileSync(AKTUALNI, 'utf8'));
  if (posl.datum <= (a.zdroj?.[0]?.datum ?? '')) return;
  const rokV = Number(posl.datum.slice(0, 4));
  for (const [y, x] of Object.entries(posl.roky)) {
    a.roky[y] = { ...x, stav: Number(y) < rokV ? 'skut' : Number(y) <= rokV + 1 ? 'predikce' : 'vyhled' };
  }
  const mesic = new Date(posl.datum).toLocaleDateString('cs-CZ', { month: 'long', year: 'numeric' });
  a.zdroj[0] = { nazev: `MF ČR – podklady pro Výbor pro rozpočtové prognózy, Tabulka II Příjmy (${mesic}), hotovostní metodika`, url: posl.url, datum: posl.datum };
  writeFileSync(AKTUALNI, kompaktni(a));
  console.log(`Aktuální daňová predikce: verze ${posl.datum}`);
}

if (import.meta.url === `file://${process.argv[1]}`) await main();
