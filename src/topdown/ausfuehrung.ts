import type { Candle, Order, Richtung } from '../types'
import { barVerarbeiten, marketSofort, neuerBroker, orderPlatzieren, positionSchliessen, type BrokerZustand, type Kosten } from '../engine/broker'

// Order-Ausführung im Top-Down-Replay, Kerze für Kerze. Baut auf dem Broker des Simulators auf (ohne Gebühren
// und Slippage, die Übung rechnet in R):
//  - Ordertyp aus der Lage des Einstiegs zum Kurs: Long über dem Kurs = Buy Stop, darunter = Buy Limit;
//    Short unter dem Kurs = Sell Stop, darüber = Sell Limit. „Market“ füllt sofort zum Schlusskurs.
//  - Fill nur, wenn eine Kerze den Einstieg wirklich erreicht; bei einem Gap darüber hinweg zum Eröffnungskurs.
//  - Stop und Ziel in derselben Kerze → der Stop zählt. In der Fill-Kerze einer Limit-Order zählt das Ziel
//    nur, wenn die Kerze jenseits des Ziels schließt (sonst kann das Extrem vor dem Fill gelegen haben).
// Reine Logik, getestet in ausfuehrung.test.ts.

export type OrderTyp = 'market' | 'limit' | 'stop'

export interface TradeWahl {
  richtung: Richtung
  entry: number
  stop: number
  ziel: number
  /** fehlt → aus der Lage des Einstiegs zum Kurs abgeleitet */
  typ?: OrderTyp
}

const OHNE_KOSTEN: Kosten = { taker: 0, maker: 0, slippage: 0, funding: 0 }

/** Long über dem Kurs / Short unter dem Kurs = Stop-Order (Ausbruch), sonst Limit (Rücklauf) */
export function orderTypAus(richtung: Richtung, entry: number, kurs: number): 'limit' | 'stop' {
  return (richtung === 'long' ? entry > kurs : entry < kurs) ? 'stop' : 'limit'
}

export function orderTypName(richtung: Richtung, typ: OrderTyp): string {
  if (typ === 'market') return richtung === 'long' ? 'Market-Kauf' : 'Market-Verkauf'
  return `${richtung === 'long' ? 'Buy' : 'Sell'} ${typ === 'stop' ? 'Stop' : 'Limit'}`
}

/** „wird ausgelöst, wenn der Kurs steigt“ – damit man den Typ bewusst wählt */
export function orderTypHinweis(richtung: Richtung, typ: OrderTyp): string {
  if (typ === 'market') return 'wird sofort zum aktuellen Kurs ausgeführt'
  const long = richtung === 'long'
  if (typ === 'stop') return long ? 'wird ausgelöst, wenn der Kurs bis dorthin steigt (Ausbruch nach oben)' : 'wird ausgelöst, wenn der Kurs bis dorthin fällt (Ausbruch nach unten)'
  return long ? 'wird ausgelöst, wenn der Kurs bis dorthin zurückfällt (Kauf im Rücklauf)' : 'wird ausgelöst, wenn der Kurs bis dorthin zurücksteigt (Verkauf im Rücklauf)'
}

/** Warum eine Wahl nicht gesetzt werden kann, sonst null */
export function wahlFehler(t: TradeWahl): string | null {
  const long = t.richtung === 'long'
  if (!(Math.abs(t.entry - t.stop) > 0)) return 'Einstieg und Stop liegen auf demselben Preis.'
  if (long ? t.stop >= t.entry : t.stop <= t.entry) return `Der Stop muss bei einem ${long ? 'Long unter' : 'Short über'} dem Einstieg liegen.`
  if (t.ziel > 0 && (long ? t.ziel <= t.entry : t.ziel >= t.entry)) return `Das Ziel muss bei einem ${long ? 'Long über' : 'Short unter'} dem Einstieg liegen.`
  return null
}

