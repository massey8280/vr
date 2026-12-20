# Laboratorio Gravità

Gioco VR di puzzle fisici per **Meta Quest Pro**, anche Quest 2 e 3. Funziona nel browser del visore con WebXR, senza installare nulla. Supporta i controller e il tracciamento delle mani, e ha una modalità **Mixed Reality** che usa il passthrough a colori.

## Livelli
1. **Primo contatto**: appoggia un peso sulla piastra.
2. **Canestro**: lancia la palla nel cesto, oltre la parete di vetro.
3. **Combinazione**: distribuisci i pesi così che ogni piastra riceva il peso esatto.
4. **Torre**: impila i blocchi fino alla linea.
5. **Bilancia**: rimetti in equilibrio l'asse ragionando su massa × distanza.
6. **Ponte**: costruisci un ponte per la pallina.
7. **Rampa**: prepara un percorso di assi, poi apri il cancello.
8. **Catapulta**: lancia la palla sul ripiano facendo cadere un peso sulla leva.

## Comandi
| | Controller | Mani | Desktop |
|---|---|---|---|
| Afferra | grilletto / grilletto laterale (anche a distanza, puntando) | pizzico pollice‑indice | clic sinistro |
| Muoviti | stick sinistro | — | WASD |
| Ruota | stick destro (a scatti) | — | tasto destro + mouse |
| Reset livello | A / X, oppure il pulsante ↺ | pulsante ↺ col dito | R |

## Provarlo sul Quest
WebXR funziona solo da **HTTPS** o da **localhost**.

- **GitHub Pages**: con il repo pubblico, in *Settings → Pages* scegli *Deploy from a branch*, poi il branch e la cartella `/ (root)`. Il sito si aggiorna a ogni push (il file `.nojekyll` evita l'elaborazione Jekyll). Poi apri `https://massey8280.github.io/vr/` nel Meta Quest Browser.
- **USB**: avvia `npm start`, che apre un server su :8080, poi esegui `adb reverse tcp:8080 tcp:8080`. Sul Quest apri `http://localhost:8080`.
- **Wi‑Fi**: sul Quest apri `chrome://flags`, attiva *Insecure origins treated as secure* e aggiungi `http://IP-DEL-PC:8080`.

## Sviluppo
Non serve una build: i moduli ES vengono caricati direttamente, e three.js r187 e cannon-es sono già inclusi in `lib/`.

- `src/engine/`: fisica a passo fisso, input XR (controller e mani) e desktop, presa e lancio degli oggetti, audio sintetizzato, pannelli di testo.
- `src/game/`: ambiente, mattoncini dei livelli (`props.js`), gestione dei livelli e del progresso (`game.js`).
- `src/game/levels/`: un file per livello, che esporta `{ id, title, hint, setup(ctx) }`. `setup` restituisce `check()` e una funzione `solve()` usata dai test.

`npm test` (oppure `node tests/run-tests.mjs`) apre il gioco in Chromium headless e controlla due cose per ogni livello: che non si completi da solo e che la soluzione automatica lo completi. Il test fallisce anche se compaiono errori in console.
