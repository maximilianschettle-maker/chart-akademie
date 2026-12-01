import type { Candle } from '../types'
import { letzterAtr } from './indikatoren/atr'

// Zonen-Erkennung für die Top-Down-Übung: markante Hochs und Tiefs (Fraktale), Range-Kanten und
// Ausgangspunkte starker Bewegungen werden zu Preisbändern gebündelt. Jede Zone bekommt einen Typ
// (Rollenwechsel, Range-Kante, Hoch/Tief, Basis), das Kennzeichen „verbraucht“ und eine Priorität aus
// Nähe zum Kurs, Tagesrichtung und Typ. Wichtig sind je Seite die drei nächsten brauchbaren Zonen.
// Reine Logik, getestet in zonen.test.ts. Keine Zukunft: nur Kerzen bis zum letzten Index.

export type ZonenArt = 'widerstand' | 'unterstuetzung' | 'range' | 'impuls'

/** Ein Kontakt des Kurses mit der Zone: gedreht (gehalten/abgewiesen) oder durchgelaufen */
export interface Kontakt {
  /** erste und letzte Kerze des Kontakts */
  vonIndex: number
  bisIndex: number
  /** Kerze mit dem Extrem in der Zone (Tief bei „gehalten“, Hoch bei „abgewiesen“), sonst die erste */
  index: number
  time: number
  /** gehalten: von oben gekommen, wieder nach oben · abgewiesen: von unten, wieder nach unten ·
   *  durchlauf: auf der anderen Seite herausgekommen · offen: Kurs steht noch in der Zone oder Anfang unbekannt */
  art: 'gehalten' | 'abgewiesen' | 'durchlauf' | 'offen'
}

/** Woraus die Erkennung eine Zone gebildet hat */
export interface Herkunft {
  art: 'hoch' | 'tief' | 'impuls' | 'range'
  index: number
  time: number
  preis: number
  /** nur impuls: Richtung und Größe der Bewegung in ATR */
  auf?: boolean
  bewegungAtr?: number
}

export interface Zone {
  id: string
  von: number
  bis: number
  art: ZonenArt
  /** Kontakte, an denen der Kurs gedreht hat (gehalten oder abgewiesen) */
  reaktionen: number
  /** Kontakte, bei denen der Kurs durch die Zone gelaufen ist */
  durchlaeufe: number
  kontakte: Kontakt[]
  herkunft: Herkunft[]
  /** alle Kontakte (Reaktionen + Durchläufe + offene) */
  beruehrungen: number
  /** Index der letzten Berührung */
  letzterIndex: number
  staerke: number
  wichtig: boolean
  text: string
}

export interface ZonenOptionen {
  /** Kerzen je Seite für ein Fraktal-Hoch/-Tief */
  fraktal: number
  /** Punkte näher als so viele ATR bilden eine Zone */
  toleranzAtr: number
  /** Mindest- und Höchstbreite einer Zone in ATR */
  minBreiteAtr: number
  maxBreiteAtr: number
  /** so viele Zonen gelten als wichtig */
  maxWichtig: number
  /** so viele Kerzen zurück */
  rueckschau: number
  /** Impuls: Bewegung über drei Kerzen in ATR */
  impulsAtr: number
}

export const STANDARD_ZONEN: ZonenOptionen = { fraktal: 3, toleranzAtr: 0.6, minBreiteAtr: 0.4, maxBreiteAtr: 2, maxWichtig: 5, rueckschau: 300, impulsAtr: 2.5 }

export interface Swing {
  index: number
  preis: number
  art: 'hoch' | 'tief'
}

/** Fraktal-Hochs und -Tiefs: Extrem gegenüber k Kerzen je Seite */
export function swings(c: Candle[], k = 3): Swing[] {
  const out: Swing[] = []
  for (let i = k; i < c.length - k; i++) {
    let hoch = true
    let tief = true
    for (let j = 1; j <= k; j++) {
      if (c[i].high < c[i - j].high || c[i].high < c[i + j].high) hoch = false
      if (c[i].low > c[i - j].low || c[i].low > c[i + j].low) tief = false
    }
    if (hoch) out.push({ index: i, preis: c[i].high, art: 'hoch' })
    if (tief) out.push({ index: i, preis: c[i].low, art: 'tief' })
  }
  return out
}