export type EreignisArt = 'gesetzt' | 'gefuellt' | 'stop' | 'ziel' | 'ende' | 'gestrichen' | 'verfallen' | 'order-geaendert' | 'stop-verschoben' | 'ziel-verschoben' | 'break-even' | 'teilverkauf' | 'geschlossen'

export interface Ereignis {
  index: number
  time: number
  art: EreignisArt
  preis?: number
  text: string
  /** vom Nutzer ausgelöst (Management), nicht vom Markt */
  eingriff?: boolean
  /** Stop vom Kurs weg verschoben: das Risiko wurde größer */
  riskanter?: boolean
}

/** Gültigkeit einer wartenden Order: verfällt nach so vielen Kerzen bzw. bei Schlusskurs jenseits der Zone */
export interface Gueltigkeit {
  kerzen?: number
  zone?: { von: number; bis: number }
}

export interface Ausfuehrung {
  broker: BrokerZustand
  wahl: TradeWahl
  typ: OrderTyp
  /** Kerze, an der die Order gesetzt wurde */
  gesetztIndex: number
  /** zuletzt verarbeitete Kerze */
  index: number
  status: 'wartet' | 'offen' | 'beendet'
  fillIndex: number | null
  fillPreis: number | null
  /** |Fill − Stop| beim Fill: die Einheit für 1R */
  risiko: number | null
  exitIndex: number | null
  protokoll: Ereignis[]
  /** ohne Fill beendet: vom Nutzer gestrichen oder verfallen */
  ohneFill?: 'gestrichen' | 'verfallen'
  gueltigkeit?: Gueltigkeit
}

/** Order setzen (Market füllt sofort zum Schlusskurs der Entscheidungskerze). null, wenn die Wahl ungültig ist. */
export function starteAusfuehrung(kerzen: Candle[], index: number, wahl: TradeWahl, gueltigkeit?: Gueltigkeit): Ausfuehrung | null {
  if (wahlFehler(wahl)) return null
  const k = kerzen[index]
  if (!k) return null
  const typ: OrderTyp = wahl.typ ?? orderTypAus(wahl.richtung, wahl.entry, k.close)
  const risiko = Math.abs(wahl.entry - wahl.stop)
  // Menge so, dass 1R = 1 Einheit Gewinn/Verlust – die Übung rechnet nur in R
  const order: Order = { id: `td-${k.time}`, richtung: wahl.richtung, typ, ...(typ === 'market' ? {} : { limitPreis: wahl.entry }), stopLoss: wahl.stop, takeProfit: wahl.ziel > 0 ? wahl.ziel : 0, menge: 1 / risiko, erstelltBarIndex: index }
  const leer = neuerBroker(0, OHNE_KOSTEN)
  const name = orderTypName(wahl.richtung, typ)
  if (typ === 'market') {
    const broker = marketSofort(leer, order, k.close, k.time)
    return {
      broker,
      wahl,
      typ,
      gesetztIndex: index,
      index,
      status: 'offen',
      fillIndex: index,
      fillPreis: k.close,
      risiko: Math.abs(k.close - wahl.stop),
      exitIndex: null,
      protokoll: [{ index, time: k.time, art: 'gefuellt', preis: k.close, text: `${name} ausgeführt` }],
    }
  }
  return { broker: orderPlatzieren(leer, order), wahl, typ, gesetztIndex: index, index, status: 'wartet', fillIndex: null, fillPreis: null, risiko: null, exitIndex: null, ...(gueltigkeit ? { gueltigkeit } : {}), protokoll: [{ index, time: k.time, art: 'gesetzt', preis: wahl.entry, text: `${name} gesetzt` }] }
}

