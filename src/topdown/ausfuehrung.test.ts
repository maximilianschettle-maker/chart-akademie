/// <reference types="node" />
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { beendeAusfuehrung, ergebnisAus, orderTypAus, orderTypHinweis, orderTypName, schrittAusfuehrung, simuliereTrade, starteAusfuehrung, wahlFehler } from './ausfuehrung'
import type { Candle } from '../types'

const k = (time: number, open: number, high: number, low: number, close: number): Candle => ({ time, open, high, low, close, volume: 1 })

describe('Ausführung: Ordertyp', () => {
  it('aus der Lage zum Kurs: Long darüber = Buy Stop, darunter = Buy Limit; Short umgekehrt', () => {
    expect(orderTypAus('long', 101, 100)).toBe('stop')
    expect(orderTypAus('long', 99, 100)).toBe('limit')
    expect(orderTypAus('short', 99, 100)).toBe('stop')
    expect(orderTypAus('short', 101, 100)).toBe('limit')
    expect(orderTypName('long', 'stop')).toBe('Buy Stop')
    expect(orderTypName('short', 'limit')).toBe('Sell Limit')
    expect(orderTypHinweis('long', 'stop')).toMatch(/steigt/)
    expect(orderTypHinweis('short', 'stop')).toMatch(/fällt/)
  })

  it('ungültige Wahl: Stop oder Ziel auf der falschen Seite', () => {
    expect(wahlFehler({ richtung: 'long', entry: 100, stop: 99, ziel: 102 })).toBeNull()
    expect(wahlFehler({ richtung: 'long', entry: 100, stop: 100, ziel: 102 })).toMatch(/demselben/)
    expect(wahlFehler({ richtung: 'long', entry: 100, stop: 101, ziel: 102 })).toMatch(/Stop/)
    expect(wahlFehler({ richtung: 'short', entry: 100, stop: 101, ziel: 102 })).toMatch(/Ziel/)
    expect(simuliereTrade([k(0, 100, 101, 99, 100), k(1, 100, 101, 99, 100)], 0, { richtung: 'long', entry: 100, stop: 101, ziel: 102 }).ausgang).toBe('nicht ausgelöst')
  })
})

