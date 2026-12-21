# Wiener Walzer mit der Quest und einem privaten Server

[DD100-Walzer mit eigener Führung](DD100.md) ist als zusätzliches privates Paket verfügbar. Dort findest du den Vergleich mit einer aufgenommenen Tanzfolge und die gemessenen Abweichungen.

## Im Training

**Aus VR zurück zur App**  
Drücke links **X** oder rechts **A**. Du kannst auch einen Trigger etwas länger als eine Sekunde halten, bis der Balken voll ist. Ein kurzer Druck pausiert die Wiedergabe oder setzt sie fort. Du kommst wieder ins Browserfenster mit deiner Wiedergabe. Die Tasten funktionieren auch vor dem Countdown, wenn ein Controller fehlt. Eine laufende Aufnahme endet dabei und wird ab einer halben Sekunde gültiger Messdaten verarbeitet.

1. Öffne am Tablet mit Tailscale die private Adresse `https://<server>:8443/koppeln/`. Wähle **An Meta Quest senden** und wähle deine Brille. Der Link enthält nur die öffentliche Adresse der Web-App.
2. In einem normalen Fenster des Quest-Browsers siehst du einen achtstelligen Code. Gib nur den Code deiner eigenen Brille auf dem Tablet ein und wähle **Quest freigeben**. Das Fenster der Brille muss geöffnet bleiben. Der Code gilt fünf Minuten.
3. Das private Modell lädt einmal. Nach der Prüfung berechnet die Brille das Beispielpaar. Lege ein Lesezeichen für diese Seite an. Warte vor dem Trennen der Verbindung auf **Offline verfügbar** und die erste Wiedergabe.
4. Zum Ansehen reicht ein Controller. Zum Üben brauchst du beide. Wähle **Aufnehmen**, nimm die Tanzhaltung ein und drücke kurz den Trigger. Nach dem Countdown erfasst die App Kopf und beide Controller. Der nächste Trigger beendet die Aufnahme. Die Brille berechnet anschließend die Bewegung des Paars. Beginne mit einer kurzen Aufnahme im Stand mit aktiver Spielgrenze. In VR ist der Raum ausgeblendet.

Beim nächsten Start reicht das Lesezeichen. Wenn der Browser die Daten entfernt, der Transfer abbricht oder du das Modell wechseln möchtest, wähle **Dateien → Vom Server laden** und kopple erneut. Jede Freigabe erlaubt einen einzigen Transfer. In einem anderen Browserprofil oder unter einer anderen Adresse sind die lokalen Daten getrennt. Exportiere ältere Aufnahmen vor dem Wechsel.

## Einmal auf dem Server einrichten

Der Dienst benötigt Python 3.10 oder neuer, Linux mit systemd, ein angemeldetes Tailscale mit HTTPS und ein erlaubtes privates Tablet-Konto. Die Installation prüft die vorhandene Konfiguration und benötigt freie Ports. Sie lässt den Hive auf 443 und seinen MCP-Pfad in Ruhe. Verwende einen Rechner, dessen lokalen Prozessen du vertraust. Sie können den Anmeldeheader der lokalen Schnittstelle setzen. Der Dienst legt ein eigenes Systemkonto an.

Aus dem Repository mit einer privaten Datei außerhalb des Checkouts funktioniert die Installation so.

```bash
python3 ballroom/install_hive_quest.py --check-only --pack "$MODELL"
sudo python3 ballroom/install_hive_quest.py --login "$TAILSCALE_LOGIN" --pack "$MODELL" --funnel
```

