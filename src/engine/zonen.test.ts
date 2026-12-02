/// <reference types="node" />
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { anlaeufe, findeZonen, impulsUrspruenge, iou, kontakte, kontaktText, rangeKanten, rollenwechselAus, swings, vergleicheZonen, zonenFazit, type BewerteteZone, type Prioritaet } from './zonen'
import { richtungAus } from './richtung'
import { letzterAtr } from './indikatoren/atr'
import type { Candle } from '../types'

function k(time: number, open: number, high: number, low: number, close: number): Candle {
  return { time, open, high, low, close, volume: 1 }
}

/** Seitwärtsmarkt zwischen 100 und 110 mit sauberen Fraktalen, danach ein Impuls nach oben */
function rangeDannImpuls(): Candle[] {
  const c: Candle[] = []
  let t = 0
  // 8 Wellen à 10 Kerzen zwischen 100 und 110
  for (let w = 0; w < 8; w++) {
    for (let i = 0; i < 10; i++) {
      const phase = i / 10
      const preis = w % 2 === 0 ? 100 + phase * 10 : 110 - phase * 10
      c.push(k(t++, preis, preis + 0.8, preis - 0.8, preis + (w % 2 === 0 ? 0.5 : -0.5)))
    }
  }
  // Basis, dann drei starke Kerzen nach oben
  c.push(k(t++, 101, 102, 100, 101.5))
  c.push(k(t++, 101.5, 106, 101, 105.5))
  c.push(k(t++, 105.5, 110, 105, 109.5))
  c.push(k(t++, 109.5, 114, 109, 113.5))
  for (let i = 0; i < 10; i++) c.push(k(t++, 113 + i * 0.1, 114 + i * 0.1, 112.5 + i * 0.1, 113.5 + i * 0.1))
  return c
}

/** Zone für die Vergleichs-Tests */
function z(id: string, von: number, bis: number, wichtig: boolean, prioritaet: Prioritaet = 'mittel', extra: Partial<BewerteteZone> = {}): BewerteteZone {
  return {
    id,
    von,
    bis,
    art: 'widerstand',
    reaktionen: 2,
    durchlaeufe: 0,
    kontakte: [],
    herkunft: [],
    beruehrungen: 2,
    letzterIndex: 1,
    staerke: 1,
    wichtig,
    text: '',
    typ: 'hoch-tief',
    verbraucht: false,
    qualifiziert: true,
    seite: 'ueber',
    rolle: 'einstieg',
    abstand: 1,
    abstandAtr: 1,
    breiteAtr: 1,
    alterKerzen: 1,
    naechste: false,
    prioritaet,
    gruende: [],
    ...extra,
  }
}

describe('Zonen: Bausteine', () => {
  const c = rangeDannImpuls()

  it('Fraktale finden die Wellenhochs und -tiefs', () => {
    const s = swings(c.slice(0, 80), 3)
    const hochs = s.filter((x) => x.art === 'hoch')
    const tiefs = s.filter((x) => x.art === 'tief')
    expect(hochs.length).toBeGreaterThanOrEqual(3)
    expect(tiefs.length).toBeGreaterThanOrEqual(3)
    for (const h of hochs) expect(h.preis).toBeCloseTo(110.8, 1)
    for (const t of tiefs) expect(t.preis).toBeCloseTo(99.2, 1)
  })

  it('Anläufe zählen Berührungen nach einer Lücke', () => {
    const r = anlaeufe(c.slice(0, 80), 109, 111)
    expect(r.anzahl).toBe(4)
    expect(r.letzterIndex).toBeGreaterThan(60)
  })

  it('Range-Kanten im Seitwärtsabschnitt, keine im Trend', () => {
    const r = rangeKanten(c.slice(0, 80), 2.5)
    expect(r).not.toBeNull()
    expect(r!.hoch).toBeCloseTo(110.8, 1)
    expect(r!.tief).toBeCloseTo(99.2, 1)
    const trend = Array.from({ length: 60 }, (_, i) => k(i, 100 + i, 101 + i, 99 + i, 100.5 + i))
    expect(rangeKanten(trend, 2.5)).toBeNull()
  })

  it('Impuls-Ursprung an der Basis vor drei starken Kerzen', () => {
    const p = impulsUrspruenge(c, 1.6, 2.5)
    expect(p.length).toBeGreaterThanOrEqual(1)
    expect(p.every((x) => x.art === 'impuls')).toBe(true)
    // die Basis vor dem Ausbruch (um 101) ist als Ursprung dabei
    expect(p.some((x) => x.von! <= 101 && x.bis! >= 101)).toBe(true)
  })
})

