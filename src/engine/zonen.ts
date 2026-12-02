import type { Candle } from '../types'
import { letzterAtr } from './indikatoren/atr'
import { SCHWELLEN } from './schwellen'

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

export const STANDARD_ZONEN: ZonenOptionen = {
  fraktal: 3,
  toleranzAtr: SCHWELLEN.zonen.buendelAtr,
  minBreiteAtr: SCHWELLEN.zonen.minBreiteAtr,
  maxBreiteAtr: SCHWELLEN.zonen.maxBreiteAtr,
  maxWichtig: 5,
  rueckschau: 300,
  impulsAtr: SCHWELLEN.zonen.impulsAtr,
}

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

export type ZonenTyp = 'rollenwechsel' | 'range-kante' | 'hoch-tief' | 'basis' | 'range-mitte'
export type Prioritaet = 'hoch' | 'mittel' | 'niedrig'

export const ZONEN_TYP_NAME: Record<ZonenTyp, string> = {
  rollenwechsel: 'Rollenwechsel',
  'range-kante': 'Range-Kante',
  'hoch-tief': 'Markantes Hoch/Tief',
  basis: 'Basis einer Bewegung',
  'range-mitte': 'Range-Mitte',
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
  /** aus diesen benachbarten Zonen zusammengeführt (ein Bereich) */
  zusammengefuehrt?: { von: number; bis: number }[]
}

const Z = SCHWELLEN.zonen
/** so viele wichtige Zonen je Seite, vom Kurs nach außen */
export const MAX_JE_SEITE = Z.maxJeSeite

/** Wendebereich einer Wendekerze: vom Docht bis zum Körper, der Docht höchstens dochtMaxAtr lang */
export function wendebereich(k: Candle, art: 'hoch' | 'tief', atr: number): { von: number; bis: number } {
  const max = Z.dochtMaxAtr * atr
  if (art === 'hoch') return { von: Math.max(Math.max(k.open, k.close), k.high - max), bis: k.high }
  return { von: k.low, bis: Math.min(Math.min(k.open, k.close), k.low + max) }
}

/** Punkte nach Dichte bündeln: das Fenster der Breite `breite` mit dem größten Gewicht zuerst, dann der Rest */
function buendeln(punkte: Punkt[], breite: number): Punkt[][] {
  const rest = [...punkte].sort((a, b) => a.preis - b.preis)
  const gruppen: Punkt[][] = []
  while (rest.length) {
    let von = 0
    let bis = 1
    let bestes = -1
    for (let i = 0; i < rest.length; i++) {
      let g = 0
      let j = i
      while (j < rest.length && rest[j].preis - rest[i].preis <= breite) g += rest[j++].gewicht
      if (g > bestes) {
        bestes = g
        von = i
        bis = j
      }
    }
    gruppen.push(rest.splice(von, bis - von))
  }
  return gruppen
}