Der Anmeldename muss genau dem Tailscale-Konto auf dem Tablet entsprechen. Die Option `--funnel` aktiviert ausdrücklich eine Internetadresse. Je nach Tailnet muss der Betreiber [Funnel aktivieren](https://tailscale.com/docs/features/tailscale-funnel). Der Installer richtet das System einmal ein und überschreibt keine vorhandene Installation. Es sind keine neuen öffentlichen EC2-Firewallregeln erforderlich.

| Zugang | Aufgabe | Lokales Ziel |
| --- | --- | --- |
| Tailscale Serve auf HTTPS 8443 | Nur der zugelassene Benutzer kann Codes bestätigen oder die private App direkt nutzen | 127.0.0.1:8793 |
| Tailscale Funnel auf HTTPS 10000 | Öffentliche Web-App, einmalige Gerätetransfers nach Freigabe | 127.0.0.1:8794 |
| Bestehender Hive auf HTTPS 443 | Optionaler Abruf der Aufträge über `/mcp` | Unverändert |

**Nur 8794 darf hinter Funnel liegen.** Die Bestätigungsseite bleibt privat. Der öffentliche Dienst ignoriert mitgelieferte Tailscale-Identitäten. Er vergibt höchstens 32 gleichzeitig ausstehende Codes. Nur der anfragende Tab hat das zugehörige zufällige Sitzungstoken. Es steht weder in der Adresse noch in der Browserdatenbank. Nach dem ersten Abruf oder nach fünf Minuten verfällt die Berechtigung. Läuft der Dienst neu an, verfallen alle offenen Codes. Eine bereits geladene lokale Kopie kann der Server nicht zurückrufen.

Ohne `--funnel` ist die Standardinstallation privat. Auf einer bereits mit dem Tailnet verbundenen Brille genügt `https://<server>:8443/walzer/`. Dort prüft die App die Modellversion und lädt Änderungen. Ein manuell gewähltes Modell hat Vorrang. Mit `--pairing` allein wird der zusätzliche Listener nur lokal vorbereitet.

## Optional mit OmegaHive steuern

Ein eigener Agent im privaten Schwarm kann pro Aufruf einen offenen Auftrag verarbeiten. Er benötigt ausschließlich `hive_whoami`, `hive_goals`, `hive_goal_claim` und `hive_goal_result`. Die Antwort muss die erwartete Identität, die Aufgaben-ID und die Übernahme bestätigen. Der Dienst prüft den Paketstatus auf demselben Host. Er interpretiert keine Befehle aus den Aufgaben.

| Exakter Auftragstitel | Ergebnis |
| --- | --- |
| `WALZER \| Koppeln` | Link zur privaten Freigabe auf dem Tablet. Der Auftrag selbst schaltet kein Gerät frei. |
| `WALZER \| Status` | Verfügbarkeit des Dienstes, Paketgröße und kurze Version |
| `WALZER \| Prüfen` | Liest das Paket über den lokalen Dienst und verifiziert die Prüfsumme |

Lege das Token des dedizierten Agenten ohne Bearer-Präfix in einer Datei mit Modus 0600 beim ausführenden Benutzer ab. Zugangsdaten gehören weder in den Chat noch in die Aufgaben. Der Hive-Endpunkt liegt unter `https://<server>.ts.net/mcp`. Führe diesen Test im Kontext des Agenten auf dem Server aus.

```bash
python3 ballroom/walzer_hive_agent.py --endpoint "$HIVE_ENDPOINT" --agent-id "$AGENT_ID" --swarm "$SWARM" --token-file "$TOKEN_DATEI" --login "$TAILSCALE_LOGIN" --check
```

Nach erfolgreichem Test kann der vorhandene Scheduler dieselbe Zeile mit `--run-once` anstelle von `--check` ausführen. Die Freigabe des Geräts bleibt beim Menschen. Beim Betrieb mit getrennten Schwärmen einen eigenen Agenten samt Token verwenden. Die automatische Modellübertragung funktioniert auch ohne Hive-Abfrage.

## Betrieb und Datenschutz

- `systemctl status walzer-quest.service` und `tailscale serve status` zeigen den lokalen Zustand. Bei fehlender öffentlicher Adresse zusätzlich `tailscale funnel status` prüfen. Falls die private Installation erfolgreich war und die Funnel-Aktivierung scheiterte, zuerst Freigabe und Portbelegung prüfen. Nur bei freiem Port 10000 und geprüftem Dienst auf 8794 den Befehl `sudo tailscale funnel --bg --https=10000 http://127.0.0.1:8794` verwenden.
- Um den Internetzugang zu schließen, zuerst die Zuordnung prüfen und dann nur `sudo tailscale funnel --https=10000 off` verwenden. Der private Zugang lässt sich separat mit `sudo tailscale serve --https=8443 off` schließen. Zum Stoppen des Dienstes dient `sudo systemctl disable --now walzer-quest.service`. Keine globalen Reset-Befehle verwenden.
- Das Modell unter `/opt/walzer-quest/Wiener_Walzer.dpw` bleibt außerhalb der Webdateien. Neue Versionen vorab mit `--check-only` prüfen, anschließend atomar mit der gleichen Gruppe und Zugriffsrechten ersetzen und den Dienst neu starten. Sichere die Vorversion. Die Prüfung kontrolliert das Format und die Integrität, nicht die Herkunft oder die tänzerische Qualität.
- Der Browser speichert das Paket und die letzte Aufnahme lokal. Der Server erhält keine Tanzaufnahmen. Geräte und Profile mit gespeicherten Daten müssen privat bleiben.
- Die aktuelle Fassung verwendet vier Netze für Wiener Walzer. Das separate DD100-Experiment aus dem Paper ist damit nicht reproduziert. Fußpositionen und Partnerbewegung sind Modellschätzungen.
