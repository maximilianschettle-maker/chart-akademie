// Schwellwerte der Top-Down-Übung an einer Stelle, zum Justieren. ATR meint immer ATR(14) der jeweiligen
// Ebene (Tag bei der Richtung, Stunde bei den Zonen, Replay-Intervall bei der Ausführung).

export const SCHWELLEN = {
  richtung: {
    /** Swing-Punkte näher als so viele ATR(14, Tag) gelten als gleich hoch */
    gleichAtr: 0.5,
    /** Neigung der EMA 50: Vergleich mit dem Wert vor so vielen Kerzen */
    emaNeigungKerzen: 20,
    /** Range auf dem Tageschart: Länge in Kerzen, größte Höhe in ATR, Breite des Randes (Anteil der Höhe),
     *  und so oft muss der Kurs von Kante zu Kante gelaufen sein */
    rangeMinKerzen: 30,
    rangeMaxKerzen: 150,
    rangeMaxAtr: 8,
    rangeRand: 0.25,
    rangeWechsel: 3,
  },
  replay: {
    /** Auto-Pause, wenn der Kurs näher als so viele ATR an Einstieg, Stop oder Ziel herankommt */
    naeheAtr: 0.3,
    /** Auto-Pause, wenn die Order nach so vielen Kerzen noch nicht gefüllt ist */
    ungefuelltKerzen: 12,
    /** Teilverkauf: Anteil der Position */
    teilverkauf: 0.5,
    /** Einstieg näher als so viele ATR an einer wichtigen Zone = „an der Zone“ */
    zoneToleranzAtr: 0.3,
    /** Stop-Abstand in ATR: darunter Rauschen, darüber zu weit */
    stopMinAtr: 0.8,
    stopMaxAtr: 4,
    /** Mindest-CRV */
    crvMin: 1.5,
  },
} as const
