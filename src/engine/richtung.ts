import type { Candle } from '../types'
import { ema } from './indikatoren/ema'
import { letzterAtr } from './indikatoren/atr'
import { swings } from './zonen'
import { SCHWELLEN } from './schwellen'

// Richtung des übergeordneten Charts (Top-Down, Schritt 1). Ein Trend gilt nur, wenn zwei Blicke übereinstimmen:
//  - Struktur: beide Swing-Folgen (Hochs und Tiefs) steigen bzw. fallen. Punkte, die weniger als 0,5 ATR
//    auseinanderliegen, gelten als gleich (Doppelboden/-hoch), nicht als höher oder tiefer.
//  - EMAs: Reihenfolge Kurs / EMA 20 / EMA 50 und die Neigung der EMA 50.
// Ist eines davon uneindeutig, lautet die Auflösung „Seitwärts“, gegebenenfalls mit Auf- oder Abwärtsdruck.
// Dann zählt die naheliegende Trend-Antwort als vertretbar (halber Punkt). Liegen die letzten Swings in
// einer Range, wird sie genannt. Reine Logik, getestet in richtung.test.ts.

export type Richtung3 = 'auf' | 'ab' | 'seitwaerts'
/** Vergleich zweier Swing-Punkte mit Toleranz */
export type SwingVergleich = 'hoeher' | 'tiefer' | 'gleich'
export type Lage = 'auf' | 'ab' | 'unklar'

export interface TagesRange {
  tief: number
  hoch: number
  /** Länge in Kerzen und Zeit der ersten Kerze */
  kerzen: number
  seitTime: number
  /** so oft hat der Kurs die Seite gewechselt (Kante zu Kante) */
  wechsel: number
}

export interface RichtungErgebnis {
  richtung: Richtung3
  /** nur bei „seitwaerts“: wohin es eher drückt */
  druck?: 'auf' | 'ab'
  begruendung: string
  /** die beiden letzten Swing-Hochs und -Tiefs (älter → neuer) */
  hochs: number[]
  tiefs: number[]
  hochVergleich: SwingVergleich | null
  tiefVergleich: SwingVergleich | null
  struktur: Lage
  emaLage: Lage
  /** ATR(14) der Tageskerzen – Maß für „gleich hoch“ */
  atr: number
  range?: TagesRange
  /** weitere Antworten, die als vertretbar zählen (halber Punkt), je mit dem, was dafür spricht */
  vertretbar: Partial<Record<Richtung3, string>>
}

export const RICHTUNG_TEXT: Record<Richtung3, string> = { auf: 'Aufwärtstrend', ab: 'Abwärtstrend', seitwaerts: 'Seitwärts' }

/** „Seitwärts mit Abwärtsdruck“ */
export function richtungName(r: Pick<RichtungErgebnis, 'richtung' | 'druck'>): string {
  return r.richtung === 'seitwaerts' && r.druck ? `Seitwärts mit ${r.druck === 'auf' ? 'Aufwärtsdruck' : 'Abwärtsdruck'}` : RICHTUNG_TEXT[r.richtung]
}

const S = SCHWELLEN.richtung
const fmt = (x: number) => x.toLocaleString('de-DE', { maximumFractionDigits: x >= 1000 ? 0 : 2 })

export function vergleicheSwings(alt: number, neu: number, toleranz: number): SwingVergleich {
  if (Math.abs(neu - alt) < toleranz) return 'gleich'
  return neu > alt ? 'hoeher' : 'tiefer'
}

/**
 * Range am Ende des Abschnitts: das längste Fenster, dessen Höhe höchstens `rangeMaxAtr` ATR beträgt und in dem
 * der Kurs mindestens `rangeWechsel`-mal von einer Kante zur anderen gelaufen ist (sonst wäre es ein Trendkanal).
 * Die erste Kerze muss im Inneren liegen, damit die Bewegung in die Range hinein nicht mitzählt.
 */
export function tagesRange(c: Candle[], atr: number): TagesRange | null {
  const n = c.length
  if (!(atr > 0)) return null
  for (let len = Math.min(S.rangeMaxKerzen, n); len >= S.rangeMinKerzen; len--) {
    const von = n - len
    let hoch = -Infinity
    let tief = Infinity
    for (let i = von; i < n; i++) {
      hoch = Math.max(hoch, c[i].high)
      tief = Math.min(tief, c[i].low)
    }
    const hoehe = hoch - tief
    if (hoehe <= 0 || hoehe > S.rangeMaxAtr * atr) continue
    const rand = S.rangeRand * hoehe
    // Das Fenster soll in der Range beginnen, nicht mit dem Anstieg oder Abverkauf, der zu ihr geführt hat
    if (c[von].high >= hoch - rand || c[von].low <= tief + rand) continue
    let seite: 'oben' | 'unten' | null = null
    let wechsel = 0
    for (let i = von; i < n; i++) {
      const jetzt = c[i].high >= hoch - rand ? 'oben' : c[i].low <= tief + rand ? 'unten' : null
      if (!jetzt || jetzt === seite) continue
      if (seite) wechsel++
      seite = jetzt
    }
    if (wechsel >= S.rangeWechsel) return { tief, hoch, kerzen: len, seitTime: c[von].time, wechsel }
  }
  return null
}