/** Eine weitere Kerze verarbeiten (index = zuletzt verarbeitete + 1) */
export function schrittAusfuehrung(a: Ausfuehrung, kerzen: Candle[], index: number): Ausfuehrung {
  if (a.status === 'beendet' || index <= a.index || index >= kerzen.length) return a
  const bar = kerzen[index]
  const vorher = a.broker
  const order = vorher.offeneOrder
  let broker = barVerarbeiten(vorher, bar)
  const neuGefuellt = !!order && !broker.offeneOrder
  // Limit-Order in dieser Kerze gefüllt und Ziel in derselben Kerze „erreicht“: Das Extrem kann vor dem Fill
  // gelegen haben. Das Ziel zählt nur, wenn die Kerze jenseits davon schließt.
  if (neuGefuellt && order.typ === 'limit' && order.takeProfit > 0 && broker.trades.length > vorher.trades.length && broker.trades[broker.trades.length - 1].exitGrund === 'tp') {
    const sicher = order.richtung === 'long' ? bar.close >= order.takeProfit : bar.close <= order.takeProfit
    if (!sicher) {
      broker = barVerarbeiten({ ...vorher, offeneOrder: { ...order, takeProfit: 0 } }, bar)
      if (broker.position) broker = { ...broker, position: { ...broker.position, takeProfit: order.takeProfit } }
    }
  }
  const protokoll = [...a.protokoll]
  let { fillIndex, fillPreis, exitIndex, risiko } = a
  let status: Ausfuehrung['status'] = a.status
  if (neuGefuellt) {
    fillIndex = index
    fillPreis = broker.position?.entryPreis ?? broker.trades[broker.trades.length - 1]?.entryPreis ?? a.wahl.entry
    status = 'offen'
    risiko = Math.abs(fillPreis - order.stopLoss)
    const gap = Math.abs(fillPreis - a.wahl.entry) > 1e-9
    protokoll.push({ index, time: bar.time, art: 'gefuellt', preis: fillPreis, text: `${orderTypName(a.wahl.richtung, a.typ)} gefüllt${gap ? ' (Gap: zum Eröffnungskurs)' : ''}` })
  }
  for (const t of broker.trades.slice(vorher.trades.length)) {
    const ziel = t.exitGrund === 'tp'
    protokoll.push({ index, time: bar.time, art: ziel ? 'ziel' : 'stop', preis: t.exitPreis, text: ziel ? 'Ziel erreicht' : 'Stop ausgelöst' })
  }
  if (status === 'offen' && !broker.position) {
    status = 'beendet'
    exitIndex = index
  }
  const weiter: Ausfuehrung = { ...a, broker, index, status, fillIndex, fillPreis, risiko, exitIndex, protokoll }
  // Gültigkeit der noch wartenden Order
  if (weiter.status === 'wartet' && a.gueltigkeit) {
    const g = a.gueltigkeit
    const long = a.wahl.richtung === 'long'
    if (g.zone && (long ? bar.close < g.zone.von : bar.close > g.zone.bis)) return orderStreichen(weiter, kerzen, 'verfallen', 'Order verfallen: Schlusskurs ' + (long ? 'unter' : 'über') + ' der Zone')
    if (g.kerzen && index - a.gesetztIndex >= g.kerzen) return orderStreichen(weiter, kerzen, 'verfallen', 'Order verfallen: nach ' + g.kerzen + ' Kerzen nicht gefüllt')
  }
  return weiter
}

/** Wartende Order streichen (Nutzer) bzw. verfallen lassen (Gültigkeit): Ergebnis 0R */
export function orderStreichen(a: Ausfuehrung, kerzen: Candle[], grund: 'gestrichen' | 'verfallen' = 'gestrichen', text?: string): Ausfuehrung {
  if (a.status !== 'wartet') return a
  const index = Math.min(a.index, kerzen.length - 1)
  const eintrag: Ereignis = { index, time: kerzen[index].time, art: grund, text: text ?? 'Order gestrichen', ...(grund === 'gestrichen' ? { eingriff: true } : {}) }
  return { ...a, broker: { ...a.broker, offeneOrder: null }, status: 'beendet', ohneFill: grund, protokoll: [...a.protokoll, eintrag] }
}

