import { describe, expect, it } from 'vitest'
import { beendeAusfuehrung, ergebnisAus, orderStreichen, schrittAusfuehrung, simuliereTrade, starteAusfuehrung, type Ausfuehrung, type TradeWahl } from './ausfuehrung'
import { bewerteManagement, massgeblicheZone, teilVerkaufen } from './management'
import { entwurfText, journalEntwurfAus, type EntwurfEingabe } from './journalEntwurf'
import type { Entscheidungsbewertung } from './replay'
import type { Candle } from '../types'

const k = (time: number, open: number, high: number, low: number, close: number): Candle => ({ time, open, high, low, close, volume: 1 })
const kerzen = [k(0, 100, 100.5, 99.5, 100), k(900, 100.2, 101.4, 100.1, 101.2), k(1800, 101.2, 102.6, 101.1, 102.4), k(2700, 102.4, 103.2, 102.2, 103), k(3600, 103, 103.1, 100.4, 100.6), k(4500, 100.6, 100.8, 99.6, 99.8)]
const wahl: TradeWahl = { richtung: 'long', entry: 101, stop: 100, ziel: 104, typ: 'stop' }
const bewertung: Entscheidungsbewertung = { bewertung: 'mit Abstrichen', kriterien: [{ id: 'crv', titel: 'CRV', ok: false, text: '' }], text: '' }
const bis = (a: Ausfuehrung, index: number) => {
  for (let i = a.index + 1; i <= index; i++) a = schrittAusfuehrung(a, kerzen, i)
  return a
}

function eingabe(a: Ausfuehrung): EntwurfEingabe {
  const fertig = beendeAusfuehrung(a, kerzen)
  const ergebnis = ergebnisAus(fertig)
  const ohne = simuliereTrade(kerzen, 0, wahl)
  return {
    markt: 'Nasdaq 100',
    symbol: '^NDX',
    waehrung: 'USD',
    zeitrahmen: '15m',
    setupId: 'breakout-retest',
    setupText: 'Breakout + Retest',
    tagesRichtung: 'Seitwärts',
    wahl,
    ausfuehrung: fertig,
    ergebnis,
    ohne,
    bewertung,
    management: bewerteManagement(fertig, ergebnis, ohne, kerzen, { atr: 1, zone: null }),
    kerzen,
    zeitText: (t) => `t${t}`,
  }
}

describe('Journal-Entwurf aus dem Replay', () => {
  it('Trade mit Teilverkauf: geschlossener Demo-Eintrag, Ausstieg passt zum Gesamtergebnis in R', () => {
    const tv = teilVerkaufen(bis(starteAusfuehrung(kerzen, 0, wahl)!, 3), kerzen)
    if (!tv.ok) throw new Error(tv.fehler)
    const e = eingabe(bis(tv.a, 5))
    const j = journalEntwurfAus(e)
    expect(j).toMatchObject({ markt: 'Nasdaq 100', symbol: '^NDX', richtung: 'long', demo: true, broker: 'Top-Down-Übung', strategieId: 'breakout-retest', zeitrahmen: '15m', entryPreis: 101, stopLoss: 100, takeProfit: 104, entryTime: 900, exitTime: 4500, exitGrund: 'stop', imPlan: null })
    // +1R auf die verkaufte Hälfte, −0,5R auf den Rest = +0,5R → Ausstieg rechnerisch bei 101,5
    expect(e.ergebnis.r).toBe(0.5)
    expect(j.exitPreis).toBeCloseTo(101.5, 6)
    const text = entwurfText(e)
    expect(text).toMatch(/Setup: Breakout \+ Retest, Long als Buy Stop bei 101, Stop 100, Ziel 104/)
    expect(text).toMatch(/- t2700: 50 % zum Marktpreis 103 verkauft/)
    expect(text).toMatch(/Ergebnis: Stop ausgelöst, \+0\.50R\. MFE 2,20R/)
    expect(text).toMatch(/Ohne Eingriffe: Stop ausgelöst, −1\.00R/)
    expect(text).toMatch(/offen: CRV/)
  })

  it('gestrichene Order: Einstieg und Ausstieg auf dem geplanten Einstieg, 0R', () => {
    const fern: TradeWahl = { richtung: 'long', entry: 110, stop: 109, ziel: 113, typ: 'stop' }
    const a = orderStreichen(bis(starteAusfuehrung(kerzen, 0, fern)!, 2), kerzen)
    const e = { ...eingabe(a), wahl: fern }
    const j = journalEntwurfAus(e)
    expect(j).toMatchObject({ entryPreis: 110, exitPreis: 110, stopLoss: 109, exitGrund: 'manuell', entryTime: 0, exitTime: 1800 })
    expect(entwurfText(e)).toMatch(/Ergebnis: Order gestrichen, 0R\./)
  })
})

describe('Zone als Maßstab für die Gültigkeit', () => {
  it('nur, wenn der Kurs beim Setzen nicht schon jenseits der Zone schließt', () => {
    const zone = { von: 99, bis: 100.5 }
    expect(massgeblicheZone('long', kerzen[0], zone)).toEqual(zone)
    expect(massgeblicheZone('long', k(0, 99, 99.2, 98.5, 98.8), zone)).toBeNull()
    expect(massgeblicheZone('short', k(0, 101, 101.5, 100.8, 101.2), zone)).toBeNull()
    expect(massgeblicheZone('long', kerzen[0], null)).toBeNull()
  })
})