/** Band einer Gruppe: alle Wendebereiche zusammen, mindestens `min` und höchstens `max` breit (um den Schwerpunkt) */
function bandAus(g: Punkt[], min: number, max: number): { von: number; bis: number } {
  let von = Math.min(...g.map((p) => p.von ?? p.preis))
  let bis = Math.max(...g.map((p) => p.bis ?? p.preis))
  const gewicht = g.reduce((s, p) => s + p.gewicht, 0)
  const schwerpunkt = g.reduce((s, p) => s + p.preis * p.gewicht, 0) / gewicht
  if (bis - von < min) {
    const mitte = (von + bis) / 2
    von = mitte - min / 2
    bis = mitte + min / 2
  }
  if (bis - von > max) {
    von = Math.max(von, Math.min(schwerpunkt - max / 2, bis - max))
    bis = von + max
  }
  return { von, bis }
}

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

  // Wendepunkte mit ihrem Wendebereich: vom Docht bis zum Körper der Wendekerze
  const punkte: Punkt[] = swings(c, opt.fraktal).map((s) => ({ preis: s.preis, index: s.index, gewicht: 1, art: 'swing' as const, swing: s.art, ...wendebereich(c[s.index], s.art, atr) }))
  punkte.push(...impulsUrspruenge(c, atr, opt.impulsAtr))
  const range = rangeKanten(c, atr)
  if (range) {
    const rand = Math.max(0.15 * (range.hoch - range.tief), 0.2 * atr)
    punkte.push({ preis: range.hoch, index: n - 1, gewicht: 2, art: 'range', von: range.hoch - rand, bis: range.hoch + rand })
    punkte.push({ preis: range.tief, index: n - 1, gewicht: 2, art: 'range', von: range.tief - rand, bis: range.tief + rand })
  }

  // Bündeln nach Dichte: immer das Preisfenster (Breite toleranzAtr) mit den meisten Wendepunkten zuerst. Eine
  // Kette aus vielen Hochs und Tiefs zerfällt so in ihre dichten Kerne, statt zu einem breiten Band zu werden.
  const gruppen = buendeln(punkte, opt.toleranzAtr * atr)

  interface Roh {
    von: number
    bis: number
    punkte: Punkt[]
  }
  // Breite: vom äußersten Docht bis zum Körper der Wendekerzen, mit Unter- und Obergrenze
  const roh: Roh[] = gruppen.map((g) => ({ ...bandAus(g, opt.minBreiteAtr * atr, opt.maxBreiteAtr * atr), punkte: g }))
  roh.sort((a, b) => a.von - b.von)
  // Überlappen sich zwei Bänder (dichte Bereiche), teilen sie sich die Überlappung in der Mitte
  // (bleibt dabei nur ein Rest unter der Mindestbreite, geht er im Nachbarn auf)
  const gewichtVon = (r: Roh) => r.punkte.reduce((s, p) => s + p.gewicht, 0)
  for (let i = 0; i + 1 < roh.length; ) {
    const a = roh[i]
    const b = roh[i + 1]
    if (a.bis <= b.von) {
      i++
      continue
    }
    const mitte = Math.min(Math.max((a.bis + b.von) / 2, a.von), b.bis)
    const min = 0.75 * opt.minBreiteAtr * atr
    const [klein, gross] = gewichtVon(a) <= gewichtVon(b) ? [a, b] : [b, a]
    const restKlein = klein === a ? mitte - a.von : b.bis - mitte
    if (restKlein < min) {
      gross.punkte = [...gross.punkte, ...klein.punkte]
      roh.splice(klein === a ? i : i + 1, 1)
      if (i > 0) i--
      continue
    }
    a.bis = mitte
    b.von = mitte
    i++
  }

  const einstiegsSeite = (seite: BewerteteZone['seite']): boolean => !richtung || richtung === 'seitwaerts' || (richtung === 'ab' ? seite !== 'unter' : seite !== 'ueber')

  const punkteVon = new Map<string, Punkt[]>()
  const bewerte = ({ von, bis, punkte: imBand }: Roh, nr: number): BewerteteZone => {
    punkteVon.set(`z${nr}`, imBand)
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
    const verbraucht = !rw && durchlaeufe > 0 && durchlaeufe >= reaktionen
    const hochZahl = imBand.filter((p) => p.swing === 'hoch').length
    const tiefZahl = imBand.filter((p) => p.swing === 'tief').length
    // Range-Mitte: Hochs und Tiefs gemischt und mindestens so oft durchlaufen wie gedreht – hier pendelt der Kurs nur
    const mitte = verbraucht && !hatRange && hochZahl >= 1 && tiefZahl >= 1 && hochZahl + tiefZahl >= Z.mittePunkte
    const typ: ZonenTyp = rw ? 'rollenwechsel' : hatRange ? 'range-kante' : mitte ? 'range-mitte' : reaktionen >= 2 || !hatImpuls ? 'hoch-tief' : 'basis'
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
          : typ === 'range-mitte'
            ? `Mitte einer Range: Hochs und Tiefs gemischt, ${kt}`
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
  }

  let zonen: BewerteteZone[] = roh.map(bewerte)

  // Benachbarte schmale Zonen zusammenführen: Lücke unter zusammenAtr, jede höchstens zusammenTeilAtr breit und
  // zusammen nicht breiter als maxBereichAtr → ein Bereich, eine Zone (neu bewertet mit dem gemeinsamen Band).
  // Ein Ausbruch durch die untere und zurück ist für den Bereich als Ganzes eine Abweisung, kein Durchlauf.
  let nr = zonen.length
  for (let weiter = true; weiter; ) {
    weiter = false
    zonen.sort((a, b) => a.von - b.von)
    for (let i = 0; i + 1 < zonen.length; i++) {
      const a = zonen[i]
      const b = zonen[i + 1]
      if (a.seite !== b.seite || a.seite === 'am-kurs') continue
      if (a.bis - a.von > Z.zusammenTeilAtr * atr || b.bis - b.von > Z.zusammenTeilAtr * atr) continue
      if (b.von - a.bis > Z.zusammenAtr * atr || b.bis - a.von > Z.maxBereichAtr * atr) continue
      const punkteAb = [...punkteVon.get(a.id)!, ...punkteVon.get(b.id)!]
      const neu = bewerte({ von: a.von, bis: b.bis, punkte: punkteAb }, nr++)
      // nur, wenn der gemeinsame Bereich als Zone taugt – sonst bleiben es zwei
      if (!neu.qualifiziert) continue
      neu.zusammengefuehrt = [
        { von: a.von, bis: a.bis },
        { von: b.von, bis: b.bis },
      ]
      zonen.splice(i, 2, neu)
      weiter = true
      break
    }
  }

  // Splitter: Reste direkt neben einer stärkeren Zone sind dasselbe Level, keine eigene Zone
  zonen = zonen.filter((b) => !zonen.some((a) => a !== b && a.qualifiziert && luecke(a, b) <= Z.splitterAtr * atr && a.staerke > b.staerke && b.herkunft.length <= Z.splitterPunkte))

  // Ein Bereich, eine Zone: liegen zwei brauchbare Zonen dicht beieinander, wird nur die stärkere wichtig
  const behalten: BewerteteZone[] = []
  for (const z of zonen.filter((x) => x.qualifiziert).sort((a, b) => b.staerke - a.staerke)) {
    const nachbar = behalten.find((b) => b.seite === z.seite && luecke(b, z) <= Z.zusammenAtr * atr)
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
export const TREFFER_VOLL = Z.trefferVoll
export const TREFFER_TEILWEISE = Z.trefferTeilweise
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
  /** Bänder weit weg vom Kurs, jenseits der wichtigen Zonen: kein Fehler, für dieses Setup nur nicht relevant */
  nichtRelevant: { band: Band; zone: BewerteteZone | null; abstandAtr: number }[]
  /** gewichtete Punkte: Priorität × (voll 1, teilweise 0,5) */
  punkte: number
  punkteMax: number
  /** punkte / punkteMax, 0..1 */
  quote: number
}

