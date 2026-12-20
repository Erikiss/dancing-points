# Wiener Walzer in Unity am PC

**Nur die Quest 2 verwenden** · [WebXR-Walzer öffnen](https://erikiss.github.io/dancing-points/walzer/) und der [Anleitung für die Brille](../docs/QUEST_WALZER.md) folgen. Die folgenden Startskripte sind nur für die PC-Variante gedacht.

**Erster Versuch am PC** · Starte den Wiener Walzer der Autoren in Unity und sieh dir beide Paare von außen an. Dafür brauchst du keine Brille. Anschließend kannst du selbst die Führung übernehmen. Deine Aufnahme ersetzt dann die vorgegebene Dreipunktbewegung.

Es gibt keine Wertung, Trefferzonen oder Choreografie zum Nachspielen. Die WebXR-Spielversion unter `webxr/` bleibt separat. Das Modell läuft im Unity-Editor auf dem Rechner. Die Brille liefert die Eingabe und kann im Live-Versuch die virtuelle Partnerfigur anzeigen.

## 1 · Originaldemo ansehen

Du brauchst **Unity Editor 2022.3.54f1** mit aktivierter Lizenz, **Git** und **Python ab 3.10**. Plane für Archiv und ausgepackte Dateien zusammen rund 18 GB ein, dazu Speicher für den Unity-Import. Der erste Import dauert. Die späteren Starts verwenden das vorhandene Projekt.

1. [ZIP von GitHub laden](https://github.com/Erikiss/dancing-points/archive/refs/heads/main.zip), vollständig entpacken und den Ordner `ballroom` öffnen.
2. Unter Windows auf **Start-Walzer.cmd** doppelklicken. Unter Linux oder macOS in diesem Ordner `sh Start-Walzer.sh` aufrufen. Bei einer eigenen Unity-Installation kann `DP_UNITY` auf die Editor-Datei zeigen.
3. Der Starter holt das [Originalprojekt](https://github.com/PeizhuoLi/dancing-points-unity/tree/dc493af92b2e9bce3ce7b617adaa4daed4285e95) und das [Demo-Archiv der Autoren](https://drive.google.com/file/d/1foaYyk1_v_kizXwhWPjSIadlZfCIYQYc/view) mit 8,95 GB. Für Downloads wird `gdown` lokal in einer eigenen Python-Umgebung installiert. Liegt `DancingPoints-Demos-Assets.tar` bereits neben dem Starter oder in deinem Downloads-Ordner, entfällt dieser Schritt.
4. Warte, bis Unity den Import abgeschlossen hat. Wähle **Ballroom → 1  Originaldemo öffnen**, dann **▶ Play**. Schau in die **Game**-Ansicht. Du kannst dieselbe Szene auch direkt über `Assets/Projects/DancingPoints/Demos/Release-scenes/waltz-release.unity` öffnen.

Das Projekt liegt im Benutzerverzeichnis unter `DancingPoints-Unity`. Der Starter prüft Projektstand, Szenendatei, beim Entpacken die SHA-256-Prüfsumme und danach die Verweise auf vier Netze und zwei Bewegungsclips. Die Szene selbst bleibt unverändert. Speichere eigene Szenenänderungen als Kopie.

## 2 · Deine erste Aufnahme

Du brauchst den Quest Browser, beide Controller, eine eingestellte Bodenhöhe und einen PC, der in der Quest für USB-Debugging freigegeben ist. Dafür müssen Entwicklermodus und Android Platform-Tools mit `adb` verfügbar sein. Unter Windows sucht der Starter auch im Android-SDK von Unity.

1. Schließe die Quest per USB-Datenkabel an. Starte **Quest-USB.cmd** oder unter Linux/macOS `python3 serve.py --usb`. Lass das Fenster offen.
2. Öffne im **Browser der Quest** [http://localhost:8765/](http://localhost:8765/). Lass **Live mit Unity über USB** für den ersten Versuch ausgeschaltet. Sobald die Seite vollständig geladen ist, braucht die reine Aufnahme keine Verbindung mehr. Zieh vor Bewegungen im Raum das Kabel ab und lass die Seite geöffnet.
3. Wähle **VR öffnen**. Bleib für den ersten Test auf einer freien Fläche im Stand. Nimm mit sichtbaren Controllern deine Tanzhaltung ein. Schau zum Kalibrieren geradeaus. Ein Trigger startet den Countdown von drei Sekunden. Bleib anfangs kurz ruhig. Teste zehn Sekunden mit kleinen Gewichtsverlagerungen. Der nächste Trigger beendet die Aufnahme.
4. Wähle **JSON speichern**. Schließe das Kabel wieder an und starte **Aufnahme-holen.cmd** oder `python3 pull_take.py`. Das Programm kopiert den letzten passenden Download nach `DancingPoints/Aufnahmen` im Benutzerverzeichnis. Alternativ die JSON-Datei aus dem Quest-Downloadordner selbst kopieren.
5. Beende in Unity eine laufende Demo mit **▶**. Wähle **Ballroom → 2  Quest-Aufnahme abspielen** und die JSON-Datei. Der Play-Modus startet automatisch. Du siehst nur das rekonstruierte Paar. Über **Ballroom → Ansicht und Wiedergabe** kannst du Abstand und Winkel verändern. Nach der Berechnung kannst du einzelne Bilder anwählen, das Tempo bis auf 0,1× reduzieren und erneut abspielen. Lass den Play-Modus dafür aktiv.

Eine Aufnahme dauert höchstens drei Minuten. Bei einer neuen Ausrichtung oder einer Trackinglücke über 100 ms endet die Sequenz. Das Original bleibt lokal im Browser, solange dessen Daten erhalten sind. Sichere die JSON-Datei. Beim Beenden des Play-Modus wird die berechnete Bewegung aus dem Arbeitsspeicher entfernt. Die JSON-Datei lässt sich erneut laden.

## 3 · Optionaler Live-Test im Stand

**Mit Kabel nur kleine Bewegungen im Stand testen.** Halte die Spielgrenze aktiv. Verzichte auf Drehungen und Raumwege. Die Partnerfigur bietet keinen physischen Halt.

1. Starte die USB-Verbindung wie oben und lass das Kabel angeschlossen. Falls du das Kabel getrennt hattest, starte den Helfer erneut.
2. Wähle in Unity bei gestopptem Play-Modus **Ballroom → 3  Quest Live über USB**. Warte auf die Verbindungsanzeige.
3. Aktiviere im Quest Browser auf derselben lokalen Seite **Live mit Unity über USB**, wähle **VR öffnen** und starte innerhalb von 90 Sekunden die Aufnahme per Trigger. Nach den ersten 15 Modellbildern kann die rote Partnerfigur aus deiner eigenen Perspektive erscheinen. Auf dem PC siehst du beide Körper von außen.
4. Beende die Aufnahme per Trigger. Exportiere auch hier die JSON-Datei. Wenn das Partnerbild ausbleibt oder die Verbindung abbricht, kannst du die lokale Aufnahme in Unity abspielen. Starte für jede neue Live-Aufnahme den Play-Modus über Menüpunkt 3 erneut.

Der Helfer lauscht nur auf dem PC unter `127.0.0.1` auf den Ports 8765 und 8766. Die Quest greift per `adb reverse` darauf zu. Strg+C beendet den Helfer und entfernt die von ihm eingerichtete Weiterleitung. Bei einem abgebrochenen Prozess kann `adb reverse --remove tcp:8765` nötig sein. Die Übertragung läuft lokal. Es gibt keinen Upload deiner Aufnahmen auf GitHub oder Google Drive.

## Was sieht man wirklich?

| Ansicht | Eingabe | Aussage |
| --- | --- | --- |
| Video „Waltz (DD100)“ | Dreipunktdaten aus dem Testdatensatz | Links steht „Ours“ für die Modellsynthese, rechts „Ground truth“ für die aufgezeichnete Referenz. |
| Originaldemo | Szene mit `VWaltz-simplified` und vier `vwaltz`-Netzen | Wiener Walzer aus dem veröffentlichten Projekt. Ein identischer Checkpoint zum DD100-Clip ist nicht nachgewiesen. |
| Eigene Aufnahme | Kopf und Controller der führenden Person | Die beiden Ganzkörperbewegungen werden geschätzt. Für deine Füße und die zweite Person gibt es keine gemessene Referenz. |
| Live in der Quest | Dieselben Daten über USB | Eigene Stereoansicht der Partnerfigur. Die Außenkamera bleibt auf dem Rechner. |

Im [Paper, Abschnitt 5.1](https://arxiv.org/html/2601.02096v1) unterscheiden die Autoren ihren eigenen Datensatz mit professionell getanztem Wiener Walzer und die separate Auswertung auf DD100. Für die Beispiele im [Begleitvideo](https://peizhuoli.github.io/dancing-points/) nennen sie den Testsatz. Im [Archivtest](https://github.com/Erikiss/dancing-points/actions/runs/50654281481) ließ sich in Dateinamen und den geprüften Trainingskonfigurationen von Demo und Checkpoints kein DD100-Modell identifizieren. Das beweist keine bestimmte Trainingsherkunft.

**Für die tänzerische Auswertung** ist der zeitliche Zusammenhang zwischen dem geführten Oberkörper und der Reaktion des Partners interessant. Fußaufsatz, Gewichtsübernahme, Kniearbeit und Partnerdruck lassen sich aus diesen drei Sensoren nicht zuverlässig überprüfen. Vergleiche bei Bedarf eine seitliche Videoaufnahme mit dem Replay, bevor du aus einer auffälligen Beinstellung Schlüsse ziehst.

## Unterschiede zum Original und technische Prüfung

- Der reguläre Play-Modus verwendet den ursprünglichen Eingabeweg. Ein versionsgeprüfter Patch erweitert nur `ONNXMappingAndTracking.cs`. Die neuen Komponenten starten bei Auswahl von Aufnahme oder Live. Die Szene wird dafür nicht umgeschrieben.
- Die Quest liefert Posen im bodenbezogenen WebXR-Raum. Die erste Kopfhöhe und Blickrichtung werden auf die Startpose des Leaders ausgerichtet. Die Controller-Griffpunkte sind eine Näherung für die Handgelenke. Das Timing wird auf 30 Hz umgerechnet. 15 beobachtete Bilder liefern das erste Eingabefenster.
- Die Startkörper und die anfänglichen Fußkontakte stammen aus der Unity-Szene. Danach laufen das Mapping und das autoregressive Tracking für beide Rollen. Die Fußkorrektur nutzt vorhergesagte Kontakte. Die Handkorrektur der Originaldemo greift auf Referenzhände zu und ist bei eigenen Eingaben abgeschaltet. Es gibt bislang keine individuelle anatomische Kalibrierung.
- Die Modellprüfung auf der CPU, die C#-Tests zum Eingabefenster und die simulierte USB-Verbindung ersetzen keinen Test mit dem Unity-Editor und einer physischen Quest 2. Die reale Latenz und die Qualität bei längeren Folgen sind offen.

### Bei Startproblemen

Bei einem Drive-Limit das oben verlinkte TAR manuell laden und neben den Starter legen. Bei einer lokal geänderten oder unvollständigen Installation einen neuen Projektordner verwenden. Die folgenden Befehle gelten aus dem Ordner `ballroom`. Für Windows kann `py -3` anstelle von `python3` verwendet werden.

```sh
python3 bootstrap.py --check
python3 bootstrap.py --archive "/Pfad/DancingPoints-Demos-Assets.tar" --project "$HOME/DancingPoints-Test"
adb devices
```

Der zweite Befehl erzeugt ein getrenntes Projekt, das sich über Unity Hub öffnen lässt. Meldet ADB „unauthorized“, prüfe die Freigabe auf der Brille. Wenn die automatische Erkennung scheitert, akzeptieren die Windows-Starter die vollständigen Programmdateipfade in `DP_PYTHON`, `DP_GIT`, `DP_UNITY` und `DP_ADB`.

### Reproduzierbare Tests

Die kleinen Tests starten aus dem Stammverzeichnis des Repositorys. Der optionale Test mit echten Tanzdaten braucht das installierte Unity-Projekt, das zusätzliche verifizierte `datasets.tar` der Autoren, NumPy und ONNX Runtime. Ohne lokalen Dateipfad lädt `real_pair.py` mit `gdown` 6,85 GB temporär herunter.

```sh
python3 -m unittest discover -s ballroom/tests
node --test ballroom/tests/*.test.mjs
dotnet run --project ballroom/tests/geometry -c Release -- tests/fixtures/mapping_io.json
python3 ballroom/tests/real_pair.py --dataset /Pfad/datasets.tar
```

Die C#-Prüfung verwendet die im Repository vorhandene Freestyle-Sequenz nur als Koordinatenreferenz. Der Paartest enthält zwei unterschiedliche Versuche mit der Sequenz `VWaltz_04_001`. Diese stammt aus dem zusätzlichen Archiv der Autoren und hat denselben Namen wie der Clip in der Unity-Demo.

1. Bei zwölf einzelnen Folgeschritten wird der aktuelle Körper für jede Probe auf die reale Pose zurückgesetzt. Der [Lauf mit den vier Originalnetzen](https://github.com/Erikiss/dancing-points/actions/runs/50654908601) ergab nach 1/30 Sekunde im Mittel 3,15 cm Gelenkabstand zur Aufnahme beim Leader und 3,41 cm beim Follower. Einfach die letzte Pose beizubehalten ergab 2,21 und 2,74 cm. Auf diesem sehr kurzen Horizont lag die unbewegte Pose also näher an den Messwerten.
2. Im zweiten Versuch erhält jede Rolle nur zu Beginn eine vollständige Pose. Danach liefert die dreidimensionale Bewegung von Kopf und Handgelenken des Leaders die fortlaufende Eingabe. Über acht Sekunden wird der geschätzte Körper jedes Mal als nächster Ausgangszustand verwendet. Die Python-Prüfung übernimmt die beiden originalen Mapping- und Tracking-Netzpaare, eine Mischung von vorhergesagter Position und integrierter Geschwindigkeit sowie eine Begrenzung der Knochenlängen. Die Fußkorrektur und Gelenkausrichtung aus Unity sind im Python-Versuch nicht enthalten.

Im [achtsekündigen Lauf](https://github.com/Erikiss/dancing-points/actions/runs/50655452640) lag der mittlere Abstand der 34 vorhergesagten Gelenke zur jeweiligen Aufnahme bei **25,84 cm für den Leader und 26,40 cm für den Follower**. Gemessen wurde im Raum ohne Ausrichtung der Skelette aufeinander. Eine gemeinsame Verschiebung des ganzen Paares fließt ebenso ein wie eine abweichende Arm- oder Beinhaltung. Die Zahlen sind keine isolierten Fußfehler. Für eine belastbare Bewertung der eigenen Technik wird zusätzliche unabhängige Messung benötigt.

Mit `--prediction datei.json` kann der Paartest die 240 berechneten Posen beider Rollen separat ausgeben. Das ist eine Ausgabedatei für die Visualisierung. Für den Import im Unity-Menü wird das andere Format mit den drei Quest-Sensoren benötigt. Die Tests können weder die Generalisierung auf ungesehene Paare noch die Eignung für Turnierbewertungen nachweisen.
