// Level order. Each level module exports { id, title, hint, setup(ctx) }.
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

export const LEVELS = [
  primoContatto,
  canestro,
  combinazione,
  torre,
  bilancia,
  ponte,
  rampa,
  catapulta,
];
