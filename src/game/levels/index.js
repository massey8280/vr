// Level order (roughly increasing difficulty). Each level module exports
// { id, title, goal?, hint, hint2?, holdTime?, stars?, setup(ctx) }.
// setup() builds the level with ctx.props and returns
//   { check(): { done, status }, update?(dt), solve?(tools) }
import primoContatto from './01-primo-contatto.js';
import canestro from './02-canestro.js';
import torre from './03-torre.js';
import bilancia from './04-bilancia.js';
import rampa from './05-rampa.js';
import combinazione from './06-combinazione.js';
import ponte from './07-ponte.js';
import catapulta from './08-catapulta.js';
import trampolino from './09-trampolino.js';
import calamita from './10-calamita.js';
import vento from './11-vento.js';
import smistamento from './12-nastro.js';
import gravitaZero from './13-gravita-zero.js';
import pendolo from './14-pendolo.js';
import portali from './15-portali.js';
import macchina from './16-macchina.js';

export const LEVELS = [
  primoContatto,
  canestro,
  trampolino,
  combinazione,
  smistamento,
  torre,
  calamita,
  pendolo,
  bilancia,
  vento,
  ponte,
  portali,
  rampa,
  gravitaZero,
  catapulta,
  macchina,
];
