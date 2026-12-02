import type { Candle, Richtung } from '../types'
import type { Zone } from '../engine/zonen'
import type { Richtung3 } from '../engine/richtung'
import { erkenneImFenster } from '../engine/setupErkennung'
import { strategieName } from '../content/strategien'
import { SCHWELLEN } from '../engine/schwellen'
import type { TradeWahl } from './ausfuehrung'

// Top-Down, Teil 2 (4b): Replay an einer Zone. Reine Logik (die Order-Ausführung steht in ausfuehrung.ts)
// und die Bewertung der Entscheidung – Trade mit fünf Kriterien, „Kein Trade“ gegen die Setup-Erkennung.

export { simuliereTrade, type Simulation, type TradeWahl } from './ausfuehrung'

export interface Kriterium {
  id: 'richtung' | 'zone' | 'bestaetigung' | 'stop' | 'crv'
  titel: string
  ok: boolean
  text: string
}

export type ReplayBewertung = 'sauber' | 'mit Abstrichen' | 'falsch' | 'richtig' | 'verpasst'

export interface Entscheidungsbewertung {
  bewertung: ReplayBewertung
  kriterien: Kriterium[]
  /** bei Kein Trade: das übersehene Setup */
  verpasst?: { index: number; name: string; richtung: Richtung; zone: Zone | null }
  text: string
}

const S = SCHWELLEN.replay
const fmt = (x: number) => x.toLocaleString('de-DE', { maximumFractionDigits: x >= 1000 ? 0 : 2 })

/** Zone, an der ein Preis liegt (mit Toleranz) */
export function zoneBei(zonen: Zone[], preis: number, toleranz: number): Zone | null {
  let beste: Zone | null = null
  let abstand = Infinity
  for (const z of zonen) {
    const d = preis < z.von ? z.von - preis : preis > z.bis ? preis - z.bis : 0
    if (d <= toleranz && d < abstand) {
      abstand = d
      beste = z
    }
  }
  return beste
}

export interface BewertungsKontext {
  richtungTag: Richtung3
  /** nur wichtige Zonen */
  zonen: Zone[]
  kerzen: Candle[]
  /** Index der ersten Replay-Kerze (Zeitpunkt T) */
  startIndex: number
  entscheidungIndex: number
  atr: number
}

