import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { Ban, BookOpen, Check, LoaderCircle, RotateCcw, Scissors, ShieldCheck, Sparkles, Target, Trash2, X } from 'lucide-react'
import { codeVorhanden } from '../aktien/data/client'
import { ZugangHinweis } from '../zugang/ZugangHinweis'
import { tradePruefen } from '../journal/pruefung'
import { PruefungKarte } from '../journal/PruefungKarte'
import type { Pruefung } from '../journal/types'
import { neuerEintrag } from '../journal/engine'
import { useJournalStore } from '../journal/store'
import { HandelsChart, type ChartBox, type ChartLinie, type ChartMarker } from '../components/chart/HandelsChart'
import { ReplayControls } from '../components/chart/ReplayControls'
import { KNOPF, KNOPF_AKZENT, Kachel } from '../aktien/components/ui'
import { fmtKurs } from '../aktien/engine/format'
import { fmtR, rundePreis } from '../engine/format'
import { letzterAtr } from '../engine/indikatoren/atr'
import { richtungName, type RichtungErgebnis } from '../engine/richtung'
import { SCHWELLEN } from '../engine/schwellen'
import type { BewerteteZone, Prioritaet } from '../engine/zonen'
import type { Richtung } from '../types'
import { uebungsFakten } from './kiCoach'
import type { ReplayDaten, Runde } from './daten'
import { useTopDownStore } from './store'
import { bewerteKeinTrade, bewerteTrade, zoneBei, type Entscheidungsbewertung } from './replay'
import { beendeAusfuehrung, ergebnisAus, orderStreichen, orderTypAus, orderTypHinweis, orderTypName, schrittAusfuehrung, simuliereTrade, starteAusfuehrung, wahlFehler, type Ausfuehrung, type Gueltigkeit, type OrderTyp, type Simulation, type TradeWahl } from './ausfuehrung'
import { aufBreakEven, bewerteManagement, marken, massgeblicheZone, neuAusgeloest, orderAnpassen, pauseEreignisse, sofortSchliessen, stopVerschieben, teilVerkaufen, zielVerschieben, type Eingriff, type ManagementBewertung, type PauseEreignis } from './management'
import { journalEntwurfAus } from './journalEntwurf'

// Top-Down, Schritt 3: Replay an den Zonen. Entscheidung (Trade mit Ordertyp oder „Kein Trade“), danach läuft der
// Chart NICHT von selbst durch: Play/Pause, Kerze für Kerze, Tempo. Bei Ereignissen (Fill, Nähe zu Einstieg/Stop/
// Ziel, Schluss jenseits der Zone, lange ungefüllt) hält das Replay an, und der Trade lässt sich managen:
// Order streichen oder per Ziehen anpassen, Stop nachziehen, Break-even, Teilverkauf, schließen.
// Auflösung getrennt nach Setup, Ergebnis (R, MAE/MFE) und Management, mit dem Vergleich „ohne Eingriffe“.

const INDIKATOREN = { ema: [20, 50], rsi: false, volumen: false }
const SETUPS = [
  { id: 'range-trading', text: 'Range' },
  { id: 'breakout-retest', text: 'Breakout + Retest' },
  { id: 'liquidity-sweep', text: 'Fehlausbruch / Sweep' },
  { id: 'trendfolge-ema', text: 'Trend-Pullback' },
]
type Geschwindigkeit = 1 | 2 | 5 | 10
const TAKT_MS: Record<Geschwindigkeit, number> = { 1: 900, 2: 450, 5: 180, 10: 80 }
const S = SCHWELLEN.replay

type Phase = 'entscheiden' | 'laeuft' | 'aufgeloest'
type Entscheidung = { typ: 'trade'; trade: TradeWahl & { typ: OrderTyp }; index: number; setupId: string } | { typ: 'kein-trade'; index: number }
type GueltigWahl = 'offen' | 'kerzen' | 'zone'

const BEWERTUNG_FARBE: Record<string, string> = { sauber: 'text-long', richtig: 'text-long', 'mit Abstrichen': 'text-akzent', falsch: 'text-short', verpasst: 'text-short' }
const PRIO_BOX: Record<Prioritaet, { fuellung: string; rand: string }> = {
  hoch: { fuellung: 'rgba(34,197,94,0.2)', rand: 'rgba(34,197,94,0.9)' },
  mittel: { fuellung: 'rgba(34,197,94,0.11)', rand: 'rgba(34,197,94,0.55)' },
  niedrig: { fuellung: 'rgba(34,197,94,0.05)', rand: 'rgba(34,197,94,0.3)' },
}
const AUSGANG_TEXT: Record<Simulation['ausgang'], string> = {
  ziel: 'Ziel erreicht',
  stop: 'Stop ausgelöst',
  offen: 'am Ende noch offen',
  geschlossen: 'manuell geschlossen',
  'nicht ausgelöst': 'nicht ausgelöst',
  gestrichen: 'Order gestrichen',
  verfallen: 'Order verfallen',
}
const MGMT_TEXT: Record<ManagementBewertung['urteil'], { text: string; farbe: string; rahmen: string }> = {
  gut: { text: 'gut', farbe: 'text-long', rahmen: 'border-long/40 bg-long/10' },
  neutral: { text: 'ohne Regelverstoß', farbe: 'text-akzent', rahmen: 'border-akzent/40 bg-akzent/10' },
  schlecht: { text: 'mit Fehlern', farbe: 'text-short', rahmen: 'border-short/40 bg-short/10' },
  'kein-eingriff': { text: 'kein Eingriff', farbe: 'text-schrift', rahmen: 'border-rand bg-nacht/60' },
}

