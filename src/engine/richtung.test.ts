/// <reference types="node" />
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { bewerteRichtung, richtungAus, richtungName, tagesRange, vergleicheSwings } from './richtung'
import type { Candle } from '../types'

const k = (time: number, open: number, high: number, low: number, close: number): Candle => ({ time, open, high, low, close, volume: 1 })
const welle = (basis: (i: number) => number, n = 120, hub = 3): Candle[] =>
  Array.from({ length: n }, (_, i) => {
    const p = basis(i) + hub * Math.sin(i / 2)
    return k(i, p, p + 0.5, p - 0.5, p + 0.2)
  })

describe('Richtung: Bausteine', () => {
  it('Swing-Punkte unter der Toleranz gelten als gleich', () => {
    expect(vergleicheSwings(100, 100.4, 0.5)).toBe('gleich')
    expect(vergleicheSwings(100, 99.6, 0.5)).toBe('gleich')
    expect(vergleicheSwings(100, 100.6, 0.5)).toBe('hoeher')
    expect(vergleicheSwings(100, 99.4, 0.5)).toBe('tiefer')
  })

  it('Range: Kurs pendelt mehrfach von Kante zu Kante; ein Trendkanal ist keine Range', () => {
    const pendel = welle(() => 100, 80, 3)
    const r = tagesRange(pendel, 1.2)!
    expect(r.wechsel).toBeGreaterThanOrEqual(3)
    expect(r.hoch).toBeCloseTo(103.5, 0)
    expect(r.tief).toBeCloseTo(96.5, 0)
    const trend = Array.from({ length: 80 }, (_, i) => k(i, 100 + i * 0.1, 100.6 + i * 0.1, 99.6 + i * 0.1, 100.2 + i * 0.1))
    expect(tagesRange(trend, 1.2)).toBeNull()
  })
})

describe('Richtung: Trend nur bei Übereinstimmung', () => {
  it('höhere Hochs und Tiefs plus steigende EMAs → Aufwärtstrend, umgekehrt Abwärtstrend', () => {
    const auf = richtungAus(welle((i) => 100 + i * 0.4))
    expect(auf).toMatchObject({ richtung: 'auf', struktur: 'auf', emaLage: 'auf' })
    expect(auf.begruendung).toMatch(/Höhere Hochs/)
    expect(bewerteRichtung('auf', auf)).toMatchObject({ stufe: 'richtig', punkte: 1 })
    expect(bewerteRichtung('ab', auf)).toMatchObject({ stufe: 'falsch', punkte: 0 })
    const ab = richtungAus(welle((i) => 200 - i * 0.4))
    expect(ab).toMatchObject({ richtung: 'ab', struktur: 'ab', emaLage: 'ab' })
    expect(ab.begruendung).toMatch(/Tiefere Hochs/)
  })

  it('flache Welle → seitwärts mit Range, Hochs und Tiefs gleich', () => {
    const flach = richtungAus(welle(() => 100))
    expect(flach.richtung).toBe('seitwaerts')
    expect(flach.hochVergleich).toBe('gleich')
    expect(flach.tiefVergleich).toBe('gleich')
    expect(flach.range).toBeDefined()
    expect(flach.begruendung).toMatch(/Range/)
    expect(bewerteRichtung('seitwaerts', flach).stufe).toBe('richtig')
  })

  it('Struktur abwärts, aber Kurs zurück über den EMAs → seitwärts mit Abwärtsdruck, „Abwärtstrend“ vertretbar', () => {
    // Abwärtswelle, am Ende ein Sprung über die EMAs
    const c = welle((i) => 200 - i * 0.4)
    const letzte = c[c.length - 1]
    const hoch = letzte.close + 30
    const mit = [...c.slice(0, -1), k(letzte.time, letzte.open, hoch + 0.5, letzte.low, hoch)]
    const r = richtungAus(mit)
    expect(r).toMatchObject({ richtung: 'seitwaerts', druck: 'ab', struktur: 'ab', emaLage: 'unklar' })
    expect(richtungName(r)).toBe('Seitwärts mit Abwärtsdruck')
    const w = bewerteRichtung('ab', r)
    expect(w).toMatchObject({ stufe: 'vertretbar', punkte: 0.5 })
    expect(w.text).toMatch(/tiefere Hochs/)
    expect(bewerteRichtung('auf', r).stufe).toBe('falsch')
  })

  it('kommt mit sehr wenigen Kerzen zurecht', () => {
    const r = richtungAus(welle((i) => 100 + i, 8))
    expect(r.richtung).toBe('seitwaerts')
    expect(r.begruendung).toMatch(/Zu wenige Swings/)
  })
})

// Testfall 3: Nasdaq 100, Tageschart, Stand 25.02.2026, Kurs 25.329. Die alte Logik sagte „Abwärtstrend“
// (tiefere Hochs 26.165 → 25.383, tiefere Tiefs 24.455 → 24.387), obwohl die Tiefs nur 68 Punkte
// auseinanderliegen (Doppelboden) und der Kurs über EMA 20 und EMA 50 schließt.
describe('Richtung: Testfall 3, Nasdaq 25.02.2026', () => {
  const roh = JSON.parse(readFileSync(join(process.cwd(), 'src', 'engine', 'fixtures', 'nasdaq-2026-02-25-1d.json'), 'utf8')) as number[][]
  const kerzen: Candle[] = roh.map(([time, open, high, low, close, volume]) => ({ time, open, high, low, close, volume }))
  const r = richtungAus(kerzen)

  it('Fixture stimmt: Kurs 25.329, Swings wie in der Runde', () => {
    expect(kerzen[kerzen.length - 1].close).toBe(25329.04)
    expect(r.hochs.map(Math.round)).toEqual([26165, 25383])
    expect(r.tiefs.map(Math.round)).toEqual([24455, 24387])
  })

  it('die Tiefs gelten als gleich (Doppelboden), die Auflösung ist seitwärts', () => {
    expect(r.tiefVergleich).toBe('gleich')
    expect(r.hochVergleich).toBe('tiefer')
    expect(r.richtung).toBe('seitwaerts')
    expect(bewerteRichtung('seitwaerts', r)).toMatchObject({ stufe: 'richtig', punkte: 1 })
  })

  it('„Abwärtstrend“ ist vertretbar, nicht richtig; „Aufwärtstrend“ ist falsch', () => {
    const ab = bewerteRichtung('ab', r)
    expect(ab).toMatchObject({ stufe: 'vertretbar', punkte: 0.5 })
    expect(ab.text).toMatch(/tiefere Hochs/)
    expect(bewerteRichtung('auf', r).stufe).toBe('falsch')
  })

  it('die Auflösung nennt die Range um 24.000–26.200', () => {
    expect(r.range).toBeDefined()
    expect(r.range!.tief).toBeGreaterThan(23800)
    expect(r.range!.tief).toBeLessThan(24500)
    expect(r.range!.hoch).toBeGreaterThan(26000)
    expect(r.range!.hoch).toBeLessThan(26400)
    expect(r.range!.kerzen).toBeGreaterThanOrEqual(60)
    expect(r.begruendung).toMatch(/Range 2[34]\.\d{3} – 26\.\d{3} seit \d+ Tageskerzen/)
  })
})