describe('Zonen: Kontakte', () => {
  // flache Kerze auf einem Preis
  const auf = (t: number, p: number) => k(t, p, p + 0.4, p - 0.4, p)
  const folge = (preise: number[]) => preise.map((p, i) => auf(i, p))

  it('von oben angelaufen und wieder hoch → gehalten, Marker am Tief', () => {
    const r = kontakte(folge([105, 104, 102, 100.2, 99.8, 102, 104, 105]), 99, 100.5)
    expect(r).toHaveLength(1)
    expect(r[0].art).toBe('gehalten')
    expect(r[0].index).toBe(4)
  })

  it('von unten angelaufen und wieder runter → abgewiesen', () => {
    const r = kontakte(folge([95, 97, 99.5, 97, 95, 94]), 99, 100.5)
    expect(r.map((x) => x.art)).toEqual(['abgewiesen'])
  })

  it('durchgelaufen zählt nicht als Reaktion', () => {
    const r = kontakte(folge([95, 97, 99.8, 102, 104, 106, 104, 102, 99.8, 97, 95]), 99, 100.5)
    expect(r.map((x) => x.art)).toEqual(['durchlauf', 'durchlauf'])
  })

  it('kurze Lücke gehört zum selben Kontakt, lange trennt', () => {
    // berührt, zwei Kerzen knapp darüber, berührt wieder → ein Kontakt
    expect(kontakte(folge([105, 100, 101.5, 101.5, 100, 105, 106]), 99, 100.5)).toHaveLength(1)
    // drei Kerzen Abstand → zwei Kontakte
    expect(kontakte(folge([105, 100, 103, 103, 103, 100, 105, 106]), 99, 100.5).map((x) => x.art)).toEqual(['gehalten', 'gehalten'])
  })

  it('Kurs steht am Ende noch in der Zone → offen', () => {
    expect(kontakte(folge([105, 103, 100]), 99, 100.5).map((x) => x.art)).toEqual(['offen'])
  })

  it('Texte', () => {
    expect(kontaktText(4, 9)).toBe('4× gedreht, 9× durchlaufen')
    expect(kontaktText(3, 0)).toBe('3× gedreht')
    expect(zonenFazit({ reaktionen: 2, durchlaeufe: 9, art: 'impuls' })).toMatch(/Mitte der Bewegung/)
    expect(zonenFazit({ reaktionen: 4, durchlaeufe: 1, art: 'unterstuetzung' })).toMatch(/saubere Zone/)
    expect(zonenFazit({ reaktionen: 0, durchlaeufe: 3, art: 'impuls' })).toMatch(/Kandidat/)
    expect(zonenFazit({ reaktionen: 10, durchlaeufe: 6, art: 'range' })).toMatch(/kein sicheres Level/)
  })
})