describe('Ausführung: Fill-Logik', () => {
  // Entscheidung an Kerze 0 (Schluss 100)
  const start = k(0, 100, 100.5, 99.5, 100)

  it('Buy Stop füllt erst, wenn ein Hoch den Einstieg erreicht – nicht schon am nächsten Open', () => {
    const kerzen = [start, k(1, 100, 100.8, 99.6, 100.2), k(2, 100.2, 101.4, 100.1, 101.2), k(3, 101.2, 103.5, 101, 103)]
    const s = simuliereTrade(kerzen, 0, { richtung: 'long', entry: 101, stop: 100, ziel: 103 })
    expect(s).toMatchObject({ typ: 'stop', gefuellt: true, fillIndex: 2, fillPreis: 101, ausgang: 'ziel', exitIndex: 3, exitPreis: 103, r: 2 })
  })

  it('Buy Stop, der nie erreicht wird: nicht ausgelöst, 0R', () => {
    const kerzen = [start, k(1, 100, 100.8, 99, 99.2), k(2, 99.2, 99.5, 97, 97.2), k(3, 97.2, 97.5, 95, 95.5)]
    const s = simuliereTrade(kerzen, 0, { richtung: 'long', entry: 101, stop: 99.5, ziel: 104 })
    expect(s).toMatchObject({ typ: 'stop', gefuellt: false, fillIndex: null, ausgang: 'nicht ausgelöst', exitIndex: null, exitPreis: null, r: 0 })
  })

  it('Buy Limit füllt, wenn ein Tief den Einstieg erreicht', () => {
    const kerzen = [start, k(1, 100, 100.4, 99.6, 100.2), k(2, 100.2, 100.3, 98.9, 99.4), k(3, 99.4, 102.5, 99.3, 102)]
    const s = simuliereTrade(kerzen, 0, { richtung: 'long', entry: 99, stop: 98, ziel: 102 })
    expect(s).toMatchObject({ typ: 'limit', fillIndex: 2, fillPreis: 99, ausgang: 'ziel', exitIndex: 3, r: 3 })
    expect(simuliereTrade(kerzen, 0, { richtung: 'long', entry: 98.5, stop: 98, ziel: 102 }).ausgang).toBe('nicht ausgelöst')
  })

  it('Sell Stop füllt, wenn ein Tief den Einstieg erreicht', () => {
    const kerzen = [start, k(1, 100, 100.6, 99.4, 99.8), k(2, 99.8, 99.9, 98.7, 98.8), k(3, 98.8, 99, 96.5, 97)]
    const s = simuliereTrade(kerzen, 0, { richtung: 'short', entry: 99, stop: 100, ziel: 97 })
    expect(s).toMatchObject({ typ: 'stop', fillIndex: 2, fillPreis: 99, ausgang: 'ziel', exitIndex: 3, r: 2 })
    // steigt der Kurs nur, wird der Sell Stop nie gefüllt
    expect(simuliereTrade([start, k(1, 100, 102, 99.9, 101.8), k(2, 101.8, 104, 101.5, 103.5)], 0, { richtung: 'short', entry: 99, stop: 100, ziel: 97 }).ausgang).toBe('nicht ausgelöst')
  })

  it('Sell Limit füllt, wenn ein Hoch den Einstieg erreicht', () => {
    const kerzen = [start, k(1, 100, 100.6, 99.4, 100.4), k(2, 100.4, 101.2, 100.3, 100.9), k(3, 100.9, 101, 98.5, 98.8)]
    const s = simuliereTrade(kerzen, 0, { richtung: 'short', entry: 101, stop: 102, ziel: 99 })
    expect(s).toMatchObject({ typ: 'limit', fillIndex: 2, fillPreis: 101, ausgang: 'ziel', exitIndex: 3, r: 2 })
  })

  it('Gap über den Einstieg hinweg: Fill zum Eröffnungskurs, R am echten Risiko', () => {
    // Buy Stop 101, die Kerze eröffnet bei 102
    const auf = simuliereTrade([start, k(1, 102, 102.5, 101.8, 102.2), k(2, 102.2, 102.3, 99.5, 99.8)], 0, { richtung: 'long', entry: 101, stop: 100, ziel: 106 })
    expect(auf).toMatchObject({ fillIndex: 1, fillPreis: 102, ausgang: 'stop', exitPreis: 100, r: -1 })
    // Sell Stop 99, die Kerze eröffnet bei 98
    const ab = simuliereTrade([start, k(1, 98, 98.4, 97.5, 97.8), k(2, 97.8, 100.5, 97.7, 100.2)], 0, { richtung: 'short', entry: 99, stop: 100, ziel: 94 })
    expect(ab).toMatchObject({ fillIndex: 1, fillPreis: 98, ausgang: 'stop', exitPreis: 100, r: -1 })
    // Buy Limit 99, die Kerze eröffnet darunter bei 98,5 → besserer Preis
    const limit = simuliereTrade([start, k(1, 98.5, 98.9, 98.3, 98.8), k(2, 98.8, 101.2, 98.7, 101)], 0, { richtung: 'long', entry: 99, stop: 98, ziel: 101 })
    expect(limit).toMatchObject({ fillIndex: 1, fillPreis: 98.5, ausgang: 'ziel', exitPreis: 101, r: 5 })
  })

  it('Gap über den Stop hinweg: Ausstieg zum Eröffnungskurs', () => {
    const s = simuliereTrade([start, k(1, 100.2, 101.2, 100.1, 101.1), k(2, 99, 99.3, 98.5, 98.8)], 0, { richtung: 'long', entry: 101, stop: 100, ziel: 105 })
    expect(s).toMatchObject({ ausgang: 'stop', exitIndex: 2, exitPreis: 99, r: -2 })
  })

  it('Stop und Ziel in derselben Kerze: der Stop zählt', () => {
    const s = simuliereTrade([start, k(1, 100.2, 101.2, 100.1, 101.1), k(2, 101.1, 103.5, 99.5, 102)], 0, { richtung: 'long', entry: 101, stop: 100, ziel: 103 })
    expect(s).toMatchObject({ fillIndex: 1, ausgang: 'stop', exitIndex: 2, exitPreis: 100, r: -1 })
    const short = simuliereTrade([start, k(1, 99.8, 99.9, 98.9, 99), k(2, 99, 100.5, 96.5, 98)], 0, { richtung: 'short', entry: 99, stop: 100, ziel: 97 })
    expect(short).toMatchObject({ ausgang: 'stop', exitIndex: 2, r: -1 })
  })

  it('Fill-Kerze: Stop zählt sofort; das Ziel einer Limit-Order nur bei Schluss jenseits davon', () => {
    // Buy Limit 99, Kerze: Hoch 102 (über dem Ziel), Tief 98,9, Schluss 99,5 → das Hoch kann vor dem Fill gelegen haben
    const unsicher = simuliereTrade([start, k(1, 100, 102, 98.9, 99.5), k(2, 99.5, 99.8, 99.2, 99.6)], 0, { richtung: 'long', entry: 99, stop: 98, ziel: 101.5 })
    expect(unsicher).toMatchObject({ fillIndex: 1, ausgang: 'offen', exitIndex: 2 })
    expect(unsicher.r).toBeCloseTo(0.6, 2)
    // Schluss über dem Ziel → nach dem Fill erreicht
    const sicher = simuliereTrade([start, k(1, 100, 102, 98.9, 101.8), k(2, 101.8, 102, 101.5, 101.9)], 0, { richtung: 'long', entry: 99, stop: 98, ziel: 101.5 })
    expect(sicher).toMatchObject({ fillIndex: 1, ausgang: 'ziel', exitIndex: 1 })
    // Buy Stop: Einstieg und Ziel liegen in derselben Richtung, das Ziel zählt
    const stop = simuliereTrade([start, k(1, 100, 103.2, 99.9, 102)], 0, { richtung: 'long', entry: 101, stop: 99.5, ziel: 103 })
    expect(stop).toMatchObject({ fillIndex: 1, ausgang: 'ziel', exitIndex: 1 })
    // Stop in der Fill-Kerze
    const raus = simuliereTrade([start, k(1, 100, 100.2, 97.5, 98.2)], 0, { richtung: 'long', entry: 99, stop: 98, ziel: 102 })
    expect(raus).toMatchObject({ fillIndex: 1, ausgang: 'stop', exitIndex: 1, r: -1 })
  })

  it('Market füllt sofort zum Schlusskurs der Entscheidungskerze', () => {
    const kerzen = [start, k(1, 100, 102.5, 99.8, 102)]
    const a = starteAusfuehrung(kerzen, 0, { richtung: 'long', entry: 100, stop: 99, ziel: 102, typ: 'market' })!
    expect(a).toMatchObject({ status: 'offen', fillIndex: 0, fillPreis: 100 })
    expect(simuliereTrade(kerzen, 0, { richtung: 'long', entry: 100, stop: 99, ziel: 102, typ: 'market' })).toMatchObject({ typ: 'market', ausgang: 'ziel', exitIndex: 1, r: 2 })
  })

  it('am Ende noch offen: zum Schlusskurs bewertet, mit MAE und MFE in R', () => {
    const kerzen = [start, k(1, 100.2, 101.2, 100.1, 101.1), k(2, 101.1, 102.6, 100.4, 101.5)]
    const s = simuliereTrade(kerzen, 0, { richtung: 'long', entry: 101, stop: 100, ziel: 105 })
    expect(s).toMatchObject({ ausgang: 'offen', exitIndex: 2, exitPreis: 101.5, r: 0.5, mfeR: 1.6, maeR: 0.6 })
  })

  it('Schritt für Schritt: Status und Protokoll', () => {
    const kerzen = [start, k(1, 100, 100.8, 99.6, 100.2), k(2, 100.2, 101.4, 100.1, 101.2), k(3, 101.2, 101.3, 99.8, 100)]
    let a = starteAusfuehrung(kerzen, 0, { richtung: 'long', entry: 101, stop: 100, ziel: 103 })!
    expect(a.status).toBe('wartet')
    a = schrittAusfuehrung(a, kerzen, 1)
    expect(a.status).toBe('wartet')
    a = schrittAusfuehrung(a, kerzen, 2)
    expect(a).toMatchObject({ status: 'offen', fillIndex: 2, fillPreis: 101 })
    a = schrittAusfuehrung(a, kerzen, 3)
    expect(a).toMatchObject({ status: 'beendet', exitIndex: 3 })
    expect(a.protokoll.map((p) => p.art)).toEqual(['gesetzt', 'gefuellt', 'stop'])
    expect(a.protokoll[2]).toMatchObject({ index: 3, time: 3, preis: 100 })
    // eine beendete Ausführung ändert sich nicht mehr
    expect(schrittAusfuehrung(a, kerzen, 3)).toBe(a)
    expect(ergebnisAus(beendeAusfuehrung(a, kerzen)).r).toBe(-1)
  })
})

