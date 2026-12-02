import type { Candle } from '../types'
import { breakEven, positionSchliessen, stopsAendern, teilSchliessen } from '../engine/broker'
import { SCHWELLEN } from '../engine/schwellen'
import { orderTypAus, orderTypName, wahlFehler, type Ausfuehrung, type Ereignis, type Simulation, type TradeWahl } from './ausfuehrung'

// Trade-Management im Top-Down-Replay: Eingriffe nach dem Setzen (Order anpassen, Stop nachziehen, Break-even,
// Teilverkauf, schließen), die Ereignisse, bei denen das Replay von selbst anhält, und die Bewertung des
// Managements getrennt vom Setup. Jeder Eingriff landet mit Kerzenzeit im Protokoll. Reine Logik.

const S = SCHWELLEN.replay
const fmt = (x: number) => x.toLocaleString('de-DE', { maximumFractionDigits: x >= 1000 ? 0 : 2 })

export type Eingriff = { ok: true; a: Ausfuehrung } | { ok: false; fehler: string }
const nein = (fehler: string): Eingriff => ({ ok: false, fehler })

/** Aktuelle Marken: der wartenden Order oder der offenen Position */
export function marken(a: Ausfuehrung): { entry: number; stop: number; ziel: number } {
  const o = a.broker.offeneOrder
  if (o) return { entry: o.limitPreis ?? a.wahl.entry, stop: o.stopLoss, ziel: o.takeProfit }
  const p = a.broker.position
  if (p) return { entry: p.entryPreis, stop: p.stopLoss, ziel: p.takeProfit }
  return { entry: a.fillPreis ?? a.wahl.entry, stop: a.wahl.stop, ziel: a.wahl.ziel }
}

function jetzt(a: Ausfuehrung, kerzen: Candle[]): { index: number; k: Candle } {
  const index = Math.min(a.index, kerzen.length - 1)
  return { index, k: kerzen[index] }
}

function mit(a: Ausfuehrung, kerzen: Candle[], teil: Partial<Ausfuehrung>, e: Omit<Ereignis, 'index' | 'time' | 'eingriff'>): Eingriff {
  const { index, k } = jetzt(a, kerzen)
  return { ok: true, a: { ...a, ...teil, protokoll: [...a.protokoll, { ...e, index, time: k.time, eingriff: true }] } }
}

/** Wartende Order verschieben (Einstieg, Stop, Ziel). Der Ordertyp folgt der neuen Lage zum Kurs. */
export function orderAnpassen(a: Ausfuehrung, kerzen: Candle[], neu: { entry?: number; stop?: number; ziel?: number }): Eingriff {
  const o = a.broker.offeneOrder
  if (a.status !== 'wartet' || !o) return nein('Es wartet keine Order.')
  const alt = marken(a)
  const w: TradeWahl = { richtung: a.wahl.richtung, entry: neu.entry ?? alt.entry, stop: neu.stop ?? alt.stop, ziel: neu.ziel ?? alt.ziel }
  const fehler = wahlFehler(w)
  if (fehler) return nein(fehler)
  const { k } = jetzt(a, kerzen)
  const typ = orderTypAus(w.richtung, w.entry, k.close)
  const teile = [
    neu.entry !== undefined && neu.entry !== alt.entry ? `Einstieg ${fmt(alt.entry)} → ${fmt(w.entry)}` : '',
    neu.stop !== undefined && neu.stop !== alt.stop ? `Stop ${fmt(alt.stop)} → ${fmt(w.stop)}` : '',
    neu.ziel !== undefined && neu.ziel !== alt.ziel ? `Ziel ${fmt(alt.ziel)} → ${fmt(w.ziel)}` : '',
  ].filter(Boolean)
  if (teile.length === 0) return { ok: true, a }
  const order = { ...o, typ, limitPreis: w.entry, stopLoss: w.stop, takeProfit: w.ziel > 0 ? w.ziel : 0, menge: 1 / Math.abs(w.entry - w.stop) }
  const wechsel = typ !== a.typ ? ` (jetzt ${orderTypName(w.richtung, typ)})` : ''
  return mit(a, kerzen, { broker: { ...a.broker, offeneOrder: order }, typ }, { art: 'order-geaendert', preis: w.entry, text: `Order angepasst: ${teile.join(', ')}${wechsel}` })
}

