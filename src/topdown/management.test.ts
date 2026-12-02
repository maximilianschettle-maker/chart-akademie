/// <reference types="node" />
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { beendeAusfuehrung, ergebnisAus, orderStreichen, schrittAusfuehrung, simuliereTrade, starteAusfuehrung, type Ausfuehrung, type TradeWahl } from './ausfuehrung'
import { aufBreakEven, bewerteManagement, marken, neuAusgeloest, orderAnpassen, pauseEreignisse, sofortSchliessen, stopVerschieben, teilVerkaufen, zielVerschieben, type Eingriff } from './management'
import { letzterAtr } from '../engine/indikatoren/atr'
import { SCHWELLEN } from '../engine/schwellen'
import type { Candle } from '../types'

const k = (time: number, open: number, high: number, low: number, close: number): Candle => ({ time, open, high, low, close, volume: 1 })
const ok = (e: Eingriff): Ausfuehrung => {
  if (!e.ok) throw new Error(e.fehler)
  return e.a
}
const bis = (a: Ausfuehrung, kerzen: Candle[], index: number): Ausfuehrung => {
  for (let i = a.index + 1; i <= index; i++) a = schrittAusfuehrung(a, kerzen, i)
  return a
}
const zuEnde = (a: Ausfuehrung, kerzen: Candle[]) => ergebnisAus(beendeAusfuehrung(bis(a, kerzen, kerzen.length - 1), kerzen))

// Entscheidung an Kerze 0 (Schluss 100). Buy Stop 101 füllt an Kerze 1, danach läuft der Kurs bis 103,2,
// fällt zurück unter den Einstieg und erreicht das Ziel 104 nicht.
const kerzen = [k(0, 100, 100.5, 99.5, 100), k(1, 100.2, 101.4, 100.1, 101.2), k(2, 101.2, 102.6, 101.1, 102.4), k(3, 102.4, 103.2, 102.2, 103), k(4, 103, 103.1, 100.4, 100.6), k(5, 100.6, 100.8, 99.6, 99.8)]
const wahl: TradeWahl = { richtung: 'long', entry: 101, stop: 100, ziel: 104 }

describe('Management: wartende Order', () => {
  it('streichen: Ergebnis gestrichen, 0R, mit Kerzenzeit im Protokoll', () => {
    let a = starteAusfuehrung(kerzen, 0, { ...wahl, entry: 105, stop: 104, ziel: 108 })!
    a = bis(a, kerzen, 2)
    a = orderStreichen(a, kerzen)
    expect(a).toMatchObject({ status: 'beendet', ohneFill: 'gestrichen' })
    expect(a.protokoll.at(-1)).toMatchObject({ art: 'gestrichen', index: 2, time: 2, eingriff: true })
    expect(ergebnisAus(a)).toMatchObject({ ausgang: 'gestrichen', gefuellt: false, r: 0, eingriffe: 1 })
    // eine gefüllte Order lässt sich nicht mehr streichen
    const offen = bis(starteAusfuehrung(kerzen, 0, wahl)!, kerzen, 1)
    expect(orderStreichen(offen, kerzen)).toBe(offen)
  })

  it('anpassen: Einstieg, Stop und Ziel verschieben; der Ordertyp folgt der Lage zum Kurs', () => {
    const a0 = starteAusfuehrung(kerzen, 0, { ...wahl, entry: 105, stop: 104, ziel: 108 })!
    expect(a0.typ).toBe('stop')
    // Einstieg unter den Kurs gezogen → Buy Limit
    const a1 = ok(orderAnpassen(a0, kerzen, { entry: 99.7, stop: 99 }))
    expect(a1.typ).toBe('limit')
    expect(marken(a1)).toEqual({ entry: 99.7, stop: 99, ziel: 108 })
    expect(a1.protokoll.at(-1)).toMatchObject({ art: 'order-geaendert', eingriff: true })
    expect(a1.protokoll.at(-1)!.text).toMatch(/Einstieg 105 → 99,7.*Stop 104 → 99.*jetzt Buy Limit/)
    // ungültig: Stop über dem Einstieg
    expect(orderAnpassen(a0, kerzen, { stop: 106 })).toMatchObject({ ok: false })
    // die angepasste Order füllt am neuen Einstieg, R am neuen Risiko
    const e = zuEnde(a1, [...kerzen.slice(0, 1), k(1, 100, 100.2, 99.6, 99.9), k(2, 99.9, 108.5, 99.8, 108.2)])
    expect(e).toMatchObject({ fillPreis: 99.7, ausgang: 'ziel', eingriffe: 1 })
    expect(e.r).toBeCloseTo(8.3 / 0.7, 1)
    // die ursprüngliche Wahl bleibt für den Vergleich erhalten
    expect(a1.wahl.entry).toBe(105)
  })

  it('Gültigkeit: verfällt nach N Kerzen oder bei Schlusskurs jenseits der Zone', () => {
    const fern: TradeWahl = { richtung: 'long', entry: 110, stop: 109, ziel: 113 }
    const nachDrei = bis(starteAusfuehrung(kerzen, 0, fern, { kerzen: 3 })!, kerzen, 5)
    expect(nachDrei).toMatchObject({ status: 'beendet', ohneFill: 'verfallen', index: 3 })
    expect(ergebnisAus(nachDrei)).toMatchObject({ ausgang: 'verfallen', r: 0, eingriffe: 0 })
    // Zone 100,2–100,9: Kerze 5 schließt bei 99,8 darunter
    const zone = bis(starteAusfuehrung(kerzen, 0, fern, { zone: { von: 100.2, bis: 100.9 } })!, kerzen, 5)
    expect(zone).toMatchObject({ status: 'beendet', ohneFill: 'verfallen', index: 5 })
    expect(zone.protokoll.at(-1)!.text).toMatch(/unter der Zone/)
  })
})