// Testfall 4: Nasdaq 15 min, Entscheidung am 08.10.2026 14:30 UTC (Kerze 120, Schluss 31.055), grüne Zone
// 30.904–31.159. Long mit Einstieg 31.159 über dem Kurs ist ein Buy Stop. Der Kurs erreicht 31.159 nicht mehr
// und fällt bis 30.556. Die alte Logik füllte am nächsten Open und buchte danach den Stop.
describe('Ausführung: Testfall 4, Buy Stop über dem Kurs wird nie gefüllt', () => {
  const roh = JSON.parse(readFileSync(join(process.cwd(), 'src', 'engine', 'fixtures', 'nasdaq-2026-10-08-15m.json'), 'utf8')) as number[][]
  const kerzen: Candle[] = roh.map(([time, open, high, low, close, volume]) => ({ time, open, high, low, close, volume }))
  const wahl = { richtung: 'long' as const, entry: 31159, stop: 30904, ziel: 31704 }

  it('Fixture stimmt: Entscheidungskerze schließt bei 31.055, danach fällt der Kurs unter 30.600', () => {
    expect(kerzen[120].close).toBe(31055.26)
    expect(Math.max(...kerzen.slice(121).map((x) => x.high))).toBeLessThan(31159)
    expect(Math.min(...kerzen.slice(121, 140).map((x) => x.low))).toBeLessThan(30600)
  })

  it('wird als Buy Stop erkannt und nie gefüllt: nicht ausgelöst, 0R', () => {
    expect(orderTypAus(wahl.richtung, wahl.entry, kerzen[120].close)).toBe('stop')
    const s = simuliereTrade(kerzen, 120, wahl)
    expect(s).toMatchObject({ typ: 'stop', gefuellt: false, fillIndex: null, ausgang: 'nicht ausgelöst', exitIndex: null, r: 0 })
  })

  it('zum Vergleich: als Market gesetzt wäre es der Stop bei 30.904 gewesen', () => {
    const s = simuliereTrade(kerzen, 120, { ...wahl, entry: kerzen[120].close, typ: 'market' })
    expect(s).toMatchObject({ gefuellt: true, fillIndex: 120, ausgang: 'stop', exitPreis: 30904, r: -1 })
  })
})