interface Punkt {
  preis: number
  index: number
  gewicht: number
  art: 'swing' | 'range' | 'impuls'
  /** eigene Bandbreite (Impuls, Range) */
  von?: number
  bis?: number
  /** swing: Hoch oder Tief */
  swing?: 'hoch' | 'tief'
  /** impuls: Richtung und Größe in ATR */
  auf?: boolean
  bewegungAtr?: number
}

/** Ausgangspunkte starker Bewegungen: drei Kerzen in eine Richtung über ≥ impulsAtr; die Basis davor ist die Zone */
export function impulsUrspruenge(c: Candle[], atr: number, impulsAtr: number): Punkt[] {
  const out: Punkt[] = []
  for (let i = 3; i < c.length; i++) {
    const a = c[i - 2]
    const bewegung = c[i].close - a.open
    if (Math.abs(bewegung) < impulsAtr * atr) continue
    const auf = bewegung > 0
    const gleich = [c[i - 2], c[i - 1], c[i]].every((k) => (auf ? k.close >= k.open : k.close <= k.open))
    if (!gleich) continue
    const basis = c[i - 3]
    const von = auf ? Math.min(basis.low, a.low) : Math.min(a.open, basis.close)
    const bis = auf ? Math.max(a.open, basis.close) : Math.max(basis.high, a.high)
    out.push({ preis: (von + bis) / 2, index: i - 3, gewicht: 1.5, art: 'impuls', von, bis, auf, bewegungAtr: Math.abs(bewegung) / atr })
    i += 2 // dieselbe Bewegung nicht mehrfach zählen
  }
  return out
}

/** Range am Ende des Abschnitts: längstes Fenster (20–120 Kerzen) mit Höhe ≤ 6 ATR und je zwei Berührungen der Kanten */
export function rangeKanten(c: Candle[], atr: number): { tief: number; hoch: number; von: number } | null {
  const n = c.length
  for (let len = Math.min(120, n); len >= 20; len--) {
    const von = n - len
    let hoch = -Infinity
    let tief = Infinity
    for (let i = von; i < n; i++) {
      hoch = Math.max(hoch, c[i].high)
      tief = Math.min(tief, c[i].low)
    }
    const hoehe = hoch - tief
    if (hoehe <= 0 || hoehe > 6 * atr) continue
    let oben = 0
    let unten = 0
    for (let i = von; i < n; i++) {
      if (c[i].high >= hoch - 0.15 * hoehe) oben++
      if (c[i].low <= tief + 0.15 * hoehe) unten++
    }
    if (oben >= 2 && unten >= 2) return { tief, hoch, von }
  }
  return null
}

/** Anläufe an ein Band: Kerzen, die es berühren, nachdem die Kerze davor es nicht berührt hat */
export function anlaeufe(c: Candle[], von: number, bis: number): { anzahl: number; letzterIndex: number } {
  let anzahl = 0
  let letzterIndex = -1
  let drin = false
  for (let i = 0; i < c.length; i++) {
    const beruehrt = c[i].low <= bis && c[i].high >= von
    if (beruehrt) {
      if (!drin) anzahl++
      letzterIndex = i
    }
    drin = beruehrt
  }
  return { anzahl, letzterIndex }
}

/** So viele Kerzen ohne Berührung trennen zwei Kontakte; kürzere Lücken gehören zum selben Kontakt */
export const KONTAKT_LUECKE = 3

/**
 * Kontakte des Kurses mit einem Band, je Kontakt mit Ausgang: Kommt der Kurs auf der Seite wieder heraus,
 * von der er kam, hat die Zone reagiert (gehalten/abgewiesen); kommt er auf der anderen heraus, ist er durchgelaufen.
 */
export function kontakte(c: Candle[], von: number, bis: number): Kontakt[] {
  const beruehrt = (i: number) => c[i].low <= bis && c[i].high >= von
  const seite = (i: number): 'oben' | 'unten' => (c[i].low > bis ? 'oben' : 'unten')
  const out: Kontakt[] = []
  let i = 0
  while (i < c.length) {
    if (!beruehrt(i)) {
      i++
      continue
    }
    const start = i
    let ende = i
    for (let j = i + 1; j < c.length && j - ende <= KONTAKT_LUECKE; j++) if (beruehrt(j)) ende = j
    const davor = start > 0 ? seite(start - 1) : null
    const danach = ende < c.length - 1 ? seite(ende + 1) : null
    let art: Kontakt['art'] = 'offen'
    if (davor && danach) art = davor !== danach ? 'durchlauf' : davor === 'oben' ? 'gehalten' : 'abgewiesen'
    let index = start
    if (art === 'gehalten') for (let k = start; k <= ende; k++) if (c[k].low < c[index].low) index = k
    if (art === 'abgewiesen') for (let k = start; k <= ende; k++) if (c[k].high > c[index].high) index = k
    out.push({ vonIndex: start, bisIndex: ende, index, time: c[index].time, art })
    i = ende + 1
  }
  return out
}