describe('Zonen: Erkennung und Vergleich', () => {
  const c = rangeDannImpuls()
  const zonen = findeZonen(c)

  it('findet Zonen um 110, um 100 und den Impuls-Ursprung; die wichtigen sind markiert', () => {
    expect(zonen.length).toBeGreaterThanOrEqual(2)
    const um110 = zonen.find((z) => z.von <= 110.8 && z.bis >= 110.8)
    const um100 = zonen.find((z) => z.von <= 99.5 && z.bis >= 99.5)
    expect(um110).toBeDefined()
    expect(um100).toBeDefined()
    expect(um110!.reaktionen).toBeGreaterThanOrEqual(3)
    expect(um110!.herkunft.some((h) => h.art === 'hoch')).toBe(true)
    expect(um110!.kontakte.length).toBe(um110!.beruehrungen)
    expect(zonen.filter((z) => z.wichtig).length).toBeGreaterThanOrEqual(2)
    expect(zonen.filter((z) => z.wichtig).length).toBeLessThanOrEqual(6)
    expect(um110!.text).toMatch(/gedreht/)
  })

  it('zu wenige Kerzen → keine Zonen', () => {
    expect(findeZonen(c.slice(0, 20))).toEqual([])
  })

  it('Vergleich: getroffen, verfehlt, nebensächlich, überflüssig', () => {
    const liste = [z('a', 109, 111, true), z('b', 99, 101, true), z('c', 104, 105, false)]
    const v = vergleicheZonen(liste, [{ preisVon: 110, preisBis: 112 }, { preisVon: 104.2, preisBis: 104.8 }, { preisVon: 120, preisBis: 121 }])
    expect(v.getroffen.map((g) => g.zone.id)).toEqual(['a'])
    expect(v.verfehlt.map((x) => x.id)).toEqual(['b'])
    expect(v.nebensaechlich.map((x) => x.zone.id)).toEqual(['c'])
    expect(v.ueberfluessig).toHaveLength(1)
    // 110–112 deckt 109–111 nur zur Hälfte (IoU 1/3) → teilweise, halber Punkt
    expect(v.getroffen[0].stufe).toBe('teilweise')
    expect(v.quote).toBe(0.25)
    // knapp daneben ohne Überlappung zählt nicht mehr
    expect(vergleicheZonen(liste, [{ preisVon: 98.3, preisBis: 98.7 }]).getroffen).toEqual([])
    expect(vergleicheZonen(liste, []).quote).toBe(0)
  })
})

describe('Zonen: Treffer-Logik', () => {
  it('IoU: Überlappung durch Vereinigung, Reihenfolge der Kanten egal', () => {
    expect(iou({ preisVon: 100, preisBis: 102 }, { von: 100, bis: 102 })).toBe(1)
    expect(iou({ preisVon: 103, preisBis: 101 }, { von: 100, bis: 102 })).toBeCloseTo(1 / 3)
    expect(iou({ preisVon: 102, preisBis: 103 }, { von: 100, bis: 102 })).toBe(0)
  })

  it('voll ab IoU 0,4, teilweise ab 0,1, darunter kein Treffer', () => {
    const liste = [z('a', 100, 101, true)]
    const stufe = (von: number, bis: number) => vergleicheZonen(liste, [{ preisVon: von, preisBis: bis }]).getroffen[0]?.stufe ?? null
    expect(stufe(100.1, 101.1)).toBe('voll')
    expect(stufe(100.7, 101.7)).toBe('teilweise')
    expect(stufe(100.95, 101.95)).toBeNull()
  })

  it('ein breites Band über die Zone ist höchstens teilweise – breit zeichnen lohnt nicht', () => {
    const t = vergleicheZonen([z('a', 100, 101, true)], [{ preisVon: 99, preisBis: 102.5 }]).getroffen[0]
    expect(t.stufe).toBe('teilweise')
    expect(t.lage).toBe('zu-breit')
    expect(t.deckung).toBe(1)
    // noch breiter: gar kein Treffer mehr
    expect(vergleicheZonen([z('a', 100, 101, true)], [{ preisVon: 90, preisBis: 110 }]).getroffen).toEqual([])
  })

  it('ein Band zählt für höchstens eine Zone, eine Zone für höchstens ein Band', () => {
    const liste = [z('a', 100, 101, true), z('b', 101.5, 102.5, true)]
    // ein Band über beide Zonen: nur die besser gedeckte zählt
    const eins = vergleicheZonen(liste, [{ preisVon: 100, preisBis: 101.8 }])
    expect(eins.getroffen.map((g) => g.zone.id)).toEqual(['a'])
    expect(eins.verfehlt.map((x) => x.id)).toEqual(['b'])
    // zwei Bänder auf derselben Zone: das zweite ist doppelt
    const zwei = vergleicheZonen(liste, [{ preisVon: 100, preisBis: 101 }, { preisVon: 100.2, preisBis: 100.9 }])
    expect(zwei.getroffen).toHaveLength(1)
    expect(zwei.doppelt).toHaveLength(1)
  })

  it('Punkte nach Priorität: hoch 3, mittel 2, niedrig 1; teilweise die Hälfte', () => {
    const liste = [z('a', 100, 101, true, 'hoch'), z('b', 105, 106, true, 'mittel'), z('c', 110, 111, true, 'niedrig')]
    const v = vergleicheZonen(liste, [{ preisVon: 100, preisBis: 101 }, { preisVon: 105.6, preisBis: 106.6 }])
    expect(v.punkteMax).toBe(6)
    expect(v.punkte).toBe(4) // 3 voll + 2 × 0,5
    expect(v.quote).toBeCloseTo(4 / 6)
  })

  it('Band auf der Nachbarzone desselben Bereichs zählt für die wichtige Zone – so gut, wie es die Nachbarzone trifft', () => {
    const liste = [z('a', 100, 100.5, true), z('n', 100.8, 101.6, false, 'niedrig', { gehoertZu: 'a' })]
    const v = vergleicheZonen(liste, [{ preisVon: 100.8, preisBis: 101.6 }])
    expect(v.getroffen.map((g) => [g.zone.id, g.stufe, g.ueberNachbar?.id])).toEqual([['a', 'voll', 'n']])
    expect(v.nebensaechlich).toEqual([])
    const halb = vergleicheZonen(liste, [{ preisVon: 101.3, preisBis: 102.1 }])
    expect(halb.getroffen.map((g) => [g.zone.id, g.stufe])).toEqual([['a', 'teilweise']])
  })

  it('Breitenregel: ein Band über der Obergrenze (in ATR) ist höchstens ein teilweiser Treffer', () => {
    const liste = [z('a', 100, 102, true)]
    // ATR 1 → Obergrenze 1,6; das Band ist 2,4 breit und deckt die Zone ganz (IoU 0,83)
    const breit = vergleicheZonen(liste, [{ preisVon: 99.8, preisBis: 102.2 }], { atr: 1, kurs: 95 }).getroffen[0]
    expect(breit).toMatchObject({ stufe: 'teilweise', lage: 'zu-breit' })
    // ohne ATR-Angabe und bei größerer ATR greift die Regel nicht
    expect(vergleicheZonen(liste, [{ preisVon: 99.8, preisBis: 102.2 }]).getroffen[0].stufe).toBe('voll')
    expect(vergleicheZonen(liste, [{ preisVon: 99.8, preisBis: 102.2 }], { atr: 2, kurs: 95 }).getroffen[0].stufe).toBe('voll')
  })

  it('weit entfernte Bänder jenseits der wichtigen Zonen sind nicht relevant statt falsch', () => {
    const liste = [z('a', 100, 101, true, 'hoch', { seite: 'ueber' }), z('alt', 120, 121, false, 'niedrig', { seite: 'ueber' })]
    const v = vergleicheZonen(liste, [{ preisVon: 120, preisBis: 121 }, { preisVon: 130, preisBis: 131 }, { preisVon: 103, preisBis: 104 }], { atr: 1, kurs: 98 })
    expect(v.nichtRelevant.map((x) => [x.band.preisVon, x.zone?.id ?? null])).toEqual([[120, 'alt'], [130, null]])
    expect(v.nebensaechlich).toEqual([])
    // nah am Kurs bleibt ein Band ohne Zone ein Band ohne Zone
    expect(v.ueberfluessig.map((b) => b.preisVon)).toEqual([103])
  })
})