describe('Management: offener Trade', () => {
  const offen = () => bis(starteAusfuehrung(kerzen, 0, wahl)!, kerzen, 3) // gefüllt bei 101, Kurs 103

  it('Break-even: erst im Gewinn möglich, danach endet der Trade bei 0R statt −1R', () => {
    const knapp = [kerzen[0], k(1, 100.2, 101.2, 100.1, 100.9)]
    const frisch = bis(starteAusfuehrung(knapp, 0, wahl)!, knapp, 1)
    expect(aufBreakEven(frisch, knapp)).toMatchObject({ ok: false, fehler: expect.stringMatching(/im Gewinn/) })
    const a = ok(aufBreakEven(offen(), kerzen))
    expect(marken(a).stop).toBe(101)
    expect(a.protokoll.at(-1)).toMatchObject({ art: 'break-even', index: 3, eingriff: true })
    expect(zuEnde(a, kerzen)).toMatchObject({ ausgang: 'stop', exitPreis: 101, r: 0, eingriffe: 1 })
    expect(simuliereTrade(kerzen, 0, wahl)).toMatchObject({ ausgang: 'stop', r: -1 })
  })

  it('Stop nachziehen und vom Kurs weg: beides geht, das zweite wird als riskanter vermerkt', () => {
    const nach = ok(stopVerschieben(offen(), kerzen, 102))
    expect(nach.protokoll.at(-1)).toMatchObject({ art: 'stop-verschoben', preis: 102 })
    expect(nach.protokoll.at(-1)!.riskanter).toBeUndefined()
    expect(zuEnde(nach, kerzen)).toMatchObject({ ausgang: 'stop', exitPreis: 102, r: 1 })
    const weg = ok(stopVerschieben(offen(), kerzen, 99))
    expect(weg.protokoll.at(-1)).toMatchObject({ riskanter: true })
    // R bleibt am ursprünglichen Risiko: Stop bei 99 = −2R
    expect(zuEnde(weg, [...kerzen, k(6, 99.8, 99.9, 98.5, 98.8)])).toMatchObject({ ausgang: 'stop', exitPreis: 99, r: -2 })
    // über dem Kurs würde er sofort auslösen
    expect(stopVerschieben(offen(), kerzen, 103.5)).toMatchObject({ ok: false })
  })

  it('Ziel verschieben', () => {
    const a = ok(zielVerschieben(offen(), kerzen, 103.1))
    expect(marken(a).ziel).toBe(103.1)
    expect(zuEnde(a, kerzen)).toMatchObject({ ausgang: 'ziel', exitIndex: 4, exitPreis: 103.1, r: 2.1 })
    expect(zielVerschieben(offen(), kerzen, 102.5)).toMatchObject({ ok: false })
  })

  it('Teilverkauf 50 %: die Hälfte zum Marktpreis, der Rest läuft weiter; R addiert sich', () => {
    const a = ok(teilVerkaufen(offen(), kerzen))
    expect(a.status).toBe('offen')
    expect(a.protokoll.at(-1)).toMatchObject({ art: 'teilverkauf', preis: 103, eingriff: true })
    // +2R auf die Hälfte = +1R, der Rest wird bei 100 ausgestoppt = −0,5R
    expect(zuEnde(a, kerzen)).toMatchObject({ ausgang: 'stop', r: 0.5, eingriffe: 1 })
  })

  it('sofort schließen: Ergebnis zum Schlusskurs, Trade beendet', () => {
    const a = ok(sofortSchliessen(offen(), kerzen))
    expect(a).toMatchObject({ status: 'beendet', exitIndex: 3 })
    expect(ergebnisAus(a)).toMatchObject({ ausgang: 'geschlossen', exitPreis: 103, r: 2, eingriffe: 1 })
    expect(sofortSchliessen(a, kerzen)).toMatchObject({ ok: false })
  })
})

