# YouTube Abo-Lesezeichen – Firefox Erweiterung

Markiere ein Video auf der YouTube-Aboseite als Lesezeichen und erkenne sofort neue Uploads deiner Lieblingskanäle.

## 🚀 Funktionen

- **Lesezeichen setzen**: Fahre über ein Video-Thumbnail → Lesezeichen-Symbol klicken
- **Neue Videos erkennen**: Alle Videos eines Kanals, die *nach* dem Lesezeichen erscheinen, werden mit dem **NEU**-Badge markiert
- **Popup-Übersicht**: Alle gesetzten Lesezeichen auf einen Blick, mit Kanal, Datum und Direktlink
- **Lesezeichen entfernen**: Direkt auf der Seite oder im Popup
- **"Neue zurücksetzen"**: Setzt den NEU-Status zurück (z.B. nach dem Durchsehen)

## 📦 Installation (ohne Firefox-Store)

### Methode 1: Temporär laden (zum Testen)
1. Firefox öffnen → Adressleiste: `about:debugging`
2. **"Dieser Firefox"** → **"Temporäre Erweiterung laden..."**
3. Die Datei `manifest.json` aus diesem Ordner auswählen
4. ✅ Die Erweiterung ist aktiv (bis Firefox neugestartet wird)

### Methode 2: Dauerhaft installieren (als .zip / .xpi)
1. Alle Dateien in ein `.zip` packen (nicht den Ordner selbst!)
2. Datei in `.xpi` umbenennen
3. Firefox → `about:addons` → Zahnrad → "Erweiterung aus Datei installieren"
   - **Hinweis**: Firefox verlangt eine signierte Erweiterung. Für den Privatgebrauch:
   - Firefox: `about:config` → `xpinstall.signatures.required` → auf `false` setzen
   - Oder: Firefox Developer Edition / Nightly verwenden

### Methode 3: Als gecachte Erweiterung (empfohlen für Dauerbetrieb)
Verwende den [web-ext](https://extensionworkshop.com/documentation/develop/getting-started-with-web-ext/) Build-Tool:
```bash
npm install -g web-ext
cd yt-bookmark-extension
web-ext run   # startet Firefox mit der Erweiterung temporär
web-ext build # erstellt eine .zip für die Distribution
```

## 📁 Dateistruktur

```
yt-bookmark-extension/
├── manifest.json     – Erweiterungs-Konfiguration
├── content.js        – Haupt-Logik (läuft auf YouTube)
├── content.css       – Styles für Buttons und Badges
├── popup.html        – Popup-Oberfläche
├── popup.js          – Popup-Logik
└── icons/
    └── icon.svg      – Erweiterungs-Icon
```

## 🎯 Wie es funktioniert

1. **Auf der Aboseite** (/feed/subscriptions) werden alle Videos automatisch erkannt
2. Beim **Hovern** über ein Thumbnail erscheint das Lesezeichen-Symbol (unten rechts)
3. Nach dem Setzen eines Lesezeichens: Alle neueren Videos desselben Kanals erhalten den **NEU**-Badge
4. Das Popup zeigt eine Liste aller gesetzten Lesezeichen
5. Daten werden lokal im Browser gespeichert (`browser.storage.local`)

## ⚠️ Hinweise

- YouTube ändert regelmäßig seine Seiten-Struktur (HTML-Klassen etc.) – bei Updates ggf. `content.js` anpassen
- Die Erweiterung braucht keine Icons als PNG – für den Store wären echte PNG-Dateien nötig
- Alle Daten bleiben **lokal** auf deinem Gerät