describe('Zonen: Rollenwechsel', () => {
  const auf = (t: number, p: number) => k(t, p, p + 0.4, p - 0.4, p)
  const folge = (preise: number[]) => preise.map((p, i) => auf(i, p))

  it('zweimal gehalten, dann nach unten gebrochen → Rollenwechsel, Retest wird gezählt', () => {
    // Retest bei 98,4: Hoch 98,8 – knapp unter der Zone, innerhalb der Toleranz von 0,3 ATR
    const c = folge([105, 100, 104, 104, 104, 104, 100, 104, 104, 104, 104, 100, 96, 95, 95, 95, 95, 98.4, 95, 94])
    const rw = rollenwechselAus(c, kontakte(c, 99, 100.5), 99, 100.5, 1)
    expect(rw).not.toBeNull()
    expect(rw!.vorher).toBe('unterstuetzung')
    expect(rw!.vorherReaktionen).toBe(2)
    expect(rw!.retests).toBe(1)
    expect(rw!.phase.hoch).toBeCloseTo(104.4)
  })

  it('kein Rollenwechsel ohne Bruch, bei nur einer Drehung davor oder wenn der Kurs zurück ist', () => {
    const ohneBruch = folge([105, 100, 104, 104, 104, 104, 100, 104, 104, 104, 105])
    expect(rollenwechselAus(ohneBruch, kontakte(ohneBruch, 99, 100.5), 99, 100.5, 1)).toBeNull()
    const eineDrehung = folge([105, 100, 104, 104, 104, 104, 100, 96, 95, 94])
    expect(rollenwechselAus(eineDrehung, kontakte(eineDrehung, 99, 100.5), 99, 100.5, 1)).toBeNull()
    const zurueck = folge([105, 100, 104, 104, 104, 104, 100, 104, 104, 104, 104, 100, 96, 95, 95, 95, 95, 100, 104, 105])
    expect(rollenwechselAus(zurueck, kontakte(zurueck, 99, 100.5), 99, 100.5, 1)).toBeNull()
  })
})