/** Wendepunkte, die ein Band stützen: Hochs und Tiefs, deren Extrem im Band liegt (letzte `rueckschau` Kerzen) */
export function stuetzpunkte(kerzen: Candle[], band: Band, opt: ZonenOptionen = STANDARD_ZONEN): { hochs: number; tiefs: number; alterKerzen: number | null } {
  const c = kerzen.slice(-opt.rueckschau)
  const g = grenzen(band)
  const im = swings(c, opt.fraktal).filter((s) => s.preis >= g.von && s.preis <= g.bis)
  return {
    hochs: im.filter((s) => s.art === 'hoch').length,
    tiefs: im.filter((s) => s.art === 'tief').length,
    alterKerzen: im.length ? c.length - 1 - Math.max(...im.map((s) => s.index)) : null,
  }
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

function treffer(zone: BewerteteZone, band: Band, wert: number, atr = 0): Treffer {
  const b = grenzen(band)
  const zb = zone.bis - zone.von || 1e-9
  const bb = b.bis - b.von
  // Breitenregel wie bei den Zonen: Ein Band über der Obergrenze ist höchstens ein teilweiser Treffer
  const zuBreit = atr > 0 && bb > Z.bandMaxAtr * atr && bb > zb
  const stufe = wert >= TREFFER_VOLL && !zuBreit ? 'voll' : 'teilweise'
  const lage: Treffer['lage'] =
    stufe === 'voll' ? 'passt' : zuBreit ? 'zu-breit' : bb > 1.5 * zb ? 'zu-breit' : bb < zb / 1.5 && b.von >= zone.von && b.bis <= zone.bis ? 'zu-schmal' : (b.von + b.bis) / 2 > (zone.von + zone.bis) / 2 ? 'zu-hoch' : 'zu-tief'
  return { zone, band, stufe, iou: wert, deckung: Math.max(0, Math.min(b.bis, zone.bis) - Math.max(b.von, zone.von)) / zb, bandBreite: bb, lage }
}

/**
 * Bänder gegen Zonen: Jedes Band zählt für höchstens eine Zone und umgekehrt, die beste Deckung (IoU) zuerst.
 * Berühren allein reicht nicht – unter TREFFER_TEILWEISE ist es kein Treffer.
 */
export function vergleicheZonen(zonen: BewerteteZone[], baender: Band[], kontext: { atr?: number; kurs?: number } = {}): ZonenVergleich {
  const atr = kontext.atr ?? 0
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
    getroffen.push(treffer(p.zone, p.band, p.wert, atr))
  }

  const nebensaechlich: ZonenVergleich['nebensaechlich'] = []
  const doppelt: ZonenVergleich['doppelt'] = []
  const ueberfluessig: Band[] = []
  const nichtRelevant: ZonenVergleich['nichtRelevant'] = []
  // weit weg: weiter als fernAtr vom Kurs und jenseits der äußersten wichtigen Zone auf dieser Seite
  const fern = (band: Band): number | null => {
    if (!(atr > 0) || kontext.kurs === undefined) return null
    const g = grenzen(band)
    const ueber = g.von > kontext.kurs
    if (!ueber && !(g.bis < kontext.kurs)) return null
    const abstand = ueber ? g.von - kontext.kurs : kontext.kurs - g.bis
    if (abstand <= Z.fernAtr * atr) return null
    const aussen = wichtige.filter((z) => z.seite === (ueber ? 'ueber' : 'unter'))
    if (aussen.some((z) => (ueber ? z.bis >= g.von : z.von <= g.bis))) return null
    return abstand / atr
  }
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
      // gleicher Bereich: Das Band zählt für die wichtige Zone, so gut es die Nachbarzone trifft
      const anNachbar = treffer(sonst.zone, band, sonst.wert, atr)
      getroffen.push({ ...anNachbar, zone: haupt, ueberNachbar: sonst.zone })
    } else if (schon && (!sonst || schon.wert >= sonst.wert)) doppelt.push({ zone: schon.zone, band })
    else {
      const weit = fern(band)
      if (weit !== null) nichtRelevant.push({ band, zone: sonst?.zone ?? null, abstandAtr: weit })
      else if (sonst) nebensaechlich.push({ zone: sonst.zone, band })
      else ueberfluessig.push(band)
    }
  })

  const verfehlt = wichtige.filter((z) => !zoneVergeben.has(z.id))
  const punkteMax = wichtige.reduce((s, z) => s + GEWICHT[z.prioritaet], 0)
  const punkte = getroffen.reduce((s, t) => s + GEWICHT[t.zone.prioritaet] * (t.stufe === 'voll' ? 1 : 0.5), 0)
  return { getroffen, verfehlt, nebensaechlich, doppelt, ueberfluessig, nichtRelevant, punkte, punkteMax, quote: punkteMax ? punkte / punkteMax : 1 }
}
