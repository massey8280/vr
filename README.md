# Laboratorio Gravità

Gioco VR di puzzle fisici per **Meta Quest Pro**, anche Quest 2 e 3. Funziona nel browser del visore con WebXR, senza installare nulla. Supporta i controller e il tracciamento delle mani, e ha una modalità **Mixed Reality** che usa il passthrough a colori.

## Livelli
All'avvio si apre il **menu**: ogni esperimento sblocca il successivo e vale da 1 a 3 stelle in base al tempo.

1. **Primo contatto**: appoggia il peso sulla piastra.
2. **Canestro**: lancia la palla nel cesto oltre il vetro.
3. **Trampolino**: fai rimbalzare la palla fino al cesto in alto.
4. **Combinazione**: dai a ogni piastra il peso esatto.
5. **Smistamento**: dividi per colore i pezzi che arrivano sul nastro.
6. **Torre**: impila i blocchi fino alla linea.
7. **Calamita**: recupera la chiave dalla teca usando i magneti.
8. **Effetto domino**: completa la catena e lascia andare il pendolo.
9. **Bilancia**: rimetti in equilibrio l'asse (massa × distanza).
10. **Vento**: guida la pallina nel cesto con le ventole.
11. **Ponte**: costruisci un ponte per la pallina.
12. **Portali**: manda la palla nella vetrina passando dai portali.
13. **Rampa**: prepara un percorso di assi.
14. **Gravità zero**: fai rimbalzare la palla sugli specchi fino al ricevitore.
15. **Catapulta**: lancia la palla facendo cadere un peso sulla leva.
16. **La grande macchina**: ripara la reazione a catena finale.

**Laboratorio libero** (sandbox): scegli gli oggetti dal distributore, svuota il banco e cambia la gravità tra Terra, Luna e Zero‑g.

## Comandi
| | Controller | Mani | Desktop |
|---|---|---|---|
| Afferra | grilletto / grilletto laterale (anche a distanza, puntando) | pizzico pollice‑indice (anche a distanza) o mano chiusa a pugno | clic sinistro |
| Menu e pulsanti | punta e premi il grilletto, o tocca | punta e pizzica, o tocca col dito | clic |
| Muoviti | stick sinistro | — | WASD |
| Ruota | stick destro (a scatti) | — | tasto destro + mouse |
| Reset livello | A / X, oppure il pulsante ↺ | pulsante ↺ col dito | R |

## Provarlo sul Quest
WebXR funziona solo da **HTTPS** o da **localhost**.

- **GitHub Pages**: con il repo pubblico, in *Settings → Pages* scegli *Deploy from a branch*, poi il branch e la cartella `/ (root)`. Il sito si aggiorna a ogni push (il file `.nojekyll` evita l'elaborazione Jekyll). Poi apri `https://massey8280.github.io/vr/` nel Meta Quest Browser.
- **USB**: avvia `npm start`, che apre un server su :8080, poi esegui `adb reverse tcp:8080 tcp:8080`. Sul Quest apri `http://localhost:8080`.
- **Wi‑Fi**: sul Quest apri `chrome://flags`, attiva *Insecure origins treated as secure* e aggiungi `http://IP-DEL-PC:8080`.

Per vedere FPS e draw call nel visore, aggiungi `?stats` all'indirizzo.

## Sviluppo
Non serve una build: i moduli ES vengono caricati direttamente, e three.js r187 e cannon-es sono già inclusi in `lib/`.

- `src/engine/`: fisica a passo fisso, input XR (controller e mani) e desktop, presa e lancio degli oggetti, audio sintetizzato, pannelli di testo.
- `src/game/`: ambiente, mattoncini dei livelli (`props.js`), gestione dei livelli e del progresso (`game.js`).
- `src/game/levels/`: un file per livello, che esporta `{ id, title, hint, setup(ctx) }`. `setup` restituisce `check()` e una funzione `solve()` usata dai test.

`npm test` (oppure `node tests/run-tests.mjs`) apre il gioco in Chromium headless e controlla due cose per ogni livello: che non si completi da solo e che la soluzione automatica lo completi. Il test fallisce anche se compaiono errori in console.