/** Am Ende des Replays: offene Position zum letzten Schlusskurs bewerten, ungefüllte Order verfällt */
export function beendeAusfuehrung(a: Ausfuehrung, kerzen: Candle[]): Ausfuehrung {
  if (a.status === 'beendet') return a
  const index = Math.min(a.index, kerzen.length - 1)
  const k = kerzen[index]
  if (a.status === 'wartet') return { ...a, broker: { ...a.broker, offeneOrder: null }, status: 'beendet' }
  const broker = positionSchliessen(a.broker, k.close, k.time, 'szenarioEnde')
  return { ...a, broker, status: 'beendet', exitIndex: index, protokoll: [...a.protokoll, { index, time: k.time, art: 'ende', preis: k.close, text: 'Am Ende noch offen, zum Schlusskurs bewertet' }] }
}

export type Ausgang = 'ziel' | 'stop' | 'offen' | 'nicht ausgelöst' | 'gestrichen' | 'verfallen' | 'geschlossen'

export interface Simulation {
  typ: OrderTyp
  gefuellt: boolean
  fillIndex: number | null
  fillPreis: number | null
  ausgang: Ausgang
  exitIndex: number | null
  exitPreis: number | null
  /** Ergebnis in R; „nicht ausgelöst“ ist neutral: 0 */
  r: number
  /** wie weit lief der Trade maximal für bzw. gegen die Position, in R */
  mfeR: number | null
  maeR: number | null
  /** Zahl der Eingriffe des Nutzers nach dem Setzen */
  eingriffe: number
}

const runde2 = (x: number) => Math.round(x * 100) / 100

/** Ergebnis einer (beendeten) Ausführung */
export function ergebnisAus(a: Ausfuehrung): Simulation {
  const trades = a.broker.trades
  const eingriffe = a.protokoll.filter((p) => p.eingriff).length
  if (a.fillIndex === null || trades.length === 0) return { typ: a.typ, gefuellt: false, fillIndex: null, fillPreis: null, ausgang: a.ohneFill ?? 'nicht ausgelöst', exitIndex: null, exitPreis: null, r: 0, mfeR: null, maeR: null, eingriffe }
  const letzter = trades[trades.length - 1]
  const ausgang: Ausgang = letzter.exitGrund === 'tp' ? 'ziel' : letzter.exitGrund === 'szenarioEnde' ? 'offen' : letzter.exitGrund === 'manuell' ? 'geschlossen' : 'stop'
  return {
    typ: a.typ,
    gefuellt: true,
    fillIndex: a.fillIndex,
    fillPreis: a.fillPreis,
    ausgang,
    exitIndex: a.exitIndex,
    exitPreis: letzter.exitPreis,
    r: runde2(trades.reduce((s, t) => s + t.rMultiple, 0)),
    mfeR: runde2(Math.max(...trades.map((t) => t.mfeR ?? 0))),
    maeR: runde2(Math.max(...trades.map((t) => t.maeR ?? 0))),
    eingriffe,
  }
}

/** Order an Kerze `abIndex` setzen und ohne Eingriffe bis zum Ende laufen lassen */
export function simuliereTrade(kerzen: Candle[], abIndex: number, t: TradeWahl): Simulation {
  let a = starteAusfuehrung(kerzen, abIndex, t)
  if (!a) return { typ: t.typ ?? 'limit', gefuellt: false, fillIndex: null, fillPreis: null, ausgang: 'nicht ausgelöst', exitIndex: null, exitPreis: null, r: 0, mfeR: null, maeR: null, eingriffe: 0 }
  for (let i = abIndex + 1; i < kerzen.length && a.status !== 'beendet'; i++) a = schrittAusfuehrung(a, kerzen, i)
  return ergebnisAus(beendeAusfuehrung(a, kerzen))
}