describe('Management: Pausen und Bewertung', () => {
  const ctx = { atr: 1, zone: null }

  it('Pause bei Fill, bei Nähe zu Stop und Ziel; jedes Ereignis hält nur einmal an', () => {
    let a = starteAusfuehrung(kerzen, 0, wahl)!
    const start = pauseEreignisse(a, kerzen, ctx).map((e) => e.id)
    a = bis(a, kerzen, 1)
    const anFill = pauseEreignisse(a, kerzen, ctx)
    expect(neuAusgeloest(start, anFill).map((e) => e.id)).toContain('gefuellt')
    a = bis(a, kerzen, 2)
    expect(pauseEreignisse(a, kerzen, ctx).map((e) => e.id)).toEqual([])
    // Ziel 103,2: Kerze 3 schließt bei 103 → näher als 0,3 ATR
    const nahZiel = ok(zielVerschieben(a, kerzen, 103.2))
    const b = bis(nahZiel, kerzen, 3)
    expect(b.status).toBe('beendet') // Hoch 103,2 hat das Ziel erreicht
    const c = bis(ok(zielVerschieben(a, kerzen, 103.25)), kerzen, 3)
    expect(pauseEreignisse(c, kerzen, ctx).map((e) => e.id)).toEqual(['naehe-ziel'])
    expect(neuAusgeloest(['naehe-ziel'], pauseEreignisse(c, kerzen, ctx))).toEqual([])
  })

  it('Pause, wenn die Order nach N Kerzen nicht gefüllt ist und wenn sich der Kurs dem Einstieg nähert', () => {
    const lang = Array.from({ length: 20 }, (_, i) => k(i, 100, 100.4, 99.6, 100))
    let a = starteAusfuehrung(lang, 0, { richtung: 'long', entry: 103, stop: 102, ziel: 106 })!
    a = bis(a, lang, SCHWELLEN.replay.ungefuelltKerzen - 1)
    expect(pauseEreignisse(a, lang, ctx).map((e) => e.id)).toEqual([])
    a = bis(a, lang, SCHWELLEN.replay.ungefuelltKerzen)
    expect(pauseEreignisse(a, lang, ctx).map((e) => e.id)).toEqual(['ungefuellt'])
    const nah = starteAusfuehrung(lang, 0, { richtung: 'long', entry: 100.2, stop: 99, ziel: 103 })!
    expect(pauseEreignisse(nah, lang, ctx).map((e) => e.id)).toEqual(['naehe-einstieg'])
  })

  it('Bewertung: ohne Eingriff, Break-even mit Differenz, Stop vom Kurs weg ist schlecht', () => {
    const ohne = simuliereTrade(kerzen, 0, wahl)
    const nichts = bis(starteAusfuehrung(kerzen, 0, wahl)!, kerzen, 5)
    expect(bewerteManagement(nichts, ergebnisAus(nichts), ohne, kerzen, ctx)).toMatchObject({ urteil: 'kein-eingriff', differenzR: null })
    const be = bis(ok(aufBreakEven(bis(starteAusfuehrung(kerzen, 0, wahl)!, kerzen, 3), kerzen)), kerzen, 5)
    expect(bewerteManagement(be, ergebnisAus(be), ohne, kerzen, ctx)).toMatchObject({ urteil: 'neutral', differenzR: 1 })
    const weg = bis(ok(stopVerschieben(bis(starteAusfuehrung(kerzen, 0, wahl)!, kerzen, 3), kerzen, 99.7)), kerzen, 5)
    const b = bewerteManagement(weg, ergebnisAus(weg), ohne, kerzen, ctx)
    expect(b.urteil).toBe('schlecht')
    expect(b.punkte.join(' ')).toMatch(/vergrößert das Risiko/)
  })
})

