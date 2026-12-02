import { create } from 'zustand'
import { persist } from 'zustand/middleware'

// Fortschritt der Top-Down-Übung: je Runde Richtung richtig? und Zonen-Trefferquote.

export interface TopDownRunde {
  am: number
  instrument: string
  richtungRichtig: boolean
  /** 1 richtig, 0,5 vertretbar, 0 falsch; fehlt bei Runden vor den Teilpunkten */
  richtungPunkte?: number
  /** getroffene wichtige Zonen / wichtige Zonen */
  zonenGetroffen: number
  zonenWichtig: number
  /** gewichtete Punkte (Priorität × voll/teilweise) und Maximum; fehlen bei Runden vor der neuen Treffer-Logik */
  zonenPunkte?: number
  zonenPunkteMax?: number
  /** Bänder ohne Zone */
  zonenUeberfluessig: number
  /** Zwischenschritt: wichtige Zonen mit angetipptem Wendepunkt und Zahl der Tipps (fehlt ohne Zwischenschritt) */
  wendepunkteErkannt?: number
  wendepunkteTipps?: number
  /** Teil 2: Replay-Entscheidung (fehlt, wenn die Runde vor dem Replay beendet wurde) */
  replay?: { entscheidung: 'trade' | 'kein-trade'; bewertung: string; r: number | null; setupId?: string; /** ziel, stop, offen, nicht ausgelöst (r = null) */ ausgang?: string; orderTyp?: string; /** gut, neutral, schlecht, kein-eingriff */ management?: string; /** Ergebnis derselben Order ohne Eingriffe */ ohneR?: number | null }
}

const MAX_RUNDEN = 200

interface TopDownState {
  runden: TopDownRunde[]
  /** Zwischenschritt „Wendepunkte antippen“ vor dem Zeichnen der Bänder */
  wendepunkteSchritt: boolean
  wendepunkteSchalten: (an: boolean) => void
  rundeSpeichern: (r: TopDownRunde) => void
  /** Replay-Ergebnis an die zuletzt gespeicherte Runde hängen */
  replayErgaenzen: (am: number, replay: NonNullable<TopDownRunde['replay']>) => void
  zuruecksetzen: () => void
}

export const useTopDownStore = create<TopDownState>()(
  persist(
    (set) => ({
      runden: [],
      wendepunkteSchritt: true,
      wendepunkteSchalten: (an) => set({ wendepunkteSchritt: an }),
      rundeSpeichern: (r) => set((s) => ({ runden: [...s.runden, r].slice(-MAX_RUNDEN) })),
      replayErgaenzen: (am, replay) => set((s) => ({ runden: s.runden.map((r) => (r.am === am ? { ...r, replay } : r)) })),
      zuruecksetzen: () => set({ runden: [] }),
    }),
    { name: 'chartakademie-topdown' },
  ),
)

export function topDownStatistik(runden: TopDownRunde[]): { runden: number; richtungQuote: number; zonenQuote: number; replayRunden: number; replayQuote: number } {
  if (runden.length === 0) return { runden: 0, richtungQuote: 0, zonenQuote: 0, replayRunden: 0, replayQuote: 0 }
  const richtung = runden.reduce((s, r) => s + (r.richtungPunkte ?? (r.richtungRichtig ? 1 : 0)), 0) / runden.length
  // neue Runden zählen in gewichteten Punkten, alte in getroffen / wichtig
  const wichtig = runden.reduce((s, r) => s + (r.zonenPunkteMax ?? r.zonenWichtig), 0)
  const getroffen = runden.reduce((s, r) => s + (r.zonenPunkteMax !== undefined ? (r.zonenPunkte ?? 0) : r.zonenGetroffen), 0)
  const mitReplay = runden.filter((r) => r.replay)
  // ein nicht ausgelöster Trade zählt nach seiner Prozess-Bewertung, nicht als Verlust
  const gut = mitReplay.filter((r) => r.replay!.bewertung === 'sauber' || r.replay!.bewertung === 'richtig').length
  return { runden: runden.length, richtungQuote: richtung, zonenQuote: wichtig ? getroffen / wichtig : 0, replayRunden: mitReplay.length, replayQuote: mitReplay.length ? gut / mitReplay.length : 0 }
}
