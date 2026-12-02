import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { ArrowLeft, Ban, Check, Eraser, Info, Layers, LoaderCircle, RectangleHorizontal, RotateCcw, Sparkles, Target, X } from 'lucide-react'
import { codeVorhanden } from '../aktien/data/client'
import { ZugangHinweis } from '../zugang/ZugangHinweis'
import { tradePruefen } from '../journal/pruefung'
import { PruefungKarte } from '../journal/PruefungKarte'
import type { Pruefung } from '../journal/types'
import { uebungsFakten } from './kiCoach'
import { ChartPanel } from '../components/chart/ChartPanel'
import { HandelsChart, type ChartBox, type ChartLinie, type ChartMarker } from '../components/chart/HandelsChart'
import { ReplayControls } from '../components/chart/ReplayControls'
import { useSchmal } from '../hooks/useSchmal'
import { useTracker } from '../tracker/useTracker'
import { KNOPF, KNOPF_AKZENT, Kachel } from '../aktien/components/ui'
import { fmtKurs } from '../aktien/engine/format'
import { fmtR } from '../engine/format'
import type { Richtung, Zeichnung } from '../types'
import { bewerteRichtung, richtungAus, richtungName, RICHTUNG_TEXT, type Richtung3, type RichtungErgebnis } from '../engine/richtung'
import { findeZonen, stuetzpunkte, vergleicheZonen, ZONEN_TYP_NAME, type Band, type BewerteteZone, type Prioritaet, type Treffer, type ZonenVergleich } from '../engine/zonen'
import { letzterAtr } from '../engine/indikatoren/atr'
import { rundePreis } from '../engine/format'
import { ladeReplay, neueRunde, type ReplayDaten, type Runde } from './daten'
import { topDownStatistik, useTopDownStore } from './store'
import { ZonenErklaerung } from './ZonenErklaerung'
import { zonenMarker } from './zonenMarker'
import { bewerteKeinTrade, bewerteTrade, type Entscheidungsbewertung } from './replay'
import { orderTypAus, orderTypHinweis, orderTypName, simuliereTrade, wahlFehler, type OrderTyp, type Simulation, type TradeWahl } from './ausfuehrung'

// Top-Down-Übung: 1. Tageschart → Richtung, 2. Stundenchart → Zonen als Bänder, Vergleich mit der
// Zonen-Erkennung, 3. Replay (15 min bei Krypto, sonst Stunde) an den Zonen: Setup? Einstieg/Stop/Ziel
// oder „Kein Trade“, dann Auflösung mit fünf Kriterien. Markt und Datum bleiben bis zur Zonen-Auflösung verdeckt.

const INDIKATOREN = { ema: [20, 50], rsi: false, volumen: false }
const EMA_TAG = [20, 50]
const SETUPS = [
  { id: 'range-trading', text: 'Range' },
  { id: 'breakout-retest', text: 'Breakout + Retest' },
  { id: 'liquidity-sweep', text: 'Fehlausbruch / Sweep' },
  { id: 'trendfolge-ema', text: 'Trend-Pullback' },
]
type Geschwindigkeit = 1 | 2 | 5 | 10
const TAKT_MS: Record<Geschwindigkeit, number> = { 1: 900, 2: 450, 5: 180, 10: 80 }

type Schritt = 'laedt' | 'richtung' | 'richtungAufgeloest' | 'zonen' | 'zonenAufgeloest' | 'replayLaedt' | 'replay' | 'replayLaeuftAus' | 'replayAufgeloest' | 'fehler'
type Entscheidung = { typ: 'trade'; trade: TradeWahl; index: number; setupId: string } | { typ: 'kein-trade'; index: number }