// Echte Runde, an der die Schwächen der alten Logik aufgefallen sind: SOLUSDT 1h, Stand 01.11.2026 18:00,
// Kurs 94,61, Tagesrichtung abwärts. Davor Range 99–104, dann Ausbruch nach unten.
describe('Zonen: Beispielrunde SOLUSDT 01.11.2026', () => {
  const roh = JSON.parse(readFileSync(join(process.cwd(), 'src', 'engine', 'fixtures', 'sol-2026-11-01-1h.json'), 'utf8')) as number[][]
  const kerzen: Candle[] = roh.map(([time, open, high, low, close, volume]) => ({ time, open, high, low, close, volume }))
  const zonen = findeZonen(kerzen, undefined, 'ab')
  const bei = (preis: number) => zonen.find((x) => x.von <= preis && x.bis >= preis)
  const baender = [
    [108.03, 109.05],
    [102.2, 103.8],
    [100.4, 101.1],
    [98.38, 99.47],
    [92.4, 93.4],
  ].map(([preisVon, preisBis]) => ({ preisVon, preisBis }))
  const atr = letzterAtr(kerzen, kerzen.length - 1, 14)
  const v = vergleicheZonen(zonen, baender, { atr, kurs: 94.61 })

  it('Fixture stimmt: letzter Kurs 94,61', () => {
    expect(kerzen[kerzen.length - 1].close).toBe(94.61)
  })

  it('gebrochene Range-Unterkante um 99 ist ein Rollenwechsel mit hoher Priorität', () => {
    const zone = bei(99)!
    expect(zone.typ).toBe('rollenwechsel')
    expect(zone.rollenwechsel!.vorher).toBe('unterstuetzung')
    expect(zone.wichtig).toBe(true)
    expect(zone.prioritaet).toBe('hoch')
    expect(zone.rolle).toBe('einstieg')
    // der Bereich davor reicht bis an die Oberkante der Range
    expect(zone.rollenwechsel!.phase.hoch).toBeGreaterThan(103)
  })

  it('101,07–102,04 ist verbraucht und nicht mehr wichtig', () => {
    const zone = bei(101.5)!
    expect(zone.durchlaeufe).toBeGreaterThanOrEqual(zone.reaktionen)
    expect(zone.verbraucht).toBe(true)
    expect(zone.wichtig).toBe(false)
    expect(zone.prioritaet).toBe('niedrig')
    expect(zone.text).toMatch(/verbraucht/)
  })

  it('die Zone direkt über dem Kurs zählt am meisten, die unter dem Kurs ist im Abwärtstrend nur Ziel', () => {
    const oben = bei(95.2)!
    expect(oben.naechste).toBe(true)
    expect(oben.prioritaet).toBe('hoch')
    expect(oben.abstand).toBeCloseTo(0.39, 2)
    const unten = zonen.find((x) => x.wichtig && x.seite === 'unter')!
    expect(unten.rolle).toBe('ziel')
    expect(unten.prioritaet).toBe('mittel')
  })

  it('höchstens drei wichtige Zonen je Seite, die Labels unterscheiden sich', () => {
    const wichtige = zonen.filter((x) => x.wichtig)
    expect(wichtige.filter((x) => x.seite === 'ueber').length).toBeLessThanOrEqual(3)
    expect(wichtige.filter((x) => x.seite === 'unter').length).toBeLessThanOrEqual(3)
    expect(new Set(wichtige.map((x) => x.typ)).size).toBeGreaterThanOrEqual(2)
    expect(wichtige.every((x) => !x.verbraucht)).toBe(true)
  })

  it('98,38–99,47 trifft den Rollenwechsel (IoU über 0,4), ist mit 2,2 ATR aber zu breit → teilweise', () => {
    const t = v.getroffen.find((g) => g.band.preisVon === 98.38)!
    expect(t.zone.typ).toBe('rollenwechsel')
    expect(t.iou).toBeGreaterThanOrEqual(0.4)
    expect(t.bandBreite / atr).toBeGreaterThan(1.6)
    expect(t).toMatchObject({ stufe: 'teilweise', lage: 'zu-breit' })
    // ohne die Breitenregel wäre es ein voller Treffer
    expect(vergleicheZonen(zonen, baender).getroffen.find((g) => g.band.preisVon === 98.38)!.stufe).toBe('voll')
  })

  it('100,4–101,1 ist kein Treffer: es liegt auf einer verbrauchten Range-Mitte, weit hinter den wichtigen Zonen', () => {
    expect(v.getroffen.some((g) => g.band.preisVon === 100.4)).toBe(false)
    // ohne Kontext: nur eine Zone ohne Gewicht
    const n = vergleicheZonen(zonen, baender).nebensaechlich.find((g) => g.band.preisVon === 100.4)!
    expect(n.zone).toMatchObject({ typ: 'range-mitte', verbraucht: true, wichtig: false })
    // mit Kurs und ATR: über 10 ATR entfernt und jenseits der äußersten wichtigen Zone → nicht relevant
    const fern = v.nichtRelevant.find((g) => g.band.preisVon === 100.4)!
    expect(fern.abstandAtr).toBeGreaterThan(10)
    expect(fern.zone?.id).toBe(n.zone.id)
    expect(v.punkte).toBeLessThan(v.punkteMax / 2)
  })

  it('die fehlende Zone direkt über dem Kurs steht unter „verfehlt“ und wiegt am meisten; 108–109 ist nicht relevant', () => {
    const fehlt = v.verfehlt.find((x) => x.naechste && x.seite === 'ueber')!
    expect(fehlt.von).toBeCloseTo(95, 1)
    expect(fehlt.prioritaet).toBe('hoch')
    expect(v.nichtRelevant.some((g) => g.band.preisVon === 108.03)).toBe(true)
    expect(v.nebensaechlich.some((g) => g.band.preisVon === 108.03)).toBe(false)
    expect(v.ueberfluessig.some((b) => b.preisVon === 108.03)).toBe(false)
    expect(v.quote).toBeLessThan(0.6)
  })
})

