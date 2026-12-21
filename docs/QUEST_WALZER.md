# Wiener Walzer auf der Quest 2

[Im Quest Browser öffnen](https://erikiss.github.io/dancing-points/walzer/) · [Vom Handy oder Tablet an die Quest schicken](https://www.oculus.com/open_url/?url=https%3A%2F%2Ferikiss.github.io%2Fdancing-points%2Fwalzer%2F)

## Sofort ansehen oder aufnehmen

Wähle **3D-Wiedergabe öffnen** und die gespeicherte 3D-JSON-Datei. Auf der Quest kannst du auch ohne Modellpaket mit **Aufnehmen** starten und deine Sensorspuren sichern. Sobald du anschließend dein Walzerpaket öffnest, berechnet die Brille aus der letzten Aufnahme ein Tanzpaar.

## Einmal einrichten

**Mit einem eigenen Server** kannst du die [Quest mit dem Tablet koppeln](QUEST_HIVE.md). Dann lädt die Brille das Modell automatisch. Der öffentliche GitHub-Pages-Link hat keinen Zugriff auf den privaten Dienst.

**Ohne eigenen Server** nutzt du den Dateiimport.

1. Lade dein persönliches `Wiener_Walzer.dpw` im Browser der Brille herunter. Die Datei enthält die vier Walzermodelle. Sie ist separat und wird auf GitHub Pages nicht mitgeliefert.
2. Öffne den Link oben in einem normalen Browserfenster. Lege ein Lesezeichen an. Wähle **Walzerpaket öffnen** und dann die Datei in deinen Downloads. Lass das Fenster während der Prüfung und Berechnung geöffnet.
3. Wähle **In VR ansehen**. Das Paar steht auf einer virtuellen Fläche vor dir. Die Kamera folgt deinem Kopf. Mit dem Stick drehst du die Ansicht, der Trigger pausiert und die Grifftaste wechselt das Tempo. Im Browserfenster gibt es außerdem Einzelbilder und Vierteltempo.

Wer nur eine gespeicherte 3D-Wiedergabe als JSON ansehen möchte, kann sie direkt über **3D-Wiedergabe öffnen** laden, auch auf einem Tablet.

## Eigene Führung aufnehmen

1. Verwende beide Controller, eine freie Fläche und die aktive Spielgrenze. Teste zunächst einige Sekunden im Stand. Während der Aufnahme siehst du einen virtuellen Boden. Verzichte auf weiträumige Drehungen und auf einen realen Partner im Spielbereich.
2. Wähle **Aufnehmen** und erlaube VR. Starte aufrecht in Tanzhaltung mit Blick geradeaus. Ein Trigger startet den Countdown von drei Sekunden. Halte die Controller sichtbar. Ein weiterer Druck beendet die Aufnahme, spätestens nach 30 Sekunden endet sie automatisch.
3. Die Brille berechnet jetzt nacheinander Leader und Follower. Danach kannst du beide aus der Zuschauerperspektive ansehen. Die Füße werden aus den Signalen von Kopf und Händen geschätzt. Die Darstellung eignet sich zum Ausprobieren der Paarbewegung. Sie liefert keine gemessenen Fußpositionen oder Turnierbewertung.

Die letzte Aufnahme und Wiedergabe bleiben zusammen mit den Modellen in IndexedDB im Browserprofil, sofern genug Speicher frei ist. Ein erneuter Import kann nach Löschen der Website-Daten oder automatischer Speicherbereinigung nötig sein. Sichere wichtige Versuche vor dem nächsten Durchgang über **Aufnahme sichern** und **3D-Wiedergabe sichern**. **Dateien** bietet Import und Löschen. Entferne heruntergeladene Dateien separat. Bei Anzeige von **Offline verfügbar** ist der Programmcode lokal zwischengespeichert.

Die App lädt weder Aufnahmen noch Modelle hoch. GitHub Pages erhält Verbindungsdaten beim Abruf der Programmdateien. Andere Seiten desselben Ursprungs können grundsätzlich denselben Browserspeicher lesen. Benutze dein eigenes Profil.

## Modell und Grenzen

Die WebXR-App unter `webxr/walzer/` verarbeitet Kopf und beide Griffe aus dem Raum `local-floor`. Sie rechnet die Eingabe auf 30 Hz um, kalibriert Höhe und Blickrichtung und verarbeitet jeweils 15 Messungen. Für beide Rollen läuft das zugehörige Mapping- und Tracking-Netz nacheinander in einem Worker mit ONNX Runtime Web. Die App lädt jeweils ein Netz zur Inferenz. Die Länge der Berechnung hängt von der Brille ab.

Die Netze stammen aus der veröffentlichten Modellfamilie `VWaltz` von [Dancing Points](https://peizhuoli.github.io/dancing-points/). Unterschiede zur Unity-Demo sind die INT8-Gewichte, die Berechnung nach der Aufnahme, die vereinfachte Darstellung und die fehlende Unity-Fußkorrektur. Das DD100-Beispiel aus dem Video und eine in Echtzeit reagierende Partnerfigur sind hier nicht enthalten. Die [Unity-Variante](../ballroom/README.md) ist für den Vergleich auf dem PC verfügbar.

## Ein eigenes Paket erzeugen

[Walzerpaket in Google Colab erstellen](https://colab.research.google.com/github/Erikiss/dancing-points/blob/main/ballroom/Walzerpaket.ipynb). Öffne den Link im Browser, führe die einzige Zelle aus und lade die fertige Datei auf die Brille. Wenn Google das Downloadkontingent für eines der Originalarchive sperrt, muss es zuerst wieder verfügbar sein.

Die folgenden Schritte sind nur für die Erstellung eines eigenen Pakets nötig. Wer die Datei bereits hat, braucht für die Nutzung keinen Rechner. Verwende nur vertrauenswürdige und für den jeweiligen Zweck freigegebene Quellen. Die Prüfsummen im Paket dienen der Erkennung von Übertragungsfehlern.

```sh
python3 -m pip install gdown numpy onnx onnxruntime
python3 ballroom/make_quest_pack.py --output ~/Wiener_Walzer.dpw
```

Der Generator lädt die beiden Originalarchive nacheinander herunter (zusammen rund 15,8 GB). Bei Downloadkontingenten lassen sich vorhandene Originale mit `--demo /pfad/DancingPoints-Demos-Assets.tar --dataset /pfad/datasets.tar` verwenden. Der Generator prüft die Archive und übernimmt die dafür vorgesehenen vier Netze, zwei Startposen und optional ein kurzes Dreipunktbeispiel. Mit `--no-example` entfällt das Beispiel. Bewahre die Datei außerhalb des Repositorys auf. Für eine Weitergabe der Gewichte, der Beispielbewegungen oder einer Store-Version sind die jeweiligen Rechte zu klären.

## Tests

```sh
node --test webxr/walzer/checks/*.test.mjs
python3 -m unittest discover -s ballroom/tests
npm ci --ignore-scripts
npx playwright-core install chromium
python3 -m http.server 8765 --directory webxr --bind 127.0.0.1
```

In einem zweiten Terminal führt `node webxr/walzer/checks/browser.mjs` den Browsertest aus. Mit dem Pfad zu einem privaten Paket mit acht Sekunden Beispiel als zusätzlichem Argument prüft er die Inferenz offline. Ein Geräteversuch muss insbesondere die Dateiauswahl, VR-Berechtigungen, beide Griffe, Laufzeit, Speicherverbrauch und Wiedergabe auf der Quest 2 prüfen.