function zaehle(k: Kontakt[]): { reaktionen: number; durchlaeufe: number; letzterIndex: number } {
  return {
    reaktionen: k.filter((x) => x.art === 'gehalten' || x.art === 'abgewiesen').length,
    durchlaeufe: k.filter((x) => x.art === 'durchlauf').length,
    letzterIndex: k.length ? k[k.length - 1].bisIndex : -1,
  }
}

/** „4× gedreht, 9× durchlaufen“ */
export function kontaktText(reaktionen: number, durchlaeufe: number): string {
  return `${reaktionen}× gedreht${durchlaeufe ? `, ${durchlaeufe}× durchlaufen` : ''}`
}

/** Ein Satz zur Einordnung: trägt die Zone, oder läuft der Kurs meist durch? */
export function zonenFazit(z: Pick<Zone, 'reaktionen' | 'durchlaeufe' | 'art'>): string {
  const { reaktionen: r, durchlaeufe: d } = z
  if (r === 0)
    return z.art === 'impuls'
      ? 'Der Kurs hat hier noch nie gedreht. Die Zone steht nur, weil hier eine starke Bewegung begann – ein Kandidat, kein bewährtes Level.'
      : 'Der Kurs hat hier noch nie gedreht – als Zone schwach.'
  if (d > 2 * r) return `Der Kurs läuft hier viel öfter durch (${d}×), als er dreht (${r}×). Das ist eher die Mitte der Bewegung als eine Kante – mit Vorsicht behandeln.`
  if (d > r) return `Mehr Durchläufe (${d}×) als Reaktionen (${r}×): Die Zone wirkt, aber nicht verlässlich.`
  if (r >= 3 && d * 3 <= r) return `Der Kurs hat hier ${r}× gedreht und ist ${d ? `nur ${d}×` : 'nie'} durchgelaufen – eine saubere Zone.`
  if (r >= 3) return `${r}× gedreht, ${d}× durchgelaufen: Die Zone hält öfter, als sie bricht – brauchbar, aber kein sicheres Level.`
  return `${r}× gedreht, ${d ? `${d}×` : 'nie'} durchgelaufen – brauchbar, aber noch wenig bestätigt.`
}

// ── Einordnung: Typ, verbraucht, Priorität ──────────────────────────────────

export type ZonenTyp = 'rollenwechsel' | 'range-kante' | 'hoch-tief' | 'basis'
export type Prioritaet = 'hoch' | 'mittel' | 'niedrig'

export const ZONEN_TYP_NAME: Record<ZonenTyp, string> = {
  rollenwechsel: 'Rollenwechsel',
  'range-kante': 'Range-Kante',
  'hoch-tief': 'Markantes Hoch/Tief',
  basis: 'Basis einer Bewegung',
}

/** Gebrochene Unterstützung wird Widerstand (oder umgekehrt) */
export interface Rollenwechsel {
  vorher: 'unterstuetzung' | 'widerstand'
  bruchIndex: number
  bruchTime: number
  /** Drehungen von der alten Seite direkt vor dem Bruch */
  vorherReaktionen: number
  /** Tests von der neuen Seite seit dem Bruch (mit 0,3 ATR Toleranz) */
  retests: number
  /** Bereich, in dem der Kurs von der ersten dieser Drehungen bis zum Bruch lief – die Zone war dessen Kante */
  phase: { vonIndex: number; kerzen: number; tief: number; hoch: number }
}

