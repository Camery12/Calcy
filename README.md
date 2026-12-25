<p align="center"><img src="build/icon.png" width="96" alt="Calcy-Logo"></p>

# Calcy

Calcy findet die Spiele auf deinem PC und baut mit Claude Mashups und Mods daraus. Du wählst die Spiele aus, schreibst deine Idee dazu und spielst das Ergebnis.

**[Neueste Version für Windows herunterladen](https://github.com/Camery12/Calcy/releases/latest)**

## Was Calcy kann

- Es findet Spiele aus Steam, Epic, Xbox, Minecraft und weiteren Launchern. Eigene Spiele fügst du selbst hinzu.
- Claude baut deinen Mix im Chat, startet ihn, sieht ihn sich an und behebt Fehler.
- Jeder Mix läuft in einer eigenen Kopie des Spiels. Dein Original bleibt unverändert.
- Bei einem Passthrough laufen zwei Spiele gleichzeitig und sind verbunden. VR-Spiele sollen in VR bleiben.
- Auch bei vollem Zugriff sperrt Calcy Befehle, die deine Originalspiele oder Spielstände ändern würden. Das fängt Versehen ab, ein vollständiger Schutz ist es nicht.
- Claude bleibt dran: Ist die neueste Version nicht getestet oder im Plan noch etwas offen, schickt Calcy ihn weiter, höchstens sechsmal. Das kannst du ausschalten.
- Für zwei Spiele gleichzeitig gibt es einen fertigen Verbindungsbaustein. Claude kann damit messen, ob die Spiele miteinander reden, und VR-Hände ohne Headset bewegen.
- War Claude beim Schließen mitten in der Arbeit, macht er danach von selbst weiter. Das kannst du ausschalten.
- Beim Testen siehst du im Overlay den Chat und die Restzeit und kannst Claude Dinge erlauben oder ablehnen.
- Fertige Mashups kannst du als Datei teilen.
- Unten links siehst du dein Claude-Nutzungslimit und wann es sich zurücksetzt.
- Calcy meldet neue Versionen und installiert sie, wenn du klickst.

## Was du brauchst

- Windows 10 oder 11
- [Claude Code](https://code.claude.com/docs/en/setup) mit angemeldetem Konto
- Platz für die Spielkopien: jeder Mix braucht so viel wie das Spiel selbst

Der Installer ist nicht signiert. Windows zeigt deshalb beim ersten Start eine Warnung.

## Gut zu wissen

- Online-Spiele mit Anti-Cheat verändert Calcy nicht.
- Manche Spiele starten nur über ihren Launcher und laufen deshalb nicht aus einer Kopie.
- Minecraft Java startet noch nicht von selbst aus der Kopie.
- Der Online-Bereich zum Hochladen ist noch nicht eingeschaltet.

## Calcy in der Claude-App

Unter Einstellungen fügst du Calcy mit „Hinzufügen“ als Erweiterung hinzu. Claude kann dann auch dort deine Spiele sehen, Mashups bauen und testen.

## Selbst bauen

```
npm install
npm start
npm test
npx electron-builder --win
```

Calcy gehört zu keinem Spielestudio und nicht zu Anthropic. Spielnamen und Spielbilder gehören den jeweiligen Rechteinhabern.
