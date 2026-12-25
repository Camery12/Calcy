# Zwei Spiele verbinden mit CalcyLink

Beide echten Spiele laufen gleichzeitig. In jedem steckt ein kleiner Mod mit `CalcyLink.cs`. Der Ordner `calcy-link` gehört Calcy und wird bei jedem Lauf erneuert: Kopier die Datei in deine beiden Mod-Projekte, statt sie hier zu ändern.

## So benutzt du es

```csharp
CalcyLink link;                       // null, wenn das Spiel nicht über Calcy läuft
void Awake()  { link = CalcyLink.Open(); }
void Update() {
  if (link == null) return;
  link.Tick();                        // jedes Bild, sonst gilt das Spiel als tot
  link.Set("hand.r", p.x,p.y,p.z, q.x,q.y,q.z,q.w);              // neuester Stand
  long age; int n = link.Get(1, "hand.r", buf, out age);         // 0 = Hauptspiel, 1 bis 3 = Gäste
  if (!link.Alive(1) || n == 0 || age > 250) FigurAusblenden();
  string e; while (link.Read(1, out e)) Treffer(e);              // Ereignisse, genau einmal
  link.Say("arm", armGefunden);       // liest du mit link_check
}
void OnApplicationQuit() { if (link != null) link.Dispose(); }
```

- `Set`/`Get`: Kopf, Hände, Knochen, Kamera. `Send`/`Read`: Treffer, Griff, Tod. `PutBlob`/`GetBlob`: Modelle, Texturen, Bilder.
- Unity mit IL2CPP und BepInEx 6: eigene MonoBehaviours vorher bei `ClassInjector` anmelden. `CalcyLink` selbst ist normales C# und wird nicht angemeldet.
- Im Hintergrund darf kein Spiel anhalten: `Application.runInBackground = true`.

## Feste Namen für VR

Position in Metern und Drehung als x,y,z,w. Achsen wie Unity: x rechts, y oben, z vorn, linkshändig. Andere Engines rechnen in ihrem Mod um. Alles relativ zur Mitte des Spielbereichs am Boden.

| Name | Zahlen |
|---|---|
| `head`, `hand.l`, `hand.r` | px,py,pz,qx,qy,qz,qw |
| `grip` | links, rechts von 0 bis 1 |
| `root` | Ort der Figur in der Welt des Hauptspiels, px,py,pz,qx,qy,qz,qw |
| `f.<n>` | Figur n des Hauptspiels: Hüfte, Kopf, Hände, je 7 Zahlen |

## Rezept: VR-Spiel in ein flaches Spiel

Beispiel: Die Gorilla-Arme aus einem VR-Spiel verhauen die Figuren in einem Prügelspiel.

1. **VR-Spiel sendet** `head`, `hand.l`, `hand.r` und seine eigene Fortbewegung. Es rechnet sie selbst, mit seiner echten Physik.
2. **Prügelspiel empfängt**: An den Handpunkten hängen kinematische Kugel-Kollider, die im Physik-Takt mit `MovePosition` nachgeführt werden, nicht mit `transform.position`. Dann stoßen sie Figuren mit echter Kraft weg. Schnelle Hand plus Berührung ruft den echten Treffer des Spiels auf.
3. **Prügelspiel sendet zurück**: Boden und Wände um die Figur (`PutBlob`, neu nur bei Kartenwechsel), die Figuren `f.<n>` jedes Bild, und Treffer mit `Send`.
4. **VR-Spiel zeigt die Welt**: Es behält das Headset, baut aus dem Blob die Kollision und das Aussehen und stellt die Figuren an ihre Punkte. So klettert der Gorilla wirklich an der fremden Karte.
5. Hat das flache Spiel selbst eine echte VR-Ausgabe, darf es stattdessen das Headset nehmen. Dann bekommt das VR-Spiel Kopf und Hände über CalcyLink. Entscheide dich für genau eins.

## So findest du heraus, ob es klappt

1. `play` startet beide Spiele und meldet gleich `link`.
2. `link_check` misst zwei Sekunden lang: Lebt jedes Spiel, wird gesendet, wird es drüben wirklich abgeholt? `Say`-Werte stehen dabei.
3. `link_simulate` bewegt Kopf oder Hände ohne Headset: Du gibst Punkte vor, der Mod sendet sie anstelle der echten Hand, und du bekommst Bilder vom anderen Spiel. Bewegt sich dort nichts, liegt der Fehler beim Empfänger.
4. Reihenfolge: ein Wert kommt an, ein Würfel an der Hand, Hand bewegt sich richtig, Hand stößt eine Figur weg, erst dann das echte Modell.

## Speicher für andere Sprachen (Java, C++, Lua)

Umgebung: `CALCY_LINK` (Name), `CALCY_INDEX` (0 bis 3), `CALCY_STATE` (Datei, die du schreibst), `CALCY_INPUT` (künstliche Bewegungen, die du liest).

Gemeinsamer Speicher `Local\<CALCY_LINK>`, 4 Bereiche zu 0x80000 Bytes, einer je Spiel, kleines Ende. Jeder schreibt nur in seinen.

| Ab Byte | Inhalt |
|---|---|
| 0 | int32 0x434C4E4B, int32 Version 1, int64 Lebenszeichen (Unix-Millisekunden), int32 Anzahl Ereignisse |
| 64 | 64 Plätze zu 2048: 32 Bytes Name, int32 Zähler (ungerade = wird geschrieben), int32 Anzahl, int64 Zeit, ab 48 bis zu 500 float |
| 131136 | 256 Ereignisse zu 1024: int32 Nummer ab 1, int32 Länge, UTF-8-Text |

Ein Blob ist ein eigener Speicher `Local\<CALCY_LINK>-<Index>-<Name>`: int32 Zähler, int32 Länge, int32 Platz, Daten ab 16.

`CALCY_STATE` ist JSON, viermal je Sekunde: `{"index":0,"time":<Unix-ms>,"ticks":<Bilder>,"eventsSent":0,"sent":{"hand.r":120},"peers":{"1":{"alive":true,"events":0,"got":{"hand.r":118}}},"say":{},"simulated":[]}`. `got` zählt nur Werte, die wirklich abgeholt wurden.