export interface BewerteteZone extends Zone {
  typ: ZonenTyp
  /** mindestens so oft durchlaufen wie gedreht (beim Rollenwechsel zählt der Bruch nicht dagegen) */
  verbraucht: boolean
  /** taugt als Zone zum Einzeichnen: nicht verbraucht, Kurs steht nicht darin, genug bestätigt */
  qualifiziert: boolean
  seite: 'ueber' | 'unter' | 'am-kurs'
  /** Einstieg: Seite, an der man in Tagesrichtung handelt (seitwärts: beide) · Ziel: die andere */
  rolle: 'einstieg' | 'ziel'
  /** Abstand der näheren Kante zum Kurs, in Punkten und in ATR */
  abstand: number
  abstandAtr: number
  breiteAtr: number
  /** Kerzen seit dem letzten Kontakt */
  alterKerzen: number
  /** nächste wichtige Zone auf ihrer Seite */
  naechste: boolean
  prioritaet: Prioritaet
  /** warum diese Priorität bzw. warum nicht wichtig */
  gruende: string[]
  rollenwechsel?: Rollenwechsel
  /** liegt direkt neben einer stärkeren Zone (deren id) und gehört zum selben Bereich */
  gehoertZu?: string
}

/** Zonen, die näher als so viele ATR beieinanderliegen, sind ein Bereich – nur die stärkere wird wichtig */
const BEREICH_ATR = 0.75
/** so viele wichtige Zonen je Seite, vom Kurs nach außen */
export const MAX_JE_SEITE = 3

/**
 * Rollenwechsel aus der Kontaktfolge: mindestens zweimal von einer Seite gedreht, dann durchbrochen,
 * und der Kurs steht seither auf der anderen Seite.
 */
export function rollenwechselAus(c: Candle[], liste: Kontakt[], von: number, bis: number, atr: number): Rollenwechsel | null {
  const close = c[c.length - 1].close
  const unter = close < von
  if (!unter && !(close > bis)) return null
  let j = -1
  for (let i = 0; i < liste.length; i++) if (liste[i].art === 'durchlauf') j = i
  if (j < 0) return null
  const alt: Kontakt['art'] = unter ? 'gehalten' : 'abgewiesen'
  let anzahl = 0
  let erster = j
  for (let i = j - 1; i >= 0 && liste[i].art === alt; i--) {
    anzahl++
    erster = i
  }
  if (anzahl < 2) return null
  const bruch = liste[j]
  const tol = 0.3 * atr
  const retests = kontakte(c, von - tol, bis + tol).filter((k) => k.vonIndex > bruch.bisIndex && (k.art === 'gehalten' || k.art === 'abgewiesen')).length
  const vonIndex = liste[erster].vonIndex
  let hoch = -Infinity
  let tief = Infinity
  // bis zur Kerze vor dem Bruch – die Bruchkerze selbst gehört nicht mehr zum Bereich
  const bisIndex = Math.max(vonIndex, bruch.vonIndex - 1)
  for (let i = vonIndex; i <= bisIndex; i++) {
    hoch = Math.max(hoch, c[i].high)
    tief = Math.min(tief, c[i].low)
  }
  return { vorher: unter ? 'unterstuetzung' : 'widerstand', bruchIndex: bruch.index, bruchTime: bruch.time, vorherReaktionen: anzahl, retests, phase: { vonIndex, kerzen: bisIndex - vonIndex + 1, tief, hoch } }
}

function luecke(a: { von: number; bis: number }, b: { von: number; bis: number }): number {
  return Math.max(0, Math.max(a.von, b.von) - Math.min(a.bis, b.bis))
}

/**
 * Zonen des Stundencharts mit Typ und Priorität. `richtung` ist die Tagesrichtung: Im Abwärtstrend sind die
 * Zonen über dem Kurs die Einstiege (Short-Pullback), die darunter nur Ziele; ohne Angabe zählen beide Seiten gleich.
 */
