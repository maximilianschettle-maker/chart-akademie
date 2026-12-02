/// <reference types="node" />
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { bewerteWendepunkte, diagnose, wendepunkteVon, wendepunktFazit } from './wendepunkte'
import { findeZonen, vergleicheZonen } from './zonen'
import { letzterAtr } from './indikatoren/atr'
import type { Candle } from '../types'

// Gold 1h, Stand 29.07.2026 (Testfall 2): wichtige Zonen um 4.135–4.173, 4.098–4.120, 4.021–4.038 und 3.963–3.988
const kerzen: Candle[] = (JSON.parse(readFileSync(join(process.cwd(), 'src', 'engine', 'fixtures', 'gold-2026-07-29-1h.json'), 'utf8')) as number[][]).map(([time, open, high, low, close, volume]) => ({ time, open, high, low, close, volume }))
const atr = letzterAtr(kerzen, kerzen.length - 1, 14)
const zonen = findeZonen(kerzen, undefined, 'seitwaerts')
const ctx = { atr, intervallSek: 3600 }
const bei = (preis: number) => zonen.find((z) => z.von <= preis && z.bis >= preis)!
const punktVon = (preis: number) => {
  const z = bei(preis)
  const h = z.herkunft.find((x) => x.art === 'hoch' || x.art === 'tief')!
  return { preis: h.preis, zeit: h.time }
}

describe('Wendepunkte antippen', () => {
  it('jede Zone hat Wendepunkte aus Herkunft und Drehungen', () => {
    expect(wendepunkteVon(bei(4106)).length).toBeGreaterThanOrEqual(4)
  })

  it('Tipp auf einem Hoch der Zone trifft; gleicher Preis zu einer ganz anderen Zeit trifft nicht', () => {
    const p = punktVon(4106)
    const w = bewerteWendepunkte(zonen, [p], ctx)
    expect(w.tipps[0].zone?.id).toBe(bei(4106).id)
    expect(w.erkannt).toEqual([bei(4106).id])
    // zwei Kerzen daneben zählt noch, weit weg von jedem Wendepunkt der Zone nicht
    expect(bewerteWendepunkte(zonen, [{ preis: p.preis, zeit: p.zeit + 2 * 3600 }], ctx).erkannt).toHaveLength(1)
    const zeiten = wendepunkteVon(bei(4106)).map((x) => x.time)
    const fern = Math.min(...zeiten) - 40 * 3600
    expect(bewerteWendepunkte(zonen, [{ preis: p.preis, zeit: fern }], ctx)).toMatchObject({ erkannt: [], daneben: 1 })
    // ohne Zeit zählt nur der Preis
    expect(bewerteWendepunkte(zonen, [{ preis: p.preis }], ctx).erkannt).toHaveLength(1)
  })

  it('Tipp in der verbrauchten Range-Mitte zählt als schwach, Tipp im Leeren als daneben', () => {
    const mitte = punktVon(4048)
    expect(bei(4048).wichtig).toBe(false)
    const w = bewerteWendepunkte(zonen, [mitte, { preis: 4300, zeit: mitte.zeit }], ctx)
    expect(w).toMatchObject({ erkannt: [], schwach: 1, daneben: 1 })
  })

  it('Diagnose trennt Punkt und Band: Punkt gesehen, Band fehlt · Band ohne Punkt · gar nicht erkannt', () => {
    const oben = bei(4150)
    const mitte = bei(4106)
    const unten = bei(4030)
    // Punkte an der oberen und der mittleren Zone, Bänder an der oberen und der unteren
    const w = bewerteWendepunkte(zonen, [punktVon(4150), punktVon(4106)], ctx)
    const v = vergleicheZonen(zonen, [{ preisVon: 4153, preisBis: 4175 }, { preisVon: 4017, preisBis: 4037 }], { atr, kurs: 4126 })
    expect(diagnose(oben, v, w)).toBe('getroffen')
    expect(diagnose(mitte, v, w)).toBe('punkt-erkannt-band-fehlt')
    expect(diagnose(unten, v, w)).toBe('band-ohne-punkt')
    expect(diagnose(bei(3975), v, w)).toBe('nicht-erkannt')
    const fazit = wendepunktFazit(zonen, v, w)
    expect(fazit).toMatch(/an 2 von 4 wichtigen Zonen angetippt/)
    expect(fazit).toMatch(/1× hast du den Punkt gesehen, aber kein passendes Band gezogen/)
    expect(fazit).toMatch(/1× fehlt schon der Wendepunkt/)
  })
})