/** Stop der offenen Position verschieben. Vom Kurs weg (mehr Risiko) ist erlaubt, wird aber vermerkt. */
export function stopVerschieben(a: Ausfuehrung, kerzen: Candle[], stop: number): Eingriff {
  const p = a.broker.position
  if (a.status !== 'offen' || !p) return nein('Es ist keine Position offen.')
  if (stop === p.stopLoss) return { ok: true, a }
  const { k } = jetzt(a, kerzen)
  const broker = stopsAendern(a.broker, k.close, { stopLoss: stop })
  if (broker === a.broker) return nein(`Der Stop läge ${p.richtung === 'long' ? 'über' : 'unter'} dem Kurs und würde sofort auslösen.`)
  const riskanter = p.richtung === 'long' ? stop < p.stopLoss : stop > p.stopLoss
  return mit(a, kerzen, { broker }, { art: 'stop-verschoben', preis: stop, text: `${riskanter ? 'Stop vom Kurs weg verschoben' : 'Stop nachgezogen'}: ${fmt(p.stopLoss)} → ${fmt(stop)}`, ...(riskanter ? { riskanter: true } : {}) })
}

export function zielVerschieben(a: Ausfuehrung, kerzen: Candle[], ziel: number): Eingriff {
  const p = a.broker.position
  if (a.status !== 'offen' || !p) return nein('Es ist keine Position offen.')
  if (ziel === p.takeProfit) return { ok: true, a }
  const { k } = jetzt(a, kerzen)
  const broker = stopsAendern(a.broker, k.close, { takeProfit: ziel })
  if (broker === a.broker) return nein(`Das Ziel läge ${p.richtung === 'long' ? 'unter' : 'über'} dem Kurs und würde sofort auslösen.`)
  return mit(a, kerzen, { broker }, { art: 'ziel-verschoben', preis: ziel, text: `Ziel verschoben: ${fmt(p.takeProfit)} → ${fmt(ziel)}` })
}

/** Stop auf den Einstieg ziehen – geht erst, wenn der Kurs im Gewinn liegt */
export function aufBreakEven(a: Ausfuehrung, kerzen: Candle[]): Eingriff {
  const p = a.broker.position
  if (a.status !== 'offen' || !p) return nein('Es ist keine Position offen.')
  if (p.stopLoss === p.entryPreis) return nein('Der Stop liegt schon auf dem Einstieg.')
  const { k } = jetzt(a, kerzen)
  const broker = breakEven(a.broker, k.close)
  if (broker === a.broker) return nein('Break-even geht erst, wenn der Kurs im Gewinn liegt.')
  return mit(a, kerzen, { broker }, { art: 'break-even', preis: p.entryPreis, text: `Stop auf Break-even: ${fmt(p.stopLoss)} → ${fmt(p.entryPreis)}` })
}

/** Teil der Position zum Schlusskurs der aktuellen Kerze verkaufen */
export function teilVerkaufen(a: Ausfuehrung, kerzen: Candle[], anteil: number = S.teilverkauf): Eingriff {
  const p = a.broker.position
  if (a.status !== 'offen' || !p) return nein('Es ist keine Position offen.')
  const { k } = jetzt(a, kerzen)
  const broker = teilSchliessen(a.broker, anteil, k.close, k.time)
  return mit(a, kerzen, { broker }, { art: 'teilverkauf', preis: k.close, text: `${Math.round(anteil * 100)} % zum Marktpreis ${fmt(k.close)} verkauft` })
}

/** Position sofort zum Schlusskurs der aktuellen Kerze schließen */
export function sofortSchliessen(a: Ausfuehrung, kerzen: Candle[]): Eingriff {
  const p = a.broker.position
  if (a.status !== 'offen' || !p) return nein('Es ist keine Position offen.')
  const { index, k } = jetzt(a, kerzen)
  const broker = positionSchliessen(a.broker, k.close, k.time, 'manuell')
  return mit(a, kerzen, { broker, status: 'beendet', exitIndex: index }, { art: 'geschlossen', preis: k.close, text: `Zum Marktpreis ${fmt(k.close)} geschlossen` })
}

// ── Automatische Pausen ──────────────────────────────────────────────────────

export interface PauseKontext {
  atr: number
  /** wichtige Zone am ursprünglichen Einstieg, wenn es eine gibt */
  zone?: { von: number; bis: number } | null
}

