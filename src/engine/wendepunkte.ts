import { SCHWELLEN } from './schwellen'
import type { BewerteteZone, ZonenVergleich } from './zonen'

// Zwischenschritt der Top-Down-Übung: Vor dem Zeichnen der Bänder tippt der Nutzer die Wendepunkte an (Hochs und
// Tiefs, an denen der Kurs gedreht hat). So lässt sich trennen, ob er die Punkte nicht erkennt oder nur die
// Bänder falsch legt. Reine Logik, getestet in wendepunkte.test.ts.

const Z = SCHWELLEN.zonen

export interface Tipp {
  preis: number
  /** Zeit der angetippten Kerze (Unix-Sekunden); fehlt sie, zählt nur der Preis */
  zeit?: number
}

export interface TippTreffer {
  tipp: Tipp
  /** Zone, deren Wendepunkt getroffen wurde, sonst null */
  zone: BewerteteZone | null
}

export interface WendepunktBewertung {
  tipps: TippTreffer[]
  /** Ids der wichtigen Zonen, von denen mindestens ein Wendepunkt angetippt wurde */
  erkannt: string[]
  /** Zahl der wichtigen Zonen */
  wichtig: number
  /** Tipps auf Wendepunkten schwacher Zonen bzw. auf gar keinem Wendepunkt */
  schwach: number
  daneben: number
}

/** Wendepunkte einer Zone: die Hochs und Tiefs, aus denen sie gebildet wurde, und die Kontakte, an denen der Kurs gedreht hat */
export function wendepunkteVon(zone: BewerteteZone): { time: number }[] {
  return [...zone.herkunft.filter((h) => h.art === 'hoch' || h.art === 'tief'), ...zone.kontakte.filter((k) => k.art === 'gehalten' || k.art === 'abgewiesen')].map((p) => ({ time: p.time }))
}

/**
 * Tipps gegen die Wendepunkte der Zonen: Ein Tipp trifft, wenn sein Preis in der Zone liegt (mit tippAtr Toleranz)
 * und – falls die Zeit bekannt ist – höchstens tippKerzen Kerzen neben einem ihrer Wendepunkte.
 */
export function bewerteWendepunkte(zonen: BewerteteZone[], tipps: Tipp[], kontext: { atr: number; intervallSek: number }): WendepunktBewertung {
  const tolPreis = Z.tippAtr * kontext.atr
  const tolZeit = Z.tippKerzen * kontext.intervallSek
  const trifft = (t: Tipp, z: BewerteteZone) => t.preis >= z.von - tolPreis && t.preis <= z.bis + tolPreis && (t.zeit === undefined || wendepunkteVon(z).some((w) => Math.abs(w.time - t.zeit!) <= tolZeit))
  const liste: TippTreffer[] = tipps.map((tipp) => {
    const kandidaten = zonen.filter((z) => trifft(tipp, z))
    // wichtige Zonen zuerst, sonst die mit der nächsten Mitte
    kandidaten.sort((a, b) => Number(b.wichtig) - Number(a.wichtig) || Math.abs((a.von + a.bis) / 2 - tipp.preis) - Math.abs((b.von + b.bis) / 2 - tipp.preis))
    return { tipp, zone: kandidaten[0] ?? null }
  })
  const wichtige = zonen.filter((z) => z.wichtig)
  return {
    tipps: liste,
    erkannt: wichtige.filter((z) => liste.some((t) => t.zone?.id === z.id)).map((z) => z.id),
    wichtig: wichtige.length,
    schwach: liste.filter((t) => t.zone && !t.zone.wichtig).length,
    daneben: liste.filter((t) => !t.zone).length,
  }
}

export type ZonenDiagnose = 'getroffen' | 'punkt-erkannt-band-fehlt' | 'band-ohne-punkt' | 'nicht-erkannt'

/** Je wichtiger Zone: Punkt erkannt und Band gezogen, nur eines von beiden oder keines */
export function diagnose(zone: BewerteteZone, vergleich: ZonenVergleich, w: WendepunktBewertung): ZonenDiagnose {
  const band = vergleich.getroffen.some((t) => t.zone.id === zone.id)
  const punkt = w.erkannt.includes(zone.id)
  return band && punkt ? 'getroffen' : punkt ? 'punkt-erkannt-band-fehlt' : band ? 'band-ohne-punkt' : 'nicht-erkannt'
}

/** Ein Satz Fazit: Wo liegt das Problem – bei den Punkten oder bei den Bändern? */
export function wendepunktFazit(zonen: BewerteteZone[], vergleich: ZonenVergleich, w: WendepunktBewertung): string {
  const wichtige = zonen.filter((z) => z.wichtig)
  const d = wichtige.map((z) => diagnose(z, vergleich, w))
  const nurPunkt = d.filter((x) => x === 'punkt-erkannt-band-fehlt').length
  const nicht = d.filter((x) => x === 'nicht-erkannt').length
  const teile: string[] = [`Wendepunkte an ${w.erkannt.length} von ${w.wichtig} wichtigen Zonen angetippt.`]
  if (nicht === 0 && nurPunkt === 0) teile.push('Punkte und Bänder passen zusammen.')
  if (nurPunkt) teile.push(`${nurPunkt}× hast du den Punkt gesehen, aber kein passendes Band gezogen – das Problem liegt beim Band (Lage oder Breite), nicht beim Erkennen.`)
  if (nicht) teile.push(`${nicht}× fehlt schon der Wendepunkt – diese ${nicht === 1 ? 'Zone hast' : 'Zonen hast'} du im Chart nicht gesehen.`)
  if (w.daneben) teile.push(`${w.daneben} ${w.daneben === 1 ? 'Tipp liegt' : 'Tipps liegen'} an keinem Wendepunkt.`)
  if (w.schwach) teile.push(`${w.schwach} ${w.schwach === 1 ? 'Tipp liegt' : 'Tipps liegen'} an schwachen Zonen (verbraucht, Range-Mitte oder zu weit weg).`)
  return teile.join(' ')
}