export function bewerteTrade(ctx: BewertungsKontext, t: TradeWahl): Entscheidungsbewertung {
  const long = t.richtung === 'long'
  const k = ctx.kerzen[Math.min(ctx.entscheidungIndex, ctx.kerzen.length - 1)]
  const zone = zoneBei(ctx.zonen, t.entry, S.zoneToleranzAtr * ctx.atr)
  const risiko = Math.abs(t.entry - t.stop)
  const crv = t.ziel > 0 && risiko > 0 ? Math.abs(t.ziel - t.entry) / risiko : 0

  const richtungOk = ctx.richtungTag === 'seitwaerts' || (long && ctx.richtungTag === 'auf') || (!long && ctx.richtungTag === 'ab')
  const bestaetigt = long ? k.close > k.open && (!zone || k.close > zone.von) : k.close < k.open && (!zone || k.close < zone.bis)
  const stopHinterZone = zone ? (long ? t.stop < zone.von : t.stop > zone.bis) : true
  const stopAtr = risiko / ctx.atr
  const stopOk = stopHinterZone && stopAtr >= S.stopMinAtr && stopAtr <= S.stopMaxAtr

  const kriterien: Kriterium[] = [
    {
      id: 'richtung',
      titel: 'Richtung',
      ok: richtungOk,
      text: richtungOk ? `${long ? 'Long' : 'Short'} passt zum Tageschart (${ctx.richtungTag === 'auf' ? 'Aufwärtstrend' : ctx.richtungTag === 'ab' ? 'Abwärtstrend' : 'seitwärts, beide Seiten erlaubt'}).` : `${long ? 'Long' : 'Short'} gegen den Tagestrend (${ctx.richtungTag === 'auf' ? 'Aufwärtstrend' : 'Abwärtstrend'}).`,
    },
    {
      id: 'zone',
      titel: 'Zone',
      ok: zone !== null,
      text: zone ? `Einstieg ${fmt(t.entry)} liegt an der Zone ${fmt(zone.von)} – ${fmt(zone.bis)} (${zone.text}).` : `Einstieg ${fmt(t.entry)} liegt an keiner wichtigen Zone.`,
    },
    {
      id: 'bestaetigung',
      titel: 'Bestätigung',
      ok: bestaetigt,
      text: bestaetigt ? `Die Entscheidungskerze schließt in Trade-Richtung${zone ? ' und außerhalb der Zone' : ''}.` : `Zu früh: Die Kerze schließt ${long ? 'nicht bullisch' : 'nicht bärisch'}${zone ? ' oder noch in der Zone' : ''} – Bestätigung fehlt.`,
    },
    {
      id: 'stop',
      titel: 'Stop',
      ok: stopOk,
      text: !stopHinterZone ? `Stop ${fmt(t.stop)} liegt vor der Zone – wird leicht abgeholt.` : stopAtr < S.stopMinAtr ? `Stop ${fmt(t.stop)} nur ${stopAtr.toFixed(1).replace('.', ',')} ATR entfernt – Rauschen.` : stopAtr > S.stopMaxAtr ? `Stop ${fmt(t.stop)} ${stopAtr.toFixed(1).replace('.', ',')} ATR entfernt – zu weit, Position wird winzig.` : `Stop ${fmt(t.stop)} hinter der Struktur, ${stopAtr.toFixed(1).replace('.', ',')} ATR.`,
    },
    {
      id: 'crv',
      titel: 'CRV',
      ok: crv >= S.crvMin,
      text: t.ziel > 0 ? `CRV ${crv.toFixed(2).replace('.', ',')} : 1${crv >= S.crvMin ? '' : ` – unter ${String(S.crvMin).replace('.', ',')}`}.` : 'Kein Ziel gesetzt.',
    },
  ]
  const okZahl = kriterien.filter((x) => x.ok).length
  const bewertung: ReplayBewertung = okZahl === 5 ? 'sauber' : okZahl >= 3 ? 'mit Abstrichen' : 'falsch'
  const text = bewertung === 'sauber' ? 'Prozess sauber: Richtung, Zone, Bestätigung, Stop und CRV passen. Ob er gewinnt, ist Statistik.' : bewertung === 'mit Abstrichen' ? `${5 - okZahl} von 5 Kriterien nicht erfüllt – siehe unten.` : 'Das war kein Setup aus dem Kurs. Lieber „Kein Trade“.'
  return { bewertung, kriterien, text }
}

/** Kein Trade: richtig, wenn im gesehenen Fenster kein Detektor an einer wichtigen Zone in Tagesrichtung gefeuert hat */
export function bewerteKeinTrade(ctx: BewertungsKontext): Entscheidungsbewertung {
  const bis = Math.min(ctx.entscheidungIndex, ctx.kerzen.length - 1)
  for (let i = ctx.startIndex; i <= bis; i++) {
    const s = erkenneImFenster(ctx.kerzen.slice(0, i + 1), i)
    if (!s) continue
    const passt = ctx.richtungTag === 'seitwaerts' || (s.richtung === 'long' && ctx.richtungTag === 'auf') || (s.richtung === 'short' && ctx.richtungTag === 'ab')
    if (!passt) continue
    const zone = zoneBei(ctx.zonen, s.idealEntry, 0.5 * ctx.atr)
    if (!zone) continue
    return {
      bewertung: 'verpasst',
      kriterien: [],
      verpasst: { index: i, name: strategieName(s.strategieId), richtung: s.richtung, zone },
      text: `Verpasst: ${strategieName(s.strategieId)} ${s.richtung === 'long' ? 'Long' : 'Short'} an der Zone ${fmt(zone.von)} – ${fmt(zone.bis)}, ${bis - i} Kerzen vor deiner Entscheidung, in Tagesrichtung.`,
    }
  }
  return {
    bewertung: 'richtig',
    kriterien: [],
    text: 'Richtig: Im gesehenen Abschnitt gab es an keiner wichtigen Zone ein sauberes Setup in Tagesrichtung. Nichts zu tun ist auch eine Entscheidung.',
  }
}
