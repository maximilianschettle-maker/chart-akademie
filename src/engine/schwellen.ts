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
  zonen: {
    /** Wendepunkte innerhalb eines Fensters dieser Breite (ATR, Stunde) bilden eine Zone */
    buendelAtr: 0.6,
    /** Breite einer Zone: Unter- und Obergrenze in ATR; der Docht einer Wendekerze zählt höchstens so weit */
    minBreiteAtr: 0.4,
    maxBreiteAtr: 1.2,
    dochtMaxAtr: 0.5,
    /** Benachbarte schmale Zonen (jede höchstens zusammenTeilAtr breit) mit kleinerer Lücke als zusammenAtr
     *  werden zu einem Bereich zusammengeführt, bis zu dieser Gesamtbreite */
    zusammenAtr: 0.75,
    zusammenTeilAtr: 0.6,
    maxBereichAtr: 1.6,
    /** Reste mit höchstens so vielen Wendepunkten direkt (Lücke in ATR) neben einer stärkeren Zone entfallen */
    splitterAtr: 0.3,
    splitterPunkte: 2,
    /** Range-Mitte: ab so vielen gemischten Hochs und Tiefs in einer verbrauchten Zone */
    mittePunkte: 3,
    /** Treffer eines Nutzerbands: IoU (Überlappung / Vereinigung) ab hier voll bzw. teilweise (halber Punkt) */
    trefferVoll: 0.4,
    trefferTeilweise: 0.1,
    /** Nutzerband breiter als so viele ATR: höchstens ein teilweiser Treffer */
    bandMaxAtr: 1.6,
    /** Bänder weiter als so viele ATR vom Kurs und jenseits der wichtigen Zonen: nicht relevant statt falsch */
    fernAtr: 6,
    /** Wendepunkt antippen: Toleranz im Preis (ATR) und in der Zeit (Kerzen neben dem Wendepunkt) */
    tippAtr: 0.3,
    tippKerzen: 4,
    /** Impuls: Bewegung über drei Kerzen in ATR */
    impulsAtr: 2.5,
    /** so viele wichtige Zonen je Seite, vom Kurs nach außen */
    maxJeSeite: 3,
  },
  replay: {
    /** Auto-Pause, wenn der Kurs näher als so viele ATR an Einstieg, Stop oder Ziel herankommt */
    naeheAtr: 0.3,
    /** Auto-Pause, wenn die Order nach so vielen Kerzen noch nicht gefüllt ist */
    ungefuelltKerzen: 12,
    /** Gültigkeit nach Kerzen: danach verfällt eine ungefüllte Order */
    gueltigKerzen: 16,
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