export interface PauseEreignis {
  id: 'gefuellt' | 'naehe-einstieg' | 'naehe-stop' | 'naehe-ziel' | 'setup-ungueltig' | 'ungefuellt'
  text: string
}

/**
 * Ist das Setup an dieser Kerze ungültig? Schlusskurs jenseits der Zone, an der die Order liegt. Ohne Zone gibt
 * es dafür keinen Maßstab im Chart (der Stop einer Ausbruchs-Order kann über dem Kurs liegen).
 */
export function setupUngueltig(richtung: TradeWahl['richtung'], k: Candle, zone?: { von: number; bis: number } | null): boolean {
  if (!zone) return false
  return richtung === 'long' ? k.close < zone.von : k.close > zone.bis
}

/**
 * Zone, an der sich die Gültigkeit des Setups messen lässt: die Zone am Einstieg – aber nur, wenn der Kurs beim
 * Setzen nicht schon jenseits davon schließt (sonst wäre das Setup von Anfang an ungültig).
 */
export function massgeblicheZone(richtung: TradeWahl['richtung'], k: Candle, zone: { von: number; bis: number } | null): { von: number; bis: number } | null {
  if (!zone || setupUngueltig(richtung, k, zone)) return null
  return { von: zone.von, bis: zone.bis }
}

/** Bedingungen, die an der aktuellen Kerze gelten. Das Replay hält an, wenn eine neu dazukommt (siehe neuAusgeloest). */
export function pauseEreignisse(a: Ausfuehrung, kerzen: Candle[], ctx: PauseKontext): PauseEreignis[] {
  if (a.status === 'beendet') return []
  const { index, k } = jetzt(a, kerzen)
  const m = marken(a)
  const nah = S.naeheAtr * ctx.atr
  const long = a.wahl.richtung === 'long'
  const out: PauseEreignis[] = []
  if (a.status === 'wartet') {
    if (ctx.zone && setupUngueltig(a.wahl.richtung, k, ctx.zone))
      out.push({ id: 'setup-ungueltig', text: `Der Kurs schließt ${long ? 'unter' : 'über'} der Zone (${fmt(ctx.zone.von)} – ${fmt(ctx.zone.bis)}). Das Setup ist damit ungültig – Order streichen?` })
    else if (Math.abs(k.close - m.entry) < nah) out.push({ id: 'naehe-einstieg', text: `Der Kurs nähert sich dem Einstieg ${fmt(m.entry)}.` })
    if (index - a.gesetztIndex >= S.ungefuelltKerzen) out.push({ id: 'ungefuellt', text: `Die Order ist seit ${S.ungefuelltKerzen} Kerzen nicht gefüllt. Gilt das Setup noch?` })
  } else {
    if (a.fillIndex === index && a.typ !== 'market') out.push({ id: 'gefuellt', text: `Order gefüllt bei ${fmt(a.fillPreis ?? m.entry)}. Ab jetzt managst du den Trade.` })
    if (Math.abs(k.close - m.stop) < nah) out.push({ id: 'naehe-stop', text: `Der Kurs nähert sich dem Stop ${fmt(m.stop)}.` })
    if (m.ziel > 0 && Math.abs(k.close - m.ziel) < nah) out.push({ id: 'naehe-ziel', text: `Der Kurs nähert sich dem Ziel ${fmt(m.ziel)}.` })
  }
  return out
}

/** Ereignisse, die gegenüber der vorigen Kerze neu sind – nur die halten das Replay an */
export function neuAusgeloest(vorher: readonly string[], jetztListe: PauseEreignis[]): PauseEreignis[] {
  return jetztListe.filter((e) => !vorher.includes(e.id))
}

// ── Bewertung des Managements ────────────────────────────────────────────────

export interface ManagementBewertung {
  urteil: 'gut' | 'neutral' | 'schlecht' | 'kein-eingriff'
  punkte: string[]
  /** Ergebnis mit Eingriffen minus Ergebnis ohne, in R (null ohne Eingriff) */
  differenzR: number | null
}

/**
 * War das Management sinnvoll? Bewertet werden Regeln, nicht das Ergebnis: Order gestrichen, als das Setup ungültig
 * wurde = gut; stehen gelassen und danach gefüllt = schlecht; Stop vom Kurs weg = schlecht. Der Vergleich mit
 * „ohne Eingriffe“ steht daneben als Zahl.
 */
