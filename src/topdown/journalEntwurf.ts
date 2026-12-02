import type { Candle } from '../types'
import type { EintragEntwurf } from '../journal/engine'
import type { Zeitrahmen } from '../journal/types'
import { fmtR } from '../engine/format'
import { orderTypName, type Ausfuehrung, type Simulation, type TradeWahl } from './ausfuehrung'
import type { ManagementBewertung } from './management'
import type { Entscheidungsbewertung } from './replay'

// Journal-Entwurf aus einem Trade des Top-Down-Replays: Setup, Ordertyp, alle Änderungen mit Kerzenzeit, Ergebnis
// und Kennzahlen. Der Eintrag ist als Demo markiert („Top-Down-Übung“) und zählt damit nicht in die Bilanz der
// echten Trades; im Journal lässt er sich ergänzen. Reine Logik.

export interface EntwurfEingabe {
  markt: string
  symbol: string
  waehrung: string
  zeitrahmen: Zeitrahmen
  setupId: string
  setupText: string
  /** Auflösung der Tagesrichtung in Worten */
  tagesRichtung: string
  /** die ursprüngliche Wahl beim Setzen */
  wahl: TradeWahl
  ausfuehrung: Ausfuehrung
  ergebnis: Simulation
  /** dieselbe Order ohne Eingriffe */
  ohne: Simulation
  bewertung: Entscheidungsbewertung
  management: ManagementBewertung
  kerzen: Candle[]
  /** Zeit einer Kerze als Text */
  zeitText: (unixSek: number) => string
}

const AUSGANG_TEXT: Record<Simulation['ausgang'], string> = {
  ziel: 'Ziel erreicht',
  stop: 'Stop ausgelöst',
  offen: 'am Ende des Replays noch offen',
  geschlossen: 'manuell geschlossen',
  'nicht ausgelöst': 'nicht ausgelöst',
  gestrichen: 'Order gestrichen',
  verfallen: 'Order verfallen',
}

const fmt = (x: number) => x.toLocaleString('de-DE', { maximumFractionDigits: x >= 1000 ? 0 : 2 })
const rZahl = (x: number | null) => (x === null ? '–' : x.toFixed(2).replace('.', ','))

/** Der Freitext des Entwurfs: was geplant war, was geändert wurde, was herauskam */
export function entwurfText(e: EntwurfEingabe): string {
  const { wahl, ausfuehrung: a, ergebnis, ohne } = e
  const zeilen: string[] = [
    `Top-Down-Übung (${e.markt}, ${e.zeitrahmen}) – Tageschart: ${e.tagesRichtung}.`,
    `Setup: ${e.setupText}, ${wahl.richtung === 'long' ? 'Long' : 'Short'} als ${orderTypName(wahl.richtung, wahl.typ ?? a.typ)} bei ${fmt(wahl.entry)}, Stop ${fmt(wahl.stop)}, Ziel ${wahl.ziel > 0 ? fmt(wahl.ziel) : 'keines'}.`,
    `Setup-Bewertung: ${e.bewertung.bewertung}${e.bewertung.kriterien.some((k) => !k.ok) ? ` (offen: ${e.bewertung.kriterien.filter((k) => !k.ok).map((k) => k.titel).join(', ')})` : ''}.`,
    '',
    'Verlauf:',
    ...a.protokoll.map((p) => `- ${e.zeitText(p.time)}: ${p.text}${p.preis !== undefined && !p.text.includes(fmt(p.preis)) ? ` (${fmt(p.preis)})` : ''}`),
    '',
    `Ergebnis: ${AUSGANG_TEXT[ergebnis.ausgang]}, ${ergebnis.gefuellt ? fmtR(ergebnis.r) : '0R'}.${ergebnis.gefuellt ? ` MFE ${rZahl(ergebnis.mfeR)}R, MAE ${rZahl(ergebnis.maeR)}R.` : ''}`,
  ]
  if (ergebnis.eingriffe > 0 || a.ohneFill === 'verfallen') zeilen.push(`Ohne Eingriffe: ${AUSGANG_TEXT[ohne.ausgang]}, ${ohne.gefuellt ? fmtR(ohne.r) : '0R'}.`)
  if (e.management.punkte.length) zeilen.push(`Management: ${e.management.punkte.join(' ')}`)
  return zeilen.join('\n')
}

/**
 * Entwurf als geschlossener Demo-Eintrag. Wurde die Order nie gefüllt, stehen Einstieg und Ausstieg auf dem
 * geplanten Einstieg (0R). Bei Teilverkäufen ist der Ausstieg der Kurs, der dem Gesamtergebnis in R entspricht.
 */
export function journalEntwurfAus(e: EntwurfEingabe): EintragEntwurf {
  const { wahl, ausfuehrung: a, ergebnis } = e
  const long = wahl.richtung === 'long'
  const gesetzt = e.kerzen[Math.min(a.gesetztIndex, e.kerzen.length - 1)]
  const letzter = a.protokoll[a.protokoll.length - 1]
  const entryPreis = ergebnis.gefuellt && a.fillPreis !== null ? a.fillPreis : wahl.entry
  const risiko = a.risiko ?? Math.abs(wahl.entry - wahl.stop)
  const stopLoss = long ? entryPreis - risiko : entryPreis + risiko
  const exitPreis = ergebnis.gefuellt ? (long ? entryPreis + ergebnis.r * risiko : entryPreis - ergebnis.r * risiko) : entryPreis
  return {
    markt: e.markt,
    symbol: e.symbol,
    waehrung: e.waehrung,
    richtung: wahl.richtung,
    entryTime: ergebnis.fillIndex !== null ? e.kerzen[ergebnis.fillIndex].time : gesetzt.time,
    entryPreis,
    stopLoss,
    takeProfit: wahl.ziel > 0 ? wahl.ziel : 0,
    risikoProzent: 1,
    broker: 'Top-Down-Übung',
    demo: true,
    strategieId: e.setupId,
    zeitrahmen: e.zeitrahmen,
    imPlan: e.bewertung.bewertung === 'sauber' ? true : e.bewertung.bewertung === 'falsch' ? false : null,
    begruendung: entwurfText(e),
    exitTime: ergebnis.exitIndex !== null ? e.kerzen[ergebnis.exitIndex].time : (letzter?.time ?? gesetzt.time),
    exitPreis,
    exitGrund: ergebnis.ausgang === 'ziel' ? 'ziel' : ergebnis.ausgang === 'stop' ? 'stop' : 'manuell',
  }
}