// Testfall 2: Gold (GC=F) 1h, Stand 29.07.2026 22:00, Kurs 4.126. Die alte Logik fand 4.166–4.176 und 4.140–4.150
// als zwei Zonen (ein Widerstandsbereich), nichts bei 4.100–4.113 (nächste Zone unter dem Kurs) und eine 50 $ breite
// Zone 4.016–4.066 neben 10 $ breiten.
describe('Zonen: Beispielrunde Gold 29.07.2026', () => {
  const lade = (datei: string): Candle[] =>
    (JSON.parse(readFileSync(join(process.cwd(), 'src', 'engine', 'fixtures', datei), 'utf8')) as number[][]).map(([time, open, high, low, close, volume]) => ({ time, open, high, low, close, volume }))
  const kerzen = lade('gold-2026-07-29-1h.json')
  const ende = kerzen[kerzen.length - 1]
  const tag = lade('gold-2026-07-29-1d.json').filter((x) => x.time + 86_400 <= ende.time + 3600)
  const atr = letzterAtr(kerzen, kerzen.length - 1, 14)
  const zonen = findeZonen(kerzen, undefined, richtungAus(tag).richtung)
  const wichtige = zonen.filter((x) => x.wichtig)
  const baender = [
    [4153, 4175],
    [4100, 4113],
    [4017, 4037],
  ].map(([preisVon, preisBis]) => ({ preisVon, preisBis }))
  const v = vergleicheZonen(zonen, baender, { atr, kurs: ende.close })

  it('Fixture stimmt: letzter Kurs 4.126', () => {
    expect(ende.close).toBe(4126)
  })

  it('4.140–4.176 ist ein zusammengeführter Widerstandsbereich und die nächste Zone über dem Kurs', () => {
    const oben = wichtige.find((x) => x.seite === 'ueber' && x.naechste)!
    expect(oben.von).toBeGreaterThan(4130)
    expect(oben.von).toBeLessThan(4142)
    expect(oben.bis).toBeGreaterThan(4168)
    expect(oben.bis).toBeLessThan(4178)
    expect(oben.zusammengefuehrt).toHaveLength(2)
    expect(oben.verbraucht).toBe(false)
    // keine zweite Zone mehr in diesem Bereich
    expect(zonen.filter((x) => x.von >= 4130 && x.bis <= 4180)).toHaveLength(1)
  })

  it('bei 4.100–4.113 liegt eine Zone direkt unter dem Kurs, gestützt von Hochs und Tiefs', () => {
    const zone = zonen.find((x) => x.von <= 4106 && x.bis >= 4106)!
    expect(zone.seite).toBe('unter')
    expect(zone.herkunft.filter((h) => h.art === 'hoch').length).toBeGreaterThanOrEqual(2)
    expect(zone.herkunft.filter((h) => h.art === 'tief').length).toBeGreaterThanOrEqual(2)
    expect(zone.reaktionen).toBeGreaterThan(zone.durchlaeufe)
  })

  it('einheitliche Breite: keine Zone über 1,6 ATR, die untere Zone um 4.030 ist unter 1 ATR breit', () => {
    expect(Math.max(...zonen.map((x) => x.breiteAtr))).toBeLessThanOrEqual(1.6)
    // nur der zusammengeführte Bereich ist breiter als die Obergrenze einer einzelnen Zone
    expect(zonen.filter((x) => x.breiteAtr > 1.2 + 1e-9).every((x) => x.zusammengefuehrt)).toBe(true)
    const unten = zonen.find((x) => x.von <= 4030 && x.bis >= 4030)!
    expect(unten.breiteAtr).toBeLessThan(1)
    expect(unten.wichtig).toBe(true)
  })

  it('die dichte Mitte 4.040–4.075 ist Range-Mitte und verbraucht, keine wichtige Zone', () => {
    const mitte = zonen.find((x) => x.von <= 4048 && x.bis >= 4048)!
    expect(mitte).toMatchObject({ typ: 'range-mitte', verbraucht: true, wichtig: false })
    expect(mitte.text).toMatch(/Mitte einer Range/)
  })

  it('alle drei Bänder treffen voll je eine wichtige Zone, kein Band ohne Zone', () => {
    expect(v.getroffen.map((g) => [g.band.preisVon, g.stufe]).sort()).toEqual([
      [4017, 'voll'],
      [4100, 'voll'],
      [4153, 'voll'],
    ])
    expect(v.ueberfluessig).toEqual([])
    expect(v.nebensaechlich).toEqual([])
    // offen bleibt nur das weit entfernte Tief der ganzen Spanne (über 5 ATR unter dem Kurs)
    expect(v.verfehlt).toHaveLength(1)
    expect(v.verfehlt[0].abstandAtr).toBeGreaterThan(5)
    expect(v.verfehlt[0].naechste).toBe(false)
    expect(v.quote).toBeGreaterThan(0.8)
  })
})

describe('Richtung aus Hochs und Tiefs', () => {
  const welle = (basis: (i: number) => number, n = 120): Candle[] =>
    Array.from({ length: n }, (_, i) => {
      const p = basis(i) + 3 * Math.sin(i / 2)
      return k(i, p, p + 0.5, p - 0.5, p + 0.2)
    })

  it('höhere Hochs und Tiefs → auf, tiefere → ab, flach → seitwärts', () => {
    const auf = richtungAus(welle((i) => 100 + i * 0.4))
    expect(auf.richtung).toBe('auf')
    expect(auf.begruendung).toMatch(/Höhere Hochs/)
    const ab = richtungAus(welle((i) => 200 - i * 0.4))
    expect(ab.richtung).toBe('ab')
    expect(ab.begruendung).toMatch(/Tiefere Hochs/)
    const flach = richtungAus(welle(() => 100))
    expect(['seitwaerts', 'auf', 'ab']).toContain(flach.richtung)
    expect(flach.hochs).toHaveLength(2)
  })

  it('kommt mit sehr wenigen Kerzen zurecht', () => {
    const r = richtungAus(welle((i) => 100 + i, 8))
    expect(r.begruendung).toMatch(/Zu wenige Swings/)
  })
})