export function bewerteManagement(a: Ausfuehrung, ergebnis: Simulation, ohne: Simulation, kerzen: Candle[], ctx: PauseKontext): ManagementBewertung {
  const eingriffe = a.protokoll.filter((p) => p.eingriff)
  const punkte: string[] = []
  let gut = 0
  let schlecht = 0
  // erste Kerze nach dem Setzen, an der das Setup ungültig war, solange die Order wartete
  const wartetBis = a.fillIndex ?? (a.protokoll.find((p) => p.art === 'gestrichen' || p.art === 'verfallen')?.index ?? kerzen.length - 1)
  let ungueltigAb: number | null = null
  for (let i = a.gesetztIndex + 1; i <= Math.min(wartetBis, kerzen.length - 1) && ungueltigAb === null; i++) if (setupUngueltig(a.wahl.richtung, kerzen[i], ctx.zone)) ungueltigAb = i
  const nach = (i: number) => (i - a.gesetztIndex === 1 ? '1 Kerze' : i - a.gesetztIndex + ' Kerzen')
  const jenseits = `Schlusskurs ${a.wahl.richtung === 'long' ? 'unter' : 'über'} der Zone`
  const gestrichen = a.protokoll.find((p) => p.art === 'gestrichen')

  if (gestrichen) {
    if (ungueltigAb !== null && gestrichen.index >= ungueltigAb) {
      gut++
      punkte.push(`Order gestrichen, nachdem das Setup ungültig wurde (${jenseits}, ${nach(ungueltigAb)} nach dem Setzen). Richtig reagiert.`)
    } else if (ohne.gefuellt && ohne.r > 0) {
      schlecht++
      punkte.push('Order gestrichen, obwohl das Setup noch gültig war. Im Chart gab es dafür keinen Grund.')
    } else punkte.push(`Order gestrichen, bevor das Setup ungültig war. ${ohne.gefuellt ? 'Das Ergebnis gibt dir recht, ein Grund im Chart fehlte aber.' : 'Sie wäre ohnehin nicht gefüllt worden.'}`)
  } else if (ungueltigAb !== null && a.fillIndex !== null && a.fillIndex > ungueltigAb) {
    schlecht++
    punkte.push(`Das Setup war ${nach(ungueltigAb)} nach dem Setzen ungültig (${jenseits}). Die Order blieb stehen und wurde danach gefüllt.`)
  } else if (ungueltigAb !== null && a.fillIndex === null && a.ohneFill !== 'verfallen') {
    punkte.push(`Das Setup wurde ungültig (${jenseits}), die Order blieb stehen. Hier hat es nichts gekostet – sauberer ist streichen.`)
  }
  if (a.ohneFill === 'verfallen') {
    gut++
    punkte.push('Die Order ist über ihre Gültigkeit von selbst verfallen – eine Regel vorab statt einer Entscheidung im Affekt.')
  }
  const riskanter = eingriffe.filter((p) => p.riskanter).length
  if (riskanter) {
    schlecht++
    punkte.push(`Stop ${riskanter === 1 ? 'einmal' : `${riskanter}×`} vom Kurs weg verschoben: Das vergrößert das Risiko nach dem Einstieg.`)
  }
  const sonstige = eingriffe.filter((p) => !p.riskanter && p.art !== 'gestrichen')
  if (sonstige.length) punkte.push(`${sonstige.length} ${sonstige.length === 1 ? 'Eingriff' : 'Eingriffe'} am laufenden Trade oder an der Order (${[...new Set(sonstige.map((p) => ART_TEXT[p.art] ?? p.art))].join(', ')}).`)

  if (eingriffe.length === 0 && a.ohneFill !== 'verfallen') return { urteil: schlecht ? 'schlecht' : 'kein-eingriff', punkte, differenzR: null }
  const differenzR = Math.round((ergebnis.r - ohne.r) * 100) / 100
  return { urteil: schlecht ? 'schlecht' : gut ? 'gut' : 'neutral', punkte, differenzR }
}

const ART_TEXT: Partial<Record<Ereignis['art'], string>> = {
  'order-geaendert': 'Order angepasst',
  'stop-verschoben': 'Stop nachgezogen',
  'ziel-verschoben': 'Ziel verschoben',
  'break-even': 'Break-even',
  teilverkauf: 'Teilverkauf',
  geschlossen: 'manuell geschlossen',
}