export function richtungAus(kerzen: Candle[], fraktal = 3): RichtungErgebnis {
  const c = kerzen.slice(-120)
  const n = c.length
  const sw = swings(c, fraktal)
  const hochs = sw.filter((s) => s.art === 'hoch').slice(-2).map((s) => s.preis)
  const tiefs = sw.filter((s) => s.art === 'tief').slice(-2).map((s) => s.preis)
  const atr = n > 15 ? letzterAtr(c, n - 1, 14) : 0
  const toleranz = S.gleichAtr * atr

  // ── EMAs ──
  const e20 = ema(c, 20)[n - 1]
  const e50Reihe = ema(c, 50)
  const e50 = e50Reihe[n - 1]
  const e50Vorher = e50Reihe[Math.max(0, n - 1 - S.emaNeigungKerzen)]
  const close = c[n - 1]?.close ?? 0
  const emaDa = Number.isFinite(e20) && Number.isFinite(e50) && Number.isFinite(e50Vorher)
  const emaLage: Lage = !emaDa ? 'unklar' : close > e20 && e20 > e50 && e50 > e50Vorher ? 'auf' : close < e20 && e20 < e50 && e50 < e50Vorher ? 'ab' : 'unklar'
  const emaText = !emaDa
    ? 'Für die EMAs reichen die Kerzen nicht.'
    : emaLage === 'auf'
      ? 'EMAs: Kurs über EMA 20 über EMA 50, EMA 50 steigt.'
      : emaLage === 'ab'
        ? 'EMAs: Kurs unter EMA 20 unter EMA 50, EMA 50 fällt.'
        : `EMAs ohne klare Ordnung: Kurs ${close > e20 ? 'über' : 'unter'} EMA 20 und ${close > e50 ? 'über' : 'unter'} EMA 50, EMA 50 ${e50 > e50Vorher ? 'steigt' : 'fällt'}.`

  // ── Struktur ──
  const zuWenig = hochs.length < 2 || tiefs.length < 2
  const hochVergleich = zuWenig ? null : vergleicheSwings(hochs[0], hochs[1], toleranz)
  const tiefVergleich = zuWenig ? null : vergleicheSwings(tiefs[0], tiefs[1], toleranz)
  const struktur: Lage = hochVergleich === 'hoeher' && tiefVergleich === 'hoeher' ? 'auf' : hochVergleich === 'tiefer' && tiefVergleich === 'tiefer' ? 'ab' : 'unklar'
  const wort = (v: SwingVergleich, art: 'Hochs' | 'Tiefs', a: number, b: number) =>
    v === 'gleich' ? `${art} gleich hoch (${fmt(a)} → ${fmt(b)}, nur ${Math.abs(b - a).toLocaleString('de-DE', { maximumFractionDigits: a >= 1000 ? 0 : 2 })} auseinander – unter einer halben ATR)` : `${v === 'hoeher' ? 'höhere' : 'tiefere'} ${art} (${fmt(a)} → ${fmt(b)})`
  const gross = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)
  const strukturText = zuWenig ? 'Zu wenige Swings für die Struktur.' : `${gross(wort(hochVergleich!, 'Hochs', hochs[0], hochs[1]))} und ${wort(tiefVergleich!, 'Tiefs', tiefs[0], tiefs[1])}.`

  // ── Range ──
  const range = tagesRange(kerzen.slice(-S.rangeMaxKerzen), atr) ?? undefined
  const swingsInRange = !!range && [...hochs, ...tiefs].every((p) => p <= range.hoch + 1e-9 && p >= range.tief - 1e-9)
  const rangeText = range && swingsInRange ? `Range ${fmt(range.tief)} – ${fmt(range.hoch)} seit ${range.kerzen} Tageskerzen, der Kurs ist darin ${range.wechsel}× von Kante zu Kante gelaufen.` : ''

  const basis = { hochs, tiefs, hochVergleich, tiefVergleich, struktur, emaLage, atr, ...(range && swingsInRange ? { range } : {}) }

  // Trend nur bei Übereinstimmung von Struktur und EMAs
  if (struktur !== 'unklar' && struktur === emaLage) {
    const vertretbar: RichtungErgebnis['vertretbar'] = {}
    if (rangeText) vertretbar.seitwaerts = `Der Trend läuft noch innerhalb einer Range: ${rangeText}`
    return { ...basis, richtung: struktur, begruendung: `${strukturText} ${emaText} Struktur und EMAs stimmen überein.`, vertretbar }
  }

  // sonst seitwärts – mit Druck, wenn ein Blick klar ist oder die Struktur in eine Richtung neigt
  const neigung = (v: SwingVergleich | null) => (v === 'hoeher' ? 1 : v === 'tiefer' ? -1 : 0)
  const strukturNeigung = neigung(hochVergleich) + neigung(tiefVergleich)
  const emaNeigung = emaLage === 'auf' ? 1 : emaLage === 'ab' ? -1 : 0
  const fuerAuf: string[] = []
  const fuerAb: string[] = []
  if (!zuWenig) {
    if (hochVergleich === 'hoeher') fuerAuf.push(`höhere Hochs (${fmt(hochs[0])} → ${fmt(hochs[1])})`)
    if (tiefVergleich === 'hoeher') fuerAuf.push(`höhere Tiefs (${fmt(tiefs[0])} → ${fmt(tiefs[1])})`)
    if (hochVergleich === 'tiefer') fuerAb.push(`tiefere Hochs (${fmt(hochs[0])} → ${fmt(hochs[1])})`)
    if (tiefVergleich === 'tiefer') fuerAb.push(`tiefere Tiefs (${fmt(tiefs[0])} → ${fmt(tiefs[1])})`)
  }
  if (emaLage === 'auf') fuerAuf.push('Kurs über EMA 20 über EMA 50, EMA 50 steigt')
  if (emaLage === 'ab') fuerAb.push('Kurs unter EMA 20 unter EMA 50, EMA 50 fällt')
  const summe = strukturNeigung + emaNeigung
  // Druck nur, wenn nichts dagegenspricht
  const druck: 'auf' | 'ab' | undefined = fuerAuf.length > 0 && fuerAb.length === 0 ? 'auf' : fuerAb.length > 0 && fuerAuf.length === 0 ? 'ab' : summe >= 2 ? 'auf' : summe <= -2 ? 'ab' : undefined
  const vertretbar: RichtungErgebnis['vertretbar'] = {}
  const fehlt = (r: 'auf' | 'ab') => (struktur === r ? 'die EMAs bestätigen es nicht' : emaLage === r ? 'die Struktur bestätigt es nicht' : 'die zweite Swing-Folge zieht nicht mit und die EMAs bestätigen es nicht')
  if (fuerAuf.length) vertretbar.auf = `Dafür spricht: ${fuerAuf.join(', ')}. Für einen Trend reicht es nicht: ${fehlt('auf')}.`
  if (fuerAb.length) vertretbar.ab = `Dafür spricht: ${fuerAb.join(', ')}. Für einen Trend reicht es nicht: ${fehlt('ab')}.`
  const warum =
    struktur !== 'unklar'
      ? `Die Struktur zeigt ${struktur === 'auf' ? 'aufwärts' : 'abwärts'}, die EMAs bestätigen das nicht – kein Trend ohne Übereinstimmung.`
      : emaLage !== 'unklar'
        ? `Die EMAs zeigen ${emaLage === 'auf' ? 'aufwärts' : 'abwärts'}, die Struktur bestätigt das nicht – kein Trend ohne Übereinstimmung.`
        : 'Weder Struktur noch EMAs zeigen einen Trend.'
  return { ...basis, richtung: 'seitwaerts', ...(druck ? { druck } : {}), begruendung: [strukturText, emaText, warum, rangeText].filter(Boolean).join(' '), vertretbar }
}

export interface RichtungsWertung {
  stufe: 'richtig' | 'vertretbar' | 'falsch'
  punkte: 1 | 0.5 | 0
  /** bei „vertretbar“: was für die Antwort spricht */
  text?: string
}

/** Antwort gegen die Auflösung: richtig (1), vertretbar (½) oder falsch (0) */
export function bewerteRichtung(wahl: Richtung3, e: RichtungErgebnis): RichtungsWertung {
  if (wahl === e.richtung) return { stufe: 'richtig', punkte: 1 }
  const text = e.vertretbar[wahl]
  return text ? { stufe: 'vertretbar', punkte: 0.5, text } : { stufe: 'falsch', punkte: 0 }
}