export function findeZonen(kerzen: Candle[], opt: ZonenOptionen = STANDARD_ZONEN, richtung?: 'auf' | 'ab' | 'seitwaerts'): BewerteteZone[] {
  const c = kerzen.slice(-opt.rueckschau)
  const n = c.length
  if (n < 30) return []
  const atr = letzterAtr(c, n - 1, 14)
  if (!(atr > 0)) return []
  const close = c[n - 1].close

  const punkte: Punkt[] = swings(c, opt.fraktal).map((s) => ({ preis: s.preis, index: s.index, gewicht: 1, art: 'swing' as const, swing: s.art }))
  punkte.push(...impulsUrspruenge(c, atr, opt.impulsAtr))
  const range = rangeKanten(c, atr)
  if (range) {
    const rand = Math.max(0.15 * (range.hoch - range.tief), 0.2 * atr)
    punkte.push({ preis: range.hoch, index: n - 1, gewicht: 2, art: 'range', von: range.hoch - rand, bis: range.hoch + rand })
    punkte.push({ preis: range.tief, index: n - 1, gewicht: 2, art: 'range', von: range.tief - rand, bis: range.tief + rand })
  }
  punkte.sort((a, b) => a.preis - b.preis)

  // Bündeln: benachbarte Punkte innerhalb der Toleranz bilden eine Zone
  const gruppen: Punkt[][] = []
  for (const p of punkte) {
    const g = gruppen[gruppen.length - 1]
    if (g && p.preis - g[g.length - 1].preis <= opt.toleranzAtr * atr) g.push(p)
    else gruppen.push([p])
  }

  interface Roh {
    von: number
    bis: number
    punkte: Punkt[]
  }
  const roh: Roh[] = gruppen.map((g) => {
    let von = Math.min(...g.map((p) => p.von ?? p.preis))
    let bis = Math.max(...g.map((p) => p.bis ?? p.preis))
    const minBreite = opt.minBreiteAtr * atr
    if (bis - von < minBreite) {
      const mitte = (von + bis) / 2
      von = mitte - minBreite / 2
      bis = mitte + minBreite / 2
    }
    // breiter als 2 ATR ist keine Zone mehr, sondern ein Bereich – auf die Mitte eindampfen
    if (bis - von > opt.maxBreiteAtr * atr) {
      const mitte = (von + bis) / 2
      von = mitte - (opt.maxBreiteAtr * atr) / 2
      bis = mitte + (opt.maxBreiteAtr * atr) / 2
    }
    // Nur die Punkte der Gruppe, die im (ggf. eingedampften) Band liegen, tragen die Zone – eine lange Kette
    // von Hochs und Tiefs in der Mitte der Bewegung soll das Band nicht stärker machen, als es ist
    return { von, bis, punkte: g.filter((p) => (p.bis ?? p.preis) >= von - 1e-9 && (p.von ?? p.preis) <= bis + 1e-9) }
  })

  // Nachbarn verschmelzen: Zonen mit Lücke unter einer halben ATR sind eine Zone (sonst drei Bänder für ein Level)
  roh.sort((a, b) => a.von - b.von)
  const verschmolzen: Roh[] = []
  for (const z of roh) {
    const v = verschmolzen[verschmolzen.length - 1]
    if (v && z.von - v.bis <= 0.5 * atr && Math.max(v.bis, z.bis) - Math.min(v.von, z.von) <= opt.maxBreiteAtr * atr)
      verschmolzen[verschmolzen.length - 1] = { von: Math.min(v.von, z.von), bis: Math.max(v.bis, z.bis), punkte: [...v.punkte, ...z.punkte] }
    else verschmolzen.push(z)
  }

  const einstiegsSeite = (seite: BewerteteZone['seite']): boolean => !richtung || richtung === 'seitwaerts' || (richtung === 'ab' ? seite !== 'unter' : seite !== 'ueber')

  let zonen: BewerteteZone[] = verschmolzen.map(({ von, bis, punkte: imBand }, nr) => {
    const liste = kontakte(c, von, bis)
    const { reaktionen, durchlaeufe, letzterIndex } = zaehle(liste)
    const herkunft: Herkunft[] = imBand
      .map((p) => ({ art: p.art === 'swing' ? p.swing! : p.art, index: p.index, time: c[p.index].time, preis: p.preis, ...(p.art === 'impuls' ? { auf: p.auf, bewegungAtr: p.bewegungAtr } : {}) }))
      .sort((a, b) => a.index - b.index)
    const hatImpuls = imBand.some((p) => p.art === 'impuls')
    const hatRange = imBand.some((p) => p.art === 'range')
    const seite: BewerteteZone['seite'] = bis < close ? 'unter' : von > close ? 'ueber' : 'am-kurs'
    const art: ZonenArt = hatRange ? 'range' : hatImpuls ? 'impuls' : bis < close ? 'unterstuetzung' : 'widerstand'
    const rw = rollenwechselAus(c, liste, von, bis, atr)
    // Typ aus dem, was der Kurs an der Zone gemacht hat – ein Impuls irgendwo im Band macht noch keine „Basis“
    const typ: ZonenTyp = rw ? 'rollenwechsel' : hatRange ? 'range-kante' : reaktionen >= 2 || !hatImpuls ? 'hoch-tief' : 'basis'
    const verbraucht = !rw && durchlaeufe > 0 && durchlaeufe >= reaktionen
    const amKurs = seite === 'am-kurs'
    const qualifiziert = !verbraucht && !amKurs && (typ !== 'hoch-tief' || reaktionen >= 2)
    const alterKerzen = n - 1 - letzterIndex
    const frische = 1 - alterKerzen / n
    // Güte: Drehungen zählen, Durchläufe kosten, Rollenwechsel und Range-Kante bekommen einen Bonus
    const staerke = (rw ? 2 + 0.5 * Math.min(2, rw.retests) : 0) + (hatRange ? 1 : 0) + reaktionen - 0.5 * durchlaeufe + frische
    const abstand = amKurs ? 0 : seite === 'ueber' ? von - close : close - bis
    const lage = seite === 'unter' ? 'Unterstützung' : seite === 'ueber' ? 'Widerstand' : 'am Kurs'
    const kt = kontaktText(reaktionen, durchlaeufe)
    const hochs = herkunft.filter((h) => h.art === 'hoch').length
    const tiefs = herkunft.filter((h) => h.art === 'tief').length
    const wende = hochs && tiefs ? 'Markante Hochs und Tiefs' : hochs > 1 ? 'Markante Hochs' : hochs ? 'Markantes Hoch' : tiefs > 1 ? 'Markante Tiefs' : tiefs ? 'Markantes Tief' : 'Markante Wendepunkte'
    const text =
      (typ === 'rollenwechsel' && rw
        ? `Rollenwechsel: frühere ${rw.vorher === 'unterstuetzung' ? 'Unterstützung, jetzt Widerstand' : 'Widerstand, jetzt Unterstützung'} – ${rw.vorherReaktionen}× gedreht, dann gebrochen, seither ${rw.retests ? `${rw.retests}× getestet` : 'nicht getestet'}`
        : typ === 'range-kante'
          ? `Range-${(von + bis) / 2 > close ? 'Oberkante' : 'Unterkante'}, ${kt}`
          : typ === 'basis'
            ? `Basis einer starken Bewegung (${lage}), ${kt}`
            : `${wende} (${lage}), ${kt}, zuletzt vor ${alterKerzen} Kerzen`) + (verbraucht ? ' – verbraucht' : '')
    return {
      id: `z${nr}`,
      von,
      bis,
      art,
      reaktionen,
      durchlaeufe,
      kontakte: liste,
      herkunft,
      beruehrungen: liste.length,
      letzterIndex,
      staerke: Math.round(staerke * 100) / 100,
      wichtig: false,
      text,
      typ,
      verbraucht,
      qualifiziert,
      seite,
      rolle: einstiegsSeite(seite) ? 'einstieg' : 'ziel',
      abstand,
      abstandAtr: abstand / atr,
      breiteAtr: (bis - von) / atr,
      alterKerzen,
      naechste: false,
      prioritaet: 'niedrig',
      gruende: [],
      ...(rw ? { rollenwechsel: rw } : {}),
    }
  })

  // Splitter: eine schmale Zone direkt neben einer stärkeren, mindestens doppelt so breiten ist dasselbe Level
  zonen = zonen.filter((b) => !zonen.some((a) => a !== b && luecke(a, b) <= 0.5 * atr && b.bis - b.von <= 0.5 * (a.bis - a.von) && a.staerke > b.staerke))

  // Ein Bereich, eine Zone: liegen zwei brauchbare Zonen dicht beieinander, wird nur die stärkere wichtig
  const behalten: BewerteteZone[] = []
  for (const z of zonen.filter((x) => x.qualifiziert).sort((a, b) => b.staerke - a.staerke)) {
    const nachbar = behalten.find((b) => b.seite === z.seite && luecke(b, z) <= BEREICH_ATR * atr)
    if (nachbar) z.gehoertZu = nachbar.id
    else behalten.push(z)
  }

  // wichtig: je Seite die nächsten Zonen vom Kurs nach außen – „beim Kurs anfangen“
  for (const seite of ['ueber', 'unter'] as const) {
    const reihe = behalten.filter((z) => z.seite === seite).sort((a, b) => a.abstand - b.abstand)
    reihe.slice(0, MAX_JE_SEITE).forEach((z, i) => {
      z.wichtig = true
      z.naechste = i === 0
    })
  }

  const trend = richtung === 'ab' ? 'Abwärtstrend' : richtung === 'auf' ? 'Aufwärtstrend' : null
  for (const z of zonen) {
    if (!z.wichtig) {
      z.gruende = [
        z.verbraucht
          ? `verbraucht: ${z.durchlaeufe}× durchlaufen, ${z.reaktionen}× gedreht`
          : z.seite === 'am-kurs'
            ? 'der Kurs steht gerade in der Zone'
            : z.gehoertZu
              ? 'gleicher Bereich wie eine stärkere Zone direkt daneben'
              : z.qualifiziert
                ? `weiter weg als die ${MAX_JE_SEITE} nächsten Zonen auf dieser Seite`
                : 'kaum bestätigt (weniger als zwei Drehungen)',
      ]
      continue
    }
    let p = 1
    const gruende: string[] = []
    if (z.naechste) {
      p++
      gruende.push(`nächste Zone ${z.seite === 'ueber' ? 'über' : 'unter'} dem Kurs`)
    }
    if (z.rolle === 'einstieg') {
      p++
      gruende.push(trend ? `Einstiegsseite im ${trend}` : 'Tageschart seitwärts: beide Seiten sind Einstiege')
    } else gruende.push(`im ${trend} nur Ziel, kein Einstieg`)
    if (z.typ === 'rollenwechsel') {
      p++
      gruende.push('Rollenwechsel')
    }
    z.prioritaet = p >= 3 ? 'hoch' : p >= 2 ? 'mittel' : 'niedrig'
    z.gruende = gruende
  }
  return zonen.sort((a, b) => b.von - a.von)
}