function datumText(unixSek: number): string {
  return new Date(unixSek * 1000).toLocaleString('de-DE', { timeZone: 'Europe/Berlin', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' })
}

const BEWERTUNG_FARBE: Record<string, string> = { sauber: 'text-long', richtig: 'text-long', 'mit Abstrichen': 'text-akzent', falsch: 'text-short', verpasst: 'text-short' }

/** Zonen-Boxen im Chart: je höher die Priorität, desto kräftiger */
const PRIO_BOX: Record<Prioritaet, { fuellung: string; rand: string }> = {
  hoch: { fuellung: 'rgba(34,197,94,0.2)', rand: 'rgba(34,197,94,0.9)' },
  mittel: { fuellung: 'rgba(34,197,94,0.11)', rand: 'rgba(34,197,94,0.55)' },
  niedrig: { fuellung: 'rgba(34,197,94,0.05)', rand: 'rgba(34,197,94,0.3)' },
}
const PRIO_CHIP: Record<Prioritaet, string> = { hoch: 'bg-akzent text-nacht', mittel: 'bg-nacht text-akzent', niedrig: 'bg-nacht text-gedimmt' }
const LAGE_TEXT: Record<Treffer['lage'], string> = {
  passt: '',
  'zu-breit': 'Band zu breit',
  'zu-schmal': 'Band zu schmal',
  'zu-hoch': 'Band liegt zu hoch',
  'zu-tief': 'Band liegt zu tief',
}
const komma = (x: number, stellen = 1) => x.toFixed(stellen).replace('.', ',')
const bandVon = (b: Band) => Math.min(b.preisVon, b.preisBis)
const bandBis = (b: Band) => Math.max(b.preisVon, b.preisBis)

export function TopDownPage() {
  const schmal = useSchmal()
  const tracker = useTracker()
  const runden = useTopDownStore((s) => s.runden)
  const rundeSpeichern = useTopDownStore((s) => s.rundeSpeichern)
  const replayErgaenzen = useTopDownStore((s) => s.replayErgaenzen)
  const stats = useMemo(() => topDownStatistik(runden), [runden])

  const [schritt, setSchritt] = useState<Schritt>('laedt')
  const [fehler, setFehler] = useState<string | null>(null)
  const [runde, setRunde] = useState<Runde | null>(null)
  const [rundeAm, setRundeAm] = useState<number | null>(null)
  const [wahl, setWahl] = useState<Richtung3 | null>(null)
  const [richtung, setRichtung] = useState<RichtungErgebnis | null>(null)
  const [zeichnungen, setZeichnungen] = useState<Zeichnung[]>([])
  const [modus, setModus] = useState<'zone' | 'aus'>('zone')
  const [zonen, setZonen] = useState<BewerteteZone[]>([])
  const [vergleich, setVergleich] = useState<ZonenVergleich | null>(null)
  /** Zone, die gerade erklärt wird (Marker im Stundenchart, Text darunter) */
  const [erklaertId, setErklaertId] = useState<string | null>(null)
  const stundenChartRef = useRef<HTMLDivElement | null>(null)
  // Replay
  const [replay, setReplay] = useState<ReplayDaten | null>(null)
  const [cursor, setCursor] = useState(0)
  const [laufend, setLaufend] = useState(false)
  const [geschwindigkeit, setGeschwindigkeit] = useState<Geschwindigkeit>(2)
  const [tradeRichtung, setTradeRichtung] = useState<Richtung>('long')
  const [setupId, setSetupId] = useState(SETUPS[0].id)
  const [linien, setLinien] = useState<TradeWahl | null>(null)
  /** Market: Einstieg sofort zum aktuellen Kurs statt als wartende Order an der Einstiegslinie */
  const [market, setMarket] = useState(false)
  const [entscheidung, setEntscheidung] = useState<Entscheidung | null>(null)
  const [simulation, setSimulation] = useState<Simulation | null>(null)
  const [bewertung, setBewertung] = useState<Entscheidungsbewertung | null>(null)
  const entscheidungRef = useRef<Entscheidung | null>(null)
  // KI-Coach zur Entscheidung (Sitzungsstand, nicht gespeichert)
  const [coach, setCoach] = useState<Pruefung | null>(null)
  const [coachLaeuft, setCoachLaeuft] = useState(false)
  const [coachFehler, setCoachFehler] = useState<string | null>(null)
  const mitWorker = codeVorhanden()

  const starten = useCallback(async () => {
    setSchritt('laedt')
    setFehler(null)
    setRunde(null)
    setRundeAm(null)
    setWahl(null)
    setRichtung(null)
    setZeichnungen([])
    setZonen([])
    setVergleich(null)
    setErklaertId(null)
    setModus('zone')
    setReplay(null)
    setCursor(0)
    setLaufend(false)
    setLinien(null)
    setMarket(false)
    setEntscheidung(null)
    entscheidungRef.current = null
    setSimulation(null)
    setBewertung(null)
    setCoach(null)
    setCoachFehler(null)
    try {
      const r = await neueRunde(tracker.daten)
      setRunde(r)
      setRichtung(richtungAus(r.tag))
      setSchritt('richtung')
    } catch (e) {
      setFehler(e instanceof Error ? e.message : String(e))
      setSchritt('fehler')
    }
  }, [tracker.daten])

  useEffect(() => {
    if (schritt === 'laedt' && !runde && tracker.status !== 'laedt') void starten()
  }, [schritt, runde, tracker.status, starten])

  const richtungWaehlen = (r: Richtung3) => {
    setWahl(r)
    setSchritt('richtungAufgeloest')
  }

  const richtungWertung = useMemo(() => (wahl && richtung ? bewerteRichtung(wahl, richtung) : null), [wahl, richtung])

  const zonenPruefen = () => {
    if (!runde) return
    const z = findeZonen(runde.stunde, undefined, richtung?.richtung)
    const baender = zeichnungen.flatMap((x) => (x.typ === 'zone' ? [{ preisVon: x.preisVon, preisBis: x.preisBis }] : []))
    const v = vergleicheZonen(z, baender, { atr: atrStunde, kurs: kursStunde })
    setZonen(z)
    setVergleich(v)
    setSchritt('zonenAufgeloest')
    setModus('aus')
    const am = Date.now()
    setRundeAm(am)
    rundeSpeichern({
      am,
      instrument: runde.instrumentName,
      richtungRichtig: wahl === richtung?.richtung,
      richtungPunkte: richtungWertung?.punkte ?? 0,
      zonenGetroffen: v.getroffen.length,
      zonenWichtig: z.filter((x) => x.wichtig).length,
      zonenPunkte: v.punkte,
      zonenPunkteMax: v.punkteMax,
      zonenUeberfluessig: v.ueberfluessig.length,
    })
  }

  // ── Replay ──────────────────────────────────────────────────────────────────
  const replayStarten = async () => {
    if (!runde) return
    setSchritt('replayLaedt')
    try {
      const r = await ladeReplay(runde)
      setReplay(r)
      setCursor(r.startIndex)
      setSchritt('replay')
    } catch (e) {
      setFehler(e instanceof Error ? e.message : String(e))
      setSchritt('zonenAufgeloest')
    }
  }

  const fertig = replay ? cursor >= replay.kerzen.length - 1 : false
  const atrReplay = useMemo(() => (replay ? letzterAtr(replay.kerzen, replay.startIndex, 14) : 0), [replay])
  const wichtigeZonen = useMemo(() => zonen.filter((z) => z.wichtig), [zonen])

  const aufloesen = useCallback(
    (e: Entscheidung) => {
      if (!replay || !richtung) return
      const ctx = { richtungTag: richtung.richtung, zonen: wichtigeZonen, kerzen: replay.kerzen, startIndex: replay.startIndex, entscheidungIndex: e.index, atr: atrReplay || 1 }
      const b = e.typ === 'trade' ? bewerteTrade(ctx, e.trade) : bewerteKeinTrade(ctx)
      const sim = e.typ === 'trade' ? simuliereTrade(replay.kerzen, e.index, e.trade) : null
      setBewertung(b)
      setSimulation(sim)
      setSchritt('replayAufgeloest')
      // „nicht ausgelöst“ ist neutral: kein R in der Statistik
      if (rundeAm !== null) replayErgaenzen(rundeAm, { entscheidung: e.typ, bewertung: b.bewertung, r: sim?.gefuellt ? sim.r : null, ...(sim ? { ausgang: sim.ausgang, orderTyp: sim.typ } : {}), ...(e.typ === 'trade' ? { setupId: e.setupId } : {}) })
    },
    [replay, richtung, wichtigeZonen, atrReplay, rundeAm, replayErgaenzen],
  )

  // Takt des Replays; nach der Entscheidung läuft es bis zum Ende durch und löst dann auf
  useEffect(() => {
    if (!laufend || !replay) return
    if (fertig) {
      setLaufend(false)
      const e = entscheidungRef.current
      if (e) aufloesen(e)
      else if (schritt === 'replay') {
        // ohne Entscheidung zu Ende gelaufen → zählt als „Kein Trade“
        const ke: Entscheidung = { typ: 'kein-trade', index: replay.kerzen.length - 1 }
        entscheidungRef.current = ke
        setEntscheidung(ke)
        aufloesen(ke)
      }
      return
    }
    const t = setInterval(() => setCursor((c) => Math.min(replay.kerzen.length - 1, c + 1)), TAKT_MS[geschwindigkeit])
    return () => clearInterval(t)
  }, [laufend, replay, fertig, geschwindigkeit, aufloesen, schritt])

  async function coachFragen() {
    if (!replay || !runde || !entscheidung || !bewertung || !richtung) return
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
      const k = replay.kerzen[Math.min(entscheidung.index, replay.kerzen.length - 1)]
      const tradeWahl = entscheidung.typ === 'trade' ? entscheidung.trade : { richtung: 'long' as const, entry: k.close, stop: 0, ziel: 0 }
      const fakten = uebungsFakten(
        {
          markt: runde.instrumentName,
          symbol: runde.symbol,
          waehrung: runde.waehrung,
          richtung: tradeWahl.richtung,
          entryTime: k.time,
          entryPreis: simulation?.fillPreis ?? tradeWahl.entry,
          stopLoss: tradeWahl.stop,
          takeProfit: tradeWahl.ziel,
          strategieId: entscheidung.typ === 'trade' ? entscheidung.setupId : 'kein-setup',
          zeitrahmen: replay.intervall,
          ...(simulation && simulation.exitIndex !== null && simulation.exitPreis !== null && simulation.gefuellt
            ? { exitTime: replay.kerzen[simulation.exitIndex].time, exitPreis: simulation.exitPreis, exitGrund: simulation.ausgang === 'ziel' ? ('ziel' as const) : simulation.ausgang === 'stop' ? ('stop' as const) : ('manuell' as const) }
            : {}),
        },
        replay.kerzen,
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

  const tradeVorbereiten = () => {
    if (!replay) return
    const k = replay.kerzen[cursor]
    const atr = atrReplay || k.close * 0.005
    const long = tradeRichtung === 'long'
    const entry = rundePreis(k.close)
    const stop = rundePreis(long ? entry - 1.5 * atr : entry + 1.5 * atr)
    const ziel = rundePreis(long ? entry + 3 * atr : entry - 3 * atr)
    setLinien({ richtung: tradeRichtung, entry, stop, ziel })
  }
  const richtungSetzen = (r: Richtung) => {
    setTradeRichtung(r)
    if (linien && linien.richtung !== r) {
      const dStop = Math.abs(linien.entry - linien.stop)
      const dZiel = Math.abs(linien.ziel - linien.entry)
      setLinien({ richtung: r, entry: linien.entry, stop: rundePreis(r === 'long' ? linien.entry - dStop : linien.entry + dStop), ziel: rundePreis(r === 'long' ? linien.entry + dZiel : linien.entry - dZiel) })
    }
  }
  const linieSetzen = (id: string, preis: number) => {
    if (!linien) return
    if (id === 'entry' || id === 'stop' || id === 'ziel') setLinien({ ...linien, [id]: rundePreis(preis) })
  }
  /** Die Wahl, wie sie gesetzt würde: bei Market liegt der Einstieg auf dem aktuellen Kurs, sonst ergibt die Lage zum Kurs den Ordertyp */
  const kursReplay = replay?.kerzen[cursor]?.close ?? 0
  const wahlAktuell = useMemo((): (TradeWahl & { typ: OrderTyp }) | null => {
    if (!linien) return null
    if (market) return { ...linien, entry: kursReplay, typ: 'market' }
    // gegen den gerundeten Kurs vergleichen: Eine Linie genau am Kurs ist ein Limit, kein Stop um einen Rundungscent
    return { ...linien, typ: orderTypAus(linien.richtung, linien.entry, rundePreis(kursReplay)) }
  }, [linien, market, kursReplay])
  const wahlProblem = wahlAktuell ? wahlFehler(wahlAktuell) : null
  const entscheiden = (e: Entscheidung) => {
    entscheidungRef.current = e
    setEntscheidung(e)
    setSchritt('replayLaeuftAus')
    setGeschwindigkeit(10)
    setLaufend(true)
  }

  const tagKerzen = useMemo(() => runde?.tag.slice(-150) ?? [], [runde])
  const stundeKerzen = useMemo(() => runde?.stunde ?? [], [runde])
  const zonenBoxen = (zeitVon: number, zeitBis: number): ChartBox[] =>
    wichtigeZonen.map((z) => ({ id: z.id, zeitVon, zeitBis, preisVon: z.von, preisBis: z.bis, ...PRIO_BOX[z.prioritaet] }))
  const erklaert = useMemo(() => zonen.find((z) => z.id === erklaertId) ?? null, [zonen, erklaertId])
  const boxenStunde = useMemo((): ChartBox[] => {
    if (!runde || zonen.length === 0) return []
    const von = runde.stunde[Math.max(0, runde.stunde.length - 300)].time
    const bis = runde.endeZeit + 3600 * 12
    const boxen = zonenBoxen(von, bis).filter((b) => b.id !== erklaert?.id)
    // die erklärte Zone hervorgehoben – auch wenn sie nicht zu den wichtigen gehört
    if (erklaert) boxen.push({ id: erklaert.id, zeitVon: von, zeitBis: bis, preisVon: erklaert.von, preisBis: erklaert.bis, fuellung: 'rgba(245,158,11,0.22)', rand: 'rgba(245,158,11,0.95)' })
    return boxen
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [runde, zonen, erklaert])
  const markerStunde = useMemo((): ChartMarker[] => (erklaert ? zonenMarker(erklaert) : []), [erklaert])
  const erklaeren = (id: string) => {
    setErklaertId((alt) => (alt === id ? null : id))
    stundenChartRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }
  /** Knopf „Warum?“ hinter einer Zone der Auflösung */
  const warum = (zone: BewerteteZone) => (
    <button
      type="button"
      onClick={() => erklaeren(zone.id)}
      aria-pressed={erklaertId === zone.id}
      className={`tipp ml-1 inline-flex items-center gap-1 rounded-md px-2 align-middle text-[11px] font-semibold ${erklaertId === zone.id ? 'bg-akzent text-nacht' : 'bg-nacht text-akzent hover:text-white'}`}
    >
      <Info className="h-3.5 w-3.5" /> Warum?
    </button>
  )
  const boxenReplay = useMemo((): ChartBox[] => {
    if (!replay) return []
    const sek = replay.intervall === '15m' ? 900 : 3600
    return zonenBoxen(replay.kerzen[0].time, replay.kerzen[replay.kerzen.length - 1].time + sek * 5)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [replay, zonen])
  const chartLinien = useMemo((): ChartLinie[] => {
    const t = entscheidung?.typ === 'trade' ? entscheidung.trade : wahlAktuell
    if (!t) return []
    const ziehbar = !entscheidung
    const l: ChartLinie[] = [
      { id: 'entry', preis: t.entry, farbe: '#F59E0B', titel: t.typ ? orderTypName(t.richtung, t.typ) : 'Einstieg', ziehbar: ziehbar && t.typ !== 'market', fest: true, imBlick: true },
      { id: 'stop', preis: t.stop, farbe: '#EF4444', titel: 'Stop', ziehbar, imBlick: true },
      { id: 'ziel', preis: t.ziel, farbe: '#22C55E', titel: 'Ziel', ziehbar, imBlick: true },
    ]
    return l
  }, [wahlAktuell, entscheidung])
  const marker = useMemo((): ChartMarker[] => {
    if (!replay || !entscheidung) return []
    const m: ChartMarker[] = [{ time: replay.kerzen[Math.min(entscheidung.index, replay.kerzen.length - 1)].time, art: 'hinweis', text: entscheidung.typ === 'trade' ? 'Entscheidung' : 'Kein Trade', oben: true }]
    // Fill und Ausstieg sitzen genau auf dem Ausführungspreis, nicht über oder unter der Kerze
    if (simulation && simulation.fillIndex !== null && simulation.fillPreis !== null && entscheidung.typ === 'trade') m.push({ time: replay.kerzen[simulation.fillIndex].time, art: entscheidung.trade.richtung, text: 'Fill', preis: simulation.fillPreis })
    if (simulation && simulation.exitIndex !== null && simulation.exitPreis !== null && (simulation.ausgang === 'ziel' || simulation.ausgang === 'stop'))
      m.push({ time: replay.kerzen[simulation.exitIndex].time, art: 'exit', gewinn: simulation.r > 0, text: simulation.ausgang === 'ziel' ? 'Ziel' : 'Stop', preis: simulation.exitPreis })
    return m
  }, [replay, entscheidung, simulation])

  // ── Auflösung der Zonen ─────────────────────────────────────────────────────
  const atrStunde = useMemo(() => (runde ? letzterAtr(runde.stunde, runde.stunde.length - 1, 14) : 0), [runde])
  const kursStunde = runde?.stunde[runde.stunde.length - 1]?.close ?? 0
  const w = runde?.waehrung ?? ''
  const spanne = (von: number, bis: number) => `${fmtKurs(von, w)} – ${fmtKurs(bis, w)}`
  const abstandText = (z: BewerteteZone) => (z.seite === 'am-kurs' ? 'am Kurs' : `${fmtKurs(z.abstand, w)} ${z.seite === 'ueber' ? 'über' : 'unter'} dem Kurs (${komma(z.abstandAtr)} ATR)`)
  const trefferVon = (id: string) => vergleich?.getroffen.find((t) => t.zone.id === id) ?? null
  /** Die wichtigste Lücke: zuerst die nächste Zone auf der Einstiegsseite, sonst die nächste auf der anderen */
  const fehltAmKurs = useMemo(() => {
    const naechste = (vergleich?.verfehlt ?? []).filter((z) => z.naechste)
    return naechste.find((z) => z.rolle === 'einstieg') ?? naechste[0] ?? null
  }, [vergleich])
  const zuBreit = (vergleich?.getroffen ?? []).some((t) => t.lage === 'zu-breit')
  /** Eine wichtige Zone der Auflösung: Typ, Priorität, Rolle, Abstand – und welches Band sie getroffen hat */
  const zonenZeile = (zone: BewerteteZone) => {
    const t = trefferVon(zone.id)
    return (
      <li key={zone.id} className="rounded-lg bg-nacht/60 p-2">
        <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1">
          {t ? <Check className={`h-3.5 w-3.5 shrink-0 ${t.stufe === 'voll' ? 'text-long' : 'text-akzent'}`} /> : <X className="h-3.5 w-3.5 shrink-0 text-short" />}
          <span className="font-semibold tabular-nums text-white">{spanne(zone.von, zone.bis)}</span>
          <span className="rounded bg-flaeche px-1.5 py-0.5 text-[11px] font-semibold text-schrift">{ZONEN_TYP_NAME[zone.typ]}</span>
          <span className={`rounded px-1.5 py-0.5 text-[11px] font-semibold ${PRIO_CHIP[zone.prioritaet]}`}>Priorität {zone.prioritaet}</span>
          <span className="rounded bg-flaeche px-1.5 py-0.5 text-[11px] text-gedimmt">{zone.rolle === 'einstieg' ? 'Einstieg' : 'Ziel'}</span>
          {zone.zusammengefuehrt && <span className="rounded bg-flaeche px-1.5 py-0.5 text-[11px] text-gedimmt">zusammengeführter Bereich</span>}
          {warum(zone)}
        </div>
        <p className="mt-1 text-gedimmt">
          {abstandText(zone)} · {zone.gruende.join(' · ')}
        </p>
        <p className="mt-0.5 text-schrift">{zone.text}</p>
        {t ? (
          <p className={`mt-0.5 ${t.stufe === 'voll' ? 'text-long' : 'text-akzent'}`}>
            Dein Band {spanne(bandVon(t.band), bandBis(t.band))}: {t.stufe === 'voll' ? 'getroffen' : 'teilweise getroffen'}
            {t.ueberNachbar ? ` – es liegt auf der Nachbarzone ${spanne(t.ueberNachbar.von, t.ueberNachbar.bis)} im selben Bereich` : ` · deckt ${Math.round(t.deckung * 100)} % der Zone`}
            {atrStunde > 0 && ` · Breite ${komma(t.bandBreite / atrStunde)} ATR (Zone ${komma(zone.breiteAtr)} ATR)`}
            {!t.ueberNachbar && LAGE_TEXT[t.lage] && ` · ${LAGE_TEXT[t.lage]}`}
          </p>
        ) : (
          <p className="mt-0.5 text-short">Fehlt bei dir.</p>
        )}
      </li>
    )
  }

  const anzahlBaender = zeichnungen.filter((z) => z.typ === 'zone').length
  const chip = (aktiv: boolean, extra = '') => `tipp inline-flex items-center gap-1 rounded-md px-2.5 py-1.5 text-xs font-semibold ${aktiv ? 'bg-akzent text-nacht' : 'bg-nacht text-gedimmt hover:text-schrift'} ${extra}`
  const crvAktuell = wahlAktuell ? Math.abs(wahlAktuell.ziel - wahlAktuell.entry) / Math.max(1e-9, Math.abs(wahlAktuell.entry - wahlAktuell.stop)) : 0

  return (
    <div className="mx-auto max-w-3xl px-3 py-5 sm:px-4 sm:py-8">
      <Link to="/training" className="inline-flex items-center gap-1 text-xs font-semibold text-gedimmt hover:text-white">
        <ArrowLeft className="h-3.5 w-3.5" /> Lernpfad
      </Link>
      <div className="mt-2 flex flex-wrap items-baseline justify-between gap-2">
        <h1 className="inline-flex items-center gap-2 text-2xl font-bold text-white">
          <Layers className="h-6 w-6 text-akzent" /> Top-Down-Analyse
        </h1>
        {stats.runden > 0 && (
          <span className="text-xs text-gedimmt">
            {stats.runden} Runden · Richtung {(stats.richtungQuote * 100).toFixed(0)} % · Zonen {(stats.zonenQuote * 100).toFixed(0)} %
            {stats.replayRunden > 0 && ` · Entscheidung ${(stats.replayQuote * 100).toFixed(0)} %`}
          </span>
        )}
      </div>
      <p className="mt-1 text-sm text-gedimmt">Richtung auf dem Tageschart, Zonen auf dem Stundenchart, dann Kerze für Kerze an der Zone entscheiden. Markt und Datum bleiben bis zur Zonen-Auflösung verdeckt.</p>

      {schritt === 'laedt' && (
        <p className="mt-6 inline-flex items-center gap-2 text-sm text-gedimmt">
          <LoaderCircle className="h-4 w-4 animate-spin" /> Runde wird geladen …
        </p>
      )}
      {schritt === 'fehler' && (
        <div className="mt-6 rounded-xl border border-rand bg-flaeche p-4 text-sm">
          <p className="text-short">Keine Daten für eine Runde: {fehler}</p>
          <button type="button" onClick={() => void starten()} className={`${KNOPF} mt-3`}>
            <RotateCcw className="h-3.5 w-3.5" /> Nochmal versuchen
          </button>
        </div>
      )}

      {runde && schritt !== 'laedt' && schritt !== 'fehler' && (
        <>
          {/* Schritt 1 */}
          <section className="mt-5 rounded-xl border border-rand bg-flaeche p-3 sm:p-4">
            <h2 className="text-sm font-semibold text-white">1. Tageschart: Welche Richtung?</h2>
            <p className="mt-0.5 text-xs text-gedimmt">Letzte 150 Tageskerzen mit EMA 20 und 50. {schritt === 'richtung' ? 'Entscheide nach Hochs und Tiefs.' : ''}</p>
            {(schritt === 'richtung' || schritt === 'richtungAufgeloest') && (
              <div className="-mx-3 mt-3 sm:-mx-2">
                <ChartPanel candles={tagKerzen} hoehe={schmal ? 300 : 360} zeigeVolumen={false} emaPerioden={EMA_TAG} zeitSichtbar={false} kompakteBeschriftung />
              </div>
            )}
            {schritt === 'richtung' ? (
              <div className="mt-3 flex flex-wrap gap-2">
                {(['auf', 'ab', 'seitwaerts'] as Richtung3[]).map((r) => (
                  <button key={r} type="button" onClick={() => richtungWaehlen(r)} className={KNOPF_AKZENT}>
                    {RICHTUNG_TEXT[r]}
                  </button>
                ))}
              </div>
            ) : (
              richtung && (
                <div
                  data-test="richtung-aufloesung"
                  className={`mt-3 rounded-lg border p-3 text-sm ${richtungWertung?.stufe === 'richtig' ? 'border-long/40 bg-long/10' : richtungWertung?.stufe === 'vertretbar' ? 'border-akzent/40 bg-akzent/10' : 'border-short/40 bg-short/10'}`}
                >
                  <p className="font-semibold text-white">
                    {richtungWertung?.stufe === 'richtig' ? (
                      <Check className="mr-1 inline h-4 w-4 text-long" />
                    ) : richtungWertung?.stufe === 'vertretbar' ? (
                      <Check className="mr-1 inline h-4 w-4 text-akzent" />
                    ) : (
                      <X className="mr-1 inline h-4 w-4 text-short" />
                    )}
                    Du: {wahl ? RICHTUNG_TEXT[wahl] : '–'} · Auflösung: {richtungName(richtung)}
                    {richtungWertung?.stufe === 'vertretbar' && <span className="ml-1 font-normal text-akzent">– vertretbar, halber Punkt</span>}
                  </p>
                  {richtungWertung?.stufe === 'vertretbar' && <p className="mt-1 text-schrift">Deine Antwort: {richtungWertung.text}</p>}
                  <p className="mt-1 text-schrift">{richtung.begruendung}</p>
                  {richtungWertung?.stufe !== 'vertretbar' &&
                    (Object.entries(richtung.vertretbar) as [Richtung3, string][]).map(([r, text]) => (
                      <p key={r} className="mt-1 text-xs text-gedimmt">
                        Auch vertretbar (halber Punkt): {RICHTUNG_TEXT[r]}. {text}
                      </p>
                    ))}
                  {schritt === 'richtungAufgeloest' && (
                    <button type="button" onClick={() => setSchritt('zonen')} className={`${KNOPF_AKZENT} mt-3`}>
                      Weiter zu den Zonen
                    </button>
                  )}
                </div>
              )
            )}
          </section>

          {/* Schritt 2 */}
          {schritt !== 'richtung' && schritt !== 'richtungAufgeloest' && (
            <section className="mt-4 rounded-xl border border-rand bg-flaeche p-3 sm:p-4">
              <h2 className="text-sm font-semibold text-white">2. Stundenchart: Zonen einzeichnen</h2>
              {(schritt === 'zonen' || schritt === 'zonenAufgeloest') && (
                <>
                  <p className="mt-0.5 text-xs text-gedimmt">
                    Bänder an gebrochenen Kanten (Rollenwechsel), markanten Hochs und Tiefs, Range-Kanten und der Basis starker Bewegungen. Zone = zwei Tipps in den Chart (obere und untere Kante).
                  </p>
                  {schritt === 'zonen' && (
                    <ol className="mt-2 list-decimal space-y-0.5 rounded-lg border border-rand bg-nacht/60 py-2 pl-7 pr-3 text-xs text-schrift" data-test="zonen-regeln">
                      <li>Beim aktuellen Kurs anfangen und nach außen arbeiten.</li>
                      <li>Höchstens 2–3 Zonen pro Seite.</li>
                      <li>Vom Docht bis zum Körper der Wendekerze – schmal zeichnen, breite Bänder kosten Punkte.</li>
                      <li>Frisch schlägt oft getestet, oft getestet schlägt alt.</li>
                    </ol>
                  )}
                  {schritt === 'zonen' && (
                    <div className="mt-2 flex flex-wrap items-center gap-1.5">
                      <button type="button" className={chip(modus === 'zone')} onClick={() => setModus(modus === 'zone' ? 'aus' : 'zone')} aria-pressed={modus === 'zone'}>
                        <RectangleHorizontal className="h-3.5 w-3.5" /> Zone
                      </button>
                      <button type="button" className={chip(false)} onClick={() => setZeichnungen((z) => z.slice(0, -1))} disabled={zeichnungen.length === 0}>
                        <Eraser className="h-3.5 w-3.5" /> Letzte weg
                      </button>
                      <button type="button" className={chip(false)} onClick={() => setZeichnungen([])} disabled={zeichnungen.length === 0}>
                        Alle weg
                      </button>
                      <span className="text-[11px] text-gedimmt">
                        {anzahlBaender} {anzahlBaender === 1 ? 'Band' : 'Bänder'}
                      </span>
                    </div>
                  )}
                  <div ref={stundenChartRef} className="-mx-3 mt-3 scroll-mt-16 sm:-mx-2">
                    <HandelsChart
                      candles={stundeKerzen}
                      cursor={stundeKerzen.length - 1}
                      hoehe={schmal ? 360 : 440}
                      indikatoren={INDIKATOREN}
                      zeichnungen={zeichnungen}
                      zeichenModus={modus}
                      onZeichnung={(z) => setZeichnungen((alt) => [...alt, z])}
                      boxen={boxenStunde}
                      marker={markerStunde}
                      kompakteBeschriftung
                    />
                  </div>
                  {schritt === 'zonenAufgeloest' && erklaert && (
                    <div className="mt-3">
                      <ZonenErklaerung zone={erklaert} waehrung={runde.waehrung} onZu={() => setErklaertId(null)} />
                    </div>
                  )}
                </>
              )}
              {schritt === 'zonen' && (
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  <button type="button" onClick={zonenPruefen} className={KNOPF_AKZENT} disabled={anzahlBaender === 0}>
                    Zonen prüfen
                  </button>
                  {anzahlBaender === 0 && <span className="text-xs text-gedimmt">Mindestens ein Band einzeichnen.</span>}
                </div>
              )}
              {vergleich && (
                <div className="mt-3 space-y-3 text-sm">
                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                    <Kachel titel="Punkte" wert={`${komma(vergleich.punkte)} / ${vergleich.punkteMax}`} farbe={vergleich.quote >= 0.6 ? 'text-long' : vergleich.quote >= 0.3 ? 'text-akzent' : 'text-short'} hinweis="nach Priorität" />
                    <Kachel
                      titel="Getroffen"
                      wert={`${vergleich.getroffen.length} / ${wichtigeZonen.length}`}
                      farbe={vergleich.getroffen.length ? 'text-long' : 'text-short'}
                      hinweis={vergleich.getroffen.some((t) => t.stufe === 'teilweise') ? `${vergleich.getroffen.filter((t) => t.stufe === 'teilweise').length} davon teilweise` : 'wichtige Zonen'}
                    />
                    <Kachel titel="Verfehlt" wert={String(vergleich.verfehlt.length)} farbe={vergleich.verfehlt.length ? 'text-short' : 'text-long'} />
                    <Kachel titel="Ohne Zone" wert={String(vergleich.ueberfluessig.length)} farbe={vergleich.ueberfluessig.length ? 'text-akzent' : 'text-long'} hinweis="deine Bänder" />
                  </div>
                  {schritt === 'zonenAufgeloest' && (
                    <>
                      {fehltAmKurs && (
                        <p className="rounded-lg border border-short/40 bg-short/10 p-2 text-xs text-schrift" data-test="zonen-hinweis">
                          Die Zone direkt {fehltAmKurs.seite === 'ueber' ? 'über' : 'unter'} dem Kurs ({spanne(fehltAmKurs.von, fehltAmKurs.bis)}) fehlt. Fang beim aktuellen Kurs an und arbeite dich nach außen.
                        </p>
                      )}
                      {zuBreit && (
                        <p className="rounded-lg border border-akzent/40 bg-akzent/10 p-2 text-xs text-schrift">
                          Mindestens ein Band ist deutlich breiter als die Zone und zählt deshalb nur halb. Zeichne vom Docht bis zum Körper der Wendekerze.
                        </p>
                      )}
                      <p className="text-xs text-gedimmt">
                        Grüne Boxen im Chart: die wichtigen Zonen, je kräftiger, desto höher die Priorität. Wichtig sind je Seite die drei nächsten brauchbaren Zonen. Punkte: Priorität hoch 3, mittel 2, niedrig 1; teilweise getroffen zählt halb. „Warum?“ erklärt
                        Typ und Kontakte einer Zone.
                      </p>
                      <ul className="space-y-1.5 text-xs" data-test="zonen-aufloesung">
                        {wichtigeZonen.filter((z) => z.seite === 'ueber').map(zonenZeile)}
                        <li className="flex items-center gap-2 text-[11px] font-semibold text-akzent">
                          <span className="h-px flex-1 bg-akzent/40" />
                          Kurs {fmtKurs(kursStunde, w)}
                          {richtung ? ` · Tageschart: ${richtungName(richtung)}` : ''}
                          <span className="h-px flex-1 bg-akzent/40" />
                        </li>
                        {wichtigeZonen.filter((z) => z.seite === 'unter').map(zonenZeile)}
                      </ul>
                      {(vergleich.nebensaechlich.length > 0 || vergleich.doppelt.length > 0 || vergleich.ueberfluessig.length > 0 || vergleich.nichtRelevant.length > 0) && (
                        <div>
                          <div className="text-xs font-semibold text-akzent">Deine übrigen Bänder</div>
                          <ul className="mt-1 space-y-1 text-xs text-schrift" data-test="zonen-uebrige">
                            {vergleich.nebensaechlich.map(({ zone, band }, i) => (
                              <li key={`n${i}`}>
                                {spanne(bandVon(band), bandBis(band))}: schwache Zone – {ZONEN_TYP_NAME[zone.typ]} {spanne(zone.von, zone.bis)}, {abstandText(zone)}. Zählt nicht zu den wichtigen: {zone.gruende.join(' · ')}.
                                {warum(zone)}
                              </li>
                            ))}
                            {vergleich.nichtRelevant.map(({ zone, band, abstandAtr }, i) => (
                              <li key={`f${i}`} className="text-gedimmt">
                                {spanne(bandVon(band), bandBis(band))}: für dieses Setup nicht relevant – {komma(abstandAtr)} ATR vom Kurs entfernt und hinter den wichtigen Zonen. Kein Fehler, aber auch kein Punkt.
                                {zone && (
                                  <>
                                    {' '}
                                    Dort liegt: {ZONEN_TYP_NAME[zone.typ]} {spanne(zone.von, zone.bis)}
                                    {zone.verbraucht ? ', verbraucht' : ''}, zuletzt vor {zone.alterKerzen} Kerzen berührt.
                                    {warum(zone)}
                                  </>
                                )}
                              </li>
                            ))}
                            {vergleich.doppelt.map(({ zone, band }, i) => (
                              <li key={`d${i}`}>
                                {spanne(bandVon(band), bandBis(band))}: liegt auf der Zone {spanne(zone.von, zone.bis)}, die schon ein anderes Band von dir trifft – ein Band je Zone reicht.
                              </li>
                            ))}
                            {vergleich.ueberfluessig.map((band, i) => {
                              const s = stuetzpunkte(runde.stunde, band)
                              const teile = [s.hochs ? `${s.hochs} ${s.hochs === 1 ? 'Hoch' : 'Hochs'}` : '', s.tiefs ? `${s.tiefs} ${s.tiefs === 1 ? 'Tief' : 'Tiefs'}` : ''].filter(Boolean)
                              return (
                                <li key={`u${i}`}>
                                  {spanne(bandVon(band), bandBis(band))}: trifft keine Zone.{' '}
                                  {teile.length
                                    ? `Im Band ${teile.length === 1 && s.hochs + s.tiefs === 1 ? 'liegt' : 'liegen'} ${teile.join(' und ')}, zuletzt vor ${s.alterKerzen} Kerzen – zu wenig für eine eigene Zone oder nur der Rand einer stärkeren daneben.`
                                    : 'Kein Hoch und kein Tief stützt das Band, der Kurs ist hier nur durchgelaufen. Eine Zone braucht Wendepunkte.'}
                                </li>
                              )
                            })}
                          </ul>
                        </div>
                      )}
                    </>
                  )}
                  <p className="text-xs text-gedimmt">
                    Auflösung: {runde.instrumentName} ({runde.symbol}), Stand {datumText(runde.endeZeit)} · Quelle {runde.quelle === 'binance' ? 'Binance' : 'Tracker (Yahoo)'}
                  </p>
                  {schritt === 'zonenAufgeloest' && (
                    <div className="flex flex-wrap gap-2">
                      <button type="button" onClick={() => void replayStarten()} className={KNOPF_AKZENT}>
                        <Target className="h-3.5 w-3.5" /> Weiter zum Replay
                      </button>
                      <button type="button" onClick={() => void starten()} className={KNOPF}>
                        <RotateCcw className="h-3.5 w-3.5" /> Nächste Runde
                      </button>
                      {fehler && <span className="text-xs text-short">{fehler}</span>}
                    </div>
                  )}
                </div>
              )}
            </section>
          )}

          {/* Schritt 3: Replay */}
          {schritt === 'replayLaedt' && (
            <p className="mt-4 inline-flex items-center gap-2 text-sm text-gedimmt">
              <LoaderCircle className="h-4 w-4 animate-spin" /> Replay-Kerzen werden geladen …
            </p>
          )}
          {replay && (schritt === 'replay' || schritt === 'replayLaeuftAus' || schritt === 'replayAufgeloest') && (
            <section className="mt-4 rounded-xl border border-rand bg-flaeche p-3 sm:p-4">
              <h2 className="text-sm font-semibold text-white">3. {replay.intervall === '15m' ? '15-Minuten' : 'Stunden'}-Chart: Setup an einer Zone?</h2>
              <p className="mt-0.5 text-xs text-gedimmt">
                Der Chart läuft ab dem Zeitpunkt der Analyse weiter. An einer grünen Zone: Setup erkannt → Trade vorbereiten, Linien ziehen, setzen. Kein sauberes Setup oder gegen den Tagestrend → „Kein Trade“ ist richtig.
              </p>
              <div className="-mx-3 mt-3 sm:-mx-2">
                <HandelsChart
                  candles={replay.kerzen}
                  cursor={cursor}
                  hoehe={schmal ? 360 : 440}
                  indikatoren={INDIKATOREN}
                  boxen={boxenReplay}
                  linien={chartLinien}
                  onLinieZiehen={linieSetzen}
                  onLinieLos={linieSetzen}
                  marker={marker}
                  kompakteBeschriftung
                />
              </div>
              <div className="mt-3">
                <ReplayControls
                  laufend={laufend}
                  geschwindigkeit={geschwindigkeit}
                  fertig={fertig}
                  verbleibendeBars={replay.kerzen.length - 1 - cursor}
                  onLaufend={setLaufend}
                  onGeschwindigkeit={setGeschwindigkeit}
                  onStep={() => setCursor((c) => Math.min(replay.kerzen.length - 1, c + 1))}
                  onSprung={() => setCursor((c) => Math.min(replay.kerzen.length - 1, c + 10))}
                >
                  <span className="text-[11px] text-gedimmt">Kerze {cursor - replay.startIndex + 1} von {replay.kerzen.length - replay.startIndex}</span>
                </ReplayControls>
              </div>

              {schritt === 'replay' && (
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
                    <button type="button" onClick={() => setMarket((m) => !m)} className={chip(market)} aria-pressed={market} disabled={!linien} title="Sofort zum aktuellen Kurs einsteigen statt eine Order an die Einstiegslinie zu legen">
                      Market
                    </button>
                    <button type="button" onClick={() => wahlAktuell && !wahlProblem && entscheiden({ typ: 'trade', trade: wahlAktuell, index: cursor, setupId })} className={KNOPF_AKZENT} disabled={!wahlAktuell || !!wahlProblem}>
                      {wahlAktuell ? `${orderTypName(wahlAktuell.richtung, wahlAktuell.typ)} setzen` : 'Trade setzen'}
                    </button>
                    <button type="button" onClick={() => entscheiden({ typ: 'kein-trade', index: cursor })} className={KNOPF}>
                      <Ban className="h-3.5 w-3.5" /> Kein Trade
                    </button>
                  </div>
                  {wahlAktuell && (
                    <>
                      <p className="rounded-lg border border-akzent/40 bg-akzent/10 px-2 py-1.5 text-xs text-schrift" data-test="ordertyp">
                        <span className="font-semibold text-white">
                          {orderTypName(wahlAktuell.richtung, wahlAktuell.typ)} bei {fmtKurs(wahlAktuell.entry, runde.waehrung)}
                        </span>
                        {' – '}
                        {orderTypHinweis(wahlAktuell.richtung, wahlAktuell.typ)}. Aktueller Kurs {fmtKurs(kursReplay, runde.waehrung)}.
                      </p>
                      {wahlProblem && <p className="text-xs text-short">{wahlProblem}</p>}
                      <p className="text-[11px] text-gedimmt">
                        Stop <span className="text-short">{fmtKurs(wahlAktuell.stop, runde.waehrung)}</span> · Ziel <span className="text-long">{fmtKurs(wahlAktuell.ziel, runde.waehrung)}</span> · CRV{' '}
                        <span className={crvAktuell >= 1.5 ? 'text-long' : 'text-short'}>{crvAktuell.toFixed(2).replace('.', ',')} : 1</span> – Linien im Chart ziehbar{market ? ' (Einstieg folgt dem Kurs)' : ''}.
                      </p>
                    </>
                  )}
                </div>
              )}
              {schritt === 'replayLaeuftAus' && <p className="mt-3 text-xs text-gedimmt">Entscheidung gesetzt – der Chart läuft bis zum Ende durch …</p>}

              {schritt === 'replayAufgeloest' && bewertung && (
                <div className="mt-3 space-y-3 text-sm">
                  <div className={`rounded-lg border p-3 ${BEWERTUNG_FARBE[bewertung.bewertung] === 'text-long' ? 'border-long/40 bg-long/10' : BEWERTUNG_FARBE[bewertung.bewertung] === 'text-akzent' ? 'border-akzent/40 bg-akzent/10' : 'border-short/40 bg-short/10'}`}>
                    <p className={`font-semibold ${BEWERTUNG_FARBE[bewertung.bewertung]}`}>
                      {entscheidung?.typ === 'trade' ? `Trade (${SETUPS.find((s) => s.id === entscheidung.setupId)?.text ?? ''}, ${entscheidung.trade.richtung === 'long' ? 'Long' : 'Short'}): ` : 'Kein Trade: '}
                      {bewertung.bewertung}
                    </p>
                    <p className="mt-1 text-schrift">{bewertung.text}</p>
                  </div>
                  {bewertung.kriterien.length > 0 && (
                    <ul className="space-y-1 text-xs">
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
                  {simulation && (
                    <p className="text-xs text-gedimmt">
                      Ausgang:{' '}
                      {entscheidung?.typ === 'trade' && `${orderTypName(entscheidung.trade.richtung, simulation.typ)}: `}
                      {simulation.ausgang === 'nicht ausgelöst'
                        ? `nicht ausgelöst (0R) – der Kurs hat den Einstieg ${entscheidung?.typ === 'trade' ? fmtKurs(entscheidung.trade.entry, runde.waehrung) : ''} nie erreicht. Das ist kein Verlust.`
                        : `Fill bei ${fmtKurs(simulation.fillPreis ?? 0, runde.waehrung)}, ${simulation.ausgang === 'ziel' ? 'Ziel erreicht' : simulation.ausgang === 'stop' ? 'Stop' : 'am Ende noch offen'} bei ${fmtKurs(simulation.exitPreis ?? 0, runde.waehrung)}, ${fmtR(simulation.r)}`}{' '}
                      – das Ergebnis ist Statistik, bewertet wird der Prozess.
                    </p>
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
                  <button type="button" onClick={() => void starten()} className={KNOPF_AKZENT}>
                    <RotateCcw className="h-3.5 w-3.5" /> Nächste Runde
                  </button>
                </div>
              )}
            </section>
          )}
        </>
      )}
    </div>
  )
}