// Testfall 4: Nasdaq 15 min, Entscheidung an Kerze 120 (08.10.2026 14:30 UTC), Zone 30.904–31.159, Buy Stop 31.159.
// Neun Kerzen später (16:45) schließt der Kurs bei 30.761 unter der Zone.
describe('Management: Testfall 4, Pause beim Schluss unter der Zone und Order streichen', () => {
  const roh = JSON.parse(readFileSync(join(process.cwd(), 'src', 'engine', 'fixtures', 'nasdaq-2026-10-08-15m.json'), 'utf8')) as number[][]
  const c: Candle[] = roh.map(([time, open, high, low, close, volume]) => ({ time, open, high, low, close, volume }))
  const w: TradeWahl = { richtung: 'long', entry: 31159, stop: 30904, ziel: 31704 }
  const ctx = { atr: letzterAtr(c, 120, 14), zone: { von: 30904, bis: 31159 } }

  /** läuft wie das Replay: Schritt für Schritt, hält beim ersten neuen Ereignis */
  function bisZurPause(a: Ausfuehrung): { a: Ausfuehrung; gruende: string[] } {
    let aktiv = pauseEreignisse(a, c, ctx).map((e) => e.id as string)
    for (let i = a.index + 1; i < c.length && a.status !== 'beendet'; i++) {
      a = schrittAusfuehrung(a, c, i)
      const jetzt = pauseEreignisse(a, c, ctx)
      const neu = neuAusgeloest(aktiv, jetzt)
      if (neu.length) return { a, gruende: neu.map((e) => e.id) }
      aktiv = jetzt.map((e) => e.id)
    }
    return { a, gruende: [] }
  }

  it('das Replay pausiert an Kerze 129 (16:45 UTC) mit „Setup ungültig“, die Order ist da noch nicht gefüllt', () => {
    const { a, gruende } = bisZurPause(starteAusfuehrung(c, 120, w)!)
    expect(a.index).toBe(129)
    expect(new Date(c[129].time * 1000).toISOString()).toBe('2026-10-08T16:45:00.000Z')
    expect(c[129].close).toBeLessThan(30904)
    expect(gruende).toEqual(['setup-ungueltig'])
    expect(a.status).toBe('wartet')
    expect(pauseEreignisse(a, c, ctx)[0].text).toMatch(/schließt unter der Zone.*Order streichen/)
  })

  it('dort gestrichen: Ergebnis gestrichen (0R), Management gut; ohne Eingriff nicht ausgelöst (0R)', () => {
    const { a } = bisZurPause(starteAusfuehrung(c, 120, w)!)
    const weg = orderStreichen(a, c)
    const ergebnis = ergebnisAus(weg)
    const ohne = simuliereTrade(c, 120, w)
    expect(ergebnis).toMatchObject({ ausgang: 'gestrichen', r: 0, gefuellt: false })
    expect(ohne).toMatchObject({ ausgang: 'nicht ausgelöst', r: 0 })
    const b = bewerteManagement(weg, ergebnis, ohne, c, ctx)
    expect(b).toMatchObject({ urteil: 'gut', differenzR: 0 })
    expect(b.punkte[0]).toMatch(/gestrichen, nachdem das Setup ungültig wurde.*9 Kerzen/)
    expect(weg.protokoll.map((p) => [p.art, p.index])).toEqual([
      ['gesetzt', 120],
      ['gestrichen', 129],
    ])
  })

  it('mit Gültigkeit „bis Schluss jenseits der Zone“ verfällt die Order an derselben Kerze von selbst', () => {
    let a = starteAusfuehrung(c, 120, w, { zone: ctx.zone })!
    for (let i = 121; i < c.length && a.status !== 'beendet'; i++) a = schrittAusfuehrung(a, c, i)
    expect(a).toMatchObject({ status: 'beendet', ohneFill: 'verfallen', index: 129 })
  })
})