// ── Vergleich mit den Bändern des Nutzers ───────────────────────────────────

export interface Band {
  preisVon: number
  preisBis: number
}

/** IoU (Überlappung / Vereinigung) ab hier: voller Treffer bzw. teilweise getroffen (halber Punkt) */
export const TREFFER_VOLL = 0.4
export const TREFFER_TEILWEISE = 0.1
/** Punkte je wichtiger Zone nach Priorität */
export const GEWICHT: Record<Prioritaet, number> = { hoch: 3, mittel: 2, niedrig: 1 }

export interface Treffer {
  zone: BewerteteZone
  band: Band
  stufe: 'voll' | 'teilweise'
  iou: number
  /** Anteil der Zone, den das Band abdeckt (0..1) */
  deckung: number
  bandBreite: number
  /** woran es bei „teilweise“ liegt */
  lage: 'passt' | 'zu-breit' | 'zu-schmal' | 'zu-hoch' | 'zu-tief'
  /** das Band liegt auf dieser Nachbarzone desselben Bereichs, nicht auf der Zone selbst */
  ueberNachbar?: BewerteteZone
}

export interface ZonenVergleich {
  /** wichtige Zonen mit Band (voll oder teilweise) */
  getroffen: Treffer[]
  /** wichtige Zonen ohne Band */
  verfehlt: BewerteteZone[]
  /** Bänder, die nur eine unwichtige Zone treffen */
  nebensaechlich: { zone: BewerteteZone; band: Band }[]
  /** Bänder auf einer Zone, die schon ein anderes Band trifft */
  doppelt: { zone: BewerteteZone; band: Band }[]
  /** Bänder ohne jede Zone */
  ueberfluessig: Band[]
  /** gewichtete Punkte: Priorität × (voll 1, teilweise 0,5) */
  punkte: number
  punkteMax: number
  /** punkte / punkteMax, 0..1 */
  quote: number
}