function zeitText(unixSek: number): string {
  return new Date(unixSek * 1000).toLocaleString('de-DE', { timeZone: 'Europe/Berlin', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })
}
const rText = (x: number | null) => (x === null ? '–' : `${x.toFixed(2).replace('.', ',')}R`)

interface Props {
  runde: Runde
  replay: ReplayDaten
  richtung: RichtungErgebnis
  wichtigeZonen: BewerteteZone[]
  /** Schlüssel der gespeicherten Runde, an die das Replay-Ergebnis gehängt wird */
  rundeAm: number | null
  schmal: boolean
  onNaechste: () => void
}

export function ReplaySchritt({ runde, replay, richtung, wichtigeZonen, rundeAm, schmal, onNaechste }: Props) {
  const replayErgaenzen = useTopDownStore((s) => s.replayErgaenzen)
  const journalHinzufuegen = useJournalStore((s) => s.hinzufuegen)
  const kerzen = replay.kerzen
  const letzter = kerzen.length - 1
  const w = runde.waehrung
  const atr = useMemo(() => letzterAtr(kerzen, replay.startIndex, 14) || kerzen[replay.startIndex].close * 0.005, [kerzen, replay.startIndex])

  const [cursor, setCursor] = useState(replay.startIndex)
  const [laufend, setLaufend] = useState(false)
  const [geschwindigkeit, setGeschwindigkeit] = useState<Geschwindigkeit>(2)
  const [phase, setPhaseState] = useState<Phase>('entscheiden')
  // Vorbereitung
  const [tradeRichtung, setTradeRichtung] = useState<Richtung>('long')
  const [setupId, setSetupId] = useState(SETUPS[0].id)
  const [linien, setLinien] = useState<TradeWahl | null>(null)
  const [market, setMarket] = useState(false)
  const [gueltig, setGueltig] = useState<GueltigWahl>('offen')
  // Ausführung
  const [entscheidung, setEntscheidung] = useState<Entscheidung | null>(null)
  const [ausf, setAusf] = useState<Ausfuehrung | null>(null)
  const [pause, setPause] = useState<PauseEreignis[]>([])
  const [meldung, setMeldung] = useState<string | null>(null)
  /** Linie, die gerade gezogen wird (Management) */
  const [zug, setZug] = useState<{ id: string; preis: number } | null>(null)
  // Auflösung
  const [bewertung, setBewertung] = useState<Entscheidungsbewertung | null>(null)
  const [ergebnis, setErgebnis] = useState<Simulation | null>(null)
  const [ohne, setOhne] = useState<Simulation | null>(null)
  const [mgmt, setMgmt] = useState<ManagementBewertung | null>(null)
  const [journalId, setJournalId] = useState<string | null>(null)
  // KI-Coach (Sitzungsstand)
  const [coach, setCoach] = useState<Pruefung | null>(null)
  const [coachLaeuft, setCoachLaeuft] = useState(false)
  const [coachFehler, setCoachFehler] = useState<string | null>(null)
  const mitWorker = codeVorhanden()

  // Der Takt liest und schreibt über Refs, damit ein Schritt immer auf dem neuesten Stand rechnet
  const cursorRef = useRef(cursor)
  const ausfRef = useRef<Ausfuehrung | null>(null)
  const phaseRef = useRef<Phase>('entscheiden')
  const entscheidungRef = useRef<Entscheidung | null>(null)
  /** Pausen-Bedingungen, die an der letzten Kerze schon galten – nur neue halten an */
  const aktivRef = useRef<string[]>([])
  const zoneRef = useRef<{ von: number; bis: number } | null>(null)
  const setPhase = useCallback((p: Phase) => {
    phaseRef.current = p
    setPhaseState(p)
  }, [])

  const bewertungsKontext = useCallback(
    (index: number) => ({ richtungTag: richtung.richtung, zonen: wichtigeZonen, kerzen, startIndex: replay.startIndex, entscheidungIndex: index, atr }),
    [richtung, wichtigeZonen, kerzen, replay.startIndex, atr],
  )

  const aufloesenTrade = useCallback(
    (a: Ausfuehrung) => {
      const e = entscheidungRef.current
      if (!e || e.typ !== 'trade') return
      const fertigA = beendeAusfuehrung(a, kerzen)
      ausfRef.current = fertigA
      setAusf(fertigA)
      const erg = ergebnisAus(fertigA)
      const sim = simuliereTrade(kerzen, e.index, e.trade)
      const b = bewerteTrade(bewertungsKontext(e.index), e.trade)
      const m = bewerteManagement(fertigA, erg, sim, kerzen, { atr, zone: zoneRef.current })
      setErgebnis(erg)
      setOhne(sim)
      setBewertung(b)
      setMgmt(m)
      setPause([])
      setLaufend(false)
      setPhase('aufgeloest')
      // „nicht ausgelöst“, gestrichen und verfallen sind neutral: kein R in der Statistik
      if (rundeAm !== null) replayErgaenzen(rundeAm, { entscheidung: 'trade', bewertung: b.bewertung, r: erg.gefuellt ? erg.r : null, ausgang: erg.ausgang, orderTyp: e.trade.typ, setupId: e.setupId, management: m.urteil, ohneR: sim.gefuellt ? sim.r : null })
    },
    [kerzen, bewertungsKontext, atr, rundeAm, replayErgaenzen, setPhase],
  )

  const aufloesenKeinTrade = useCallback(
    (index: number) => {
      const e: Entscheidung = { typ: 'kein-trade', index }
      entscheidungRef.current = e
      setEntscheidung(e)
      const b = bewerteKeinTrade(bewertungsKontext(index))
      setBewertung(b)
      setLinien(null)
      setLaufend(false)
      setPhase('aufgeloest')
      if (rundeAm !== null) replayErgaenzen(rundeAm, { entscheidung: 'kein-trade', bewertung: b.bewertung, r: null })
    },
    [bewertungsKontext, rundeAm, replayErgaenzen, setPhase],
  )

  /** n Kerzen weiter. Mit laufendem Trade hält der Schritt an der ersten Kerze, an der etwas passiert. */
  const vor = useCallback(
    (n: number) => {
      let c = cursorRef.current
      let a = ausfRef.current
      let neu: PauseEreignis[] = []
      const aktiv = phaseRef.current === 'laeuft' && !!a && a.status !== 'beendet'
      for (let s = 0; s < n && c < letzter; s++) {
        c++
        if (!aktiv || !a) continue
        a = schrittAusfuehrung(a, kerzen, c)
        const jetzt = pauseEreignisse(a, kerzen, { atr, zone: zoneRef.current })
        neu = neuAusgeloest(aktivRef.current, jetzt)
        aktivRef.current = jetzt.map((e) => e.id)
        if (neu.length || a.status === 'beendet') break
      }
      cursorRef.current = c
      setCursor(c)
      setMeldung(null)
      if (aktiv && a) {
        ausfRef.current = a
        setAusf(a)
        setPause(neu)
        if (neu.length) setLaufend(false)
        if (a.status === 'beendet' || c >= letzter) aufloesenTrade(a)
      } else if (c >= letzter) {
        setLaufend(false)
        // ohne Entscheidung zu Ende gelaufen → zählt als „Kein Trade“
        if (phaseRef.current === 'entscheiden') aufloesenKeinTrade(letzter)
      }
    },
    [kerzen, letzter, atr, aufloesenTrade, aufloesenKeinTrade],
  )

  useEffect(() => {
    if (!laufend) return
    const t = setInterval(() => vor(1), TAKT_MS[geschwindigkeit])
    return () => clearInterval(t)
  }, [laufend, geschwindigkeit, vor])

  // ── Vorbereitung ────────────────────────────────────────────────────────────
  const kurs = kerzen[cursor]?.close ?? 0
  const tradeVorbereiten = () => {
    const entry = rundePreis(kurs)
    const long = tradeRichtung === 'long'
    setLinien({ richtung: tradeRichtung, entry, stop: rundePreis(long ? entry - 1.5 * atr : entry + 1.5 * atr), ziel: rundePreis(long ? entry + 3 * atr : entry - 3 * atr) })
  }
  const richtungSetzen = (r: Richtung) => {
    setTradeRichtung(r)
    if (linien && linien.richtung !== r) {
      const dStop = Math.abs(linien.entry - linien.stop)
      const dZiel = Math.abs(linien.ziel - linien.entry)
      setLinien({ richtung: r, entry: linien.entry, stop: rundePreis(r === 'long' ? linien.entry - dStop : linien.entry + dStop), ziel: rundePreis(r === 'long' ? linien.entry + dZiel : linien.entry - dZiel) })
    }
  }
  /** Die Wahl, wie sie gesetzt würde: bei Market liegt der Einstieg auf dem Kurs, sonst ergibt die Lage zum Kurs den Ordertyp */
  const wahlAktuell = useMemo((): (TradeWahl & { typ: OrderTyp }) | null => {
    if (!linien) return null
    if (market) return { ...linien, entry: kurs, typ: 'market' }
    // gegen den gerundeten Kurs vergleichen: Eine Linie genau am Kurs ist ein Limit, kein Stop um einen Rundungscent
    return { ...linien, typ: orderTypAus(linien.richtung, linien.entry, rundePreis(kurs)) }
  }, [linien, market, kurs])
  const wahlProblem = wahlAktuell ? wahlFehler(wahlAktuell) : null
  // Zone am Einstieg, an der sich später zeigt, ob das Setup noch gilt (nicht, wenn der Kurs schon jenseits davon steht)
  const zoneAmEinstieg = useMemo(() => (wahlAktuell ? massgeblicheZone(wahlAktuell.richtung, kerzen[cursor], zoneBei(wichtigeZonen, wahlAktuell.entry, S.zoneToleranzAtr * atr)) : null), [wahlAktuell, wichtigeZonen, atr, kerzen, cursor])
  const crv = wahlAktuell ? Math.abs(wahlAktuell.ziel - wahlAktuell.entry) / Math.max(1e-9, Math.abs(wahlAktuell.entry - wahlAktuell.stop)) : 0

  const setzen = () => {
    if (!wahlAktuell || wahlProblem) return
    const zone = zoneAmEinstieg
    const g: Gueltigkeit | undefined = wahlAktuell.typ === 'market' ? undefined : gueltig === 'kerzen' ? { kerzen: S.gueltigKerzen } : gueltig === 'zone' && zone ? { zone } : undefined
    const a = starteAusfuehrung(kerzen, cursor, wahlAktuell, g)
    if (!a) return
    const e: Entscheidung = { typ: 'trade', trade: wahlAktuell, index: cursor, setupId }
    zoneRef.current = zone
    entscheidungRef.current = e
    ausfRef.current = a
    aktivRef.current = pauseEreignisse(a, kerzen, { atr, zone }).map((x) => x.id)
    setEntscheidung(e)
    setAusf(a)
    setPause([])
    setMeldung(null)
    setLaufend(false)
    setPhase('laeuft')
  }

  // ── Management ──────────────────────────────────────────────────────────────
  const uebernehmen = (a: Ausfuehrung) => {
    ausfRef.current = a
    setAusf(a)
    setMeldung(null)
    // Bedingungen neu einsammeln: Eine verschobene Linie soll nicht sofort wieder eine Pause auslösen
    aktivRef.current = pauseEreignisse(a, kerzen, { atr, zone: zoneRef.current }).map((x) => x.id)
    if (a.status === 'beendet') aufloesenTrade(a)
  }
  const eingreifen = (e: Eingriff) => {
    if (e.ok) uebernehmen(e.a)
    else setMeldung(e.fehler)
  }
  const streichen = () => ausf && uebernehmen(orderStreichen(ausf, kerzen))
  const linieLos = (id: string, preis: number) => {
    const p = rundePreis(preis)
    if (phase === 'entscheiden') {
      if (linien && (id === 'entry' || id === 'stop' || id === 'ziel')) setLinien({ ...linien, [id]: p })
      return
    }
    setZug(null)
    if (phase !== 'laeuft' || !ausf) return
    if (ausf.status === 'wartet' && (id === 'entry' || id === 'stop' || id === 'ziel')) eingreifen(orderAnpassen(ausf, kerzen, { [id]: p }))
    else if (ausf.status === 'offen' && id === 'stop') eingreifen(stopVerschieben(ausf, kerzen, p))
    else if (ausf.status === 'offen' && id === 'ziel') eingreifen(zielVerschieben(ausf, kerzen, p))
  }
  const linieZiehen = (id: string, preis: number) => {
    if (phase === 'entscheiden') linieLos(id, preis)
    else if (phase === 'laeuft') setZug({ id, preis: rundePreis(preis) })
  }

  // ── Chart ───────────────────────────────────────────────────────────────────
  const boxen = useMemo((): ChartBox[] => {
    const sek = replay.intervall === '15m' ? 900 : 3600
    return wichtigeZonen.map((z) => ({ id: z.id, zeitVon: kerzen[0].time, zeitBis: kerzen[letzter].time + sek * 5, preisVon: z.von, preisBis: z.bis, ...PRIO_BOX[z.prioritaet] }))
  }, [replay.intervall, wichtigeZonen, kerzen, letzter])

  const chartLinien = useMemo((): ChartLinie[] => {
    if (phase === 'entscheiden') {
      if (!wahlAktuell) return []
      return [
        { id: 'entry', preis: wahlAktuell.entry, farbe: '#F59E0B', titel: orderTypName(wahlAktuell.richtung, wahlAktuell.typ), ziehbar: wahlAktuell.typ !== 'market', fest: true, imBlick: true },
        { id: 'stop', preis: wahlAktuell.stop, farbe: '#EF4444', titel: 'Stop', ziehbar: true, imBlick: true },
        { id: 'ziel', preis: wahlAktuell.ziel, farbe: '#22C55E', titel: 'Ziel', ziehbar: true, imBlick: true },
      ]
    }
    if (!ausf || entscheidung?.typ !== 'trade') return []
    const m = marken(ausf)
    const wert = (id: 'entry' | 'stop' | 'ziel') => (zug?.id === id ? zug.preis : m[id])
    const wartet = phase === 'laeuft' && ausf.status === 'wartet'
    const offen = phase === 'laeuft' && ausf.status === 'offen'
    const l: ChartLinie[] = [{ id: 'entry', preis: wert('entry'), farbe: '#F59E0B', titel: wartet ? orderTypName(ausf.wahl.richtung, ausf.typ) : 'Einstieg', ziehbar: wartet, fest: !wartet, imBlick: true }]
    l.push({ id: 'stop', preis: wert('stop'), farbe: '#EF4444', titel: 'Stop', ziehbar: wartet || offen, imBlick: true })
    if (m.ziel > 0) l.push({ id: 'ziel', preis: wert('ziel'), farbe: '#22C55E', titel: 'Ziel', ziehbar: wartet || offen, imBlick: true })
    return l
  }, [phase, wahlAktuell, ausf, entscheidung, zug])

  const marker = useMemo((): ChartMarker[] => {
    if (!entscheidung) return []
    const m: ChartMarker[] = [{ time: kerzen[Math.min(entscheidung.index, letzter)].time, art: 'hinweis', text: entscheidung.typ === 'trade' ? 'Entscheidung' : 'Kein Trade', oben: true }]
    if (entscheidung.typ !== 'trade' || !ausf) return m
    const r = entscheidung.trade.richtung
    // Fill und Ausstiege sitzen genau auf dem Ausführungspreis, nicht über oder unter der Kerze
    for (const p of ausf.protokoll) {
      if (p.art === 'gefuellt') m.push({ time: p.time, art: r, text: 'Fill', preis: p.preis })
      else if (p.art === 'stop' || p.art === 'ziel' || p.art === 'geschlossen' || p.art === 'teilverkauf' || p.art === 'ende') {
        const gewinn = p.preis !== undefined && ausf.fillPreis !== null && (r === 'long' ? p.preis > ausf.fillPreis : p.preis < ausf.fillPreis)
        m.push({ time: p.time, art: 'exit', gewinn, text: p.art === 'stop' ? 'Stop' : p.art === 'ziel' ? 'Ziel' : p.art === 'teilverkauf' ? 'Teil' : p.art === 'ende' ? 'Ende' : 'Zu', preis: p.preis })
      } else if (p.art === 'gestrichen' || p.art === 'verfallen') m.push({ time: p.time, art: 'hinweis', text: p.art === 'gestrichen' ? 'Gestrichen' : 'Verfallen', oben: false, farbe: '#9CA3AF' })
    }
    return m
  }, [entscheidung, ausf, kerzen, letzter])

  // ── KI-Coach und Journal ────────────────────────────────────────────────────
  async function coachFragen() {
    if (!entscheidung || !bewertung) return
    setCoachLaeuft(true)
    setCoachFehler(null)
    try {
      const uebung = {
        art: 'top-down' as const,
        tagesRichtung: richtung.richtung,
        kriterien: bewertung.kriterien.map((x) => ({ titel: x.titel, ok: x.ok, text: x.text })),
        zonen: wichtigeZonen.map((z) => ({ von: rundePreis(z.von), bis: rundePreis(z.bis), text: z.text })),
        ...(entscheidung.typ === 'kein-trade' ? { keinTrade: { bewertung: bewertung.bewertung, text: bewertung.text } } : {}),
        setupGewaehlt: entscheidung.typ === 'trade' ? (SETUPS.find((s) => s.id === entscheidung.setupId)?.text ?? null) : null,
      }
      const k = kerzen[Math.min(entscheidung.index, letzter)]
      const t = entscheidung.typ === 'trade' ? entscheidung.trade : { richtung: 'long' as const, entry: k.close, stop: 0, ziel: 0 }
      const fakten = uebungsFakten(
        {
          markt: runde.instrumentName,
          symbol: runde.symbol,
          waehrung: runde.waehrung,
          richtung: t.richtung,
          entryTime: k.time,
          entryPreis: ergebnis?.fillPreis ?? t.entry,
          stopLoss: t.stop,
          takeProfit: t.ziel,
          strategieId: entscheidung.typ === 'trade' ? entscheidung.setupId : 'kein-setup',
          zeitrahmen: replay.intervall,
          ...(ergebnis && ergebnis.gefuellt && ergebnis.exitIndex !== null && ergebnis.exitPreis !== null
            ? { exitTime: kerzen[ergebnis.exitIndex].time, exitPreis: ergebnis.exitPreis, exitGrund: ergebnis.ausgang === 'ziel' ? ('ziel' as const) : ergebnis.ausgang === 'stop' ? ('stop' as const) : ('manuell' as const) }
            : {}),
        },
        kerzen,
        uebung,
        true,
      )
      const antwort = await tradePruefen(fakten)
      setCoach({ ...antwort, erstelltAm: Date.now(), mitErgebnis: true })
    } catch (e) {
      setCoachFehler(e instanceof Error ? e.message : String(e))
    } finally {
      setCoachLaeuft(false)
    }
  }

  const journalAnlegen = () => {
    if (!ausf || !ergebnis || !ohne || !bewertung || !mgmt || entscheidung?.typ !== 'trade') return
    const entwurf = journalEntwurfAus({
      markt: runde.instrumentName,
      symbol: runde.symbol,
      waehrung: runde.waehrung,
      zeitrahmen: replay.intervall,
      setupId: entscheidung.setupId,
      setupText: SETUPS.find((s) => s.id === entscheidung.setupId)?.text ?? entscheidung.setupId,
      tagesRichtung: richtungName(richtung),
      wahl: entscheidung.trade,
      ausfuehrung: ausf,
      ergebnis,
      ohne,
      bewertung,
      management: mgmt,
      kerzen,
      zeitText,
    })
    const eintrag = { ...neuerEintrag(entwurf), status: 'geschlossen' as const }
    journalHinzufuegen(eintrag)
    setJournalId(eintrag.id)
  }

  // ── Anzeige ─────────────────────────────────────────────────────────────────
  const fertig = cursor >= letzter
  const chip = (aktiv: boolean) => `tipp inline-flex items-center gap-1 rounded-md px-2.5 py-1.5 text-xs font-semibold disabled:opacity-40 ${aktiv ? 'bg-akzent text-nacht' : 'bg-nacht text-gedimmt hover:text-schrift'}`
  const gross = 'tipp inline-flex min-h-11 items-center justify-center gap-1.5 rounded-lg px-3 py-2 text-xs font-semibold disabled:opacity-40'
  const m = ausf ? marken(ausf) : null
  const trade = entscheidung?.typ === 'trade' ? entscheidung : null
  const imGewinn = !!ausf && ausf.status === 'offen' && ausf.fillPreis !== null && (ausf.wahl.richtung === 'long' ? kurs > ausf.fillPreis : kurs < ausf.fillPreis)
  // laufendes Ergebnis in R: schon verkaufte Teile plus der Buchgewinn des Rests, am ursprünglichen Risiko gemessen
  const pos = ausf?.status === 'offen' ? ausf.broker.position : null
  const offenR = ausf && pos && pos.risikoBetrag > 0 ? ausf.broker.trades.reduce((s, t) => s + t.rMultiple, 0) + ((pos.richtung === 'long' ? kurs - pos.entryPreis : pos.entryPreis - kurs) * pos.menge) / pos.risikoBetrag : null

  return (
    <section className="mt-4 rounded-xl border border-rand bg-flaeche p-3 sm:p-4">
      <h2 className="text-sm font-semibold text-white">3. {replay.intervall === '15m' ? '15-Minuten' : 'Stunden'}-Chart: Setup an einer Zone?</h2>
      <p className="mt-0.5 text-xs text-gedimmt">
        Der Chart läuft ab dem Zeitpunkt der Analyse weiter. An einer grünen Zone: Setup erkannt → Trade vorbereiten, Linien ziehen, setzen. Danach steuerst du das Replay selbst und kannst eingreifen. Kein sauberes Setup oder gegen den Tagestrend → „Kein Trade“ ist richtig.
      </p>
      <div className="-mx-3 mt-3 sm:-mx-2">
        <HandelsChart candles={kerzen} cursor={cursor} hoehe={schmal ? 360 : 440} indikatoren={INDIKATOREN} boxen={boxen} linien={chartLinien} onLinieZiehen={linieZiehen} onLinieLos={linieLos} marker={marker} kompakteBeschriftung />
      </div>
      <div className="mt-3">
        <ReplayControls laufend={laufend} geschwindigkeit={geschwindigkeit} fertig={fertig} verbleibendeBars={letzter - cursor} onLaufend={setLaufend} onGeschwindigkeit={setGeschwindigkeit} onStep={() => vor(1)} onSprung={() => vor(10)}>
          <span className="text-[11px] text-gedimmt">
            Kerze {cursor - replay.startIndex + 1} von {kerzen.length - replay.startIndex}
          </span>
        </ReplayControls>
      </div>

      {phase === 'entscheiden' && (
        <div className="mt-3 space-y-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[11px] text-gedimmt">Setup:</span>
            {SETUPS.map((s) => (
              <button key={s.id} type="button" className={chip(setupId === s.id)} onClick={() => setSetupId(s.id)}>
                {s.text}
              </button>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <div role="radiogroup" aria-label="Richtung" className="inline-flex rounded-lg bg-nacht p-0.5">
              {(['long', 'short'] as Richtung[]).map((r) => (
                <button key={r} type="button" role="radio" aria-checked={tradeRichtung === r} onClick={() => richtungSetzen(r)} className={`tipp rounded-md px-3 py-1 text-xs font-semibold ${tradeRichtung === r ? (r === 'long' ? 'bg-long text-nacht' : 'bg-short text-white') : 'text-gedimmt hover:text-schrift'}`}>
                  {r === 'long' ? 'Long' : 'Short'}
                </button>
              ))}
            </div>
            <button type="button" onClick={tradeVorbereiten} className={KNOPF}>
              <Target className="h-3.5 w-3.5" /> {linien ? 'Linien neu setzen' : 'Trade vorbereiten'}
            </button>
            <button type="button" onClick={() => setMarket((x) => !x)} className={chip(market)} aria-pressed={market} disabled={!linien} title="Sofort zum aktuellen Kurs einsteigen statt eine Order an die Einstiegslinie zu legen">
              Market
            </button>
            <button type="button" onClick={setzen} className={KNOPF_AKZENT} disabled={!wahlAktuell || !!wahlProblem}>
              {wahlAktuell ? `${orderTypName(wahlAktuell.richtung, wahlAktuell.typ)} setzen` : 'Trade setzen'}
            </button>
            <button type="button" onClick={() => aufloesenKeinTrade(cursor)} className={KNOPF}>
              <Ban className="h-3.5 w-3.5" /> Kein Trade
            </button>
          </div>
          {wahlAktuell && (
            <>
              <p className="rounded-lg border border-akzent/40 bg-akzent/10 px-2 py-1.5 text-xs text-schrift" data-test="ordertyp">
                <span className="font-semibold text-white">
                  {orderTypName(wahlAktuell.richtung, wahlAktuell.typ)} bei {fmtKurs(wahlAktuell.entry, w)}
                </span>
                {' – '}
                {orderTypHinweis(wahlAktuell.richtung, wahlAktuell.typ)}. Aktueller Kurs {fmtKurs(kurs, w)}.
              </p>
              {wahlProblem && <p className="text-xs text-short">{wahlProblem}</p>}
              <p className="text-[11px] text-gedimmt">
                Stop <span className="text-short">{fmtKurs(wahlAktuell.stop, w)}</span> · Ziel <span className="text-long">{fmtKurs(wahlAktuell.ziel, w)}</span> · CRV <span className={crv >= S.crvMin ? 'text-long' : 'text-short'}>{crv.toFixed(2).replace('.', ',')} : 1</span> – Linien im Chart ziehbar
                {market ? ' (Einstieg folgt dem Kurs)' : ''}.
              </p>
              {wahlAktuell.typ !== 'market' && (
                <div className="flex flex-wrap items-center gap-1.5" data-test="gueltigkeit">
                  <span className="text-[11px] text-gedimmt">Order gültig:</span>
                  <button type="button" className={chip(gueltig === 'offen')} onClick={() => setGueltig('offen')}>
                    bis ich streiche
                  </button>
                  <button type="button" className={chip(gueltig === 'kerzen')} onClick={() => setGueltig('kerzen')}>
                    {S.gueltigKerzen} Kerzen
                  </button>
                  <button type="button" className={chip(gueltig === 'zone')} onClick={() => setGueltig('zone')} disabled={!zoneAmEinstieg} title={zoneAmEinstieg ? 'Verfällt, wenn eine Kerze jenseits der Zone schließt' : 'Der Einstieg liegt an keiner wichtigen Zone'}>
                    bis Schluss jenseits der Zone
                  </button>
                </div>
              )}
            </>
          )}
        </div>
      )}

      {phase === 'laeuft' && ausf && m && trade && (
        <div className="mt-3 space-y-2" data-test="management">
          <p className="rounded-lg border border-rand bg-nacht/60 px-2 py-1.5 text-xs text-schrift" data-test="status">
            <span className="font-semibold text-white">
              {ausf.status === 'wartet' ? `${orderTypName(ausf.wahl.richtung, ausf.typ)} wartet bei ${fmtKurs(m.entry, w)}` : `${ausf.wahl.richtung === 'long' ? 'Long' : 'Short'} offen seit ${fmtKurs(ausf.fillPreis ?? m.entry, w)}`}
            </span>
            {' · '}Stop <span className="text-short">{fmtKurs(m.stop, w)}</span>
            {m.ziel > 0 && (
              <>
                {' · '}Ziel <span className="text-long">{fmtKurs(m.ziel, w)}</span>
              </>
            )}
            {' · '}Kurs {fmtKurs(kurs, w)}
            {offenR !== null && (
              <>
                {' · '}
                <span className={offenR >= 0 ? 'text-long' : 'text-short'}>{fmtR(offenR)}</span>
              </>
            )}
            {ausf.gueltigkeit && ausf.status === 'wartet' && <> · gültig {ausf.gueltigkeit.kerzen ? `noch ${Math.max(0, ausf.gueltigkeit.kerzen - (cursor - ausf.gesetztIndex))} Kerzen` : 'bis Schluss jenseits der Zone'}</>}
          </p>
          {pause.length > 0 && (
            <div className="rounded-lg border border-akzent/50 bg-akzent/10 px-2 py-1.5 text-xs text-schrift" data-test="pause" role="status">
              <span className="font-semibold text-akzent">Pause: </span>
              {pause.map((p) => p.text).join(' ')}
            </div>
          )}
          {pause.length === 0 && cursor === ausf.gesetztIndex && <p className="text-[11px] text-gedimmt">Gesetzt. Weiter mit Play oder Kerze für Kerze – das Replay hält an, sobald etwas passiert, und du kannst eingreifen.</p>}
          {meldung && (
            <p className="text-xs text-short" data-test="meldung">
              {meldung}
            </p>
          )}
          <div className="grid grid-cols-2 gap-1.5 sm:flex sm:flex-wrap">
            {ausf.status === 'wartet' ? (
              <button type="button" onClick={streichen} className={`${gross} col-span-2 bg-short/20 text-short hover:bg-short/30`}>
                <Trash2 className="h-4 w-4" /> Order streichen
              </button>
            ) : (
              <>
                <button type="button" onClick={() => eingreifen(aufBreakEven(ausf, kerzen))} className={`${gross} bg-nacht text-schrift hover:text-white`} disabled={!imGewinn || m.stop === ausf.fillPreis} title="Stop auf den Einstieg ziehen">
                  <ShieldCheck className="h-4 w-4" /> Break-even
                </button>
                <button type="button" onClick={() => eingreifen(teilVerkaufen(ausf, kerzen))} className={`${gross} bg-nacht text-schrift hover:text-white`}>
                  <Scissors className="h-4 w-4" /> {Math.round(S.teilverkauf * 100)} % verkaufen
                </button>
                <button type="button" onClick={() => eingreifen(sofortSchliessen(ausf, kerzen))} className={`${gross} col-span-2 bg-short/20 text-short hover:bg-short/30`}>
                  <X className="h-4 w-4" /> Zum Marktpreis schließen
                </button>
              </>
            )}
          </div>
          <p className="text-[11px] text-gedimmt">{ausf.status === 'wartet' ? 'Einstieg, Stop und Ziel lassen sich im Chart verschieben.' : 'Stop und Ziel lassen sich im Chart verschieben.'}</p>
          <Protokoll a={ausf} />
        </div>
      )}

      {phase === 'aufgeloest' && bewertung && (
        <div className="mt-3 space-y-3 text-sm" data-test="aufloesung">
          <div className={`rounded-lg border p-3 ${BEWERTUNG_FARBE[bewertung.bewertung] === 'text-long' ? 'border-long/40 bg-long/10' : BEWERTUNG_FARBE[bewertung.bewertung] === 'text-akzent' ? 'border-akzent/40 bg-akzent/10' : 'border-short/40 bg-short/10'}`}>
            <p className={`font-semibold ${BEWERTUNG_FARBE[bewertung.bewertung]}`}>
              {trade ? `Setup (${SETUPS.find((s) => s.id === trade.setupId)?.text ?? ''}, ${trade.trade.richtung === 'long' ? 'Long' : 'Short'} als ${orderTypName(trade.trade.richtung, trade.trade.typ)}): ` : 'Kein Trade: '}
              {bewertung.bewertung}
            </p>
            <p className="mt-1 text-schrift">{bewertung.text}</p>
            {bewertung.kriterien.length > 0 && (
              <ul className="mt-2 space-y-1 text-xs">
                {bewertung.kriterien.map((k) => (
                  <li key={k.id} className="flex items-start gap-2">
                    {k.ok ? <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-long" /> : <X className="mt-0.5 h-3.5 w-3.5 shrink-0 text-short" />}
                    <span>
                      <span className="font-semibold text-white">{k.titel}:</span> <span className="text-schrift">{k.text}</span>
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>

          {trade && ergebnis && ohne && mgmt && ausf && (
            <>
              <div data-test="ergebnis">
                <div className="grid grid-cols-3 gap-2">
                  <Kachel titel="Ergebnis" wert={ergebnis.gefuellt ? fmtR(ergebnis.r) : '0R'} farbe={!ergebnis.gefuellt || ergebnis.r === 0 ? 'text-schrift' : ergebnis.r > 0 ? 'text-long' : 'text-short'} hinweis={AUSGANG_TEXT[ergebnis.ausgang]} />
                  <Kachel titel="MFE" wert={rText(ergebnis.mfeR)} hinweis="lief maximal für dich" />
                  <Kachel titel="MAE" wert={rText(ergebnis.maeR)} hinweis="lief maximal gegen dich" />
                </div>
                <p className="mt-1.5 text-xs text-gedimmt">
                  {ergebnis.gefuellt
                    ? `Fill bei ${fmtKurs(ergebnis.fillPreis ?? 0, w)}, ${AUSGANG_TEXT[ergebnis.ausgang]} bei ${fmtKurs(ergebnis.exitPreis ?? 0, w)}.`
                    : ergebnis.ausgang === 'nicht ausgelöst'
                      ? `Nicht ausgelöst: Der Kurs hat den Einstieg ${fmtKurs(trade.trade.entry, w)} nie erreicht. Das ist kein Verlust.`
                      : `${AUSGANG_TEXT[ergebnis.ausgang]}, bevor die Order gefüllt wurde. Das ist kein Verlust.`}{' '}
                  Das Ergebnis ist Statistik, bewertet wird der Prozess.
                </p>
              </div>

              <div className={`rounded-lg border p-3 ${MGMT_TEXT[mgmt.urteil].rahmen}`} data-test="management-bewertung">
                <p className={`font-semibold ${MGMT_TEXT[mgmt.urteil].farbe}`}>Management: {MGMT_TEXT[mgmt.urteil].text}</p>
                {mgmt.punkte.length > 0 ? (
                  <ul className="mt-1 list-disc space-y-0.5 pl-4 text-xs text-schrift">
                    {mgmt.punkte.map((p, i) => (
                      <li key={i}>{p}</li>
                    ))}
                  </ul>
                ) : (
                  <p className="mt-1 text-xs text-schrift">Du hast die Order laufen lassen, wie sie gesetzt war.</p>
                )}
                {mgmt.differenzR !== null && (
                  <p className="mt-2 text-xs text-schrift">
                    Mit deinen Eingriffen: <span className="font-semibold text-white">{ergebnis.gefuellt ? fmtR(ergebnis.r) : '0R'}</span> · ohne Eingriffe:{' '}
                    <span className="font-semibold text-white">
                      {ohne.gefuellt ? fmtR(ohne.r) : '0R'} ({AUSGANG_TEXT[ohne.ausgang]})
                    </span>
                    {' → '}
                    {mgmt.differenzR === 0 ? 'kein Unterschied im Ergebnis.' : `dein Management hat ${fmtR(Math.abs(mgmt.differenzR)).slice(1)} ${mgmt.differenzR > 0 ? 'gebracht' : 'gekostet'}.`} Eine einzelne Runde beweist nichts – über viele Runden zeigt sich, ob dein Eingreifen Wert bringt.
                  </p>
                )}
              </div>
              <Protokoll a={ausf} />
            </>
          )}

          {coach ? (
            <PruefungKarte p={coach} kontext="KI-Coach zur Übung" />
          ) : (
            <div className="flex flex-wrap items-center gap-2">
              <button type="button" onClick={() => void coachFragen()} className={KNOPF} disabled={!mitWorker || coachLaeuft}>
                {coachLaeuft ? <LoaderCircle className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />} KI-Coach fragen
              </button>
              {!mitWorker && <ZugangHinweis klein />}
              {coachFehler && <span className="text-xs text-short">{coachFehler}</span>}
            </div>
          )}
          <div className="flex flex-wrap items-center gap-2">
            {trade &&
              (journalId ? (
                <Link to={`/training/journal/${journalId}`} className={KNOPF} data-test="journal-link">
                  <BookOpen className="h-3.5 w-3.5" /> Journal-Entwurf öffnen und ergänzen
                </Link>
              ) : (
                <button type="button" onClick={journalAnlegen} className={KNOPF} data-test="journal-anlegen">
                  <BookOpen className="h-3.5 w-3.5" /> Journal-Entwurf anlegen
                </button>
              ))}
            <button type="button" onClick={onNaechste} className={KNOPF_AKZENT}>
              <RotateCcw className="h-3.5 w-3.5" /> Nächste Runde
            </button>
          </div>
          {trade && !journalId && <p className="text-[11px] text-gedimmt">Der Entwurf landet als Demo-Eintrag „Top-Down-Übung“ im Journal und zählt nicht in die Bilanz der echten Trades.</p>}
          {!fertig && <p className="text-[11px] text-gedimmt">Der Chart lässt sich weiter abspielen, wenn du sehen willst, wie es weiterging.</p>}
        </div>
      )}
    </section>
  )
}

/** Alle Änderungen mit Kerzenzeit */
function Protokoll({ a }: { a: Ausfuehrung }) {
  return (
    <ol className="space-y-0.5 text-[11px] text-gedimmt" data-test="protokoll">
      {a.protokoll.map((p, i) => (
        <li key={i} className="tabular-nums">
          <span className="text-schrift">{zeitText(p.time)}</span> · {p.text}
          {p.eingriff ? ' (du)' : ''}
        </li>
      ))}
    </ol>
  )
}