function grenzen(b: Band): { von: number; bis: number } {
  return { von: Math.min(b.preisVon, b.preisBis), bis: Math.max(b.preisVon, b.preisBis) }
}

/** Überlappung geteilt durch Vereinigung – ein zu breites Band verliert hier von selbst */
export function iou(band: Band, z: { von: number; bis: number }): number {
  const b = grenzen(band)
  const schnitt = Math.min(b.bis, z.bis) - Math.max(b.von, z.von)
  if (schnitt <= 0) return 0
  const vereinigung = Math.max(b.bis, z.bis) - Math.min(b.von, z.von)
  return vereinigung > 0 ? schnitt / vereinigung : 0
}

function treffer(zone: BewerteteZone, band: Band, wert: number): Treffer {
  const b = grenzen(band)
  const zb = zone.bis - zone.von || 1e-9
  const bb = b.bis - b.von
  const stufe = wert >= TREFFER_VOLL ? 'voll' : 'teilweise'
  const lage: Treffer['lage'] =
    stufe === 'voll' ? 'passt' : bb > 1.5 * zb ? 'zu-breit' : bb < zb / 1.5 && b.von >= zone.von && b.bis <= zone.bis ? 'zu-schmal' : (b.von + b.bis) / 2 > (zone.von + zone.bis) / 2 ? 'zu-hoch' : 'zu-tief'
  return { zone, band, stufe, iou: wert, deckung: Math.max(0, Math.min(b.bis, zone.bis) - Math.max(b.von, zone.von)) / zb, bandBreite: bb, lage }
}

/**
 * Bänder gegen Zonen: Jedes Band zählt für höchstens eine Zone und umgekehrt, die beste Deckung (IoU) zuerst.
 * Berühren allein reicht nicht – unter TREFFER_TEILWEISE ist es kein Treffer.
 */
export function vergleicheZonen(zonen: BewerteteZone[], baender: Band[]): ZonenVergleich {
  const wichtige = zonen.filter((z) => z.wichtig)
  const uebrige = zonen.filter((z) => !z.wichtig)
  const paare = baender
    .flatMap((band, b) => wichtige.map((zone) => ({ b, band, zone, wert: iou(band, zone) })))
    .filter((p) => p.wert >= TREFFER_TEILWEISE)
    .sort((x, y) => y.wert - x.wert)
  const getroffen: Treffer[] = []
  const bandVergeben = new Set<number>()
  const zoneVergeben = new Set<string>()
  for (const p of paare) {
    if (bandVergeben.has(p.b) || zoneVergeben.has(p.zone.id)) continue
    bandVergeben.add(p.b)
    zoneVergeben.add(p.zone.id)
    getroffen.push(treffer(p.zone, p.band, p.wert))
  }

  const nebensaechlich: ZonenVergleich['nebensaechlich'] = []
  const doppelt: ZonenVergleich['doppelt'] = []
  const ueberfluessig: Band[] = []
  baender.forEach((band, b) => {
    if (bandVergeben.has(b)) return
    const beste = (liste: BewerteteZone[]) =>
      liste
        .map((zone) => ({ zone, wert: iou(band, zone) }))
        .filter((x) => x.wert >= TREFFER_TEILWEISE)
        .sort((x, y) => y.wert - x.wert)[0]
    const schon = beste(wichtige)
    const sonst = beste(uebrige)
    // Nachbarzone desselben Bereichs: zählt als teilweiser Treffer der wichtigen Zone daneben
    const haupt = sonst?.zone.gehoertZu ? wichtige.find((z) => z.id === sonst.zone.gehoertZu && !zoneVergeben.has(z.id)) : undefined
    if (sonst && haupt) {
      zoneVergeben.add(haupt.id)
      getroffen.push({ ...treffer(haupt, band, iou(band, haupt)), stufe: 'teilweise', lage: (sonst.zone.von + sonst.zone.bis) / 2 > (haupt.von + haupt.bis) / 2 ? 'zu-hoch' : 'zu-tief', ueberNachbar: sonst.zone })
    } else if (schon && (!sonst || schon.wert >= sonst.wert)) doppelt.push({ zone: schon.zone, band })
    else if (sonst) nebensaechlich.push({ zone: sonst.zone, band })
    else ueberfluessig.push(band)
  })

  const verfehlt = wichtige.filter((z) => !zoneVergeben.has(z.id))
  const punkteMax = wichtige.reduce((s, z) => s + GEWICHT[z.prioritaet], 0)
  const punkte = getroffen.reduce((s, t) => s + GEWICHT[t.zone.prioritaet] * (t.stufe === 'voll' ? 1 : 0.5), 0)
  return { getroffen, verfehlt, nebensaechlich, doppelt, ueberfluessig, punkte, punkteMax, quote: punkteMax ? punkte / punkteMax : 1 }
}
